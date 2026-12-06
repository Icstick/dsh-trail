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
  const deadline = Date.now() + 2000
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

test('UT-SEC-11: stop() aborts default backoff sleep immediately without waiting 10s', async () => {
  const dir = tmp()
  const file = cacheFile(dir)
  let calls = 0
  const follow = async function* () {
    calls += 1
    throw Object.assign(new Error('dropped'), { code: 'E_WAIT' })
  }
  const relay = createRelay({ sessionId: 'session-abort-sleep', follow, file, maxBackoff: 10_000, log: () => {} })
  const startedAt = Date.now()
  const donePromise = relay.start()
  await until(() => calls >= 1, 'first failure before long sleep')
  await settle()
  relay.stop()
  const summary = await donePromise
  const elapsed = Date.now() - startedAt
  assert.ok(elapsed < 1000, 'stop should abort sleep immediately, took ' + elapsed + 'ms')
  assert.equal(summary.gaveUp, false)
  assert.equal(relay.gaveUp, false)
})

test('UT-SEC-13: transient EBUSY retries and isolates disk errors from Host repeated failure counter', async () => {
  const dir = tmp()
  const file = cacheFile(dir)
  const writtenFrames = []
  let ebusyRemaining = 2
  const mockWriter = {
    async append(frame) {
      if (ebusyRemaining > 0) {
        ebusyRemaining -= 1
        throw Object.assign(new Error('resource busy'), { code: 'EBUSY' })
      }
      writtenFrames.push(frame)
      return file
    },
    async compact() { return { kept: writtenFrames.length, dropped: 0, missing: false } },
    async close() {},
  }
  let relay
  const follow = async function* () {
    yield { type: 'event', event: { seq: 1 } }
    relay.stop()
  }
  relay = createRelay({
    sessionId: 'session-ebusy-recover',
    follow,
    file,
    writer: mockWriter,
    wait: async () => {},
    log: () => {},
  })
  const summary = await relay.start()
  assert.equal(summary.gaveUp, false)
  assert.equal(relay.failures, 0)
  assert.equal(writtenFrames.length, 1)
})

test('UT-SEC-13: persistent disk errors respect maxDiskFailures and never trigger premature Host give-up', async () => {
  const dir = tmp()
  const file = cacheFile(dir)
  const logs = []
  let closeCalls = 0
  const mockWriter = {
    async append() {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    },
    async compact() { return { kept: 0, dropped: 0, missing: true } },
    async close() { closeCalls += 1 },
  }
  const follow = async function* () {
    yield { type: 'event', event: { seq: 1 } }
  }
  const relay = createRelay({
    sessionId: 'session-enospc',
    follow,
    file,
    writer: mockWriter,
    maxDiskFailures: 3,
    wait: async () => {},
    log: line => logs.push(line),
  })
  const summary = await relay.start()
  assert.equal(summary.gaveUp, true)
  assert.equal(relay.gaveUp, true)
  assert.equal(relay.failures, 0)
  assert.equal(closeCalls, 1)
  assert.ok(logs.some(line => line.includes('3 disk write failures (ENOSPC)')))
})

test('UT-SEC-13: compact error during snapshot is logged as warning without counting as Host failure', async () => {
  const dir = tmp()
  const file = cacheFile(dir)
  const logs = []
  let relay
  const mockWriter = {
    async append() { return file },
    async compact() { throw Object.assign(new Error('locked'), { code: 'EBUSY' }) },
    async close() {},
  }
  const follow = async function* () {
    yield { type: 'snapshot', cursor: 9, records: [] }
    relay.stop()
  }
  relay = createRelay({
    sessionId: 'session-compact-warn',
    follow,
    file,
    writer: mockWriter,
    wait: async () => {},
    log: line => logs.push(line),
  })
  const summary = await relay.start()
  assert.equal(summary.gaveUp, false)
  assert.equal(summary.written, 1)
  assert.equal(relay.failures, 0)
  assert.ok(logs.some(line => line.includes('cache compact failed')))
})

test('UT-SEC-11: relay resets consecutive refusal counter on stream progress and only gives up after 5 zero-progress refusals', async () => {
  // Phase 1: 6 attempts that each yield a frame before a protocol refusal must NOT trigger gaveUp.
  const dir1 = tmp()
  const file1 = cacheFile(dir1)
  let attempts1 = 0
  let relay1
  const follow1 = async function* () {
    attempts1 += 1
    yield { type: 'event', event: { seq: attempts1 } }
    if (attempts1 >= 6) {
      relay1.stop()
      return
    }
    throw Object.assign(new Error('stream session/follow: SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' })
  }
  relay1 = createRelay({
    sessionId: 'session-progress-reset',
    follow: follow1,
    file: file1,
    wait: async () => {},
    log: () => {},
  })
  const summary1 = await relay1.start()
  assert.equal(summary1.gaveUp, false)
  assert.equal(summary1.written, 6)
  assert.equal(summary1.failures, 5)

  // Phase 2: progress for 3 attempts (3rd closes cleanly), then 5 consecutive zero-progress protocol refusals triggers gaveUp.
  const dir2 = tmp()
  const file2 = cacheFile(dir2)
  let attempts2 = 0
  const follow2 = async function* () {
    attempts2 += 1
    if (attempts2 <= 3) {
      yield { type: 'event', event: { seq: attempts2 } }
      if (attempts2 === 3) return
    }
    throw Object.assign(new Error('stream session/follow: SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' })
  }
  const relay2 = createRelay({
    sessionId: 'session-progress-then-giveup',
    follow: follow2,
    file: file2,
    wait: async () => {},
    log: () => {},
  })
  const summary2 = await relay2.start()
  assert.equal(summary2.gaveUp, true)
  assert.equal(summary2.written, 3)
  assert.equal(summary2.failures, 7)
})

test('P0-5: a refused connection is a broken link, not a dead stream -- it keeps reconnecting', async () => {
  // ECONNREFUSED used to count like any other error, so five of them in ~3.75s left
  // the cache relay dead until someone noticed. A link failure says nothing about
  // whether the Host would answer the request, so the relay must keep dialling.
  const dir = tmp()
  const file = cacheFile(dir)
  const lines = []
  const waits = []
  let relay
  const follow = async function* () {
    throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3080'), { code: 'ECONNREFUSED' })
  }
  relay = createRelay({
    sessionId: 'session-12', follow, file, maxBackoff: 1000,
    log: line => lines.push(line),
    wait: async ms => { waits.push(ms); if (waits.length >= 8) relay.stop() },
  })
  relay.start()
  await until(() => waits.length >= 8, 'eight reconnect waits')
  const summary = await relay.done
  // Eight identical ones is well past the count that used to stop it for good.
  assert.equal(summary.failures, 8)
  assert.equal(summary.gaveUp, false)
  assert.equal(relay.gaveUp, false)
  assert.equal(lines.some(line => line.includes('giving up')), false)
  // The rhythm is unchanged apart from the jitter: never above the cap, still climbing.
  assert.ok(waits.every(ms => ms > 0 && ms <= 1000), 'waits stay inside maxBackoff: ' + waits.join(','))
  assert.ok(Math.max(...waits) >= 500, 'the backoff still climbs to the cap: ' + waits.join(','))
})

test('P0-5: the same protocol refusal five times in a row still stops the relay', async () => {
  // A Host that answers SESSION_NOT_FOUND will answer the same thing next time: that
  // is a verdict about the request, not about the wire, so the old rule still applies.
  const dir = tmp()
  const file = cacheFile(dir)
  const lines = []
  const waits = []
  let relay
  const follow = async function* () {
    throw Object.assign(new Error('stream session/follow: SESSION_NOT_FOUND - unknown session'), { code: 'SESSION_NOT_FOUND' })
  }
  relay = createRelay({
    sessionId: 'session-13', follow, file,
    log: line => lines.push(line),
    wait: async ms => { waits.push(ms) },
  })
  relay.start()
  await until(() => relay.failures >= 5, 'five identical protocol refusals')
  const summary = await relay.done
  assert.equal(summary.gaveUp, true)
  assert.equal(relay.gaveUp, true)
  assert.equal(summary.failures, 5)
  assert.equal(waits.length, 4, 'a fifth wait would mean it is still retrying after saying it stopped')
  assert.ok(lines.some(line => line.includes('giving up: 5 identical failures (SESSION_NOT_FOUND)')))
  assert.deepEqual(waits, [250, 500, 1000, 2000], 'a protocol refusal keeps the exact step')
})
