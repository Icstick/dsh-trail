import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appendFrame, cachePath } from '../src/cache.mjs'
import { searchHistory } from '../src/ui/history-search.mjs'

function cache(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trail-history-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

const message = (seq, text = 'Pine') => ({
  seq, type: 'assistant/message', data: { content: [{ type: 'text', text }] },
})

test('history uses the latest snapshot, incremental frames and loaded overrides', async t => {
  const cacheRoot = cache(t)
  const file = cachePath(cacheRoot, 'a')
  appendFrame(file, { type: 'snapshot', records: [message(1)] })
  appendFrame(file, { type: 'snapshot', records: [message(2), { event: message(3) }] })
  appendFrame(file, { type: 'event', event: message(4) })
  const result = await searchHistory({
    cacheRoot, entries: [{ id: 'a' }, { id: 'missing' }], query: 'PiNe',
    panes: [{ sessionId: 'a', state: { events: [message(3, 'edited'), message(4), message(5)] } }],
  })
  assert.deepEqual(result.hits.map(hit => hit.seq), [5, 4, 2])
  assert.equal(result.scanned, 1)
  assert.equal(result.total, 2)
  assert.equal(result.partial, false)
})

test('history flags broken or mismatched caches and excludes tools and unlisted sessions', async t => {
  const cacheRoot = cache(t)
  appendFrame(cachePath(cacheRoot, 'a'), { type: 'snapshot', header: { id: 'other' }, records: [message(1)] })
  appendFrame(cachePath(cacheRoot, 'hidden'), { type: 'event', event: message(2) })
  const file = cachePath(cacheRoot, 'b')
  fs.writeFileSync(file, 'broken\n')
  appendFrame(file, { type: 'event', event: { ...message(3), type: 'tool/call' } })
  const result = await searchHistory({ cacheRoot, entries: [{ id: 'a' }, { id: 'b' }], panes: [], query: 'pine' })
  assert.equal(result.partial, true)
  assert.equal(result.scanned, 0)
  assert.deepEqual(result.hits, [])
})

test('history limits results and respects cancellation', async () => {
  const events = Array.from({ length: 110 }, (_, i) => message(i + 1))
  const options = { entries: [], panes: [{ sessionId: 'a', state: { events } }], query: 'pine' }
  const result = await searchHistory(options)
  assert.equal(result.hits.length, 100)
  assert.equal(result.hits[0].seq, 110)
  assert.equal(result.limited, true)
  await assert.rejects(searchHistory({ ...options, signal: AbortSignal.abort() }), { name: 'AbortError' })
})
