import test from 'node:test'
import assert from 'node:assert/strict'
import { createPending, DEFAULT_MAX_PENDING, isQuestion, isApproval, pendingLines } from '../src/session/pending.mjs'
import { S } from '../src/render/symbols.mjs'

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const UNSAFE_CONTROLS = /[\x00-\x1f\x7f-\x9f]/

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

test('pendingLines strips terminal controls from approval fields while preserving symbol', () => {
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'e-san-1',
    event: 'approval/request',
    request: {
      toolName: '\x1b[31mrun_code\x1b[0m\r\n',
      displayReason: { zh: '\x1b]0;title\x07需要读取\x08\x00文件\n下一行' },
      callId: '\x9b33mcall_abc\x1b]8;;https://example.test\x1b\\\x7f',
    },
  })
  const lines = pendingLines(pending)
  assert.ok(lines[0].includes(S.approval))
  assert.ok(lines[0].includes('run_code'))
  assert.ok(lines.some(l => l.includes('需要读取文件 下一行')))
  assert.ok(lines.some(l => l.includes('call call_abc')))
  for (const line of lines) {
    assert.equal(UNSAFE_CONTROLS.test(line), false, 'unexpected control char in: ' + JSON.stringify(line))
    assert.equal(line.startsWith('  '), true)
  }
})

test('pendingLines falls back to tool and omits empty optional approval lines after stripping', () => {
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'e-empty-1',
    event: 'approval/request',
    request: { toolName: '\x1b[31m', reason: '\x1b[2K\r', callId: '\x1b]0;x\x07' },
  })
  const lines = pendingLines(pending)
  assert.equal(lines.length, 2)
  assert.equal(lines[0], '  ' + S.approval + ' tool 需要授权')
  assert.equal(lines[1], '  y 允许一次 · n 拒绝 · Esc 交给别的客户端')
})

test('pendingLines sanitizes questions/options and preserves raw selected matching + 2-space margin', () => {
  const pending = createPending()
  const rawLabel1 = '\x1b[32m继续\x1b[0m\n'
  const rawLabel2 = '\x1b]0;opt\x07取消'
  pending.add({
    type: 'waterfall',
    eventId: 'e-q-san',
    event: 'user-questions/request',
    request: {
      questions: [{
        id: 'q1',
        question: '\x9b31m确认\x1b]0;x\x07操作？\r\n',
        options: [{ label: rawLabel1 }, { label: rawLabel2 }],
      }],
    },
  })
  pending.first.selected.add(rawLabel1)
  const lines = pendingLines(pending)
  assert.equal(lines[0], '  ? 确认操作？')
  assert.ok(lines[1].includes('1. ◉ 继续'))
  assert.ok(lines[1].includes('2. ○ 取消'))
  for (const line of lines) {
    assert.equal(UNSAFE_CONTROLS.test(line), false)
    assert.equal(line.startsWith('  '), true)
  }
})

test('pendingLines clips reason and callId on grapheme boundaries without unpaired surrogates', () => {
  const pending = createPending()
  const longReason = '😀'.repeat(98) + '👨‍👩‍👧‍👦' + 'end'
  const longCallId = 'c'.repeat(23) + '😀' + 'tail'
  pending.add({
    type: 'waterfall',
    eventId: 'e-clip',
    event: 'approval/request',
    request: { toolName: 'tool', reason: longReason, callId: longCallId },
  })
  const lines = pendingLines(pending)
  assert.equal(lines[1].endsWith('\u2026'), true)
  assert.equal(lines[2].endsWith('\u2026'), true)
  for (const line of lines) {
    assert.equal(LONE_SURROGATE.test(line), false)
  }
})

test('createPending enforces maxItems without displacing pending.first', () => {
  const pending = createPending({ maxItems: 3 })
  assert.equal(pending.add(approvalFrame('e1')), true)
  assert.equal(pending.add(approvalFrame('e2')), true)
  assert.equal(pending.add(approvalFrame('e3')), true)
  assert.equal(pending.add(approvalFrame('e4')), false)
  assert.equal(pending.items.length, 3)
  assert.equal(pending.first.eventId, 'e1')
  assert.equal(pending.remove('e1'), true)
  assert.equal(pending.add(approvalFrame('e4')), true)
  assert.equal(pending.first.eventId, 'e2')

  const defaultPending = createPending()
  for (let i = 0; i < DEFAULT_MAX_PENDING; i += 1) {
    assert.equal(defaultPending.add(approvalFrame('d' + i)), true)
  }
  assert.equal(defaultPending.add(approvalFrame('overflow')), false)
  assert.equal(defaultPending.items.length, DEFAULT_MAX_PENDING)
})

test('createPending rejects malformed frames and supports clear()', () => {
  const pending = createPending()
  assert.equal(pending.add(null), false)
  assert.equal(pending.add(undefined), false)
  assert.equal(pending.add({}), false)
  assert.equal(pending.add({ event: 'approval/request' }), false)
  assert.equal(pending.add({ eventId: '', event: 'approval/request' }), false)
  assert.equal(pending.clear(), 0)

  pending.add(approvalFrame('e1'))
  pending.add(questionFrame('e2'))
  assert.equal(pending.clear(), 2)
  assert.equal(pending.items.length, 0)
  assert.equal(pending.first, undefined)
  assert.equal(pending.clear(), 0)
})

test('createPending accepts null options and pendingLines falls back past empty-after-strip displayReason', () => {
  const pending = createPending(null)
  assert.equal(pending.add({
    type: 'waterfall',
    eventId: 'e-reason-en',
    event: 'approval/request',
    request: {
      toolName: 'bash',
      displayReason: { zh: '\x1b[31m', en: 'Run ls' },
      reason: 'fallback reason',
    },
  }), true)
  assert.ok(pendingLines(pending).includes('  Run ls'))

  const pending2 = createPending(null)
  assert.equal(pending2.add({
    type: 'waterfall',
    eventId: 'e-reason-fallback',
    event: 'approval/request',
    request: {
      toolName: 'bash',
      displayReason: { zh: '  \n', en: '\x1b]0;x\x07' },
      reason: 'fallback reason',
    },
  }), true)
  assert.ok(pendingLines(pending2).includes('  fallback reason'))
})
test('markInFlight is a one-shot lock that a failure releases', () => {
  const pending = createPending()
  pending.add(approvalFrame('e1'))
  assert.equal(pending.first.inFlight, false)
  assert.equal(pending.markInFlight('e1'), true, 'the first settle takes the lock')
  assert.equal(pending.first.inFlight, true)
  assert.equal(pending.markInFlight('e1'), false, 'a second settle is refused while the first is in flight')
  assert.equal(pending.clearInFlight('e1'), true, 'a failed send gives the lock back')
  assert.equal(pending.first.inFlight, false)
  assert.equal(pending.markInFlight('e1'), true, 'and it can be retried')
  assert.equal(pending.markInFlight('missing'), false)
  assert.equal(pending.clearInFlight('missing'), false)
})

test('recordFailure counts per card and markStale retires the locks of a dead connection', () => {
  const pending = createPending()
  pending.add(approvalFrame('e1'))
  pending.add(questionFrame('e2'))
  assert.equal(pending.first.failCount, 0)
  assert.equal(pending.recordFailure('e1'), 1)
  assert.equal(pending.recordFailure('e1'), 2)
  assert.equal(pending.recordFailure('missing'), 0)
  assert.equal(pending.first.failCount, 2)

  // A reconnect invalidates every card collected under the old clientId.
  pending.markInFlight('e1')
  assert.equal(pending.markStale(), 2)
  assert.equal(pending.items.every(item => item.stale === true), true)
  assert.equal(pending.first.inFlight, false, 'a lock the old connection can never answer is dropped')
  assert.equal(pending.markStale(), 0, 'already-stale cards are not counted twice')
})

test('markAnswered records the decision without removing the card', () => {
  const pending = createPending()
  pending.add(approvalFrame('e1'))
  assert.equal(pending.markAnswered('e1'), true)
  assert.equal(pending.first.answered, true)
  assert.equal(pending.items.length, 1)
  assert.equal(pending.markAnswered('missing'), false)
})

