// The daemon half, against a running Host: does a relay actually write a cache,
// and does replaying that cache before following leave the event stream intact?
//
//   DSH_TRAIL_BASE=http://127.0.0.1:61047 npm run test:live
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRpc } from '../../src/connect/rpc.mjs'
import { followSession } from '../../src/connect/stream.mjs'
import { signCookie } from '../../src/connect/credentials.mjs'
import { createSessionState } from '../../src/session/store.mjs'
import { serve } from '../../src/daemon/serve.mjs'
import { readReplayFrames } from '../../src/daemon/replay.mjs'
import { appendFrame, cachePath, readCache } from '../../src/daemon/cache.mjs'

const BASE = process.env.DSH_TRAIL_BASE
const skip = BASE ? false : 'set DSH_TRAIL_BASE to run against a live Host'

/**
 * An idle top-level Session if there is one: a busy one is slow to hand over a
 * snapshot, and a subagent Session cannot be followed by bare id at all
 * (session/agent-busy: it needs its parent's address).
 */
const liveSession = async () => {
  const cookie = signCookie(new URL(BASE).host)
  const rpc = createRpc({ base: BASE, cookie })
  const listed = await rpc('session/list', { _request: {} })
  const top = (listed?.items ?? []).filter(item => item.origin !== 'subagent')
  assert.ok(top.length > 0, 'Host reports no top-level sessions')
  const chosen = top.find(item => item.running === false) ?? top[0]
  return { cookie, sessionId: chosen.sessionId }
}

const followFor = cookie => options => followSession({ base: BASE, cookie, ...options })

test('serve writes the snapshot of a real session to its cache', { skip }, async () => {
  const { cookie, sessionId } = await liveSession()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trail-daemon-'))
  const file = cachePath(root, sessionId)
  const controller = new AbortController()
  const running = serve({ sessions: [sessionId], follow: followFor(cookie), root, signal: controller.signal })
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (fs.existsSync(file) && readCache(file).frames.length > 0) break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  controller.abort()
  running.stop()
  const { frames, bad } = readCache(file)
  assert.ok(frames.length > 0, 'nothing was cached within 20s')
  assert.equal(frames[0].type, 'snapshot')
  assert.equal(bad, 0)
})

test('replay then live leaves the event stream without duplicates', { skip }, async () => {
  const { cookie, sessionId } = await liveSession()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trail-daemon-'))
  const file = cachePath(root, sessionId)
  const follow = followFor(cookie)

  // Take a sample and write it down the way a relay does.
  const first = new AbortController()
  const stopFirst = setTimeout(() => first.abort(), 8000)
  try {
    for await (const frame of follow({ sessionId, maxMessages: 50, signal: first.signal })) appendFrame(file, frame)
  } catch { /* the timer is the normal way this ends */ }
  clearTimeout(stopFirst)
  assert.ok(readCache(file).frames.length > 0, 'the sample wrote nothing')

  const replay = readReplayFrames(file)
  const state = createSessionState()
  for (const entry of replay.frames) state.ingest(entry.frame)
  assert.ok(state.events.length > 0)

  // Follow from where the cache left off; every overlap must be dropped by seq.
  const second = new AbortController()
  const stopSecond = setTimeout(() => second.abort(), 5000)
  let duplicates = 0
  try {
    for await (const frame of follow({ sessionId, maxMessages: 50, throughSeq: state.cursor >= 0 ? state.cursor : null, signal: second.signal })) {
      if (state.ingest(frame)?.kind === 'duplicate') duplicates += 1
    }
  } catch { /* same */ }
  clearTimeout(stopSecond)

  const seqs = state.events.map(event => event.seq)
  assert.equal(new Set(seqs).size, seqs.length, 'an event seq appeared twice')
  assert.ok(seqs.every((seq, index) => index === 0 || seq > seqs[index - 1]), 'seq went backwards')
  assert.ok(duplicates >= 0)
})
