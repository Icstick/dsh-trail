// Replay is what makes a closed terminal feel like it never left: it turns the
// on-disk cache back into frames a store can fold. Three decisions carry that
// promise -- where the window starts, whether the disk is touched at all, and
// that replaying never breaks the store's seq dedupe -- so each is pinned here.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MAX_LINE_BYTES, appendFrame, cachePath } from '../src/daemon/cache.mjs'
import { readReplayFrames, withReplay } from '../src/daemon/replay.mjs'
import { createSessionState } from '../src/session/store.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-replay-'))

const collect = async iterable => {
  const out = []
  for await (const frame of iterable) out.push(frame)
  return out
}

test('replay yields the snapshot and the events after it, oldest first', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-1')
  appendFrame(file, { type: 'snapshot', cursor: 3, records: [] })
  appendFrame(file, { type: 'event', event: { seq: 4 } })
  appendFrame(file, { type: 'event', event: { seq: 5 } })
  const { frames, bad, missing, cursor } = readReplayFrames(file)
  assert.equal(missing, false)
  assert.equal(bad, 0)
  assert.deepEqual(frames.map(entry => entry.frame), [
    { type: 'snapshot', cursor: 3, records: [] },
    { type: 'event', event: { seq: 4 } },
    { type: 'event', event: { seq: 5 } },
  ])
  // The resume point is the cursor the Host itself wrote, not the last seq.
  assert.equal(cursor, 3)
})

test('the replay window starts at the last snapshot, never at an earlier one', () => {
  // Replaying the older snapshot would refold the same events and fire the same
  // side effects (a queue refresh per snapshot) for nothing.
  const dir = tmp()
  const file = cachePath(dir, 'session-2')
  appendFrame(file, { type: 'snapshot', cursor: 3, records: [] })
  appendFrame(file, { type: 'event', event: { seq: 4 } })
  appendFrame(file, { type: 'event', event: { seq: 5 } })
  appendFrame(file, { type: 'snapshot', cursor: 10, records: [] })
  appendFrame(file, { type: 'event', event: { seq: 11 } })
  const { frames, cursor } = readReplayFrames(file)
  assert.deepEqual(frames.map(entry => entry.frame), [
    { type: 'snapshot', cursor: 10, records: [] },
    { type: 'event', event: { seq: 11 } },
  ])
  assert.equal(cursor, 10)
})

test('the first attach replays the cache and hands its cursor to follow', async () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-3')
  appendFrame(file, { type: 'snapshot', cursor: 7, records: [] })
  appendFrame(file, { type: 'event', event: { seq: 8 } })
  const seen = []
  const follow = async function* (options) {
    seen.push(options)
    yield { type: 'event', event: { seq: 9 } }
  }
  const stream = withReplay({ follow, cacheRoot: dir })
  const first = await collect(stream({ sessionId: 'session-3', maxMessages: 200, throughSeq: null }))
  assert.equal(seen.length, 1)
  // The resume point is the snapshot cursor, not the last event's seq (8).
  assert.equal(seen[0].throughSeq, 7)
  assert.deepEqual(first.map(frame => frame.type), ['snapshot', 'event', 'event'])

  // A reconnect already has a cursor: replaying the file again would rewind the
  // reader to what it has just been given. The cache is deliberately left in
  // place -- deleting it would also "pass" a version that still reads the disk.
  assert.equal(fs.existsSync(file), true)
  const second = await collect(stream({ sessionId: 'session-3', maxMessages: 200, throughSeq: 8 }))
  assert.equal(seen.length, 2)
  assert.equal(seen[1].throughSeq, 8)
  assert.deepEqual(second, [{ type: 'event', event: { seq: 9 } }])
})

test('a missing cache leaves the follow call exactly as it was made', async () => {
  // A reader with nothing to catch up on must not rewrite the request: the
  // stream it opens has to be the same one a plain follow would open.
  const dir = tmp()
  const seen = []
  const follow = async function* (options) {
    seen.push(options)
    yield { type: 'event', event: { seq: 1 } }
  }
  const options = { sessionId: 'never-written', maxMessages: 50, throughSeq: null, signal: undefined }
  const frames = await collect(withReplay({ follow, cacheRoot: dir })(options))
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0], options)
  assert.deepEqual(frames, [{ type: 'event', event: { seq: 1 } }])
})

test('a cache without a snapshot replays its events and keeps the cursor null', async () => {
  // Nothing in the file says where the reader was, so the follow call must stay
  // untouched and the store's own dedupe does the overlapping.
  const dir = tmp()
  const file = cachePath(dir, 'session-4')
  appendFrame(file, { type: 'event', event: { seq: 1 } })
  appendFrame(file, { type: 'event', event: { seq: 2 } })
  assert.equal(readReplayFrames(file).cursor, null)
  const seen = []
  const follow = async function* (options) {
    seen.push(options)
    yield { type: 'event', event: { seq: 2 } }
  }
  const frames = await collect(withReplay({ follow, cacheRoot: dir })({ sessionId: 'session-4', maxMessages: 10, throughSeq: null }))
  assert.equal(seen.length, 1)
  assert.equal(seen[0].throughSeq, null)
  assert.deepEqual(frames.map(frame => frame.event.seq), [1, 2, 2])
})

test('replayed frames fold into a store without duplicating a seq', async () => {
  // The overlap between the cache and the live stream is exactly a reconnect.
  // If replay bypassed the store's seq check every reattach would double count.
  const dir = tmp()
  const file = cachePath(dir, 'session-5')
  appendFrame(file, {
    type: 'snapshot', cursor: 2, header: { id: 'session-5' },
    records: [{ event: { seq: 1 } }, { event: { seq: 2 } }],
  })
  for (const seq of [3, 4, 5]) appendFrame(file, { type: 'event', event: { seq } })
  const seen = []
  const follow = async function* (options) {
    seen.push(options)
    for (const seq of [3, 4, 5]) yield { type: 'event', event: { seq } }
  }
  const state = createSessionState()
  for await (const frame of withReplay({ follow, cacheRoot: dir })({ sessionId: 'session-5', maxMessages: 10, throughSeq: null })) {
    state.ingest(frame)
  }
  const seqs = state.events.map(event => event.seq)
  assert.deepEqual(seqs, [1, 2, 3, 4, 5])
  assert.equal(new Set(seqs).size, seqs.length)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].throughSeq, 2)
  assert.equal(state.openCursor, 2)
  assert.equal(state.cursor, 5)
})

test('UT-SEC-13: replay skips oversized lines and handles non-numeric snapshot cursor safely', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-oversized-replay')
  appendFrame(file, { type: 'snapshot', cursor: 'bad-cursor', records: [] })
  const fd = fs.openSync(file, 'a')
  try {
    fs.writeSync(fd, Buffer.alloc(MAX_LINE_BYTES + 16, 0x7a))
    fs.writeSync(fd, Buffer.from('\n', 'utf8'))
  } finally {
    fs.closeSync(fd)
  }
  appendFrame(file, { type: 'event', event: { seq: 8 } })
  const { frames, bad, missing, cursor } = readReplayFrames(file)
  assert.equal(missing, false)
  assert.equal(bad, 1)
  assert.equal(cursor, null)
  assert.deepEqual(frames.map(entry => entry.type), ['snapshot', 'event'])
})

test('withReplay overlap after canTrim eviction does not re-append older seqs at tail and preserves loadOlder prepend', async () => {
  const dir = tmp()
  try {
    const file = cachePath(dir, 'session-trim-replay')
    const snapshotRecords = []
    for (let seq = 1; seq <= 50; seq += 1) {
      snapshotRecords.push({ event: { seq, type: 'user/message', data: {} } })
    }
    appendFrame(file, {
      type: 'snapshot',
      cursor: 50,
      hasMore: false,
      header: { id: 'session-trim-replay' },
      records: snapshotRecords,
    })
    for (let seq = 51; seq <= 110; seq += 1) {
      appendFrame(file, { type: 'event', event: { seq, type: 'user/message', data: {} } })
    }

    const followCalls = []
    const follow = async function* (options) {
      followCalls.push(options)
      const start = (options.throughSeq ?? 0) + 1
      for (let seq = start; seq <= 65; seq += 1) {
        yield { type: 'event', event: { seq, type: 'user/message', data: {} } }
      }
    }

    const state = createSessionState({ maxEvents: 40 })
    const stream = withReplay({ follow, cacheRoot: dir })
    for await (const frame of stream({ sessionId: 'session-trim-replay', maxMessages: 200, throughSeq: null })) {
      state.ingest(frame, { canTrim: true, maxEvents: 40 })
    }

    assert.equal(followCalls.length, 1)
    assert.equal(followCalls[0].throughSeq, 50)
    assert.equal(state.hasMore, true)
    assert.equal(state.cursor, 110)

    const seqs = state.events.map(event => event.seq)
    const expected = Array.from({ length: 40 }, (_, index) => index + 71)
    assert.deepEqual(seqs, expected)

    // loadOlder() / prepend(1..70) must still re-insert the evicted records cleanly.
    const olderRecords = Array.from({ length: 70 }, (_, index) => ({
      seq: index + 1,
      type: 'user/message',
      data: {},
    }))
    const prepended = state.prepend(olderRecords)
    assert.equal(prepended, 70)
    const allSeqs = state.events.map(event => event.seq)
    assert.deepEqual(allSeqs, Array.from({ length: 110 }, (_, index) => index + 1))
    assert.equal(new Set(allSeqs).size, 110)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
