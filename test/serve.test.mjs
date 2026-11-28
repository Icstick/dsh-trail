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
const until = async (predicate, label = 'condition', timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  let attempt = 0
  while (Date.now() < deadline) {
    if (predicate()) return
    attempt += 1
    if (attempt <= 25) {
      await new Promise(resolve => setImmediate(resolve))
    } else {
      await new Promise(resolve => setTimeout(resolve, 2))
    }
  }
  throw new Error('timed out waiting for ' + label)
}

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
  await until(() => running.relays.every(r => r.written >= 2), 'all relays write 2 frames')
  controller.abort()
  running.stop()
  await running.done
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
  await until(() => running.relays[0].gaveUp, 'relay gives up after 5 refusals')
  running.stop()
  await running.done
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
  let followed = false
  const running = serve({
    sessions: ['session-c'],
    follow: options => {
      followed = true
      return followOnce([])(options)
    },
    root,
    signal: controller.signal,
  })
  await until(() => followed, 'follow started after compact')
  controller.abort()
  running.stop()
  await running.done
  const { frames } = readCache(file)
  assert.equal(frames.length, 1, 'everything before the last snapshot is gone')
  assert.equal(frames[0].frame.cursor, 3)
})

test('a stopped serve stops its relays instead of leaving them following', async () => {
  const root = tmp()
  let started = false
  let aborted = 0
  const follow = options => {
    started = true
    options.signal?.addEventListener('abort', () => { aborted += 1 }, { once: true })
    return followOnce([])(options)
  }
  const running = serve({ sessions: ['session-d'], follow, root })
  await until(() => started, 'relay started following')
  running.stop()
  await running.done
  assert.equal(aborted, 1)
})

test('UT-SEC-13: startup compact failure logs a warning without blocking other sessions', async () => {
  const root = tmp()
  // Create a directory at the cache path for session-bad so compact(file) throws EISDIR
  fs.mkdirSync(cachePath(root, 'session-bad'), { recursive: true })
  const logs = []
  const controller = new AbortController()
  const running = serve({
    sessions: ['session-bad', 'session-good'],
    follow: followOnce([{ type: 'snapshot', cursor: 1 }]),
    root,
    signal: controller.signal,
    log: line => logs.push(line),
  })
  await until(() => logs.some(line => line.includes('cache compact failed')) && running.relays[1].written >= 1, 'compact warning and good session frame')
  controller.abort()
  running.stop()
  await running.done
  assert.ok(logs.some(line => line.includes('cache compact failed')))
  const { frames } = readCache(cachePath(root, 'session-good'))
  assert.equal(frames.length, 1)
})

test('serve exposes done summary when all relays give up and respects already-aborted signal', async () => {
  const root = tmp()
  const refuse = () => (async function* () {
    throw Object.assign(new Error('nope'), { code: 'E_GONE' })
  })()
  const running = serve({
    sessions: ['session-fail-1', 'session-fail-2'],
    follow: refuse,
    root,
    wait: async () => {},
  })
  const summary = await running.done
  assert.equal(summary.allGaveUp, true)
  assert.equal(summary.anyGaveUp, true)
  assert.equal(summary.results.length, 2)

  const preAborted = new AbortController()
  preAborted.abort()
  const stoppedRun = serve({
    sessions: ['session-preaborted'],
    follow: followOnce([]),
    root,
    signal: preAborted.signal,
  })
  const stoppedSummary = await stoppedRun.done
  assert.equal(stoppedSummary.allGaveUp, false)
  assert.equal(stoppedSummary.anyGaveUp, false)
})
