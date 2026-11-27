// The cache is the only durable thing between a closed terminal and the next
// attach, so its format has to survive a half-written last line.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cachePath, encodeFrame, decodeLine, appendFrame, readCache, compact } from '../src/daemon/cache.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-cache-'))

test('a session id becomes a safe file name', () => {
  assert.equal(cachePath('/x', 'session-a1'), path.join('/x', 'session-a1.ndjson'))
  assert.equal(cachePath('/x', 'a/b:c'), path.join('/x', 'a_b_c.ndjson'))
})

test('a frame round-trips through its line', () => {
  const line = encodeFrame({ type: 'event', event: { seq: 7, type: 'assistant/message' } }, 1000)
  const decoded = decodeLine(line)
  assert.equal(decoded.type, 'event')
  assert.equal(decoded.at, 1000)
  assert.deepEqual(decoded.frame, { type: 'event', event: { seq: 7, type: 'assistant/message' } })
})

test('a frame without a type is not written', () => {
  assert.equal(encodeFrame({ foo: 1 }), null)
  assert.equal(decodeLine('{"v":1}'), null)
  assert.equal(decodeLine('not json'), null)
})

test('appending then reading gives the frames back in order', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-1')
  appendFrame(file, { type: 'snapshot', cursor: 3 }, 10)
  appendFrame(file, { type: 'event', event: { seq: 4 } }, 20)
  const { frames, bad } = readCache(file)
  assert.equal(bad, 0)
  assert.deepEqual(frames.map(frame => frame.type), ['snapshot', 'event'])
  assert.deepEqual(frames.map(frame => frame.at), [10, 20])
})

test('a half-written last line is reported, not thrown', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-2')
  appendFrame(file, { type: 'event', event: { seq: 1 } }, 5)
  fs.appendFileSync(file, '{"v":1,"at":6,"type":"ev')
  const { frames, bad } = readCache(file)
  assert.equal(frames.length, 1)
  assert.equal(bad, 1)
})

test('a missing cache reads as empty, not as an error', () => {
  const { frames, missing } = readCache(cachePath(tmp(), 'never-written'))
  assert.deepEqual(frames, [])
  assert.equal(missing, true)
})
// A writer that was killed mid-line must not cost the frames written after the
// restart: appending onto a half line would glue them to the fragment, and the
// whole line would fail to parse.
test('a torn last line does not swallow the frame written after the restart', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-3')
  appendFrame(file, { type: 'event', event: { seq: 1 } }, 5)
  fs.appendFileSync(file, '{"v":1,"at":6,"type":"ev')
  appendFrame(file, { type: 'event', event: { seq: 2 } }, 7)
  const { frames, bad } = readCache(file)
  assert.equal(bad, 1)
  assert.deepEqual(frames.map(frame => frame.frame.event.seq), [1, 2])
})

// Compaction keeps the cache from growing without bound: a snapshot is a whole
// state, so everything before the last one is already folded into it.
test('compaction drops everything before the last snapshot', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-4')
  appendFrame(file, { type: 'snapshot', cursor: 1 }, 1)
  appendFrame(file, { type: 'event', event: { seq: 2 } }, 2)
  appendFrame(file, { type: 'snapshot', cursor: 3 }, 3)
  appendFrame(file, { type: 'event', event: { seq: 4 } }, 4)
  const result = compact(file)
  assert.deepEqual(result, { kept: 2, dropped: 2, missing: false })
  const { frames } = readCache(file)
  assert.deepEqual(frames.map(frame => frame.type), ['snapshot', 'event'])
  assert.equal(frames[0].frame.cursor, 3)
})

test('compaction of a single snapshot keeps it and writes nothing', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-5')
  appendFrame(file, { type: 'snapshot', cursor: 9 }, 1)
  appendFrame(file, { type: 'event', event: { seq: 10 } }, 2)
  assert.deepEqual(compact(file), { kept: 2, dropped: 0, missing: false })
  assert.equal(readCache(file).frames.length, 2)
})

test('compaction does not mistake a missing file for an empty one', () => {
  assert.deepEqual(compact(cachePath(tmp(), 'never-written')), { kept: 0, dropped: 0, missing: true })
})

