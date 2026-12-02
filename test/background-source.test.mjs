// What the harness injects must never be mistaken for what a person typed.
// Shapes below are copied from a real session log (session-dd6f5925), which is
// where the "my message appears twice" report came from.
import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyInboxOrUserEvent, renderBackgroundEvent, isAmbientInjection } from '../src/ui/background.mjs'

const userEvent = (text, source) => ({
  seq: 1,
  type: 'user/message',
  data: { content: [{ type: 'text', text }], source },
})
const splice = text => ({
  seq: 2,
  type: 'agent/inbox/spliced',
  data: { inserted: [{ content: [{ type: 'text', text }] }] },
})

test('a real user message is a user message', () => {
  assert.equal(classifyInboxOrUserEvent(userEvent('看完了，换行OK。', { kind: 'user', rpcId: 'x' })), 'user')
  assert.equal(classifyInboxOrUserEvent(userEvent('plain text with no source')), 'user')
})

test('plugin and harness injections are system, however they are shaped', () => {
  assert.equal(classifyInboxOrUserEvent(userEvent('<deja-recall> Recalled history.', { kind: 'plugin:deja', form: 'notice' })), 'system')
  assert.equal(classifyInboxOrUserEvent(userEvent('当前时间：2026-12-02 13:55', { kind: 'plugin:dsh-time-ink' })), 'system')
  assert.equal(classifyInboxOrUserEvent(userEvent('<system-reminder> The following information...', { kind: 'runtime-context', form: 'snapshot' })), 'system')
  assert.equal(classifyInboxOrUserEvent(userEvent('[rule] 代码学习产物仅限内部分析学习', { kind: 'plugin:dsh-adaptive-context', form: 'recall' })), 'system')
  assert.equal(classifyInboxOrUserEvent(splice('<goal_round> Objective: "x"')), 'system', 'angle tags without metadata')
  assert.equal(classifyInboxOrUserEvent(splice('<deja-recall> Recalled history.')), 'system')
})

test('work continuity still reads as a work state, not a plain injection', () => {
  assert.equal(classifyInboxOrUserEvent(userEvent('运行状态（harness 记的）', { kind: 'plugin:dsh-work-continuity' })), 'work-state')
})

test('ambient injections are dropped when collapsed and kept when full', () => {
  const deja = userEvent('<deja-recall> Recalled history.', { kind: 'plugin:deja', form: 'notice' })
  assert.equal(isAmbientInjection(deja), true)
  assert.deepEqual(renderBackgroundEvent(deja, { mode: 'collapsed', width: 80 }), [])
  assert.ok(renderBackgroundEvent(deja, { mode: 'full', width: 80 }).length > 0)

  const runtime = userEvent('<system-reminder> The following information.', { kind: 'runtime-context' })
  assert.equal(isAmbientInjection(runtime), false)
  const collapsed = renderBackgroundEvent(runtime, { mode: 'collapsed', width: 80, palette: null })
  assert.equal(collapsed.length, 1)
  assert.match(collapsed[0], /runtime-context/, 'the collapsed line names where it came from')
})
