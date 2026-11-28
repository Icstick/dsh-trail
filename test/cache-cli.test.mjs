// The cache listing is the only window into a background process. These tests pin
// what it says about a directory that does not exist, one that is empty, and one
// that has a half-written line in it.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cacheLines, cacheEntries } from '../src/cli/cache.mjs'
import { cachePath, appendFrame } from '../src/daemon/cache.mjs'
import { visibleWidth } from '../src/ui/width.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-cache-cli-'))

test('a directory that was never written to says so instead of throwing', () => {
  const root = path.join(tmp(), 'nope')
  const lines = cacheLines({ root })
  assert.match(lines[0], /还没有缓存目录/)
  assert.equal(cacheEntries({ root }), null)
})

test('an empty directory says it is empty, not that it is missing', () => {
  const lines = cacheLines({ root: tmp() })
  assert.match(lines[0], /缓存目录是空的/)
})

test('each cached Session gets a row with size, frames and the last frame kind', () => {
  const root = tmp()
  const file = cachePath(root, 'session-a')
  appendFrame(file, { type: 'snapshot', cursor: 3 }, 1)
  appendFrame(file, { type: 'event', event: { seq: 4 } }, 2)
  const lines = cacheLines({ root, now: Date.now() })
  assert.match(lines[0], /1 份缓存/)
  assert.match(lines[1], /session-a/)
  assert.match(lines[1], /2 帧/)
  assert.match(lines[1], /末帧 event/)
})

test('a torn line is counted and reported, not hidden', () => {
  const root = tmp()
  const file = cachePath(root, 'session-b')
  appendFrame(file, { type: 'snapshot', cursor: 1 }, 1)
  fs.appendFileSync(file, '{"v":1,"at":2,"type":"ev')
  const lines = cacheLines({ root })
  assert.match(lines[1], /1 帧/)
  assert.match(lines[1], /1 行读不出来/)
})

test('a filter narrows the list and says when nothing matches', () => {
  const root = tmp()
  appendFrame(cachePath(root, 'session-aaa'), { type: 'snapshot', cursor: 1 }, 1)
  appendFrame(cachePath(root, 'session-bbb'), { type: 'snapshot', cursor: 1 }, 1)
  assert.equal(cacheEntries({ root }).length, 2)
  assert.equal(cacheEntries({ root, only: 'bbb' }).length, 1)
  assert.match(cacheLines({ root, only: 'zzz' })[0], /没有匹配 zzz 的缓存/)
})

test('per-file isolation skips non-file .ndjson directories without hiding healthy sessions', () => {
  const root = tmp()
  fs.mkdirSync(path.join(root, 'fake-dir.ndjson'))
  appendFrame(cachePath(root, 'session-ok'), { type: 'snapshot', cursor: 1 }, 1)
  const entries = cacheEntries({ root })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].sessionId, 'session-ok')
  const lines = cacheLines({ root })
  assert.match(lines[0], /1 份缓存/)
})

test('cacheLines sanitizes terminal control sequences and aligns CJK sessionIds', () => {
  const root = tmp()
  const dirtyId = '中文会话\u001b[31m-1'
  const file = path.join(root, 's-dirty.ndjson')
  const dirtyFrame = { type: 'event\u001b]0;evil\u0007', event: { seq: 1 } }
  appendFrame(file, dirtyFrame, 1)
  // Also create a CJK-named cache file
  const cjkFile = path.join(root, '测试会话.ndjson')
  appendFrame(cjkFile, { type: 'snapshot', cursor: 2 }, 2)

  // Missing directory path itself is sanitized
  const missingLines = cacheLines({ root: root + '-missing\u001b[2J', only: null })
  assert.equal(missingLines[0].includes('\u001b'), false)

  const lines = cacheLines({ root, only: null, now: Date.now() })
  for (const line of lines) {
    assert.equal(line.includes('\u001b'), false, line)
    assert.equal(line.includes('\u0007'), false, line)
  }
  const cjkRow = lines.find(l => l.includes('测试会话'))
  const sRow = lines.find(l => l.includes('s-dirty'))
  assert.ok(cjkRow && sRow)
  // Both sessionId columns occupy exact 46 display columns before size field
  assert.equal(visibleWidth(cjkRow.split(/\d+\.\d+ MB/)[0]), visibleWidth(sRow.split(/\d+\.\d+ MB/)[0]))
  void dirtyId
})

test('cacheLines sanitizes filter string when nothing matches', () => {
  const root = tmp()
  appendFrame(cachePath(root, 'session-1'), { type: 'snapshot', cursor: 1 }, 1)
  const lines = cacheLines({ root, only: 'bad\u001b[31m' })
  assert.equal(lines[0].includes('\u001b'), false)
  assert.match(lines[0], /没有匹配 bad/)
})

test('cacheEntries sanitizes sessionId and lastType directly', () => {
  const root = tmp()
  const file = path.join(root, 'sess-\u009b31mclean.ndjson')
  appendFrame(file, { type: 'event\u001b]2;evil\u0007', event: { seq: 2 } }, 1)
  const entries = cacheEntries({ root })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].sessionId, 'sess-clean')
  assert.equal(entries[0].lastType, 'event')
})
