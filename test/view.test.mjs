import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  buildLines,
  buildUnits,
  createFoldState,
  isFoldState,
  createUnitCache,
  evictUnitCacheBefore,
  evictUnitCacheSeqs,
  findToggleTarget,
  lastVisibleUnitId,
  resolveTimingStats,
  toggleThinkingFold,
  toggleUnitFold,
} from '../src/ui/view.mjs'
import { completionLines } from '../src/ui/completion-layer.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { attachKeys } from '../src/ui/session-keys.mjs'
import { createAppearanceStore } from '../src/ui/appearance-store.mjs'
import { createPaneManager } from '../src/ui/pane-manager.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createBottom } from '../src/ui/bottom.mjs'
import { CARET_CLOSED, CARET_OPEN, CHECK, S } from '../src/render/symbols.mjs'
import { SPIN_FRAMES } from '../src/ui/spin.mjs'

const state = (events, extra = {}) => ({
  events,
  header: extra.header ?? { id: 'session-abcdef12' },
  projections: extra.projections ?? {},
  hasMore: extra.hasMore ?? false,
  streaming: extra.streaming ?? new Map(),
})

const render = (events, extra = {}, details = {}, opts = {}) =>
  buildLines(state(events, extra), { width: 80, details: createDetails(details).values, theme: null, ...opts })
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

test('a pending tool call renders expanded with its verb and description', () => {
  const lines = render([{ type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'run_code', arguments: JSON.stringify({ description: 'do a thing' }) } }])
  assert.ok(lines.some(l => l.includes('ptc') && l.includes('do a thing')), JSON.stringify(lines))
})

test('toolCall=hidden drops the call line entirely', () => {
  const event = { type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'run_code', arguments: JSON.stringify({ description: 'do a thing' }) } }
  const lines = render([event], {}, { toolCall: 'hidden' })
  assert.equal(lines.some(l => l.includes('do a thing') || l.includes('工具链')), false)
})

test('settled process chain auto-collapses to a single summary line without legacy /details hint spam', () => {
  const events = [
    { type: 'tool/call', seq: 3, time: 1000, data: { callId: 'c1', name: 'read_file', arguments: '{"path":"a.js"}' } },
    { type: 'tool/result', seq: 4, time: 1120, data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'line one\nline two\nline three' }] } } },
    { type: 'tool/call', seq: 5, time: 1200, data: { callId: 'c2', name: 'read_file', arguments: '{"path":"b.js"}' } },
    { type: 'tool/result', seq: 6, time: 1350, data: { message: { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'ok' }] } } },
  ]
  const lines = render(events, {}, { toolResult: 'collapsed' })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes(CARET_CLOSED + ' ' + CHECK + ' 工具链已完成 (2 步)'), lines[0])
  assert.ok(lines[0].endsWith('350ms'), lines[0])
  assert.equal(lines.join('\n').includes('行结果已折叠'), false)
  assert.equal(lines.join('\n').includes('/details toolResult summary'), false)
})

test('pending approval or running step keeps Style 2 process group expanded until settled', () => {
  const pendingEvents = [
    { type: 'tool/call', seq: 1, time: 1000, data: { callId: 'c1', name: 'read_file', arguments: '{"path":"a.js"}' } },
    { type: 'tool/result', seq: 2, time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'approval/asked', seq: 3, time: 1200, data: { id: 'a1', toolName: 'bash', reason: 'needs shell' } },
  ]
  const units = buildUnits(state(pendingEvents), { width: 80, details: createDetails().values, theme: null })
  assert.equal(units.length, 1)
  assert.equal(units[0].hasPending, true)
  assert.equal(units[0].collapsed, false)
  const plain = units[0].lines.map(stripAnsi)
  assert.ok(plain[0].includes(CARET_OPEN + ' ' + S.approval + ' 等待工具授权'))
  assert.ok(plain.some(l => l.includes('bash 请求授权')))

  // Settling approval auto-collapses the group
  const settledEvents = [
    ...pendingEvents,
    { type: 'approval/decided', seq: 4, time: 1500, data: { id: 'a1', outcome: 'allowed-once' } },
  ]
  const settledUnits = buildUnits(state(settledEvents), { width: 80, details: createDetails().values, theme: null })
  assert.equal(settledUnits[0].hasPending, false)
  assert.equal(settledUnits[0].collapsed, true)
  assert.equal(settledUnits[0].autoCollapsed, true)
})

test('manual folding on Style 2 process group toggles collapsed/expanded without prose fold message, and think:<id> toggles reasoning', () => {
  const events = [
    {
      seq: 1,
      type: 'assistant/message',
      data: {
        message: {
          content: [
            { type: 'reasoning', text: 'step1\nstep2' },
            { type: 'text', text: 'final answer' },
          ],
        },
      },
    },
    { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'edit_file', arguments: '{"path":"a.js","old_string":"old1","new_string":"new1"}' } },
    { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'done' }] } } },
  ]
  const details = createDetails().values

  // Folded containing 'e2' expands the auto-collapsed group without replacing it with "已折叠 N 行"
  // Folded containing 'think:e1' expands the thinking block while keeping "final answer" visible
  const toggled = buildUnits(state(events), {
    width: 110,
    details,
    theme: null,
    folded: createFoldState({ e2: 'expand', 'think:e1': 'expand' }),
  })
  const msgPlain = toggled[0].lines.map(stripAnsi)
  assert.ok(msgPlain.some(l => l.includes(CARET_OPEN) && l.includes('step1')))
  assert.ok(msgPlain.some(l => l.includes('step2')))
  assert.ok(msgPlain.some(l => l.includes('final answer')))

  const procUnit = toggled[1]
  assert.equal(procUnit.kind, 'process')
  assert.equal(procUnit.collapsed, false)
  const procPlain = procUnit.lines.map(stripAnsi)
  assert.equal(procPlain.some(l => l.includes('已折叠')), false)
  assert.ok(procPlain.some(l => l.includes('edit') && l.includes('+1 -1')))
  assert.ok(procPlain.some(l => l.includes('- old1') && l.includes('+ new1')), 'inline diff appears when group expanded at width > 80')
})

test('an approval decision names the tool it decided on when expanded', () => {
  const events = [
    { type: 'approval/asked', seq: 5, data: { id: 'a1', toolName: 'acp.promotion', reason: 'because' } },
    { type: 'approval/decided', seq: 6, data: { id: 'a1', outcome: 'rejected' } },
  ]
  const lines = render(events, {}, { toolResult: 'summary' })
  assert.ok(lines.some(l => l.includes('已拒绝') && l.includes('acp.promotion')), JSON.stringify(lines))
})

test('streaming unit uses unified markdown & thinking pipeline, sanitizes controls, and is marked transient/non-cacheable', () => {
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
  assert.equal(plain.filter(l => l.includes('\u2502') && l.includes('step')).length, 2)
})

test('incremental unit cache invalidates on processStyle, capability, width, spin, toggle, and prepend, and evicts multi-seq groups', () => {
  const cache = createUnitCache({ maxEntries: 100 })
  const store = createSessionState()
  store.ingest({
    type: 'snapshot',
    cursor: 12,
    hasMore: false,
    records: [
      { seq: 10, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'r1\nr2' }, { type: 'text', text: '# Head\nbody' }] } } },
      { seq: 11, type: 'tool/result', time: 1500, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 12, type: 'approval/decided', data: { id: 'a1', outcome: 'rejected' } },
    ],
  })
  const details = createDetails({ toolResult: 'summary' }).values
  const u1 = buildUnits(store, { width: 80, details, theme: null, cache, anchor: 'e10', folded: createFoldState({ e10: 'collapse' }) })
  // e10 (assistant) + e11..e12 (settled Style 2 process group cached under 'e11')
  assert.equal(cache.size, 2)
  assert.match(stripAnsi(u1[0].lines[0]), /^▸ /)
  assert.match(stripAnsi(u1[0].lines[0]), /已折叠/)

  // Cached baseLines must remain un-anchored and un-folded when anchor/fold clears.
  const u2 = buildUnits(store, { width: 80, details, theme: null, cache })
  assert.ok(stripAnsi(u2[0].lines[0]).includes('r1'))
  assert.equal(stripAnsi(u2[0].lines[0]).includes('已折叠'), false)

  // Prepending matching tool/call and approval/asked settles the earlier group and invalidates the previously cached orphan group e11.
  store.prepend([
    { seq: 8, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read', arguments: '{}' } },
    { seq: 9, type: 'approval/asked', data: { id: 'a1', toolName: 'run_code', reason: 'r' } },
  ])
  const u3 = buildUnits(store, { width: 80, details, theme: null, cache })
  const grpText = stripAnsi(u3.find(u => u.id === 'e8').lines.join('\n'))
  assert.match(grpText, /500ms/)
  assert.ok(grpText.includes('run_code'))
  assert.equal(u3.find(u => u.id === 'e11').lines.length, 0)

  // Changing processStyle or capability or width or thinkingOpen invalidates cache cleanly
  const tcTheme = createTheme('midnight', { capability: 'truecolor' })
  const s3Units = buildUnits(store, { width: 80, details, theme: tcTheme, capability: 'truecolor', processStyle: 3, cache })
  assert.ok(s3Units.some(u => stripAnsi(u.lines.join('\n')).includes('THINK')))
  const b16Units = buildUnits(store, { width: 80, details, theme: tcTheme, capability: 'basic16', processStyle: 3, cache })
  assert.ok(b16Units.some(u => stripAnsi(u.lines.join('\n')).includes('[THINK]')))

  // Pending unit is skipped from cache so spin & now update every tick
  const pendingStore = createSessionState()
  pendingStore.ingest({
    type: 'snapshot',
    cursor: 1,
    hasMore: false,
    records: [
      { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c-run', name: 'bash', arguments: '{"command":"sleep 5"}' } },
    ],
  })
  const pCache = createUnitCache()
  const p0 = buildUnits(pendingStore, { width: 80, details, theme: null, cache: pCache, spin: 0, now: 2000 })
  const p1 = buildUnits(pendingStore, { width: 80, details, theme: null, cache: pCache, spin: 1, now: 3500 })
  assert.equal(pCache.size, 0, 'pending process group is not cached')
  assert.ok(stripAnsi(p0[0].lines.join('\n')).includes(SPIN_FRAMES[0]))
  assert.ok(stripAnsi(p1[0].lines.join('\n')).includes(SPIN_FRAMES[1]))
  assert.ok(stripAnsi(p1[0].lines.join('\n')).includes('2.5s'))

  // Trimming store head + evicting multi-seq group cache entries works via any member seq
  const trimmed = store.trimIfNeeded({ scroll: 0, maxEvents: 1 })
  assert.equal(store.hasMore, true)
  const evicted = evictUnitCacheSeqs(cache, trimmed)
  assert.ok(evicted >= 1)
  const sizeBefore = cache.size
  assert.equal(evictUnitCacheBefore(cache, 100), sizeBefore)
  assert.equal(cache.size, 0)
})

test('Ctrl+O toggles Style 2 process groups and thinking blocks via findToggleTarget and falls back to details.toolCall when empty', () => {
  const input = new EventEmitter()
  input.setEncoding = () => {}
  input.resume = () => {}
  input.pause = () => {}
  const ui = {
    input: '', cursor: 0, steer: false, completions: [], completionIndex: 0,
    popupOverride: null, folded: createFoldState(), anchor: null,
  }
  const pane = {
    sessionId: 's0',
    state: {
      events: [
        { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'hi' }] } } },
        { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read', arguments: '{}' } },
        { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
      ],
      streaming: new Map(),
    },
    extra: { note: '', queueSize: 0, running: false, connected: true },
    scroll: 0,
  }
  const panes = createPaneManager({ initialPanes: [pane] })
  const keymap = createKeymap()
  const appearance = createAppearanceStore({ config: { processStyle: 2 } })
  const details = appearance.details
  const layers = createLayers()
  const bottom = createBottom({ layers, keymap, state: ui })
  const notes = []
  const detach = attachKeys({
    panes, ui, keymap, layers, appearance, bottom,
    toast: { show: msg => notes.push(msg) },
    refreshCompletions: () => {}, redraw: () => {}, requestRedraw: () => {},
    noteTimer: () => {}, restore: () => {}, onExit: () => {},
    submit: async () => {}, cancel: async () => {}, scrollBy: () => {}, moveAnchor: () => null,
  }, input)

  // Latest unit is process group e2
  assert.deepEqual(findToggleTarget(pane.state, { details: details.values }), { kind: 'process', id: 'e2' })
  input.emit('data', '\x0f')
  assert.equal(ui.folded.get('e2'), 'expand')
  input.emit('data', '\x0f')
  assert.equal(ui.folded.has('e2'), false)

  // Anchored on e1 (assistant with reasoning) toggles 'think:e1'
  ui.anchor = 'e1'
  assert.deepEqual(findToggleTarget(pane.state, { anchor: 'e1', details: details.values }), { kind: 'thinking', id: 'e1' })
  input.emit('data', '\x0f')
  assert.equal(ui.folded.get('think:e1'), 'expand')

  // Empty state falls back to cycling details.toolCall
  ui.anchor = null
  pane.state.events = []
  assert.equal(findToggleTarget(pane.state, { details: details.values }), null)
  assert.equal(details.get('toolCall'), 'line')
  input.emit('data', '\x0f')
  assert.equal(details.get('toolCall'), 'full')
  detach()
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
    folded: createFoldState({ e2: 'collapse' }),
  })
  assert.equal(units[0].kind, 'system')
  assert.ok(stripAnsi(units[0].lines[0]).includes('状态快照'))
  assert.equal(units[1].anchored, true)
  assert.equal(units[1].folded, true)
  assert.match(stripAnsi(units[1].lines[0]), /^▸\s+⤴ 已折叠 2 行/)
})

test('buildUnits highlights searchQuery post-cache without invalidating cache and numbers/selects code blocks when enabled', () => {
  const theme = createTheme('midnight', { capability: 'truecolor' })
  const pal = paletteOf(theme, 'truecolor')
  const cache = createUnitCache()
  const store = createSessionState()
  store.ingest({
    type: 'snapshot',
    cursor: 3,
    hasMore: false,
    records: [
      {
        seq: 1,
        type: 'assistant/message',
        data: {
          message: {
            content: [
              { type: 'text', text: '路由匹配正文\n```js\nconst route = 1\n```\n第二段\n```py\nprint("route")\n```' },
            ],
          },
        },
      },
      {
        seq: 2,
        type: 'tool/call',
        time: 1000,
        data: { callId: 'c1', name: 'read_file', arguments: { path: 'route.mjs' } },
      },
      {
        seq: 3,
        type: 'tool/result',
        time: 1050,
        data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } },
      },
    ],
  })

  const details = createDetails({ toolCall: 'full' }).values
  const u1 = buildUnits(store, {
    width: 80,
    details,
    theme,
    capability: 'truecolor',
    cache,
    codeBlockNumbers: true,
    selectedCodeBlock: { unitId: 'e1', blockIndex: 2 },
    searchQuery: 'route',
  })
  assert.equal(cache.size, 2)
  const plain1 = u1[0].lines.map(stripAnsi)
  assert.ok(plain1.some(l => l.includes('js \u00b7 #1')))
  assert.ok(plain1.some(l => l.includes('py \u00b7 #2') && l.includes('[已选]')))
  assert.ok(u1[0].lines.some(l => l.includes(pal.selectionBg) && stripAnsi(l).includes('route')))
  assert.ok(u1[1].lines.some(l => l.includes(pal.selectionBg) && stripAnsi(l).includes('route')))

  // Clearing searchQuery and selectedCodeBlock hits the cached baseLines without mutating them
  const cachedEntry = cache.entries.get('e1')
  assert.equal(cachedEntry.baseLines.some(l => stripAnsi(l).includes('[已选]')), false)

  const u2 = buildUnits(store, { width: 80, details, theme, capability: 'truecolor', cache, codeBlockNumbers: true })
  assert.equal(u2[0].lines.some(l => l.includes(pal.selectionBg)), false)
  assert.equal(u2[0].lines.some(l => stripAnsi(l).includes('[已选]')), false)
})

test('regression F8-2: prose matching ── ... ── before a numbered code block never steals [已选]', () => {
  const store = createSessionState()
  store.ingest({
    type: 'snapshot',
    cursor: 1,
    hasMore: false,
    records: [
      {
        seq: 1,
        type: 'assistant/message',
        data: {
          message: {
            content: [
              { type: 'text', text: '\u2500\u2500 summary \u2500\u2500\n\n```js\nconst x = 1\n```' },
            ],
          },
        },
      },
    ],
  })
  const units = buildUnits(store, {
    width: 80,
    details: createDetails().values,
    theme: createTheme('midnight', { capability: 'truecolor' }),
    capability: 'truecolor',
    codeBlockNumbers: true,
    selectedCodeBlock: { unitId: 'e1', blockIndex: 1 },
  })
  const plain = units[0].lines.map(stripAnsi)
  assert.equal(plain.some(l => l.includes('summary') && l.includes('[已选]')), false)
  assert.ok(plain.some(l => l.includes('js \u00b7 #1 \u2500\u2500 [已选]')))
})

test('regression F6-1: resolveTimingStats guards epoch-1970 startedAt against real wall clock while keeping small deterministic timestamps working', () => {
  const skewedState = {
    streaming: new Map([['a1', { done: false, startedAt: 1000, updatedAt: 1000, streamChars: 50 }]]),
  }
  const skewed = resolveTimingStats(skewedState, { running: true }, 1_700_000_001_000)
  assert.equal(skewed.elapsedMs, null)
  assert.equal(skewed.rateCps, null)

  // Deterministic unit tests where both clockNow and startedAt are small (< 1e12) still work
  const smallState = {
    streaming: new Map([['a2', { done: false, startedAt: 1000, updatedAt: 2000, streamChars: 100 }]]),
  }
  const small = resolveTimingStats(smallState, { running: true }, 3000)
  assert.equal(small.elapsedMs, 2000)
  assert.equal(small.rateCps, 50)
})

test('regression M2-r2: evictUnitCacheSeqs removes both standalone e<seq> and grouped units sharing seq after 2 -> 1 -> 2 style toggle', () => {
  const events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'edit_file', arguments: { path: 'src/a.mjs', old_string: 'a', new_string: 'b' } } },
    { seq: 2, type: 'tool/result', time: 1120, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
  ]
  const st = state(events)
  const cache = createUnitCache()
  const details = createDetails().values
  const theme = createTheme('midnight', { capability: 'truecolor' })

  buildUnits(st, { width: 100, details, theme, capability: 'truecolor', processStyle: 2, cache })
  buildUnits(st, { width: 100, details, theme, capability: 'truecolor', processStyle: 1, cache })
  buildUnits(st, { width: 100, details, theme, capability: 'truecolor', processStyle: 2, cache })

  assert.ok(cache.entries.has('e1'))
  assert.ok(cache.entries.has('e2'))

  const removed = evictUnitCacheSeqs(cache, [2])
  assert.equal(removed, 2)
  assert.equal(cache.entries.has('e1'), false)
  assert.equal(cache.entries.has('e2'), false)
})

test('regression M2-r2: buildUnits anchor keeps right-aligned Style 1/2/3 lines and non-gapped lines within width', () => {
  const events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'src/very/long/nested/module/filename.mjs' } } },
    { seq: 2, type: 'tool/result', time: 1700, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'line1\nline2\nline3' }] } } },
    { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' }] } } },
  ]
  const st = state(events)
  const details = createDetails().values
  const theme = createTheme('midnight', { capability: 'truecolor' })

  for (const width of [32, 44, 58, 80, 81, 120]) {
    for (const processStyle of [1, 2, 3]) {
      const units = buildUnits(st, { width, details, theme, capability: 'truecolor', processStyle, anchor: 'e1' })
      const anchored = units.find(u => u.anchored)
      assert.ok(anchored, `style=${processStyle} w=${width} anchored`)
      for (const line of anchored.lines) {
        assert.ok(visibleWidth(line) <= width, `style=${processStyle} w=${width} overflow (${visibleWidth(line)}): ${stripAnsi(line)}`)
      }
    }

    const msgUnits = buildUnits(st, { width, details, theme, capability: 'truecolor', processStyle: 2, anchor: 'e3' })
    const anchoredMsg = msgUnits.find(u => u.anchored)
    assert.ok(anchoredMsg)
    for (const line of anchoredMsg.lines) {
      assert.ok(visibleWidth(line) <= width, `msg w=${width} overflow (${visibleWidth(line)}): ${stripAnsi(line)}`)
    }
  }
})

test('regression M2-r2: findToggleTarget skips assistant reasoning when details.reasoning is hidden', () => {
  const events = [
    { seq: 10, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 11, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
    {
      seq: 30,
      type: 'assistant/message',
      data: { message: { content: [{ type: 'reasoning', text: 'hidden chain of thought' }, { type: 'text', text: 'final answer' }] } },
    },
  ]
  const st = state(events)
  const hiddenDetails = createDetails({ reasoning: 'hidden' }).values

  // Unanchored: skips e30 hidden reasoning and picks process group e10
  assert.deepEqual(findToggleTarget(st, { details: hiddenDetails, processStyle: 2 }), { kind: 'process', id: 'e10' })
  // Anchored on e30: returns null instead of selecting hidden reasoning
  assert.equal(findToggleTarget(st, { anchor: 'e30', details: hiddenDetails, processStyle: 2 }), null)
  // In Style 1 with no process groups (only assistant message), returns null when reasoning is hidden
  const onlyMsg = state([events[2]])
  assert.equal(findToggleTarget(onlyMsg, { details: hiddenDetails, processStyle: 1 }), null)
})

test('toggleUnitFold and Ctrl+O cleanly reconcile member IDs and canonical group IDs across /fold and style switches', () => {
  const events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
    { seq: 3, type: 'tool/call', time: 1200, data: { callId: 'c2', name: 'read_file', arguments: { path: 'b.mjs' } } },
    { seq: 4, type: 'tool/result', time: 1300, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: 'ok2' }] } } },
  ]
  const st = state(events)
  const details = createDetails().values

  // Style 1/3 lastVisibleUnitId picks last individual unit 'e3', whereas Style 2 picks group 'e1'
  assert.equal(lastVisibleUnitId(st, { details, processStyle: 1 }), 'e3')
  assert.equal(lastVisibleUnitId(st, { details, processStyle: 3 }), 'e3')
  assert.equal(lastVisibleUnitId(st, { details, processStyle: 2 }), 'e1')

  // Folding a member ID ('e3' from Style 1 /fold or anchored) then toggling via Ctrl+O in Style 2 unfolds cleanly
  const input = new EventEmitter()
  const ui = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, folded: createFoldState({ e3: 'collapse' }), anchor: null }
  const pane = { state: st, extra: { note: '', queueSize: 0, running: false, connected: true }, scroll: 0 }
  const panes = createPaneManager({ initialPanes: [pane] })
  const keymap = createKeymap()
  const appearance = createAppearanceStore({ config: { processStyle: 2 } })
  const layers = createLayers()
  const bottom = createBottom({ layers, keymap, state: ui })
  const detach = attachKeys({
    panes, ui, keymap, layers, appearance, bottom,
    toast: { show: () => {} },
    refreshCompletions: () => {}, redraw: () => {}, requestRedraw: () => {},
    noteTimer: () => {}, restore: () => {}, onExit: () => {},
    submit: async () => {}, cancel: async () => {}, scrollBy: () => {}, moveAnchor: () => null,
  }, input)

  input.emit('data', '\x0f') // Ctrl+O in Style 2 clears 'e3' and unfolds canonical 'e1'
  assert.equal(ui.folded.has('e3'), false)
  assert.equal(ui.folded.get('e1'), 'expand')
  assert.equal(buildUnits(st, { width: 80, details, processStyle: 2, folded: ui.folded })[0].collapsed, false)

  // Anchored member ID 'e3' in Style 2 collapses canonical group 'e1', and Ctrl+O unfolds it again
  const foldedRes = toggleUnitFold(ui.folded, st, 'e3', { details, processStyle: 2 })
  assert.deepEqual(foldedRes, { id: 'e1', folded: true })
  assert.equal(ui.folded.size, 0)
  input.emit('data', '\x0f')
  assert.equal(ui.folded.get('e1'), 'expand')
  detach()
})

test('whitespace-only or control-only streaming reasoning renders no thinking header across Styles 1/2/3 and does not hijack findToggleTarget', () => {
  const details = createDetails().values
  const events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
  ]

  for (const reasoning of ['   \n\t  ', '\x1b[31m\x1b[0m   ']) {
    const st = state(events, {
      streaming: new Map([['a1', { done: false, text: 'streaming reply', reasoning }]]),
    })
    for (const processStyle of [1, 2, 3]) {
      const units = buildUnits(st, { width: 80, details, theme: null, processStyle })
      const streamUnit = units.find(u => u.id === 'stream')
      assert.ok(streamUnit)
      assert.equal(Boolean(streamUnit.hasReasoning), false, `style=${processStyle}`)
      const plain = streamUnit.lines.map(stripAnsi).join('\n')
      assert.equal(plain.includes(S.reasoning), false, `style=${processStyle}`)
      assert.equal(plain.includes('THINK'), false, `style=${processStyle}`)
      assert.ok(plain.includes('streaming reply'))
    }
    assert.deepEqual(findToggleTarget(st, { details, processStyle: 2 }), { kind: 'process', id: 'e1' })
    assert.equal(findToggleTarget(state([], {
      streaming: new Map([['a1', { done: false, text: 'streaming reply', reasoning }]]),
    }), { details, processStyle: 1 }), null)
  }
})

test('non-string streaming reasoning (0, false, {}) never renders thinking block while valid string "0" does; multi-entry stream latches streamHasReasoning', () => {
  const details = createDetails().values
  const events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
  ]

  for (const reasoning of [0, false, {}]) {
    for (const text of ['', 'reply']) {
      const st = state(events, {
        streaming: new Map([['a1', { done: false, text, reasoning }]]),
      })
      for (const processStyle of [1, 2, 3]) {
        const units = buildUnits(st, { width: 80, details, theme: null, processStyle })
        const streamUnit = units.find(u => u.id === 'stream')
        if (text === '') {
          assert.equal(streamUnit, undefined, `style=${processStyle} reasoning=${String(reasoning)}`)
        } else {
          assert.ok(streamUnit)
          assert.equal(Boolean(streamUnit.hasReasoning), false, `style=${processStyle}`)
          const plain = streamUnit.lines.map(stripAnsi).join('\n')
          assert.equal(plain.includes(S.reasoning), false, `style=${processStyle}`)
          assert.equal(plain.includes('THINK'), false, `style=${processStyle}`)
          assert.ok(plain.includes('reply'))
        }
      }
      assert.deepEqual(findToggleTarget(st, { details, processStyle: 2 }), { kind: 'process', id: 'e1' })
      assert.equal(findToggleTarget(state([], {
        streaming: new Map([['a1', { done: false, text, reasoning }]]),
      }), { details, processStyle: 1 }), null)
    }
  }

  // Valid string '0' IS rendered as thinking
  const strZero = state([], {
    streaming: new Map([['a1', { done: false, text: '', reasoning: '0' }]]),
  })
  const strZeroUnits = buildUnits(strZero, { width: 80, details, theme: null, processStyle: 2 })
  assert.equal(strZeroUnits[0]?.hasReasoning, true)
  assert.deepEqual(findToggleTarget(strZero, { details, processStyle: 2 }), { kind: 'thinking', id: 'stream' })

  // Multi-entry streaming preserves streamHasReasoning when a later entry has non-string/control-only reasoning
  const multi = state([], {
    streaming: new Map([
      ['a1', { done: false, text: '', reasoning: 'step 1' }],
      ['a2', { done: false, text: 'answer', reasoning: 0 }],
      ['a3', { done: false, text: '', reasoning: '\x1b[31m\x1b[0m' }],
    ]),
  })
  const multiUnits = buildUnits(multi, { width: 80, details, theme: null, processStyle: 2 })
  assert.equal(multiUnits[0]?.hasReasoning, true)
  assert.deepEqual(findToggleTarget(multi, { details, processStyle: 2 }), { kind: 'thinking', id: 'stream' })
})

test('committed assistant/message with control-only or non-string reasoning/text avoids TypeError, skips hasReasoning, and omits leading blank line', () => {
  const details = createDetails().values
  const prior = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
  ]
  const ansiMsg = {
    seq: 3,
    type: 'assistant/message',
    data: { message: { content: [{ type: 'reasoning', text: '\x1b[31m\x1b[0m   ' }, { type: 'text', text: 'Answer' }] } },
  }
  const stWithPrior = state([...prior, ansiMsg])
  const stOnlyAnsi = state([ansiMsg])

  for (const processStyle of [1, 2, 3]) {
    const units = buildUnits(stOnlyAnsi, { width: 80, details, theme: null, processStyle })
    assert.equal(units.length, 1)
    assert.equal(Boolean(units[0].hasReasoning), false, `style=${processStyle}`)
    assert.ok(stripAnsi(units[0].lines[0]).includes('Answer'), `style=${processStyle}: ${JSON.stringify(units[0].lines)}`)
    assert.equal(findToggleTarget(stOnlyAnsi, { details, processStyle }), null)
  }
  assert.deepEqual(findToggleTarget(stWithPrior, { details, processStyle: 2 }), { kind: 'process', id: 'e1' })

  const numState = state([
    {
      seq: 1,
      type: 'assistant/message',
      data: { message: { content: [{ type: 'reasoning', text: 0 }, { type: 'text', text: 0 }] } },
    },
  ])
  const numUnits = buildUnits(numState, { width: 80, details, theme: null, processStyle: 2 })
  assert.equal(numUnits.length, 1)
  assert.deepEqual(numUnits[0].lines, [])
  assert.equal(Boolean(numUnits[0].hasReasoning), false)
  assert.equal(findToggleTarget(numState, { details, processStyle: 2 }), null)
})

test('regression BUG-T3-3: manually folding a running Style 2 process group keeps it collapsed when settled, and toggling back open still works', () => {
  const details = createDetails().values
  const st = createSessionState()
  st.ingest({
    type: 'snapshot',
    cursor: 2,
    hasMore: false,
    records: [
      { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'run' }] } } },
      { event: { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'bash', arguments: { command: 'sleep 1' } } } },
    ],
  })
  const folded = createFoldState()

  // Running group starts expanded
  const runningBefore = buildUnits(st, { width: 80, details, theme: null, processStyle: 2, folded })
  const grpRunningBefore = runningBefore.find(u => u.id === 'e2')
  assert.equal(grpRunningBefore.hasPending, true)
  assert.equal(grpRunningBefore.collapsed, false)

  // Manual fold via toggleUnitFold while running
  const foldRes = toggleUnitFold(folded, st, 'e2', { details, processStyle: 2 })
  assert.deepEqual(foldRes, { id: 'e2', folded: true })
  const runningFolded = buildUnits(st, { width: 80, details, theme: null, processStyle: 2, folded })
  assert.equal(runningFolded.find(u => u.id === 'e2').collapsed, true)

  // tool/result arrives and settles the group -> MUST remain collapsed
  st.ingest({
    type: 'event',
    event: { seq: 3, type: 'tool/result', time: 1500, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'done' }] } } },
  })
  const settledUnits = buildUnits(st, { width: 80, details, theme: null, processStyle: 2, folded })
  const grpSettled = settledUnits.find(u => u.id === 'e2')
  assert.equal(grpSettled.hasPending, false)
  assert.equal(grpSettled.collapsed, true)

  // Toggling back open via toggleUnitFold expands it, and toggling again collapses it
  const reopenRes = toggleUnitFold(folded, st, 'e2', { details, processStyle: 2 })
  assert.deepEqual(reopenRes, { id: 'e2', folded: false })
  assert.equal(buildUnits(st, { width: 80, details, theme: null, processStyle: 2, folded }).find(u => u.id === 'e2').collapsed, false)

  toggleUnitFold(folded, st, 'e2', { details, processStyle: 2 })
  assert.equal(buildUnits(st, { width: 80, details, theme: null, processStyle: 2, folded }).find(u => u.id === 'e2').collapsed, true)

  // Direct FoldState({ e2: 'collapse' }) passed to buildUnits while running also stays collapsed upon settle
  const directStore = createSessionState()
  directStore.ingest({
    type: 'snapshot',
    cursor: 1,
    hasMore: false,
    records: [
      { event: { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c2', name: 'bash', arguments: { command: 'pwd' } } } },
    ],
  })
  const directFolded = createFoldState({ e2: 'collapse' })
  assert.equal(buildUnits(directStore, { width: 80, details, theme: null, processStyle: 2, folded: directFolded })[0].collapsed, true)
  directStore.ingest({
    type: 'event',
    event: { seq: 3, type: 'tool/result', time: 1200, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: '/tmp' }] } } },
  })
  assert.equal(buildUnits(directStore, { width: 80, details, theme: null, processStyle: 2, folded: directFolded })[0].collapsed, true)
})

test('Style 2 correlates job, subagent, approval, and tool pairs across intervening messages and invalidates cache', () => {
  const theme = createTheme('midnight', { capability: 'none' })
  const cache = createUnitCache()
  const details = createDetails().values
  const events = [
    { seq: 1, type: 'job/registered', time: 1000, data: { jobId: 'j1', label: 'build-job', command: 'npm run build' } },
    { seq: 2, type: 'subagent/start', time: 1200, data: { subagentId: 'sa1', name: 'auditor' } },
    { seq: 3, type: 'approval/asked', time: 1300, data: { id: 'ap1', toolName: 'bash', reason: 'run check' } },
    { seq: 4, type: 'assistant/message', time: 2000, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Started background tasks.' }] } } },
    { seq: 5, type: 'job/settled', time: 5000, data: { jobId: 'j1', label: 'build-job', status: 'succeeded' } },
    { seq: 6, type: 'user/message', time: 5100, data: { role: 'user', content: [{ type: 'text', text: 'Continue' }] } },
    { seq: 7, type: 'subagent/end', time: 6200, data: { subagentId: 'sa1', name: 'auditor' } },
    { seq: 8, type: 'approval/decided', time: 7300, data: { id: 'ap1', outcome: 'allowed-once' } },
  ]
  const units = buildUnits({ events, streaming: new Map() }, { width: 80, details, theme, processStyle: 2, cache })
  const firstGroup = units[0]
  assert.equal(firstGroup.hasPending, false)
  assert.equal(firstGroup.collapsed, true)
  const firstGroupText = firstGroup.lines.map(stripAnsi).join('\n')
  assert.doesNotMatch(firstGroupText, /进行中|待审批|等待工具授权/, 'Settled lifecycle items must not remain pending in earlier Style 2 group')

  // Expanding the earlier group shows settled durations for all three items
  const expanded = buildUnits({ events, streaming: new Map() }, { width: 80, details, theme, processStyle: 2, cache, folded: createFoldState({ e1: 'expand' }) })
  const expandedText = expanded[0].lines.map(stripAnsi).join('\n')
  assert.match(expandedText, /4\.0s/)
  assert.match(expandedText, /5\.0s/)
  assert.match(expandedText, /已允许（本次）/)

  // Modifying a paired cross-group outcome invalidates cached earlier group
  const updatedEvents = events.map(e => (e.seq === 8 ? { ...e, time: 7500, data: { id: 'ap1', outcome: 'rejected' } } : e))
  const updated = buildUnits({ events: updatedEvents, streaming: new Map() }, { width: 80, details, theme, processStyle: 2, cache })
  assert.match(stripAnsi(updated[0].lines.join('\n')), /1 失败/, 'Cache invalidates when cross-group decision updates')
})

test('Style 2 cross-group correlation does not emit duplicate process groups for settled job/subagent/approval/tool while preserving orphaned completions', () => {
  const details = createDetails().values
  const theme = createTheme('midnight', { capability: 'none' })
  const cases = [
    [
      { seq: 1, type: 'job/registered', time: 1000, data: { jobId: 'j1', label: 'build-job', kind: 'job' } },
      { seq: 2, type: 'assistant/message', time: 1500, data: { message: { content: [{ type: 'text', text: 'Working' }] } } },
      { seq: 3, type: 'job/settled', time: 5000, data: { jobId: 'j1', label: 'build-job', kind: 'job' } },
      { seq: 4, type: 'assistant/message', time: 5500, data: { message: { content: [{ type: 'text', text: 'Done' }] } } },
    ],
    [
      { seq: 1, type: 'subagent/start', time: 1000, data: { subagentId: 'sa1', name: 'auditor' } },
      { seq: 2, type: 'assistant/message', time: 1500, data: { message: { content: [{ type: 'text', text: 'Working' }] } } },
      { seq: 3, type: 'subagent/end', time: 4000, data: { subagentId: 'sa1', name: 'auditor' } },
      { seq: 4, type: 'assistant/message', time: 4500, data: { message: { content: [{ type: 'text', text: 'Done' }] } } },
    ],
    [
      { seq: 1, type: 'approval/asked', time: 1000, data: { id: 'ap1', toolName: 'bash', reason: 'run' } },
      { seq: 2, type: 'assistant/message', time: 1500, data: { message: { content: [{ type: 'text', text: 'Waiting' }] } } },
      { seq: 3, type: 'approval/decided', time: 2000, data: { id: 'ap1', outcome: 'allowed-once' } },
      { seq: 4, type: 'assistant/message', time: 2500, data: { message: { content: [{ type: 'text', text: 'Done' }] } } },
    ],
    [
      { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
      { seq: 2, type: 'assistant/message', time: 1200, data: { message: { content: [{ type: 'text', text: 'Reading' }] } } },
      { seq: 3, type: 'tool/result', time: 1500, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 4, type: 'assistant/message', time: 1800, data: { message: { content: [{ type: 'text', text: 'Done' }] } } },
    ],
  ]

  for (const events of cases) {
    const units = buildUnits({ events, streaming: new Map() }, { width: 80, details, theme, processStyle: 2 })
    const visibleProcess = units.filter(u => u.kind === 'process' && u.lines.length > 0)
    assert.equal(
      visibleProcess.length,
      1,
      `Expected 1 process group for ${events[0].type}, got ${visibleProcess.length}: ${JSON.stringify(visibleProcess.map(u => u.lines.map(stripAnsi)))}`,
    )
    const msgDone = units.find(u => u.id === 'e4')
    assert.deepEqual(msgDone.lines.map(stripAnsi), ['  Done'], 'absorbed completion must not leave stray blank separator before next assistant message')
  }

  // Genuinely orphaned completions (no prior start event) still render, and prepending start invalidates cache
  const cache = createUnitCache()
  const st = createSessionState()
  st.ingest({
    type: 'snapshot',
    cursor: 3,
    hasMore: false,
    records: [
      { seq: 2, type: 'assistant/message', time: 1500, data: { message: { content: [{ type: 'text', text: 'Prior' }] } } },
      { seq: 3, type: 'job/settled', time: 5000, data: { jobId: 'j-orphan', label: 'orphan-job', kind: 'job' } },
    ],
  })
  const orphanUnits = buildUnits(st, { width: 80, details, theme, processStyle: 2, cache })
  assert.equal(orphanUnits.filter(u => u.kind === 'process' && u.lines.length > 0).length, 1)

  st.prepend([{ seq: 1, type: 'job/registered', time: 1000, data: { jobId: 'j-orphan', label: 'orphan-job', kind: 'job' } }])
  const pairedUnits = buildUnits(st, { width: 80, details, theme, processStyle: 2, cache })
  assert.equal(pairedUnits.filter(u => u.kind === 'process' && u.lines.length > 0).length, 1)
  assert.equal(pairedUnits.find(u => u.id === 'e3').lines.length, 0)
})

test('toggleThinkingFold targets active or latest streaming entry when earlier attempt already toggled', () => {
  const details = createDetails().values

  // Mode A: attempt 1 collapsed while active -> text arrived -> attempt 2 starts active thinking -> Ctrl+O must collapse attempt 2
  const stA = createSessionState()
  const foldedA = createFoldState()
  stA.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'a1', turn: 1, chunk: { type: 'reasoning-delta', text: 'first summary\nfirst body' } },
  })
  toggleThinkingFold(foldedA, stA, 'stream', { details, processStyle: 2 })
  stA.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'a1', turn: 1, chunk: { type: 'text-delta', text: 'first answer' } },
  })
  stA.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'a2', turn: 1, chunk: { type: 'reasoning-delta', text: 'second summary\nsecond body' } },
  })

  toggleThinkingFold(foldedA, stA, 'stream', { details, processStyle: 2 })
  const outA = buildUnits(stA, { width: 80, details, theme: null, processStyle: 2, folded: foldedA })
    .find(u => u.id === 'stream').lines.map(stripAnsi).join('\n')
  assert.doesNotMatch(outA, /first body/, 'Attempt 1 must stay collapsed')
  assert.doesNotMatch(outA, /second body/, 'Ctrl+O during active Attempt 2 thinking must collapse Attempt 2')

  // Mode B: attempt 1 expanded post-thinking -> attempt 2 starts active thinking -> Ctrl+O collapses attempt 2 without collapsing attempt 1
  const stB = createSessionState()
  const foldedB = createFoldState()
  stB.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'a1', turn: 1, chunk: { type: 'reasoning-delta', text: 'first summary\nfirst body' } },
  })
  stB.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'a1', turn: 1, chunk: { type: 'text-delta', text: 'first answer' } },
  })
  toggleThinkingFold(foldedB, stB, 'stream', { details, processStyle: 2 }) // expand attempt 1 post-thinking
  stB.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'a2', turn: 1, chunk: { type: 'reasoning-delta', text: 'second summary\nsecond body' } },
  })
  toggleThinkingFold(foldedB, stB, 'stream', { details, processStyle: 2 }) // collapse active attempt 2
  const outB = buildUnits(stB, { width: 80, details, theme: null, processStyle: 2, folded: foldedB })
    .find(u => u.id === 'stream').lines.map(stripAnsi).join('\n')
  assert.match(outB, /first body/, 'Attempt 1 previously expanded post-thinking must remain expanded')
  assert.doesNotMatch(outB, /second body/, 'Active Attempt 2 must collapse on Ctrl+O')
})

test('collapsing active streaming thinking in Style 2 stays collapsed across Styles 1 and 3 (active and post-thinking) and expands cleanly on toggle', () => {
  const details = createDetails().values
  const st = createSessionState({ now: () => 1000 })
  st.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', turn: 1, startedAt: 1000 } })
  st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: 'thought summary\nsecret body line' } } })

  const folded = createFoldState()
  toggleThinkingFold(folded, st, 'stream', { processStyle: 2, details })

  const s2Active = stripAnsi(buildUnits(st, { width: 80, details, processStyle: 2, folded })[0].lines.join('\n'))
  assert.doesNotMatch(s2Active, /secret body line/)

  // Switching to Style 1 or Style 3 while still actively thinking must remain collapsed
  const s1Active = stripAnsi(buildUnits(st, { width: 80, details, processStyle: 1, folded })[0].lines.join('\n'))
  assert.doesNotMatch(s1Active, /secret body line/, 'Collapsed streaming thinking must not pop open in Style 1')

  const s3Active = stripAnsi(buildUnits(st, { width: 80, details, processStyle: 3, folded })[0].lines.join('\n'))
  assert.doesNotMatch(s3Active, /secret body line/, 'Collapsed streaming thinking must not pop open in Style 3')

  // Toggling open in Style 1 while active expands across Style 1/2/3, and toggling again recollapses
  toggleThinkingFold(folded, st, 'stream', { processStyle: 1, details })
  assert.match(stripAnsi(buildUnits(st, { width: 80, details, processStyle: 1, folded })[0].lines.join('\n')), /secret body line/)
  assert.match(stripAnsi(buildUnits(st, { width: 80, details, processStyle: 2, folded })[0].lines.join('\n')), /secret body line/)
  toggleThinkingFold(folded, st, 'stream', { processStyle: 2, details })
  assert.doesNotMatch(stripAnsi(buildUnits(st, { width: 80, details, processStyle: 3, folded })[0].lines.join('\n')), /secret body line/)

  // Receiving text-delta keeps it collapsed in Styles 1, 2, and 3; toggling in Style 1/3 expands cleanly
  st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'Answer' } } })
  for (const processStyle of [1, 2, 3]) {
    const post = stripAnsi(buildUnits(st, { width: 80, details, processStyle, folded })[0].lines.join('\n'))
    assert.doesNotMatch(post, /secret body line/, `Collapsed streaming thinking must stay collapsed in Style ${processStyle} post-thinking`)
  }

  toggleThinkingFold(folded, st, 'stream', { processStyle: 1, details })
  const s1Expanded = stripAnsi(buildUnits(st, { width: 80, details, processStyle: 1, folded })[0].lines.join('\n'))
  assert.match(s1Expanded, /secret body line/, 'Ctrl+O in Style 1 should expand previously collapsed thinking')
  toggleThinkingFold(folded, st, 'stream', { processStyle: 3, details })
  const s3Recollapsed = stripAnsi(buildUnits(st, { width: 80, details, processStyle: 3, folded })[0].lines.join('\n'))
  assert.doesNotMatch(s3Recollapsed, /secret body line/, 'Ctrl+O in Style 3 should recollapse expanded post-thinking')
})

test('expanding active streaming thinking in Style 1 or Style 3 stays expanded when switching to Style 2 and supports post-switch Ctrl+O recollapse', () => {
  const details = createDetails().values

  // Style 1 -> expand active thinking -> switch to Style 2 -> stays expanded -> Ctrl+O recollapses
  const st1 = createSessionState({ now: () => 1000 })
  st1.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', turn: 1, startedAt: 1000 } })
  st1.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: 'thought summary\nbody line' } } })

  const ui1 = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, folded: createFoldState(), anchor: null }
  const input1 = new EventEmitter()
  const pane1 = { state: st1, extra: { note: '', queueSize: 0, running: false, connected: true }, scroll: 0 }
  const panes1 = createPaneManager({ initialPanes: [pane1] })
  const keymap = createKeymap()
  const appearance1 = createAppearanceStore({ config: { processStyle: 1 } })
  const detailsCtrl = appearance1.details
  const layers = createLayers()
  const bottom = createBottom({ layers, keymap, state: ui1 })
  const detach1 = attachKeys({
    panes: panes1, ui: ui1, keymap, layers, appearance: appearance1, bottom,
    toast: { show: () => {} },
    refreshCompletions: () => {}, redraw: () => {}, requestRedraw: () => {},
    noteTimer: () => {}, restore: () => {}, onExit: () => {},
    submit: async () => {}, cancel: async () => {}, scrollBy: () => {}, moveAnchor: () => null,
  }, input1)

  input1.emit('data', '\x0f') // Ctrl+O expands active thinking in Style 1
  const s1Active = stripAnsi(buildUnits(st1, { width: 80, details: detailsCtrl.values, processStyle: 1, folded: ui1.folded })[0].lines.join('\n'))
  assert.match(s1Active, /body line/)

  appearance1.setProcessStyle(2)
  const s2Active = stripAnsi(buildUnits(st1, { width: 80, details: detailsCtrl.values, processStyle: 2, folded: ui1.folded })[0].lines.join('\n'))
  assert.match(s2Active, /body line/, 'Expanded active thinking from Style 1 must remain expanded when switching to Style 2')

  input1.emit('data', '\x0f') // Post-switch Ctrl+O in Style 2 must recollapse it
  const s2Recollapsed = stripAnsi(buildUnits(st1, { width: 80, details: detailsCtrl.values, processStyle: 2, folded: ui1.folded })[0].lines.join('\n'))
  assert.doesNotMatch(s2Recollapsed, /body line/, 'Post-switch Ctrl+O in Style 2 must recollapse expanded active thinking')
  st1.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'Done' } } })
  const s1AfterText = stripAnsi(buildUnits(st1, { width: 80, details: detailsCtrl.values, processStyle: 1, folded: ui1.folded })[0].lines.join('\n'))
  assert.doesNotMatch(s1AfterText, /body line/, 'Recollapsed active thinking must stay collapsed after text-delta')
  detach1()

  // Style 3 -> expand active thinking -> switch to Style 2 -> stays expanded -> text-delta -> post-thinking toggle & /unfold reset
  const st3 = createSessionState({ now: () => 2000 })
  st3.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a3', turn: 1, startedAt: 2000 } })
  st3.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a3', chunk: { type: 'reasoning-delta', text: 's3 summary\ns3 body line' } } })

  const folded3 = createFoldState()
  toggleThinkingFold(folded3, st3, 'stream', { processStyle: 3, details })
  assert.match(stripAnsi(buildUnits(st3, { width: 80, details, processStyle: 3, folded: folded3 })[0].lines.join('\n')), /s3 body line/)
  assert.match(
    stripAnsi(buildUnits(st3, { width: 80, details, processStyle: 2, folded: folded3 })[0].lines.join('\n')),
    /s3 body line/,
    'Expanded active thinking from Style 3 must remain expanded when switching to Style 2',
  )

  st3.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a3', chunk: { type: 'text-delta', text: 'Reply' } } })
  assert.match(stripAnsi(buildUnits(st3, { width: 80, details, processStyle: 2, folded: folded3 })[0].lines.join('\n')), /s3 body line/)
  toggleThinkingFold(folded3, st3, 'stream', { processStyle: 2, details })
  assert.doesNotMatch(stripAnsi(buildUnits(st3, { width: 80, details, processStyle: 2, folded: folded3 })[0].lines.join('\n')), /s3 body line/)

  // /unfold clears folded and prunes any overrides cleanly
  const stUnfold = createSessionState({ now: () => 3000 })
  stUnfold.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'au', turn: 1, startedAt: 3000 } })
  stUnfold.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'au', chunk: { type: 'reasoning-delta', text: 'u summary\nu body' } } })
  const foldedUnfold = createFoldState()
  toggleThinkingFold(foldedUnfold, stUnfold, 'stream', { processStyle: 2, details })
  assert.doesNotMatch(stripAnsi(buildUnits(stUnfold, { width: 80, details, processStyle: 2, folded: foldedUnfold })[0].lines.join('\n')), /u body/)
  foldedUnfold.clear()
  assert.match(stripAnsi(buildUnits(stUnfold, { width: 80, details, processStyle: 2, folded: foldedUnfold })[0].lines.join('\n')), /u body/)
  assert.doesNotMatch(stripAnsi(buildUnits(stUnfold, { width: 80, details, processStyle: 1, folded: foldedUnfold })[0].lines.join('\n')), /u body/)
})

test('expanding active streaming thinking in Style 1 or Style 3 summary stays expanded across /details reasoning full and Style 2 summary, and toggles back cleanly', () => {
  const renderStream = (st, { processStyle = 2, reasoning = 'summary', folded = null } = {}) =>
    buildUnits(st, {
      width: 100,
      details: { reasoning },
      theme: null,
      processStyle,
      folded,
      now: 2500,
      spin: 0,
    }).find(u => u.id === 'stream')?.lines.map(stripAnsi).join('\n') ?? ''

  // Style 1 summary -> expand -> Style 1 full -> Style 2 summary -> Style 3 summary -> toggle back in full
  const st1 = createSessionState({ now: () => 1000 })
  st1.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', turn: 1, startedAt: 1000 } })
  st1.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: 'thought summary\nsecret body line' } } })
  const folded1 = createFoldState()

  assert.equal(renderStream(st1, { processStyle: 1, reasoning: 'summary', folded: folded1 }).includes('secret body line'), false)
  toggleThinkingFold(folded1, st1, 'stream', { processStyle: 1, details: { reasoning: 'summary' } })
  assert.equal(renderStream(st1, { processStyle: 1, reasoning: 'summary', folded: folded1 }).includes('secret body line'), true)

  const inS1Full = renderStream(st1, { processStyle: 1, reasoning: 'full', folded: folded1 })
  assert.equal(inS1Full.includes('secret body line'), true, 'switching reasoning summary -> full in Style 1 must not collapse expanded thinking')
  const inS2Summary = renderStream(st1, { processStyle: 2, reasoning: 'summary', folded: folded1 })
  assert.equal(inS2Summary.includes('secret body line'), true, 'switching to Style 2 summary must preserve expanded thinking')
  const inS3Summary = renderStream(st1, { processStyle: 3, reasoning: 'summary', folded: folded1 })
  assert.equal(inS3Summary.includes('secret body line'), true, 'switching to Style 3 summary must preserve expanded thinking')

  // Post-switch toggle back in full mode recollapses across all styles and both reasoning modes
  toggleThinkingFold(folded1, st1, 'stream', { processStyle: 1, details: { reasoning: 'full' } })
  for (const processStyle of [1, 2, 3]) {
    for (const reasoning of ['summary', 'full']) {
      assert.equal(
        renderStream(st1, { processStyle, reasoning, folded: folded1 }).includes('secret body line'),
        false,
        `recollapsed active thinking should stay collapsed in Style ${processStyle} (${reasoning})`,
      )
    }
  }

  // Style 3 summary -> expand -> Style 3 full -> toggle back -> text-delta post-thinking stability
  const st3 = createSessionState({ now: () => 2000 })
  st3.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a3', turn: 1, startedAt: 2000 } })
  st3.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a3', chunk: { type: 'reasoning-delta', text: 's3 summary\ns3 secret body' } } })
  const folded3 = createFoldState()

  assert.equal(renderStream(st3, { processStyle: 3, reasoning: 'summary', folded: folded3 }).includes('s3 secret body'), false)
  toggleThinkingFold(folded3, st3, 'stream', { processStyle: 3, details: { reasoning: 'summary' } })
  assert.equal(renderStream(st3, { processStyle: 3, reasoning: 'summary', folded: folded3 }).includes('s3 secret body'), true)
  assert.equal(renderStream(st3, { processStyle: 3, reasoning: 'full', folded: folded3 }).includes('s3 secret body'), true)
  assert.equal(renderStream(st3, { processStyle: 2, reasoning: 'summary', folded: folded3 }).includes('s3 secret body'), true)

  toggleThinkingFold(folded3, st3, 'stream', { processStyle: 3, details: { reasoning: 'full' } })
  assert.equal(renderStream(st3, { processStyle: 3, reasoning: 'full', folded: folded3 }).includes('s3 secret body'), false)

  st3.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a3', chunk: { type: 'text-delta', text: 'Final answer' } } })
  for (const processStyle of [1, 2, 3]) {
    assert.equal(
      renderStream(st3, { processStyle, reasoning: 'summary', folded: folded3 }).includes('s3 secret body'),
      false,
      `post-thinking should stay collapsed in Style ${processStyle} summary`,
    )
    assert.equal(
      renderStream(st3, { processStyle, reasoning: 'full', folded: folded3 }).includes('s3 secret body'),
      false,
      `post-thinking should stay collapsed in Style ${processStyle} full`,
    )
  }
})

test('collapsing active or post-thinking streaming reasoning in full mode stays collapsed across /details reasoning summary and Styles 1/2/3, and toggles back cleanly', () => {
  const renderStream = (st, { processStyle = 2, reasoning = 'summary', folded = null } = {}) =>
    buildUnits(st, {
      width: 100,
      details: { reasoning },
      theme: null,
      processStyle,
      folded,
      now: 2500,
      spin: 0,
    }).find(u => u.id === 'stream')?.lines.map(stripAnsi).join('\n') ?? ''

  // Active thinking in Style 1 full -> collapse -> switch summary across Styles 1/2/3 -> toggle open in summary
  const st1 = createSessionState({ now: () => 1000 })
  st1.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', turn: 1, startedAt: 1000 } })
  st1.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: 'thought summary\nsecret body line' } } })
  const folded1 = createFoldState()

  assert.equal(renderStream(st1, { processStyle: 1, reasoning: 'full', folded: folded1 }).includes('secret body line'), true)
  toggleThinkingFold(folded1, st1, 'stream', { processStyle: 1, details: { reasoning: 'full' } })
  assert.equal(renderStream(st1, { processStyle: 1, reasoning: 'full', folded: folded1 }).includes('secret body line'), false)

  for (const processStyle of [1, 2, 3]) {
    assert.equal(
      renderStream(st1, { processStyle, reasoning: 'summary', folded: folded1 }).includes('secret body line'),
      false,
      `switching full -> summary must keep collapsed thinking collapsed in Style ${processStyle}`,
    )
  }

  // Post-switch toggle back open in Style 1 summary stays open across Styles 1/2/3 and full mode
  toggleThinkingFold(folded1, st1, 'stream', { processStyle: 1, details: { reasoning: 'summary' } })
  assert.equal(renderStream(st1, { processStyle: 1, reasoning: 'summary', folded: folded1 }).includes('secret body line'), true)
  assert.equal(renderStream(st1, { processStyle: 1, reasoning: 'full', folded: folded1 }).includes('secret body line'), true)
  assert.equal(renderStream(st1, { processStyle: 2, reasoning: 'summary', folded: folded1 }).includes('secret body line'), true)
  assert.equal(renderStream(st1, { processStyle: 3, reasoning: 'summary', folded: folded1 }).includes('secret body line'), true)

  // Style 3 active collapse in full mode -> summary stays collapsed -> text-delta post-thinking stability -> toggle open in summary
  const st3 = createSessionState({ now: () => 2000 })
  st3.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a3', turn: 1, startedAt: 2000 } })
  st3.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a3', chunk: { type: 'reasoning-delta', text: 's3 summary\ns3 secret body' } } })
  const folded3 = createFoldState()

  toggleThinkingFold(folded3, st3, 'stream', { processStyle: 3, details: { reasoning: 'full' } })
  assert.equal(renderStream(st3, { processStyle: 3, reasoning: 'summary', folded: folded3 }).includes('s3 secret body'), false)

  st3.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a3', chunk: { type: 'text-delta', text: 'Reply' } } })
  for (const processStyle of [1, 2, 3]) {
    assert.equal(renderStream(st3, { processStyle, reasoning: 'summary', folded: folded3 }).includes('s3 secret body'), false)
    assert.equal(renderStream(st3, { processStyle, reasoning: 'full', folded: folded3 }).includes('s3 secret body'), false)
  }

  toggleThinkingFold(folded3, st3, 'stream', { processStyle: 3, details: { reasoning: 'summary' } })
  assert.equal(renderStream(st3, { processStyle: 3, reasoning: 'summary', folded: folded3 }).includes('s3 secret body'), true)

  // Post-thinking collapse in Style 2 full stays collapsed when switching to summary across Styles 1/2/3
  const stPost = createSessionState({ now: () => 3000 })
  stPost.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'ap', turn: 1, startedAt: 3000 } })
  stPost.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'ap', chunk: { type: 'reasoning-delta', text: 'post summary\npost body' } } })
  stPost.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'ap', chunk: { type: 'text-delta', text: 'Done' } } })
  const foldedPost = createFoldState()

  assert.equal(renderStream(stPost, { processStyle: 2, reasoning: 'full', folded: foldedPost }).includes('post body'), true)
  toggleThinkingFold(foldedPost, stPost, 'stream', { processStyle: 2, details: { reasoning: 'full' } })
  for (const processStyle of [1, 2, 3]) {
    assert.equal(renderStream(stPost, { processStyle, reasoning: 'full', folded: foldedPost }).includes('post body'), false)
    assert.equal(renderStream(stPost, { processStyle, reasoning: 'summary', folded: foldedPost }).includes('post body'), false)
  }
  toggleThinkingFold(foldedPost, stPost, 'stream', { processStyle: 2, details: { reasoning: 'full' } })
  assert.equal(renderStream(stPost, { processStyle: 2, reasoning: 'full', folded: foldedPost }).includes('post body'), true)
})

test('post-thinking and post-text-delta expanded streaming reasoning stays expanded when switching /details reasoning summary -> full across Styles 1/2/3', () => {
  const renderStream = (st, { processStyle = 2, reasoning = 'summary', folded = null } = {}) =>
    buildUnits(st, {
      width: 100,
      details: { reasoning },
      theme: null,
      processStyle,
      folded,
      now: 2500,
      spin: 0,
    }).find(u => u.id === 'stream')?.lines.map(stripAnsi).join('\n') ?? ''

  // Case 1: Post-thinking expand in summary (Styles 1/2/3) -> switch /details reasoning full -> stays expanded + post-switch toggle collapses cleanly
  for (const startStyle of [1, 2, 3]) {
    const st = createSessionState({ now: () => 1000 })
    st.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'c1-' + startStyle, turn: 1, startedAt: 1000 } })
    st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'c1-' + startStyle, chunk: { type: 'reasoning-delta', text: 'sum\nc1 body' } } })
    st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'c1-' + startStyle, chunk: { type: 'text-delta', text: 'Answer' } } })
    const folded = createFoldState()

    assert.equal(renderStream(st, { processStyle: startStyle, reasoning: 'summary', folded }).includes('c1 body'), false)
    toggleThinkingFold(folded, st, 'stream', { processStyle: startStyle, details: { reasoning: 'summary' } })
    assert.equal(renderStream(st, { processStyle: startStyle, reasoning: 'summary', folded }).includes('c1 body'), true)

    for (const checkStyle of [1, 2, 3]) {
      assert.equal(
        renderStream(st, { processStyle: checkStyle, reasoning: 'full', folded }).includes('c1 body'),
        true,
        `Case 1: Style ${startStyle} post-thinking expand must stay open in Style ${checkStyle} full`,
      )
    }

    toggleThinkingFold(folded, st, 'stream', { processStyle: startStyle, details: { reasoning: 'full' } })
    for (const checkStyle of [1, 2, 3]) {
      assert.equal(renderStream(st, { processStyle: checkStyle, reasoning: 'full', folded }).includes('c1 body'), false)
      assert.equal(renderStream(st, { processStyle: checkStyle, reasoning: 'summary', folded }).includes('c1 body'), false)
    }
  }

  // Case 2: Active expand in Style 1/3 summary -> text-delta arrives -> render in summary -> switch /details reasoning full -> stays expanded
  for (const startStyle of [1, 3]) {
    const st = createSessionState({ now: () => 2000 })
    st.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'c2-' + startStyle, turn: 1, startedAt: 2000 } })
    st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'c2-' + startStyle, chunk: { type: 'reasoning-delta', text: 'sum\nc2 body' } } })
    const folded = createFoldState()

    toggleThinkingFold(folded, st, 'stream', { processStyle: startStyle, details: { reasoning: 'summary' } })
    assert.equal(renderStream(st, { processStyle: startStyle, reasoning: 'summary', folded }).includes('c2 body'), true)

    st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'c2-' + startStyle, chunk: { type: 'text-delta', text: 'Answer' } } })
    assert.equal(renderStream(st, { processStyle: startStyle, reasoning: 'summary', folded }).includes('c2 body'), true)

    for (const checkStyle of [1, 2, 3]) {
      assert.equal(
        renderStream(st, { processStyle: checkStyle, reasoning: 'full', folded }).includes('c2 body'),
        true,
        `Case 2: Style ${startStyle} active expand + text-delta must stay open in Style ${checkStyle} full`,
      )
    }

    toggleThinkingFold(folded, st, 'stream', { processStyle: startStyle, details: { reasoning: 'full' } })
    assert.equal(renderStream(st, { processStyle: startStyle, reasoning: 'full', folded }).includes('c2 body'), false)
  }

  // Case 3: Collapse active thinking in full -> switch summary -> text-delta arrives -> toggle open in summary -> switch back to full -> stays expanded
  for (const startStyle of [1, 2, 3]) {
    const st = createSessionState({ now: () => 3000 })
    st.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'c3-' + startStyle, turn: 1, startedAt: 3000 } })
    st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'c3-' + startStyle, chunk: { type: 'reasoning-delta', text: 'sum\nc3 body' } } })
    const folded = createFoldState()

    toggleThinkingFold(folded, st, 'stream', { processStyle: startStyle, details: { reasoning: 'full' } })
    assert.equal(renderStream(st, { processStyle: startStyle, reasoning: 'summary', folded }).includes('c3 body'), false)

    st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'c3-' + startStyle, chunk: { type: 'text-delta', text: 'Reply' } } })
    assert.equal(renderStream(st, { processStyle: startStyle, reasoning: 'summary', folded }).includes('c3 body'), false)

    toggleThinkingFold(folded, st, 'stream', { processStyle: startStyle, details: { reasoning: 'summary' } })
    assert.equal(renderStream(st, { processStyle: startStyle, reasoning: 'summary', folded }).includes('c3 body'), true)

    for (const checkStyle of [1, 2, 3]) {
      assert.equal(
        renderStream(st, { processStyle: checkStyle, reasoning: 'full', folded }).includes('c3 body'),
        true,
        `Case 3: Post-text toggle open in Style ${startStyle} summary must stay open when switching back to Style ${checkStyle} full`,
      )
    }
  }
})

test('expanding a settled Style 2 process group does not collapse the tool unit in Style 1 or Style 3, and toggling again folds across all styles', () => {
  const folded = createFoldState()
  const st = {
    events: [
      { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'edit_file', arguments: { file_path: 'a.js', old_string: 'old', new_string: 'new' } } },
      { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'edited a.js' }] } } },
    ],
    streaming: new Map(),
  }
  const details = { toolCall: 'line', toolResult: 'collapsed' }

  let u2 = buildUnits(st, { width: 120, details, processStyle: 2, folded })
  assert.equal(u2[0].collapsed, true)

  toggleUnitFold(folded, st, 'e1', { details, processStyle: 2 })
  u2 = buildUnits(st, { width: 120, details, processStyle: 2, folded })
  assert.equal(u2[0].collapsed, false)

  for (const style of [1, 3]) {
    const units = buildUnits(st, { width: 120, details, processStyle: style, folded })
    assert.equal(Boolean(units[0].folded), false, `Style ${style} must not collapse a process group expanded in Style 2`)
    assert.doesNotMatch(stripAnsi(units[0].lines.join('\n')), /已折叠/)
  }

  // Toggling again in Style 1/3 folds the unit across all styles, and /unfold (folded.clear()) restores defaults
  toggleUnitFold(folded, st, 'e1', { details, processStyle: 1 })
  for (const style of [1, 3]) {
    assert.equal(buildUnits(st, { width: 120, details, processStyle: style, folded })[0].folded, true)
  }
  assert.equal(buildUnits(st, { width: 120, details, processStyle: 2, folded })[0].collapsed, true)

  folded.clear()
  assert.equal(Boolean(buildUnits(st, { width: 120, details, processStyle: 1, folded })[0].folded), false)
  assert.equal(buildUnits(st, { width: 120, details, processStyle: 2, folded })[0].collapsed, true)
})

test('folding a tool unit in Style 1 or Style 3 keeps it collapsed in Style 2 and supports post-switch re-toggle across multi-event groups', () => {
  for (const startStyle of [1, 3]) {
    const folded = createFoldState()
    const st = {
      events: [
        { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { file_path: 'README.md' } } },
        { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'line1' }] } } },
      ],
      streaming: new Map(),
    }
    const details = { toolCall: 'line', toolResult: 'collapsed' }

    toggleUnitFold(folded, st, 'e1', { details, processStyle: startStyle })
    assert.equal(buildUnits(st, { width: 120, details, processStyle: startStyle, folded })[0].folded, true)

    const u2 = buildUnits(st, { width: 120, details, processStyle: 2, folded })
    assert.equal(u2[0].collapsed, true, `Style 2 must not pop open a unit folded in Style ${startStyle}`)

    // Post-switch re-toggle in Style 2 expands across all styles
    toggleUnitFold(folded, st, 'e1', { details, processStyle: 2 })
    assert.equal(buildUnits(st, { width: 120, details, processStyle: 2, folded })[0].collapsed, false)
    assert.equal(Boolean(buildUnits(st, { width: 120, details, processStyle: startStyle, folded })[0].folded), false)
  }

  // Multi-event Style 2 group (e1 covering seq 1..4) vs Style 1/3 unit IDs (e1, e3)
  const multi = {
    events: [
      { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { file_path: 'a.js' } } },
      { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok1' }] } } },
      { seq: 3, type: 'tool/call', time: 1200, data: { callId: 'c2', name: 'read_file', arguments: { file_path: 'b.js' } } },
      { seq: 4, type: 'tool/result', time: 1300, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: 'ok2' }] } } },
    ],
    streaming: new Map(),
  }
  const details = { toolCall: 'line', toolResult: 'collapsed' }
  const multiFolded = createFoldState()

  toggleUnitFold(multiFolded, multi, 'e3', { details, processStyle: 1 })
  assert.equal(buildUnits(multi, { width: 120, details, processStyle: 2, folded: multiFolded })[0].collapsed, true)
  toggleUnitFold(multiFolded, multi, 'e1', { details, processStyle: 2 })
  assert.equal(buildUnits(multi, { width: 120, details, processStyle: 2, folded: multiFolded })[0].collapsed, false)
  const s1After = buildUnits(multi, { width: 120, details, processStyle: 1, folded: multiFolded }).filter(u => u.lines.length > 0)
  assert.equal(s1After.every(u => !u.folded), true)
})

test('Style 2 collapsed/expanded process group state persists across /details toolResult collapsed <-> summary and toggles cleanly', () => {
  const st = {
    events: [
      { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { file_path: 'a.js' } } },
      { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'content' }] } } },
    ],
    streaming: new Map(),
  }

  const folded1 = createFoldState()
  toggleUnitFold(folded1, st, 'e1', { details: { toolCall: 'line', toolResult: 'summary' }, processStyle: 2 })
  assert.equal(buildUnits(st, { width: 120, details: { toolCall: 'line', toolResult: 'summary' }, processStyle: 2, folded: folded1 })[0].collapsed, true)
  assert.equal(
    buildUnits(st, { width: 120, details: { toolCall: 'line', toolResult: 'collapsed' }, processStyle: 2, folded: folded1 })[0].collapsed,
    true,
    'Collapsed Style 2 process group must stay collapsed when switching toolResult summary -> collapsed',
  )
  toggleUnitFold(folded1, st, 'e1', { details: { toolCall: 'line', toolResult: 'collapsed' }, processStyle: 2 })
  assert.equal(buildUnits(st, { width: 120, details: { toolCall: 'line', toolResult: 'collapsed' }, processStyle: 2, folded: folded1 })[0].collapsed, false)
  assert.equal(buildUnits(st, { width: 120, details: { toolCall: 'line', toolResult: 'summary' }, processStyle: 2, folded: folded1 })[0].collapsed, false)

  const folded2 = createFoldState()
  toggleUnitFold(folded2, st, 'e1', { details: { toolCall: 'line', toolResult: 'collapsed' }, processStyle: 2 })
  assert.equal(buildUnits(st, { width: 120, details: { toolCall: 'line', toolResult: 'collapsed' }, processStyle: 2, folded: folded2 })[0].collapsed, false)
  assert.equal(
    buildUnits(st, { width: 120, details: { toolCall: 'line', toolResult: 'summary' }, processStyle: 2, folded: folded2 })[0].collapsed,
    false,
    'Expanded Style 2 process group must stay expanded when switching toolResult collapsed -> summary',
  )
  toggleUnitFold(folded2, st, 'e1', { details: { toolCall: 'line', toolResult: 'summary' }, processStyle: 2 })
  assert.equal(buildUnits(st, { width: 120, details: { toolCall: 'line', toolResult: 'summary' }, processStyle: 2, folded: folded2 })[0].collapsed, true)
  assert.equal(buildUnits(st, { width: 120, details: { toolCall: 'line', toolResult: 'collapsed' }, processStyle: 2, folded: folded2 })[0].collapsed, true)
})

test('committed assistant reasoning expand/collapse persists across /details reasoning summary <-> full and toggles cleanly', () => {
  const st = {
    events: [
      {
        seq: 1,
        type: 'assistant/message',
        time: 1000,
        data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'sum\nbody secret' }, { type: 'text', text: 'Answer' }] } },
      },
    ],
    streaming: new Map(),
  }

  const foldedA = createFoldState()
  toggleThinkingFold(foldedA, st, 'e1', { details: { reasoning: 'summary' }, processStyle: 2 })
  assert.match(stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'summary' }, processStyle: 2, folded: foldedA })[0].lines.join('\n')), /body secret/)
  assert.match(
    stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'full' }, processStyle: 2, folded: foldedA })[0].lines.join('\n')),
    /body secret/,
    'Committed reasoning expanded in summary must stay expanded when switching /details reasoning full',
  )
  toggleThinkingFold(foldedA, st, 'e1', { details: { reasoning: 'full' }, processStyle: 2 })
  assert.doesNotMatch(stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'full' }, processStyle: 2, folded: foldedA })[0].lines.join('\n')), /body secret/)
  assert.doesNotMatch(stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'summary' }, processStyle: 2, folded: foldedA })[0].lines.join('\n')), /body secret/)

  const foldedB = createFoldState()
  toggleThinkingFold(foldedB, st, 'e1', { details: { reasoning: 'full' }, processStyle: 2 })
  assert.doesNotMatch(stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'full' }, processStyle: 2, folded: foldedB })[0].lines.join('\n')), /body secret/)
  assert.doesNotMatch(
    stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'summary' }, processStyle: 2, folded: foldedB })[0].lines.join('\n')),
    /body secret/,
    'Committed reasoning collapsed in full must stay collapsed when switching /details reasoning summary',
  )
  toggleThinkingFold(foldedB, st, 'e1', { details: { reasoning: 'summary' }, processStyle: 2 })
  assert.match(stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'summary' }, processStyle: 2, folded: foldedB })[0].lines.join('\n')), /body secret/)
  assert.match(stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'full' }, processStyle: 2, folded: foldedB })[0].lines.join('\n')), /body secret/)

  foldedB.clear()
  assert.doesNotMatch(stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'summary' }, processStyle: 2, folded: foldedB })[0].lines.join('\n')), /body secret/)
  assert.match(stripAnsi(buildUnits(st, { width: 100, details: { reasoning: 'full' }, processStyle: 2, folded: foldedB })[0].lines.join('\n')), /body secret/)
})

test('resolveTimingStats clears stale rateCps and marks activelyStreaming=false after >1.5s without deltas', () => {
  const st = {
    streaming: new Map([['a1', { done: true, startedAt: 1000, updatedAt: 2000, streamChars: 120 }]]),
  }
  const active = resolveTimingStats(st, {
    running: true,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 120,
  }, 3000)
  assert.equal(active.activelyStreaming, true)
  assert.equal(active.rateCps, 60)

  const stale = resolveTimingStats(st, {
    running: true,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 120,
  }, 4000)
  assert.equal(stale.activelyStreaming, false)
  assert.equal(stale.rateCps, null)
  assert.equal(stale.elapsedMs, 3000)
})

test('regression 6906a126: Style 2 bridges housekeeping events, correlates PTC + jobs without double-counting, detaches timed-out jobs, and pairs Journal v4 retry/compaction/command events', () => {
  const events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'rc1', name: 'run_code', arguments: '{"description":"检查远端节点"}' } },
    { seq: 2, type: 'session-log-deepseek/delivery-accepted', time: 1010, data: {} },
    { seq: 3, type: 'tool/ptc-dispatch-start', time: 1020, data: { subCallId: 'rc1:ptc:1', rootCallId: 'rc1', name: 'read_file' } },
    { seq: 4, type: 'job/registered', time: 1030, data: { jobId: 'j1', kind: 'bash', label: 'local check', toolCall: { callId: 'rc1:ptc:1', rootCallId: 'rc1' } } },
    { seq: 5, type: 'workspace/changes', time: 1040, data: {} },
    { seq: 6, type: 'job/settled', time: 1200, data: { jobId: 'j1', kind: 'bash', label: 'local check' } },
    { seq: 7, type: 'tool/ptc-dispatch', time: 1210, data: { subCallId: 'rc1:ptc:1', rootCallId: 'rc1', name: 'read_file', arguments: { path: 'README.md' }, isError: false } },
    { seq: 8, type: 'tool/ptc-dispatch-start', time: 1300, data: { subCallId: 'rc1:ptc:2', rootCallId: 'rc1', name: 'bash' } },
    { seq: 9, type: 'job/registered', time: 1310, data: { jobId: 'j2', kind: 'bash', label: 'ssh prod-node', toolCall: { callId: 'rc1:ptc:2', rootCallId: 'rc1' } } },
    { seq: 10, type: 'agent/inbox/spliced', time: 1350, data: { inserted: [] } },
    { seq: 11, type: 'tool/ptc-dispatch', time: 41310, data: { subCallId: 'rc1:ptc:2', rootCallId: 'rc1', name: 'bash', arguments: { command: 'ssh prod-node' }, isError: false, content: 'timed out -> background' } },
    { seq: 12, type: 'tool/result', time: 41320, data: { message: { toolCallId: 'rc1', content: [{ type: 'text', text: 'ptc done' }] } } },
    // Trailing housekeeping after group ends must NOT be swallowed into the process group
    { seq: 13, type: 'request/header', time: 41330, data: {} },
    // Paired Journal v4 events
    { seq: 14, type: 'llm/retry-started', time: 42000, data: { retryId: 'rt-1' } },
    { seq: 15, type: 'llm/retry', time: 42500, data: { retryId: 'rt-1', attempt: 1, maxAttempts: 3 } },
    { seq: 16, type: 'compaction/start', time: 43000, data: { compactionId: 'cp-1' } },
    { seq: 17, type: 'compaction/summary', time: 43600, data: { compactionId: 'cp-1', summary: '压缩摘要第一行' } },
    { seq: 18, type: 'compaction/end', time: 43650, data: { compactionId: 'cp-1' } },
    { seq: 19, type: 'command/run', time: 44000, data: { commandId: 'cm-1', name: 'status' } },
    { seq: 20, type: 'command/done', time: 44120, data: { commandId: 'cm-1', name: 'status', text: '全部服务正常' } },
  ]

  const details = createDetails().values
  const st = state(events)

  // Collapsed default: process group must NOT be pending (detached job + deduplicated PTC jobs)
  const unitsCollapsed = buildUnits(st, { width: 100, details, theme: null, processStyle: 2 })
  const procUnit = unitsCollapsed.find(u => u.kind === 'process')
  assert.ok(procUnit, 'contiguous process unit created across housekeeping events')
  assert.equal(procUnit.id, 'e1')
  assert.equal(procUnit.memberIds.includes('e12'), true)
  assert.equal(procUnit.memberIds.includes('e13'), false, 'trailing request/header outside group')
  assert.equal(procUnit.hasPending, false, 'detached job must not keep group pending')
  assert.equal(procUnit.collapsed, true, 'historical group auto-collapses')
  const collapsedPlain = stripAnsi(procUnit.lines.join('\n'))
  assert.ok(collapsedPlain.includes('工具链已完成 (1 步)'), collapsedPlain)

  // Expanded view: run_code has both PTC children nested (neither detached by interleaved jobs), detached child shows ↳ ... · 转后台
  const unitsExpanded = buildUnits(st, { width: 100, details, theme: null, processStyle: 2, folded: createFoldState({ e1: 'expand' }) })
  const expProcPlain = unitsExpanded.find(u => u.id === 'e1').lines.map(stripAnsi).join('\n')
  assert.ok(expProcPlain.includes('ptc 检查远端节点'), expProcPlain)
  assert.ok(expProcPlain.includes('read README.md'), expProcPlain)
  assert.ok(expProcPlain.includes('\u21b3 bash ssh prod-node \u00b7 转后台'), expProcPlain)
  assert.equal(expProcPlain.includes('job local check'), false, 'settled job absorbed into PTC child')
  assert.equal(expProcPlain.includes('job ssh prod-node'), false, 'detached job absorbed into PTC child')

  // Paired Journal v4 units: start/end events are absorbed, summary/done/retry render
  const retryStartUnit = unitsCollapsed.find(u => u.id === 'e14')
  const retryUnit = unitsCollapsed.find(u => u.id === 'e15')
  assert.deepEqual(retryStartUnit.lines, [])
  assert.ok(stripAnsi(retryUnit.lines.join('\n')).includes('\u21bb 接口重试 \u00b7 第 1/3 次'))

  assert.deepEqual(unitsCollapsed.find(u => u.id === 'e16').lines, [])
  assert.ok(stripAnsi(unitsCollapsed.find(u => u.id === 'e17').lines.join('\n')).includes(S.reasoning + ' 上下文已自动压缩'))
  assert.deepEqual(unitsCollapsed.find(u => u.id === 'e18').lines, [])

  assert.deepEqual(unitsCollapsed.find(u => u.id === 'e19').lines, [])
  assert.ok(stripAnsi(unitsCollapsed.find(u => u.id === 'e20').lines.join('\n')).includes('\u276f /status \u00b7 全部服务正常'))
})

test('createFoldState and isFoldState preserve explicit collapse/expand tags without mutating during buildUnits', () => {
  assert.equal(isFoldState(new Set()), false)
  assert.equal(isFoldState(null), false)
  const folded = createFoldState({ e1: 'collapse', 'think:stream:a1': 'expand' })
  assert.equal(isFoldState(folded), true)
  assert.equal(folded.get('e1'), 'collapse')
  assert.equal(folded.get('think:stream:a1'), 'expand')

  const st = createSessionState()
  st.ingest({
    type: 'snapshot',
    cursor: 2,
    hasMore: false,
    records: [
      { event: { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'bash', arguments: { command: 'ls' } } } },
    ],
  })
  st.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: 'r1\nr2' } },
  })
  const beforeEntries = [...folded.entries()]
  const units = buildUnits(st, { width: 80, details: createDetails().values, processStyle: 2, folded })
  assert.equal(units[0].collapsed, true)
  assert.match(stripAnsi(units[1].lines.join('\n')), /r2/)
  assert.deepEqual([...folded.entries()], beforeEntries, 'rendering must never mutate FoldState')
})
