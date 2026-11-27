import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionState } from '../src/session/store.mjs'

const snapshot = (seqs, extra = {}) => ({
  type: 'snapshot',
  header: { id: 'session-1' },
  projections: { values: { title: 'T' } },
  cursor: 100,
  hasMore: false,
  records: seqs.map(seq => ({ event: { seq, type: 'user/message', data: {} } })),
  ...extra,
})

test('a snapshot fills header, projections and events', () => {
  const state = createSessionState()
  const out = state.ingest(snapshot([1, 2, 3]))
  assert.equal(out.kind, 'snapshot')
  assert.equal(out.added, 3)
  assert.equal(state.events.length, 3)
  assert.equal(state.header.id, 'session-1')
  assert.equal(state.projections.title, 'T')
  assert.equal(state.cursor, 100)
  assert.equal(state.openCursor, 100)
})

test('events with a duplicate seq are dropped', () => {
  const state = createSessionState()
  state.ingest(snapshot([1, 2]))
  const out = state.ingest({ type: 'event', event: { seq: 2, type: 'x' } })
  assert.equal(out.kind, 'duplicate')
  assert.equal(state.events.length, 2)
})

test('a new event is appended', () => {
  const state = createSessionState()
  state.ingest(snapshot([1]))
  const out = state.ingest({ type: 'event', event: { seq: 2, type: 'x' } })
  assert.equal(out.kind, 'event')
  assert.equal(state.events.length, 2)
  assert.equal(state.events[1].seq, 2)
})

test('prepend puts older pages in front and dedupes', () => {
  const state = createSessionState()
  state.ingest(snapshot([5, 6]))
  const added = state.prepend([{ seq: 3 }, { seq: 4 }, { seq: 5 }])
  assert.equal(added, 2)
  assert.deepEqual(state.events.map(e => e.seq), [3, 4, 5, 6])
})

test('setHasMore is reflected by the getter', () => {
  const state = createSessionState()
  assert.equal(state.hasMore, false)
  state.setHasMore(true)
  assert.equal(state.hasMore, true)
  state.setHasMore(1)
  assert.equal(state.hasMore, true)
  state.setHasMore(0)
  assert.equal(state.hasMore, false)
})

test('assistant text deltas accumulate per attempt', () => {
  const state = createSessionState()
  const frame = (inner) => ({ type: 'assistant-stream', frame: inner })
  state.ingest(frame({ type: 'start', attemptId: 'a1', turn: 1, step: 1 }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'he' } }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'llo' } }))
  const entry = state.streaming.get('a1')
  assert.equal(entry.text, 'hello')
})

test('reasoning deltas accumulate separately from text', () => {
  const state = createSessionState()
  const frame = (inner) => ({ type: 'assistant-stream', frame: inner })
  state.ingest(frame({ type: 'start', attemptId: 'a1' }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'T' } }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: 'R' } }))
  const entry = state.streaming.get('a1')
  assert.equal(entry.text, 'T')
  assert.equal(entry.reasoning, 'R')
})

test('a new start resets the accumulated text', () => {
  const state = createSessionState()
  const frame = (inner) => ({ type: 'assistant-stream', frame: inner })
  state.ingest(frame({ type: 'start', attemptId: 'a1' }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'old' } }))
  state.ingest(frame({ type: 'start', attemptId: 'a1' }))
  assert.equal(state.streaming.get('a1').text, '')
})
test('finished attempts are dropped instead of accumulating', () => {
  const state = createSessionState()
  for (let index = 0; index < 40; index += 1) {
    state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a' + index } })
    state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a' + index, chunk: { type: 'text-delta', text: 'x' } } })
    state.ingest({ type: 'assistant-stream', frame: { type: 'end', attemptId: 'a' + index } })
  }
  assert.ok(state.streaming.size <= 21, 'kept ' + state.streaming.size)
})
