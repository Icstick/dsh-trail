// The digest is the only thing standing between "three hours passed" and three
// hours of raw events. It has to count what a reader cares about and stay quiet
// when there is nothing to say.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cacheDigest, digestLine } from '../src/daemon/digest.mjs'
import { cachePath, appendFrame } from '../src/daemon/cache.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-digest-'))
const MINUTE = 60_000

const write = (frames) => {
  const file = cachePath(tmp(), 'session-x')
  for (const [type, at, eventType] of frames) {
    appendFrame(file, type === 'event' ? { type, event: { seq: 1, type: eventType } } : { type }, at)
  }
  return file
}

test('an empty or missing cache has nothing to say', () => {
  assert.equal(cacheDigest(cachePath(tmp(), 'never')), null)
  assert.equal(digestLine(null), null)
})

test('turns, tool calls and failures are counted', () => {
  const now = 100 * MINUTE
  const file = write([
    ['snapshot', now - 50 * MINUTE],
    ['event', now - 40 * MINUTE, 'turn/start'],
    ['event', now - 39 * MINUTE, 'tool/call'],
    ['event', now - 38 * MINUTE, 'tool/call'],
    ['event', now - 37 * MINUTE, 'turn/error'],
    ['event', now - 36 * MINUTE, 'agent/error'],
    ['event', now - 10 * MINUTE, 'turn/start'],
  ])
  const digest = cacheDigest(file, now)
  assert.equal(digest.turns, 2)
  assert.equal(digest.tools, 2)
  assert.equal(digest.failures, 2)
  assert.equal(digest.age, 10 * MINUTE)
})

test('the line names the span, the counts and how long ago it ended', () => {
  const now = 100 * MINUTE
  const file = write([
    ['snapshot', now - 120 * MINUTE],
    ['event', now - 60 * MINUTE, 'turn/start'],
    ['event', now - 30 * MINUTE, 'tool/call'],
  ])
  const line = digestLine(cacheDigest(file, now), now)
  assert.match(line, /离开 1 小时/)
  assert.match(line, /1 个回合/)
  assert.match(line, /1 次工具调用/)
  assert.match(line, /1 个回合/)
})

test('a quiet leave says nothing at all, so it cannot crowd the status bar', () => {
  const now = 100 * MINUTE
  const file = write([['snapshot', now - 5 * MINUTE]])
  assert.equal(digestLine(cacheDigest(file, now), now), null)
})
