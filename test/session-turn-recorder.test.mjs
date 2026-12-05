// The accumulator behind promptAndWait's result.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createTurnRecorder } from '../src/session/turn-recorder.mjs'

const message = (...blocks) => ({ type: 'assistant/message', data: { message: { content: blocks } } })

test('a fresh recorder reports nothing', () => {
  const recorder = createTurnRecorder()
  assert.deepEqual(recorder.snapshot(), {
    text: '',
    reasoning: '',
    stats: { events: 0, toolCalls: 0, steps: 0, deltas: 0 },
  })
})

test('counter methods keep their own tally', () => {
  const recorder = createTurnRecorder()
  recorder.noteEvent()
  recorder.noteEvent()
  recorder.noteStep()
  recorder.noteToolCall()
  recorder.noteToolCall()
  recorder.noteDelta()
  assert.deepEqual(recorder.snapshot().stats, { events: 2, toolCalls: 2, steps: 1, deltas: 1 })
})

test('assistant messages accumulate as paragraphs, prose only', () => {
  const recorder = createTurnRecorder()
  recorder.noteAssistant(message({ type: 'text', text: 'first' }))
  recorder.noteAssistant(message({ type: 'reasoning', text: 'thinking' }))
  recorder.noteAssistant(message({ type: 'tool-call', id: 'x' }, { type: 'text', text: 'second' }))
  assert.deepEqual(recorder.snapshot(), {
    text: 'first\n\nsecond',
    reasoning: 'thinking',
    stats: { events: 0, toolCalls: 0, steps: 0, deltas: 0 },
  })
})

test('reset drops the text and the counters together', () => {
  const recorder = createTurnRecorder()
  recorder.noteAssistant(message({ type: 'text', text: 'gone' }, { type: 'reasoning', text: 'also gone' }))
  recorder.noteEvent()
  recorder.noteToolCall()
  recorder.reset()
  assert.deepEqual(recorder.snapshot(), {
    text: '',
    reasoning: '',
    stats: { events: 0, toolCalls: 0, steps: 0, deltas: 0 },
  })
})

test('a snapshot is a copy: mutating the counters does not reach back in', () => {
  const recorder = createTurnRecorder()
  recorder.noteEvent()
  const snap = recorder.snapshot()
  snap.stats.events = 99
  assert.equal(recorder.snapshot().stats.events, 1)
})
