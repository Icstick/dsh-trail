// The relay keeps a Session attached after the terminal is gone: it writes every
// frame to the cache and reconnects on its own. A wrong resume point or a retry
// loop that never gives up both look fine until the day they matter, so each is
// pinned here with a fake follow and an injected wait -- no network, no timers.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appendFrame, readCache } from '../src/daemon/cache.mjs'
import { createRelay } from '../src/daemon/relay.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-relay-'))
const cacheFile = dir => path.join(dir, 'session.ndjson')

// The relay's loop only ever yields to microtasks, so a macrotask turn is enough
// to let it make progress without sleeping on a real timer.
const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve))
}
const until = async (predicate, label) => {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    if (predicate()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error('timed out waiting for ' + label)
}

const readFrames = file => readCache(file).frames.map(entry => entry.frame)

test('frames reach the cache file in the order the stream produced them', async () => {
  const dir = tmp()
  const file = cacheFile(dir)
  let relay
  const follow = async function* () {
    yield { type: 'snapshot', cursor: 5, records: [] }
    yield { type: 'event', event: { seq: 6 } }
    yield { type: 'event', event: { seq: 7 } }
    // Stop from the last frame: the test must not depend on retry timing.
    relay.stop()
  }
  relay = createRelay({ sessionId: 'session-1', follow, file, wait: async () => {}, log: () => {} })
  relay.start()
  await until(() => relay.written === 3, 'three frames written')
  await settle()
  const { bad } = readCache(file)
  assert.equal(bad, 0)
  assert.deepEqual(readFrames(file).map(frame => frame.type), ['snapshot', 'event', 'event'])
  assert.deepEqual(readFrames(file).filter(frame => frame.type === 'event').map(frame => frame.event.seq), [6, 7])
  assert.equal(relay.written, 3)
})

test('the resume point comes from the snapshot cursor, not the last event seq', async () => {
  // Resuming from 50 would skip everything the Host sent between 42 and 50 --
  // the cursor is the one value the Host itself wrote as a position.
  const dir = tmp()
  const file = cacheFile(dir)
  const seen = []
  let relay
  const follow = async function* (options) {
    seen.push(options)
    if (seen.length === 1) {
      yield { type: 'snapshot', cursor: 42, records: [] }
      yield { type: 'event', event: { seq: 50 } }
      return
    }
    relay.stop()
  }
  relay = createRelay({ sessionId: 'session-2', follow, file, wait: async () => {}, log: () => {} })
  relay.start()
  await until(() => seen.length === 2, 'a second follow attempt')
  await settle()
  assert.equal(seen[0].throughSeq, null)
  assert.equal(seen[1].throughSeq, 42)
  assert.equal(relay.cursor, 42)
})

test('stop() ends the reconnect loop', async () => {
  const dir = tmp()
  const file = cacheFile(dir)
  let waits = 0
  let calls = 0
  let relay
  const follow = async function* () { calls += 1 }
  relay = createRelay({
    sessionId: 'session-3', follow, file, log: () => {},
    wait: async () => { waits += 1; if (waits >= 3) relay.stop() },
  })
  relay.start()
  await until(() => waits >= 3, 'three reconnect waits')
  await settle()
  const frozenWaits = waits
  const frozenCalls = calls
  await settle()
  assert.equal(waits, frozenWaits)
  assert.equal(calls, frozenCalls)
  assert.equal(frozenCalls, 3)
  assert.equal(relay.written, 0)
})

test('backoff starts at 250, doubles, and never passes maxBackoff', async () => {
  // The codes alternate on purpose: five identical ones in a row would give up
  // before the cap is reached, and this test is only about the wait shape.
  const dir = tmp()
  const file = cacheFile(dir)
  const waits = []
  let attempt = 0
  let relay
  const follow = async function* () {
    attempt += 1
    throw Object.assign(new Error('dropped'), { code: attempt % 2 === 0 ? 'E_B' : 'E_A' })
  }
  relay = createRelay({
    sessionId: 'session-4', follow, file, maxBackoff: 1000, log: () => {},
    wait: async ms => { waits.push(ms); if (waits.length === 6) relay.stop() },
  })
  relay.start()
  await until(() => waits.length >= 6, 'six reconnect waits')
  await settle()
  assert.deepEqual(waits, [250, 500, 1000, 1000, 1000, 1000])
  assert.ok(waits.every(ms => ms <= 1000))
})

test('the same error five times in a row makes the relay give up', async () => {
  // One real error must not become a log that never stops: five identical
  // failures in a row is the relay admitting it is not coming back on its own.
  const dir = tmp()
  const file = cacheFile(dir)
  const lines = []
  const waits = []
  let relay
  const follow = async function* () {
    throw Object.assign(new Error('subagent needs its parent address'), { code: 'E_NO_PARENT' })
  }
  relay = createRelay({
    sessionId: 'session-5', follow, file,
    log: line => lines.push(line),
    wait: async ms => { waits.push(ms) },
  })
  relay.start()
  await until(() => relay.failures >= 5, 'five identical failures')
  await settle()
  assert.equal(relay.failures, 5)
  // A fifth wait would mean it is still retrying after saying it stopped.
  assert.equal(waits.length, 4)
  await settle()
  assert.equal(waits.length, 4)
  assert.ok(lines.some(line => line.includes('giving up')), 'the log says it stopped')
  assert.ok(lines.some(line => line.includes('subagent needs its parent address')))
})

test('alternating error codes never reach the give-up threshold', async () => {
  // The threshold is "the same code in a row". A stream that fails for
  // different reasons each time is still worth retrying, so it must keep going.
  const dir = tmp()
  const file = cacheFile(dir)
  const lines = []
  let attempt = 0
  let relay
  const follow = async function* () {
    attempt += 1
    throw Object.assign(new Error('dropped'), { code: attempt % 2 === 0 ? 'E_A' : 'E_B' })
  }
  relay = createRelay({
    sessionId: 'session-6', follow, file,
    log: line => lines.push(line),
    wait: async () => { if (attempt >= 8) relay.stop() },
  })
  relay.start()
  await until(() => relay.failures >= 8, 'eight alternating failures')
  await settle()
  assert.ok(relay.failures >= 8)
  assert.equal(lines.some(line => line.includes('giving up')), false)
})

test('a half-written tail does not swallow the frame the relay writes next', async () => {
  // A writer killed mid-line leaves half a JSON object behind. Gluing the next
  // frame onto it would make one bad byte cost every frame written afterwards.
  const dir = tmp()
  const file = cacheFile(dir)
  appendFrame(file, { type: 'event', event: { seq: 1 } })
  fs.appendFileSync(file, '{"v":1,"at":2,"type":"ev')
  let relay
  const follow = async function* () {
    yield { type: 'event', event: { seq: 2 } }
    relay.stop()
  }
  relay = createRelay({ sessionId: 'session-7', follow, file, wait: async () => {}, log: () => {} })
  relay.start()
  await until(() => relay.written === 1, 'the frame after the fragment')
  await settle()
  const { frames, bad } = readCache(file)
  assert.equal(bad, 1)
  assert.deepEqual(frames.map(entry => entry.frame.event.seq), [1, 2])
  assert.equal(relay.written, 1)
})

test('an error without a code gives up after five failures just the same', async () => {
  // A plain thrown Error carries no code at all. Treating the empty code as
  // "not a code" would leave the one failure class that has none retrying
  // forever -- the log that never stops, wearing a different hat.
  const dir = tmp()
  const file = cacheFile(dir)
  const lines = []
  const waits = []
  let relay
  const follow = async function* () { throw new Error('boom') }
  relay = createRelay({
    sessionId: 'session-8', follow, file,
    log: line => lines.push(line),
    // The cap is only a safety net for the run loop; a passing run gives up at
    // four waits, so it never reaches this.
    wait: async ms => { waits.push(ms); if (waits.length >= 10) relay.stop() },
  })
  relay.start()
  await until(() => relay.failures >= 5, 'five identical failures')
  await settle()
  assert.equal(relay.failures, 5)
  assert.equal(waits.length, 4)
  await settle()
  assert.equal(relay.failures, 5)
  assert.equal(waits.length, 4)
  assert.ok(lines.some(line => line.includes('giving up')), 'the log says it stopped')
})

test('a maxBackoff below the first step is respected from the very first wait', async () => {
  // The wait sequence used to start at 250 no matter what, so a caller asking
  // for a 100ms cap got 250 on the first reconnect -- the limit was only
  // honoured once the second failure had doubled past it.
  const dir = tmp()
  const file = cacheFile(dir)
  const waits = []
  let attempt = 0
  let relay
  const follow = async function* () {
    attempt += 1
    throw Object.assign(new Error('dropped'), { code: attempt % 2 === 0 ? 'E_B' : 'E_A' })
  }
  relay = createRelay({
    sessionId: 'session-9', follow, file, maxBackoff: 100, log: () => {},
    wait: async ms => { waits.push(ms); if (waits.length === 4) relay.stop() },
  })
  relay.start()
  await until(() => waits.length >= 4, 'four reconnect waits')
  await settle()
  assert.deepEqual(waits, [100, 100, 100, 100])
  assert.ok(waits.every(ms => ms <= 100))
})

test('a frame before the drop does not push the next wait past maxBackoff', async () => {
  // The reset on progress is the other place the cap can leak: a stream that
  // delivers one frame and then drops used to go back to 250, so the caller's
  // cap was honoured on the first wait and ignored on every one after a frame.
  const dir = tmp()
  const file = cacheFile(dir)
  const waits = []
  let attempt = 0
  let relay
  const follow = async function* () {
    attempt += 1
    // Progress first, then the drop -- that order is the whole point here.
    yield { type: 'event', event: { seq: attempt } }
    throw Object.assign(new Error('dropped after a frame'), { code: attempt % 2 === 0 ? 'E_B' : 'E_A' })
  }
  relay = createRelay({
    sessionId: 'session-10', follow, file, maxBackoff: 100, log: () => {},
    wait: async ms => { waits.push(ms); if (waits.length === 4) relay.stop() },
  })
  relay.start()
  await until(() => waits.length >= 4, 'four reconnect waits')
  await settle()
  assert.equal(relay.written, 4, 'every attempt really did deliver a frame before dropping')
  assert.deepEqual(waits, [100, 100, 100, 100])
  assert.ok(waits.every(ms => ms <= 100))
})

test('a fresh snapshot replaces the cached one instead of stacking up', async () => {
  // Every reconnect opens with a snapshot, and a snapshot is a whole state. Left
  // on top of the old one, a long-lived relay would keep one snapshot per
  // reconnect on disk -- so the cache has to come out of the write holding only
  // the newest snapshot and the events that follow it.
  const dir = tmp()
  const file = cacheFile(dir)
  let attempt = 0
  let relay
  const follow = async function* () {
    attempt += 1
    if (attempt === 1) {
      yield { type: 'snapshot', cursor: 1, records: [] }
      yield { type: 'event', event: { seq: 2 } }
      return
    }
    yield { type: 'snapshot', cursor: 3, records: [] }
    yield { type: 'event', event: { seq: 4 } }
    relay.stop()
  }
  relay = createRelay({ sessionId: 'session-11', follow, file, wait: async () => {}, log: () => {} })
  relay.start()
  await until(() => relay.written === 4, 'four frames written')
  await settle()
  assert.equal(relay.written, 4, 'all four frames did go through the writer')
  assert.deepEqual(readFrames(file), [
    { type: 'snapshot', cursor: 3, records: [] },
    { type: 'event', event: { seq: 4 } },
  ])
})
