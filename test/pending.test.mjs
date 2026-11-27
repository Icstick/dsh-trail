import test from 'node:test'
import assert from 'node:assert/strict'
import { createPending, isQuestion, isApproval, pendingLines } from '../src/session/pending.mjs'

const approvalFrame = eventId => ({
  type: 'waterfall',
  eventId,
  agentId: 'session-1',
  event: 'approval/request',
  request: { toolName: 'acp.promotion', reason: 'why', callId: 'call_123' },
})

const questionFrame = eventId => ({
  type: 'waterfall',
  eventId,
  agentId: 'session-1',
  event: 'user-questions/request',
  request: { questions: [{ id: 'q1', question: '出发吗？', options: [{ label: '出发' }, { label: '等等' }] }] },
})

test('isQuestion and isApproval split by event prefix', () => {
  assert.equal(isQuestion('user-questions/request'), true)
  assert.equal(isApproval('user-questions/request'), false)
  assert.equal(isApproval('approval/request'), true)
  assert.equal(isQuestion('approval/request'), false)
  assert.equal(isApproval(undefined), false)
})

test('add stores a frame and first returns it', () => {
  const pending = createPending()
  assert.equal(pending.first, undefined)
  assert.equal(pending.add(approvalFrame('e1')), true)
  assert.equal(pending.first.eventId, 'e1')
  assert.equal(pending.items.length, 1)
})

test('the same eventId is never added twice', () => {
  const pending = createPending()
  pending.add(approvalFrame('e1'))
  assert.equal(pending.add(approvalFrame('e1')), false)
  assert.equal(pending.items.length, 1)
})

test('remove drops by eventId and reports whether it did', () => {
  const pending = createPending()
  pending.add(approvalFrame('e1'))
  assert.equal(pending.remove('e1'), true)
  assert.equal(pending.items.length, 0)
  assert.equal(pending.remove('e1'), false)
})

test('an approval renders its tool name, reason and keys', () => {
  const pending = createPending()
  pending.add(approvalFrame('e1'))
  const lines = pendingLines(pending)
  assert.match(lines[0], /acp\.promotion/)
  assert.match(lines[0], /需要授权/)
  assert.ok(lines.some(l => l.includes('why')))
  assert.ok(lines.some(l => l.includes('call_123')))
  assert.ok(lines.some(l => l.includes('y 允许一次')))
})

test('a question renders its options with numbers', () => {
  const pending = createPending()
  pending.add(questionFrame('e2'))
  const lines = pendingLines(pending)
  assert.match(lines[0], /出发吗？/)
  assert.ok(lines.some(l => l.includes('1. ○ 出发')))
  assert.ok(lines.some(l => l.includes('2. ○ 等等')))
  assert.ok(lines.some(l => l.includes('数字选择')))
})

test('a selected option is marked differently', () => {
  const pending = createPending()
  pending.add(questionFrame('e2'))
  pending.first.selected.add('出发')
  const lines = pendingLines(pending)
  assert.ok(lines.some(l => l.includes('1. ◉ 出发')))
  assert.ok(lines.some(l => l.includes('2. ○ 等等')))
})

test('no pending request renders no lines', () => {
  assert.deepEqual(pendingLines(createPending()), [])
})
