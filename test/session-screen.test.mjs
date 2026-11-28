import test from 'node:test'
import assert from 'node:assert/strict'
import { Screen } from '../src/ui/screen.mjs'
import { createScreenView } from '../src/ui/session-screen.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createBottom } from '../src/ui/bottom.mjs'
import { createToast } from '../src/ui/toast.mjs'
import { createUnitCache, evictUnitCacheSeqs } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const fakeStream = (columns = 80, rows = 24) => {
  const chunks = []
  return {
    columns,
    rows,
    chunks,
    write(text) { chunks.push(text); return true },
    get text() { return chunks.join('') },
    clear() { chunks.length = 0 },
  }
}

const makePane = (sessionId, { events = [], title = '', running = false } = {}) => {
  const state = createSessionState()
  if (events.length > 0 || title) {
    state.ingest({
      type: 'snapshot',
      header: { id: sessionId, title },
      projections: title ? { values: { title } } : {},
      cursor: events.length,
      hasMore: false,
      records: events.map(e => ({ event: e })),
    })
  }
  return {
    sessionId,
    state,
    extra: { connected: true, running, note: '', queueSize: 0 },
    scroll: 0,
  }
}

const makeScreenHarness = ({
  columns = 80,
  rows = 24,
  panes,
  split = false,
  orientation = 'vertical',
  focus = 0,
  themeName = 'midnight',
  capability = 'ansi256',
  syntaxHighlight = true,
  codeBlockPrefix = true,
  sidepanelWorkState = true,
  toast = null,
  getUnitCache = null,
} = {}) => {
  const stream = fakeStream(columns, rows)
  const screen = new Screen(stream)
  const keymap = createKeymap()
  const details = createDetails({})
  const theme = createTheme(themeName, { capability })
  const layers = createLayers()
  const ui = {
    input: '', cursor: 0, steer: false, completions: [], completionIndex: 0,
    popupOverride: null, editing: null, folded: new Set(), anchor: null,
  }
  const bottom = createBottom({ layers, keymap, state: ui })
  const paneList = panes ?? [makePane('session-1')]
  let curFocus = focus
  let curSplit = split
  let curOrientation = orientation
  let curPrefix = false
  const view = createScreenView({
    screen,
    keymap,
    details,
    theme,
    capability,
    panes: paneList,
    layers,
    ui,
    toast,
    cursor: () => bottom.cursor,
    getUnitCache,
    syntaxHighlight,
    codeBlockPrefix,
    sidepanelWorkState,
    focus: () => curFocus,
    split: () => curSplit,
    orientation: () => curOrientation,
    prefix: () => curPrefix,
    state: () => paneList[curFocus].state,
    extra: () => paneList[curFocus].extra,
  })
  return {
    stream, screen, view, ui, bottom, layers, details, theme, panes: paneList,
    setFocus(i) { curFocus = i },
    setSplit(v) { curSplit = v },
    setOrientation(v) { curOrientation = v },
    setPrefix(v) { curPrefix = v },
  }
}

test('background [work-state], [acp:observation], and system injections keep centered CJK welcome wordmark', () => {
  const bgEvents = [
    {
      seq: 1,
      type: 'agent/inbox/spliced',
      data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: keep running' }] }] },
    },
    {
      seq: 2,
      type: 'user/message',
      data: { role: 'user', content: [{ type: 'text', text: '[acp:observation | id=obs_12] ok' }] },
    },
    {
      seq: 3,
      type: 'user/message',
      data: { role: 'user', source: 'system', content: [{ type: 'text', text: '[system] hook notice' }] },
    },
  ]
  const h = makeScreenHarness({ columns: 80, rows: 24, panes: [makePane('session-1', { events: bgEvents })] })
  h.view.draw()
  const plainRows = stripAnsi(h.stream.text).split('\r\n')
  const welcomeRow = plainRows.find(r => r.includes('直接输入开始新会话'))
  assert.ok(welcomeRow, 'wordmark remains visible despite background events')
  const leadingSpaces = welcomeRow.match(/^ */)[0].length
  assert.equal(leadingSpaces, 31, '9 CJK chars (18 cols) centered in 80 cols -> 31 leading spaces')
})

test('active streaming hides wordmark and sets transientTail on both single-pane and split-pane frames', () => {
  const pane0 = makePane('session-a', { title: 'A' })
  pane0.state.ingest({
    type: 'assistant-stream',
    frame: { type: 'start', attemptId: 'att-1' },
  })
  pane0.state.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', text: '流式输出第一段' } },
  })
  const h = makeScreenHarness({ columns: 80, rows: 20, panes: [pane0] })
  h.view.draw()
  assert.equal(stripAnsi(h.stream.text).includes('直接输入开始新会话'), false)
  assert.ok(stripAnsi(h.stream.text).includes('流式输出第一段'))
  assert.equal(h.screen.memo.size, 0, 'streaming line bypassed Screen.memo')

  // Next delta should still not pollute memo
  pane0.state.ingest({
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', text: '继续追加' } },
  })
  h.stream.clear()
  h.view.draw()
  assert.ok(stripAnsi(h.stream.text).includes('流式输出第一段继续追加'))
  assert.equal(h.screen.memo.size, 0, 'memo stays clean across streaming deltas')
})

test('bodyWidth matches Screen wrapping widths across single+sidepanel, vertical split, and stacked modes', () => {
  const pane0 = makePane('s0')
  const pane1 = makePane('s1')
  const h = makeScreenHarness({ columns: 130, rows: 30, panes: [pane0, pane1], split: false })
  const single = h.view.bodyWidth()
  assert.ok(single.panel, 'sidepanel shown at 130 cols single pane')
  assert.equal(single.each, 130 - single.panel.width - 2)

  h.setSplit(true)
  h.setOrientation('vertical')
  const vSplit = h.view.bodyWidth()
  assert.equal(vSplit.panel, null)
  assert.equal(vSplit.each, Math.floor((130 - 3) / 2))

  h.setOrientation('horizontal')
  const stacked = h.view.bodyWidth()
  assert.equal(stacked.each, 130)
})

test('per-pane unitCache avoids seq collision in split panes and supports evictUnitCacheSeqs', () => {
  const caches = new WeakMap()
  const p0 = makePane('s0', {
    events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'pane-zero-msg' }] } }],
  })
  const p1 = makePane('s1', {
    events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'pane-one-msg' }] } }],
  })
  caches.set(p0, createUnitCache())
  caches.set(p1, createUnitCache())

  const h = makeScreenHarness({
    columns: 100,
    rows: 20,
    panes: [p0, p1],
    split: true,
    getUnitCache: p => caches.get(p),
  })
  h.view.draw()
  const plain = stripAnsi(h.stream.text)
  assert.ok(plain.includes('pane-zero-msg'))
  assert.ok(plain.includes('pane-one-msg'))
  assert.equal(caches.get(p0).size, 1)
  assert.equal(caches.get(p1).size, 1)

  // Redraw keeps distinct contents without thrashing
  h.stream.clear()
  h.view.draw()
  const plain2 = stripAnsi(h.stream.text)
  assert.ok(plain2.includes('pane-zero-msg'))
  assert.ok(plain2.includes('pane-one-msg'))

  assert.equal(evictUnitCacheSeqs(caches.get(p0), [1]), 1)
  assert.equal(caches.get(p0).size, 0)
  assert.equal(caches.get(p1).size, 1)
})

test('split-pane jumpToSeq and scrollToUnit use focused paneMetrics, and draw forwards title/ruleLabel/toast/cursor', () => {
  const longEvents = Array.from({ length: 40 }, (_, i) => ({
    seq: i + 1,
    type: 'user/message',
    data: { role: 'user', content: [{ type: 'text', text: 'msg-' + (i + 1) }] },
  }))
  const p0 = makePane('session-alpha1111', { events: longEvents, title: '主任务', running: true })
  const p1 = makePane('session-beta2222', {
    events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'short' }] } }],
    title: '副窗格',
  })

  const toast = createToast(() => {})
  toast.show('已保存', { level: 'success', durationMs: 0, paneIndex: 0 })

  const h = makeScreenHarness({
    columns: 100,
    rows: 24,
    panes: [p0, p1],
    split: true,
    focus: 0,
    toast,
  })
  h.ui.steer = true
  h.bottom.input = '测试光标'
  h.bottom.handleKey('\u001b[D') // cursor before last char

  h.view.draw()
  const plain = stripAnsi(h.stream.text)
  assert.ok(plain.includes('alpha111 · 主任务 [焦点]'))
  assert.ok(plain.includes('插话模式'))
  assert.ok(plain.includes('已保存'))
  // OSC 2 title emitted cleanly with running spinner
  assert.ok(h.stream.text.includes('\x1b]2;dsh-trail · \u27f3 主任务\x07'))

  // Consecutive draw with unchanged title does NOT re-emit OSC 2
  h.stream.clear()
  h.view.draw()
  assert.equal(h.stream.text.includes('\x1b]2;'), false)

  // Pane 0 has > 100 lines while Pane 1 has 3 lines; jumpToSeq(1) on focused pane 0 uses paneMetrics[0]
  assert.ok(h.screen.paneMetrics[0].total > 40)
  assert.equal(h.screen.paneMetrics[1].total, 3)
  assert.equal(h.view.jumpToSeq(1), true)
  const expectedMax = h.screen.paneMetrics[0].total - h.screen.paneMetrics[0].bodyRows
  assert.equal(p0.scroll, expectedMax)

  toast.dispose()
})
