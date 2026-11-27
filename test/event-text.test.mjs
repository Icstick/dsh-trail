// What a reader means by "copy this message": the prose, not the drawing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { eventText } from '../src/render/text.mjs'

test('an assistant message yields its text blocks and nothing else', () => {
  const event = { type: 'assistant/message', data: { message: { content: [
    { type: 'reasoning', text: '内部推理' },
    { type: 'text', text: '第一段' },
    { type: 'text', text: '第二段' },
  ] } } }
  assert.equal(eventText(event), '第一段\n第二段')
})

test('a user turn yields what the person wrote', () => {
  assert.equal(eventText({ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '看下这个' }] } }), '看下这个')
  assert.equal(eventText({ type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: '插进来的' }] }] } }), '插进来的')
})

test('a tool call yields its name and arguments', () => {
  assert.equal(eventText({ type: 'tool/call', data: { name: 'read', arguments: '{"path":"a"}' } }), 'read {"path":"a"}')
})

test('events with no prose yield an empty string, not a drawn line', () => {
  assert.equal(eventText({ type: 'turn/end', data: {} }), '')
  assert.equal(eventText({ type: 'job/settled', data: { kind: 'pwsh' } }), '')
  assert.equal(eventText(null), '')
})
