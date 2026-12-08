// What a reader means by "copy this message": the prose, not the drawing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { eventText, renderEvent, renderUserText, rawTextOf, titleOf, shortCwd, shortAge } from '../src/render/text.mjs'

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

test('eventText and renderUserText strip terminal controls while keeping newlines and CJK/Emoji', () => {
  const assistant = { type: 'assistant/message', data: { message: { content: [
    { type: 'text', text: '\x1b[31m你好\x1b[0m\r\n\x1b]0;title\x07第二行 😀' },
  ] } } }
  assert.equal(eventText(assistant), '你好\n第二行 😀')

  const user = { type: 'user/message', data: { role: 'user', content: [
    { type: 'text', text: '\x9b32m第一段\x07' },
    { type: 'text', text: '第二段\x1bPq\x1b\\' },
  ] } }
  assert.equal(renderUserText(user), '第一段\n第二段')

  const spliced = { type: 'agent/inbox/spliced', data: { inserted: [
    { content: [{ type: 'text', text: '\x1b[1m[work-state]\x1b[0m ok\r' }] },
  ] } }
  assert.equal(renderUserText(spliced), '[work-state] ok')

  const call = { type: 'tool/call', data: { name: '\x1b[33mread\x1b[0m', arguments: '{"path":"\x1b[31ma\x1b[0m"}' } }
  assert.equal(eventText(call), 'read {"path":"a"}')
})

test('renderEvent sanitizes assistant, tool, job, and user events', () => {
  const lines = renderEvent({
    type: 'assistant/message',
    data: { message: { content: [
      { type: 'text', text: '\x1b[31mline1\x1b[0m\r\nline2' },
      { type: 'reasoning', text: '\x1b]0;t\x07think\nhard' },
    ] } },
  }, 'full')
  assert.deepEqual(lines, ['  line1', '  line2', '  \u2726\uFE0E think hard'])

  const jobLines = renderEvent({ type: 'job/registered', data: { kind: '\x1b[35mpwsh\x1b[0m', label: '\x1b]0;x\x07npm test\r\n' } })
  assert.deepEqual(jobLines, ['  \u29D7 pwsh · npm test'])

  const userLines = renderEvent({ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '\x1b[31m' }] } })
  assert.deepEqual(userLines, [])
})

test('titleOf, shortCwd, and shortAge sanitize controls and handle edge inputs', () => {
  assert.equal(titleOf(null), '(untitled)')
  assert.equal(titleOf({ projections: { values: { title: '\x1b[31m标题\x1b[0m\n副标题' } } }), '标题 副标题')
  assert.equal(titleOf({ projections: { values: { title: '\x1b]0;x\x07' } } }), '(untitled)')
  assert.equal(titleOf({ projections: { title: 'Unwrapped Title' }, header: { title: 'Header Fallback' } }), 'Unwrapped Title')
  assert.equal(titleOf({ projections: {}, header: { title: 'Header Fallback' } }), 'Header Fallback')
  assert.equal(titleOf({ projections: { values: { title: 'Nested' }, title: 'Unwrapped' } }), 'Nested')
  assert.equal(titleOf({ projections: { title: { text: 'Obj Text' } } }), 'Obj Text')

  assert.equal(shortCwd('C:\\Users\\\x1b[31mAlice\x1b[0m\\repo\r\n'), 'Alice/repo')
  assert.equal(shortCwd('\x1b[31m'), '?')

  assert.equal(shortAge(null), '')
  assert.equal(shortAge(NaN), '')
  assert.equal(shortAge(Infinity), '')
  assert.equal(shortAge('not-a-timestamp'), '')
  assert.equal(shortAge(Date.now()), '刚刚')
})

test('rawTextOf reads every shape a spliced entry arrives in', () => {
  // Two spellings of the same splice: `entry.text` and a content block. The
  // hand-rolled readers in the side panel and the background classifier each
  // knew one of them, so the same event could read differently in two panels.
  assert.equal(rawTextOf({ type: 'agent/inbox/spliced', data: { inserted: [{ text: '同一段话' }] } }), '同一段话')
  assert.equal(rawTextOf({ type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: '同一段话' }] }] } }), '同一段话')
  assert.equal(rawTextOf({ type: 'agent/inbox/spliced', data: { inserted: [
    { text: '第一段' },
    { content: [{ type: 'text', text: '第二段' }] },
  ] } }), '第一段\n第二段')
})

test('rawTextOf falls back to data.text for a bare injected message', () => {
  assert.equal(rawTextOf({ type: 'system/notice', data: { text: '系统一句话' } }), '系统一句话')
  assert.equal(rawTextOf({ type: 'turn/end', data: {} }), '')
})

test('renderUserText stays strict where rawTextOf is deliberately wide', () => {
  // The strict reader answers «is a person speaking?»; the wide one answers
  // «what does this event say?». Collapsing them would let a system injection
  // with a text field render as a user bubble.
  const onlyText = { type: 'agent/inbox/spliced', data: { inserted: [{ text: '只有 text 字段' }] } }
  assert.equal(renderUserText(onlyText), null)
  assert.equal(rawTextOf(onlyText), '只有 text 字段')
})
