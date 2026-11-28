import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLines,
  buildUnits,
  completionLines,
  createUnitCache,
  evictUnitCacheBefore,
  evictUnitCacheSeqs,
  statusBar,
} from '../src/ui/view.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createSessionState } from '../src/session/store.mjs'

const state = (events, extra = {}) => ({
  events,
  header: extra.header ?? { id: 'session-abcdef12' },
  projections: extra.projections ?? {},
  hasMore: extra.hasMore ?? false,
  streaming: extra.streaming ?? new Map(),
})

const render = (events, extra = {}, details = {}) =>
  buildLines(state(events, extra), { width: 80, details: createDetails(details).values, theme: null })
    .map(line => stripAnsi(line))

const userEvent = text => ({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text }], role: 'user' } })

test('a user message is drawn with a left bar without arrow', () => {
  const lines = render([userEvent('hello')])
  assert.ok(lines.includes('\u258e hello'), JSON.stringify(lines))
  assert.equal(lines.some(l => l.includes('\u276f')), false)
})

test('a multi-line user message keeps the left bar on every line', () => {
  const lines = render([userEvent('one\ntwo')])
  assert.ok(lines.includes('\u258e one'))
  assert.ok(lines.includes('\u258e two'))
})

test('a user message is surrounded by blank lines', () => {
  const lines = render([userEvent('hi')])
  const index = lines.indexOf('\u258e hi')
  assert.equal(lines[index - 1], '')
  assert.equal(lines[index + 1], '')
})

test('ordinary user brackets like [问题] stay user turns, while [work-state] folds by details.system', () => {
  const events = [
    { type: 'agent/inbox/spliced', seq: 1, data: { inserted: [{ content: [{ type: 'text', text: '[问题] 这里报错' }] }] } },
    { type: 'agent/inbox/spliced', seq: 2, data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: fix bug\nnext: test' }] }] } },
  ]
  const collapsed = render(events)
  assert.ok(collapsed.includes('\u258e [问题] 这里报错'))
  assert.ok(collapsed.some(l => l.includes('└ 状态快照') && l.includes('fix bug')))
  assert.equal(collapsed.some(l => l.includes('\u258e [work-state]')), false)

  const hidden = render(events, {}, { system: 'hidden' })
  assert.equal(hidden.some(l => l.includes('状态快照')), false)

  const full = render(events, {}, { system: 'full' })
  assert.ok(full.some(l => l.includes('goal: fix bug')))
  assert.ok(full.some(l => l.includes('next: test')))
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

test('streaming unit uses unified markdown pipeline, sanitizes controls, and is marked transient/non-cacheable', () => {
  const streaming = new Map([['a1', {
    text: '# 标题\n- 项\n```js\nconst x = 1\n\x1b]2;bad\x07',
    reasoning: 'step1\nstep2',
    done: false,
  }]])
  const units = buildUnits(state([], { streaming }), {
    width: 80,
    details: createDetails({ reasoning: 'full' }).values,
    theme: null,
  })
  const streamUnit = units.find(u => u.id === 'stream')
  assert.ok(streamUnit)
  assert.equal(streamUnit.transient, true)
  assert.equal(streamUnit.cacheable, false)
  const plain = streamUnit.lines.map(stripAnsi)
  assert.ok(plain.includes('  标题'))
  assert.ok(plain.includes('  \u2022 项'))
  assert.ok(plain.includes('  \u2500\u2500 js \u2500\u2500'))
  assert.ok(plain.includes('  \u258e const x = 1'))
  assert.equal(streamUnit.lines.some(l => l.includes('\x1b]2;')), false)
  assert.equal(plain.filter(l => l.includes('step')).length, 2)
})

test('incremental unit cache survives anchor/fold changes, handles prepend & trimIfNeeded, and supports eviction', () => {
  const cache = createUnitCache({ maxEntries: 100 })
  const store = createSessionState()
  store.ingest({
    type: 'snapshot',
    cursor: 12,
    hasMore: false,
    records: [
      { seq: 10, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '# Head\nbody' }] } } },
      { seq: 11, type: 'tool/result', time: 1500, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 12, type: 'approval/decided', data: { id: 'a1', outcome: 'rejected' } },
    ],
  })
  const details = createDetails({ toolResult: 'summary' }).values
  const u1 = buildUnits(store, { width: 80, details, theme: null, cache, anchor: 'e10', folded: new Set(['e11']) })
  assert.equal(cache.size, 3)
  assert.match(stripAnsi(u1[0].lines[0]), /^▸ /)
  assert.match(stripAnsi(u1[1].lines[0]), /已折叠/)

  // Cached baseLines must remain un-anchored and un-folded when anchor/fold clears.
  const u2 = buildUnits(store, { width: 80, details, theme: null, cache })
  assert.equal(stripAnsi(u2[0].lines[0]), '  Head')
  assert.equal(stripAnsi(u2[1].lines[0]).includes('已折叠'), false)

  // Prepending matching tool/call and approval/asked invalidates dependent cached results/decisions.
  store.prepend([
    { seq: 8, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read', arguments: '{}' } },
    { seq: 9, type: 'approval/asked', data: { id: 'a1', toolName: 'run_code', reason: 'r' } },
  ])
  const u3 = buildUnits(store, { width: 80, details, theme: null, cache })
  assert.match(stripAnsi(u3.find(u => u.id === 'e11').lines[0]), /500ms/)
  assert.ok(stripAnsi(u3.find(u => u.id === 'e12').lines[0]).includes('run_code'))

  // Trimming store head + evicting seqs sets hasMore=true and cleans unit cache.
  const trimmed = store.trimIfNeeded({ scroll: 0, maxEvents: 3 })
  assert.equal(store.hasMore, true)
  assert.equal(evictUnitCacheSeqs(cache, trimmed), trimmed.length)
  assert.equal(evictUnitCacheBefore(cache, 11), 1)
})

test('completionLines uses compact top divider without rounded box and respects width & CJK', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const ui = {
    completionIndex: 8,
    completions: Array.from({ length: 12 }, (_, i) => ({
      text: '/cmd' + i + '中文',
      description: '说明文字 '.repeat(6),
    })),
  }
  const rows = completionLines(ui, { width: 50, palette: pal })
  assert.equal(rows.length, 9) // 1 divider + 8 visible items
  assert.ok(stripAnsi(rows[0]).includes('补全 2-9/12'))
  assert.equal(rows.some(r => r.includes('\u256d') || r.includes('\u2570')), false)
  assert.ok(rows.some(r => stripAnsi(r).includes('\u25b8 /cmd8中文')))
  for (const row of rows) assert.ok(visibleWidth(row) <= 50, 'row too wide: ' + visibleWidth(row))
})

test('statusBar puts identity left, running state right, omits 更多历史, and styles with palette', () => {
  const pal = paletteOf(createTheme('violet-frost', { capability: 'truecolor' }), 'truecolor')
  const text = statusBar(
    state([{ type: 'x', seq: 1 }], {
      hasMore: true,
      projections: { modelSelection: { lastUsed: { model: 'm1' } }, contextPressure: { projectedTokens: 25, contextWindow: 100 } },
    }),
    { connected: true, running: true },
    60,
    { palette: pal },
  )
  const plain = stripAnsi(text)
  assert.ok(plain.startsWith('\u25cf'), 'identity starts with the connection dot: ' + plain)
  assert.ok(plain.includes('m1'))
  assert.ok(plain.trimEnd().endsWith('\u27f3 运行中'), plain)
  assert.ok(plain.includes('ctx 25%'))
  assert.equal(plain.includes('更多历史'), false)
  assert.ok(visibleWidth(text) <= 60)
  assert.notEqual(text, plain)
})

test('statusBar without a width still returns one line with ○ 重连中 when disconnected', () => {
  const text = statusBar(state([]), { connected: false })
  assert.ok(text.includes('\u25cb 重连中'))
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

test('buildUnits classifies agent/inbox/spliced with inserted[].text only as system and preserves anchor marker on folded unit', () => {
  const store = createSessionState()
  store.ingest({
    type: 'snapshot',
    cursor: 2,
    hasMore: false,
    records: [
      { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ text: '[work-state]\ngoal: text-only\nnext: check' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'line1\nline2' }] } } },
    ],
  })
  const units = buildUnits(store, {
    width: 80,
    details: createDetails().values,
    theme: null,
    anchor: 'e2',
    folded: new Set(['e2']),
  })
  assert.equal(units[0].kind, 'system')
  assert.ok(stripAnsi(units[0].lines[0]).includes('状态快照'))
  assert.equal(units[1].anchored, true)
  assert.equal(units[1].folded, true)
  assert.match(stripAnsi(units[1].lines[0]), /^▸\s+⤴ 已折叠 2 行/)
})
