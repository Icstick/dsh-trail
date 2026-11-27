// `serve` is the resident half of the cache: it owns one relay per Session and
// nothing else. These tests drive it with a fake follow, so no Host is involved.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serve } from '../src/daemon/serve.mjs'
import { cachePath, appendFrame, readCache } from '../src/daemon/cache.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-serve-'))
const tick = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms))

/** A follow that emits its frames, then hangs until the relay is stopped. */
const followOnce = frames => options => (async function* () {
  for (const frame of frames) yield frame
  await new Promise(resolve => {
    if (options.signal?.aborted) return resolve()
    options.signal?.addEventListener('abort', resolve, { once: true })
  })
})(options)

test('serve refuses to start without a session', () => {
  assert.throws(() => serve({ sessions: [], follow: followOnce([]), root: tmp() }), /at least one --session/)
  assert.throws(() => serve({ sessions: undefined, follow: followOnce([]), root: tmp() }), /at least one --session/)
})

test('one relay per session, each writing its own file', async () => {
  const root = tmp()
  const follow = followOnce([{ type: 'snapshot', cursor: 5 }, { type: 'event', event: { seq: 6 } }])
  const controller = new AbortController()
  const running = serve({ sessions: ['session-a', 'session-b'], follow, root, signal: controller.signal })
  await tick()
  controller.abort()
  running.stop()
  assert.equal(running.relays.length, 2)
  for (const id of ['session-a', 'session-b']) {
    const { frames } = readCache(cachePath(root, id))
    assert.deepEqual(frames.map(entry => entry.type), ['snapshot', 'event'], id + ' should have its own frames')
  }
})

test('a session that takes the same refusals forever does not spin', async () => {
  const root = tmp()
  let calls = 0
  const refuse = () => (async function* () {
    calls += 1
    const error = new Error('stream session/follow: session/agent-busy — nope')
    error.code = 'session/agent-busy'
    throw error
  })()
  const controller = new AbortController()
  const lines = []
  const running = serve({ sessions: ['session-refused'], follow: refuse, root, signal: controller.signal, log: line => lines.push(line), wait: async () => {} })
  await tick(80)
  running.stop()
  assert.equal(calls, 5, 'five attempts, then it gives up')
  assert.ok(lines.some(line => line.includes('giving up')), 'and says so once')
})

test('serve compacts each cache before it starts following', async () => {
  const root = tmp()
  const file = cachePath(root, 'session-c')
  appendFrame(file, { type: 'snapshot', cursor: 1 }, 1)
  appendFrame(file, { type: 'event', event: { seq: 2 } }, 2)
  appendFrame(file, { type: 'snapshot', cursor: 3 }, 3)
  const controller = new AbortController()
  const running = serve({ sessions: ['session-c'], follow: followOnce([]), root, signal: controller.signal })
  await tick()
  controller.abort()
  running.stop()
  const { frames } = readCache(file)
  assert.equal(frames.length, 1, 'everything before the last snapshot is gone')
  assert.equal(frames[0].frame.cursor, 3)
})

test('a stopped serve stops its relays instead of leaving them following', async () => {
  const root = tmp()
  let aborted = 0
  const follow = options => {
    options.signal?.addEventListener('abort', () => { aborted += 1 }, { once: true })
    return followOnce([])(options)
  }
  const running = serve({ sessions: ['session-d'], follow, root })
  await tick()
  running.stop()
  await tick()
  assert.equal(aborted, 1)
})
