import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLines, statusBar } from '../src/ui/view.mjs'
import { stripAnsi } from '../src/ui/width.mjs'
import { createDetails } from '../src/ui/detail.mjs'

const state = (events, extra = {}) => ({
  events,
  header: extra.header ?? { id: 'session-abcdef12' },
  projections: extra.projections ?? {},
  hasMore: extra.hasMore ?? false,
})

const render = (events, extra = {}, details = {}) =>
  buildLines(state(events, extra), { width: 80, details: createDetails(details).values, theme: null })
    .map(line => stripAnsi(line))

const userEvent = text => ({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text }], role: 'user' } })

test('a user message is drawn with a rule and an arrow', () => {
  const lines = render([userEvent('hello')])
  assert.ok(lines.includes('\u258e \u276f hello'), JSON.stringify(lines))
})

test('a multi-line user message keeps the rule on every line', () => {
  const lines = render([userEvent('one\ntwo')])
  assert.ok(lines.includes('\u258e \u276f one'))
  assert.ok(lines.includes('\u258e   two'))
})

test('a user message is surrounded by blank lines', () => {
  const lines = render([userEvent('hi')])
  const index = lines.indexOf('\u258e \u276f hi')
  assert.equal(lines[index - 1], '')
  assert.equal(lines[index + 1], '')
})

test('an assistant message renders its text', () => {
  const lines = render([{ type: 'assistant/message', seq: 2, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } } }])
  assert.ok(lines.some(l => l.includes('answer')), JSON.stringify(lines))
})

test('a tool call renders as one line with its description', () => {
  const lines = render([{ type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'run_code', arguments: JSON.stringify({ description: 'do a thing' }) } }])
  assert.ok(lines.some(l => l.includes('run_code') && l.includes('do a thing')), JSON.stringify(lines))
})

test('toolCall=hidden drops the call line entirely', () => {
  const event = { type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'run_code', arguments: JSON.stringify({ description: 'do a thing' }) } }
  const lines = render([event], {}, { toolCall: 'hidden' })
  assert.equal(lines.some(l => l.includes('run_code')), false)
})

test('a collapsed tool result is a single hint line', () => {
  const result = {
    type: 'tool/result', seq: 4,
    data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'line one\nline two\nline three' }] } },
  }
  const lines = render([result], {}, { toolResult: 'collapsed' })
  const hints = lines.filter(l => l.includes('折叠'))
  assert.equal(hints.length, 1)
  assert.ok(hints[0].includes('3'), hints[0])
})

test('two adjacent collapsed results still show only one hint', () => {
  const make = seq => ({
    type: 'tool/result', seq,
    data: { message: { role: 'tool', toolCallId: 'c' + seq, content: [{ type: 'text', text: 'a\nb' }] } },
  })
  const lines = render([make(4), make(5)], {}, { toolResult: 'collapsed' })
  assert.equal(lines.filter(l => l.includes('折叠')).length, 1)
})

test('an approval decision names the tool it decided on', () => {
  const events = [
    { type: 'approval/asked', seq: 5, data: { id: 'a1', toolName: 'acp.promotion', reason: 'because' } },
    { type: 'approval/decided', seq: 6, data: { id: 'a1', outcome: 'rejected' } },
  ]
  const lines = render(events)
  assert.ok(lines.some(l => l.includes('请求授权') && l.includes('acp.promotion')), JSON.stringify(lines))
  assert.ok(lines.some(l => l.includes('已拒绝') && l.includes('acp.promotion')), JSON.stringify(lines))
})

test('statusBar puts identity left and running state right', () => {
  const text = statusBar(
    state([{ type: 'x', seq: 1 }], { projections: { modelSelection: { lastUsed: { model: 'm1' } }, contextPressure: { projectedTokens: 25, contextWindow: 100 } } }),
    { connected: true, running: true },
    60,
  )
  assert.ok(text.startsWith('\u25cf'), 'identity starts with the connection dot: ' + text)
  assert.ok(text.includes('m1'))
  assert.ok(text.trimEnd().endsWith('\u27f3 运行中'), text)
  assert.ok(text.includes('ctx 25%'))
})

test('statusBar without a width still returns one line', () => {
  const text = statusBar(state([]), { connected: false })
  assert.ok(text.includes('\u25cb 断开'))
  assert.equal(text.includes('\n'), false)
})

test('a context window without a measurement does not print NaN', () => {
  const text = statusBar({
    events: [], header: { id: 'session-x' }, hasMore: false,
    projections: { contextPressure: { contextWindow: 1048576 } },
  }, { connected: true }, 120)
  assert.equal(/NaN/.test(text), false, text)
  assert.equal(/ctx/.test(text), false, text)
})
