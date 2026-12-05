// The four frame shapes the Host streams back. Pure functions, so they get
// tested directly instead of through a fake stream.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  frameToSnapshot,
  frameToEvent,
  frameToAssistantStream,
  frameToUnknown,
} from '../src/session/frames.mjs'

test('a snapshot unwraps records that are either {event} or a bare event', () => {
  const { value, seqs } = frameToSnapshot({
    type: 'snapshot',
    cursor: 42,
    hasMore: true,
    header: { id: 's1' },
    records: [
      { event: { seq: 7, type: 'a' } },
      { seq: 8, type: 'b' },
      { notAnObject: true },
      'nope',
    ],
  }, 'session-1')
  assert.equal(value.kind, 'snapshot')
  assert.equal(value.sessionId, 'session-1')
  assert.equal(value.seq, 42)
  assert.equal(value.cursor, 42)
  assert.equal(value.hasMore, true)
  assert.deepEqual(value.header, { id: 's1' })
  // Any plain object record is kept, wrapper or not — that is what the original
  // inline code did, and the Host has always been the one deciding the shape.
  assert.deepEqual(value.events, [{ seq: 7, type: 'a' }, { seq: 8, type: 'b' }, { notAnObject: true }])
  assert.deepEqual(seqs, [7, 8], 'the caller seeds its dedupe set from these')
})

test('a snapshot without a cursor reports -1/null rather than NaN', () => {
  const { value } = frameToSnapshot({ type: 'snapshot', records: [] }, 's')
  assert.equal(value.cursor, -1)
  assert.equal(value.seq, null)
  assert.equal(value.hasMore, false)
  assert.deepEqual(value.events, [])
  assert.deepEqual(value.projections, null)
})

test('projection values win over a bare projections object', () => {
  const wrapped = frameToSnapshot({ type: 'snapshot', projections: { values: { a: 1 } }, records: [] }, 's')
  assert.deepEqual(wrapped.value.projections, { a: 1 })
  const bare = frameToSnapshot({ type: 'snapshot', projections: { b: 2 }, records: [] }, 's')
  assert.deepEqual(bare.value.projections, { b: 2 })
})

test('an event frame falls back to the frame seq when the event has none', () => {
  const fromEvent = frameToEvent({ type: 'event', event: { seq: 11, type: 'x', time: 5, data: { k: 1 } } }, 's')
  assert.equal(fromEvent.seq, 11)
  assert.equal(fromEvent.value.type, 'x')
  assert.equal(fromEvent.value.time, 5)
  assert.deepEqual(fromEvent.value.data, { k: 1 })

  const fromFrame = frameToEvent({ type: 'event', seq: 12, event: { type: 'y' } }, 's')
  assert.equal(fromFrame.seq, 12)
  assert.equal(fromFrame.value.seq, 12)
})

test('an event frame with no event yields null instead of a half-built object', () => {
  assert.deepEqual(frameToEvent({ type: 'event' }, 's'), { value: null, seq: null })
  assert.deepEqual(frameToEvent({ type: 'event', event: 'nope' }, 's'), { value: null, seq: null })
})

test('an event with no usable type or data still gets a stable shape', () => {
  const { value } = frameToEvent({ type: 'event', event: { seq: 1 } }, 's')
  assert.equal(value.type, 'unknown')
  assert.equal(value.time, null)
  assert.deepEqual(value.data, {})
})

test('assistant-stream separates text deltas from reasoning deltas', () => {
  const text = frameToAssistantStream({ type: 'assistant-stream', seq: 3, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'hello' } } }, 's')
  assert.equal(text.kind, 'assistant-stream')
  assert.equal(text.textDelta, 'hello')
  assert.equal(text.reasoningDelta, '')
  assert.equal(text.seq, 3)

  const reasoning = frameToAssistantStream({ type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'reasoning-delta', text: 'hm' } } }, 's')
  assert.equal(reasoning.textDelta, '')
  assert.equal(reasoning.reasoningDelta, 'hm')

  const other = frameToAssistantStream({ type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'tool-delta' } } }, 's')
  assert.equal(other.textDelta, '')
  assert.equal(other.reasoningDelta, '')
})

test('an empty assistant-stream frame does not pretend to have a chunk', () => {
  const value = frameToAssistantStream({ type: 'assistant-stream' }, 's')
  assert.equal(value.chunk, null)
  assert.equal(value.streamType, null)
  assert.equal(value.seq, null)
  assert.equal(value.type, 'assistant-stream')
})

test('an unknown frame keeps its raw payload for the caller to inspect', () => {
  const value = frameToUnknown({ type: 'brand-new-thing', seq: 9 }, 's')
  assert.equal(value.kind, 'unknown')
  assert.equal(value.type, 'brand-new-thing')
  assert.equal(value.seq, 9)
  assert.deepEqual(value.raw, { type: 'brand-new-thing', seq: 9 })
  assert.equal(frameToUnknown({}, 's').type, 'unknown')
})
