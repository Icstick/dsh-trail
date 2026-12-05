// Reading a turn out of the event stream, without driving one.
import test from 'node:test'
import assert from 'node:assert/strict'
import { appendParagraph, assistantFragmentsOf, turnVerdictOf } from '../src/session/turn-events.mjs'

test('paragraphs are joined with a blank line, the first one is not', () => {
  assert.equal(appendParagraph('', 'a'), 'a')
  assert.equal(appendParagraph('a', 'b'), 'a\n\nb')
  assert.equal(appendParagraph('a\n\nb', 'c'), 'a\n\nb\n\nc')
})

test('an assistant message yields its text and its reasoning separately', () => {
  const event = {
    type: 'assistant/message',
    data: {
      message: {
        content: [
          { type: 'reasoning', text: '先想' },
          { type: 'text', text: '第一段' },
          { type: 'tool-call', id: 'x' },
          { type: 'text', text: '' },
          { type: 'text', text: '第二段' },
          { type: 'reasoning', text: '再想' },
        ],
      },
    },
  }
  assert.deepEqual(assistantFragmentsOf(event), {
    text: '第一段\n第二段',
    reasoning: '先想\n再想',
  })
})

test('an assistant message with no prose yields empty strings, not undefined', () => {
  const event = { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call' }] } } }
  assert.deepEqual(assistantFragmentsOf(event), { text: '', reasoning: '' })
  assert.deepEqual(assistantFragmentsOf({}), { text: '', reasoning: '' })
})

test('a bare data.content is read the same way as data.message.content', () => {
  const event = { type: 'assistant/message', data: { content: [{ type: 'text', text: 'hi' }] } }
  assert.equal(assistantFragmentsOf(event).text, 'hi')
})

test('a finished turn is completed unless the reason says otherwise', () => {
  assert.deepEqual(turnVerdictOf({ type: 'turn/end' }), { status: 'completed' })
  assert.deepEqual(turnVerdictOf({ type: 'turn/completed', data: { reason: 'done' } }), { status: 'completed' })
  assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: { kind: 'ok' } } }), { status: 'completed' })
})

test('every spelling of a cancelled reason settles as cancelled', () => {
  for (const kind of ['cancelled', 'canceled', 'aborted', 'interrupted']) {
    assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: { kind } } }), { status: 'cancelled' })
    assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: kind } }), { status: 'cancelled' })
  }
  assert.deepEqual(turnVerdictOf({ type: 'turn/cancelled' }), { status: 'cancelled' })
  assert.deepEqual(turnVerdictOf({ type: 'turn/canceled' }), { status: 'cancelled' })
})

test('an errored turn keeps the message it was given, or a readable fallback', () => {
  assert.deepEqual(
    turnVerdictOf({ type: 'turn/end', data: { reason: { kind: 'error', error: 'boom' } } }),
    { status: 'error', error: 'boom' },
  )
  assert.deepEqual(
    turnVerdictOf({ type: 'turn/end', data: { reason: { kind: 'error' }, error: { message: 'nested' } } }),
    { status: 'error', error: 'nested' },
  )
  assert.deepEqual(
    turnVerdictOf({ type: 'turn/end', data: { reason: { kind: 'error' } } }),
    { status: 'error', error: 'turn failed' },
  )
  assert.deepEqual(
    turnVerdictOf({ type: 'agent/error', data: { message: 'agent said no' } }),
    { status: 'error', error: 'agent said no' },
  )
  assert.deepEqual(
    turnVerdictOf({ type: 'assistant/error' }),
    { status: 'error', error: 'turn error' },
  )
})

test('anything that is not a terminal turn event has no verdict', () => {
  assert.equal(turnVerdictOf({ type: 'assistant/message' }), null)
  assert.equal(turnVerdictOf({ type: 'turn/start' }), null)
  assert.equal(turnVerdictOf({}), null)
  assert.equal(turnVerdictOf(null), null)
})
