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
