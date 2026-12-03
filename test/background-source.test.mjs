// What the harness injects must never be mistaken for what a person typed.
// Shapes below are copied from a real session log (session-dd6f5925), which is
// where the "my message appears twice" report came from.
import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { classifyInboxOrUserEvent, renderBackgroundEvent, isAmbientInjection } from '../src/ui/background.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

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

test('raw HTML and XSS payloads without data.source stay user messages while explicit harness XML tags stay system', () => {
  assert.equal(classifyInboxOrUserEvent(userEvent('<img src=x onerror=alert(1)>')), 'user')
  assert.equal(classifyInboxOrUserEvent(userEvent('<script>alert(1)</script>')), 'user')
  assert.equal(classifyInboxOrUserEvent(userEvent('<svg onload=alert(1)>')), 'user')
  assert.equal(classifyInboxOrUserEvent(userEvent('<div>user markup</div>')), 'user')
  assert.equal(classifyInboxOrUserEvent(userEvent('<system-reminder without closing bracket')), 'user')
  assert.equal(classifyInboxOrUserEvent(userEvent('<system' + ' '.repeat(50000) + 'x')), 'user')
  assert.equal(classifyInboxOrUserEvent(splice('<goal_round> Objective: "x"')), 'system')
  assert.equal(classifyInboxOrUserEvent(splice('<deja-recall> Recalled history.')), 'system')
  assert.equal(classifyInboxOrUserEvent(splice('<system-reminder> Context note.')), 'system')
  assert.equal(classifyInboxOrUserEvent(splice('<acp:context id="1"> payload')), 'system')
})

test('non-trimmed ReDoS tag prefixes stay user messages in linear time', () => {
  const payloads = [
    '<system' + ' '.repeat(50000) + 'x',
    '[system' + ' '.repeat(50000) + 'x',
    '[acp:observation' + ' '.repeat(50000) + 'x',
    '[work-state' + ' '.repeat(50000) + 'x',
  ]
  for (const payload of payloads) {
    const t0 = performance.now()
    const got = classifyInboxOrUserEvent(userEvent(payload))
    const elapsedMs = performance.now() - t0
    assert.equal(got, 'user')
    assert.ok(elapsedMs < 100, `expected linear-time classification (<100ms), got ${elapsedMs.toFixed(2)}ms for ${payload.slice(0, 20)}`)
  }
  assert.equal(classifyInboxOrUserEvent(splice('[system foo="bar"] note')), 'system')
  assert.equal(classifyInboxOrUserEvent(splice('[acp:context id=1] note')), 'system')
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

test('observation id extraction anchors at start and avoids O(n^2) ReDoS backtracking', () => {
  const positive = renderBackgroundEvent(splice('[acp:observation id=obs42] note'), { mode: 'collapsed', width: 80 })
  assert.equal(positive.length, 1)
  assert.match(positive[0], /#obs42/)
  assert.match(positive[0], /note/)

  const positiveFull = renderBackgroundEvent(splice('[acp:observation id=obs42] note'), { mode: 'full', width: 80 })
  assert.match(positiveFull[0], /#obs42/)

  const nestedBody = renderBackgroundEvent(splice('[acp:observation] body [acp:observation id=wrong99]'), { mode: 'collapsed', width: 80 })
  assert.doesNotMatch(nestedBody[0], /#wrong99/)

  const redosTag = '[acp:observation] ' + '[acp:observation '.repeat(8000) + 'x'
  const t0 = performance.now()
  const outTag = renderBackgroundEvent(userEvent(redosTag), { mode: 'collapsed', width: 80 })
  const msTag = performance.now() - t0
  assert.equal(outTag.length, 1)
  assert.ok(msTag < 100, `expected linear-time observation render (<100ms), got ${msTag.toFixed(2)}ms`)

  const redosSource = '[acp:observation '.repeat(8000) + 'x'
  const t1 = performance.now()
  const outSource = renderBackgroundEvent(userEvent(redosSource, 'observation'), { mode: 'collapsed', width: 80 })
  const msSource = performance.now() - t1
  assert.equal(outSource.length, 1)
  assert.ok(msSource < 100, `expected linear-time observation render with data.source (<100ms), got ${msSource.toFixed(2)}ms`)
})

test('collapsed background events style connector, source tag, separator, and summary distinctly while preserving plain text and width', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const events = [
    userEvent('[work-state]\ngoal: ship palette polish', { kind: 'plugin:dsh-work-continuity' }),
    splice('[acp:observation id=obs123] observed metric'),
    userEvent('<system-reminder> context snapshot', { kind: 'runtime-context' }),
  ]

  for (const ev of events) {
    for (const width of [80, 30, 10]) {
      const plain = renderBackgroundEvent(ev, { mode: 'collapsed', width, palette: null })
      const styled = renderBackgroundEvent(ev, { mode: 'collapsed', width, palette: pal })
      assert.equal(styled.length, 1)
      assert.equal(stripAnsi(styled[0]), plain[0])
      assert.ok(visibleWidth(styled[0]) <= width, `width ${width} exceeded: ${visibleWidth(styled[0])}`)
      if (width >= 30) {
        assert.ok(styled[0].startsWith(pal.border + '  \u2514 ' + pal.reset))
        assert.ok(styled[0].includes(pal.reasoning))
        assert.ok(styled[0].includes(pal.border + ' \u00b7 ' + pal.reset))
        assert.ok(styled[0].includes(pal.systemMuted))
      }
    }
  }
})
