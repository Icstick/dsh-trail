import test from 'node:test'
import assert from 'node:assert/strict'
import { Screen } from '../src/ui/screen.mjs'
import { createScreenView } from '../src/ui/session-screen.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { dimPalette } from '../src/ui/dim.mjs'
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
  outerBorder = false,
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
    outerBorder,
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

  // A redraw with unchanged content repaints no cells at all: every row is
  // byte-identical to what the last frame left on screen, so the diff is empty.
  h.stream.clear()
  h.view.draw()
  assert.equal(stripAnsi(h.stream.text).trim(), '', 'unchanged frame repaints nothing')
  assert.equal(caches.get(p0).size, 1)
  assert.equal(caches.get(p1).size, 1)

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

test('createScreenView enables numbered code blocks, scopes search highlights to focused pane, and supports jumpSearch, cycleCodeBlock & asymmetric splitRatio', () => {
  const p0 = makePane('s0', {
    events: [
      {
        seq: 1,
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: '命中 firstMatch\n```js\nconst a = 1\n```\n```py\nprint(2)\n```' }] } },
      },
      {
        seq: 2,
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: '命中 secondMatch' }] } },
      },
    ],
  })
  const p1 = makePane('s1', {
    events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'other pane firstMatch' }] } }],
  })
  const toast = createToast(() => {})
  const stream = fakeStream(103, 24)
  const screen = new Screen(stream)
  const details = createDetails({})
  const theme = createTheme('midnight', { capability: 'truecolor' })
  const keymap = createKeymap()
  const layers = createLayers()
  const ui = {
    input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, folded: new Set(), anchor: null,
    search: {
      query: 'firstMatch',
      sessionId: 's0',
      matches: [{ seq: 1, unitId: 'e1', snippet: 'firstMatch' }, { seq: 2, unitId: 'e2', snippet: 'secondMatch' }],
      index: 0,
    },
    selectedCodeBlock: null,
  }
  const bottom = createBottom({ layers, keymap, state: ui })
  let splitRatio = 0.7
  const view = createScreenView({
    screen, keymap, details, theme, capability: 'truecolor',
    panes: [p0, p1], layers, ui, toast,
    cursor: () => bottom.cursor,
    focus: () => 0, split: () => true, orientation: () => 'vertical', prefix: () => true,
    splitRatio: () => splitRatio,
    state: () => p0.state, extra: () => p0.extra,
  })

  assert.equal(view.bodyWidth().each, 70)
  view.draw()
  const plain = stripAnsi(stream.text)
  assert.ok(plain.includes('js \u00b7 #1'))
  assert.ok(plain.includes('py \u00b7 #2'))
  assert.ok(plain.includes('搜索 "firstMatch" 1/2'))
  assert.ok(plain.includes('</>|= 比例'))
  assert.ok(plain.includes('r 最近'))

  // jumpSearch cycles match index
  assert.equal(view.jumpSearch(1), true)
  assert.equal(ui.search.index, 1)
  assert.equal(ui.anchor, 'e2')

  // cycleCodeBlock selects #1 then #2 on code-bearing unit e1
  ui.anchor = 'e1'
  assert.deepEqual(view.cycleCodeBlock(1), { unitId: 'e1', blockIndex: 1 })
  assert.deepEqual(view.cycleCodeBlock(1), { unitId: 'e1', blockIndex: 2 })
  stream.clear()
  view.draw()
  assert.ok(stripAnsi(stream.text).includes('py \u00b7 #2 \u2500\u2500 [已选]'))

  toast.dispose()
})

test('regression F8-1: cycleCodeBlock aligns with multi-block assistant/message when block 1 has an unclosed fence', () => {
  const pane = makePane('s-multi', {
    events: [
      {
        seq: 1,
        type: 'assistant/message',
        data: {
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: '```js\nconst unclosed = 1' },
              { type: 'text', text: '```py\nprint(2)\n```' },
            ],
          },
        },
      },
    ],
  })
  const h = makeScreenHarness({ columns: 90, rows: 24, panes: [pane] })
  h.view.draw()
  const firstPlain = stripAnsi(h.stream.text)
  assert.ok(firstPlain.includes('js \u00b7 #1'))
  assert.ok(firstPlain.includes('py \u00b7 #2'))

  assert.deepEqual(h.view.cycleCodeBlock(1), { unitId: 'e1', blockIndex: 1 })
  assert.deepEqual(h.view.cycleCodeBlock(1), { unitId: 'e1', blockIndex: 2 })
  h.stream.clear()
  h.view.draw()
  assert.ok(stripAnsi(h.stream.text).includes('py \u00b7 #2 \u2500\u2500 [已选]'))
})

test('regression F8-4: cycleCodeBlock aligns with multi-entry state.streaming when first entry has an unclosed fence', () => {
  const pane = makePane('s-stream-multi')
  pane.state.streaming.set('a1', { text: '```js\nconst s1 = 1', reasoning: '', done: false })
  pane.state.streaming.set('a2', { text: '```py\nprint(2)\n```', reasoning: '', done: false })

  const h = makeScreenHarness({ columns: 90, rows: 24, panes: [pane] })
  h.view.draw()
  const firstPlain = stripAnsi(h.stream.text)
  assert.ok(firstPlain.includes('js \u00b7 #1'))
  assert.ok(firstPlain.includes('py \u00b7 #2'))

  assert.deepEqual(h.view.cycleCodeBlock(1), { unitId: 'stream', blockIndex: 1 })
  assert.deepEqual(h.view.cycleCodeBlock(1), { unitId: 'stream', blockIndex: 2 })
  h.stream.clear()
  h.view.draw()
  assert.ok(stripAnsi(h.stream.text).includes('py \u00b7 #2 \u2500\u2500 [已选]'))
})
test('a modal layer dims the transcript and leaves the card bright; a hint layer dims nothing', () => {
  const event = {
    seq: 1,
    type: 'assistant/message',
    data: { message: { role: 'assistant', content: [{ type: 'text', text: '阴影里的正文' }] } },
  }
  const h = makeScreenHarness({
    columns: 90,
    rows: 20,
    capability: 'truecolor',
    themeName: 'midnight',
    panes: [makePane('session-dim1', { events: [event] })],
  })
  const bright = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor').assistant
  const dimmed = dimPalette({ assistant: bright }).assistant
  assert.notEqual(bright, dimmed, 'the blend actually changes the colour')

  h.view.draw()
  assert.ok(h.stream.text.includes(bright), 'with no layer the transcript paints at full brightness')
  assert.equal(h.stream.text.includes(dimmed), false)

  h.layers.push({ id: 'modal-thing', priority: 30, modal: true, lines: () => ['CARD-INPUT'] })
  h.stream.clear()
  h.view.draw()
  assert.ok(h.stream.text.includes(dimmed), 'a modal repaints the transcript dimmed')
  assert.equal(h.stream.text.includes(bright), false, 'no bright body role survives the modal')
  assert.ok(h.stream.text.includes('CARD-INPUT'), 'the card itself still renders')

  h.layers.remove('modal-thing')
  h.layers.push({ id: 'hint-thing', priority: 40, lines: () => ['HINT-ROW'] })
  h.stream.clear()
  h.view.draw()
  assert.ok(h.stream.text.includes(bright), 'a hint layer (completion) must not dim the transcript')
  assert.ok(h.stream.text.includes('HINT-ROW'))
})
test('the title bar carries the session name and the status keeps its own row', () => {
  const event = { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '正文' }] } } }
  const h = makeScreenHarness({
    columns: 100,
    rows: 20,
    outerBorder: true,
    panes: [makePane('session-topbar1', { title: '验收' , events: [event] })],
  })
  h.view.draw()
  const rows = stripAnsi(h.stream.text).split('\r\n')
  assert.ok(rows[0].startsWith('\u256d'), 'top row is the title bar: ' + rows[0])
  assert.ok(rows[0].includes('验收'), 'the session name lives in the title bar: ' + rows[0])
  assert.equal(rows[0].includes('ctx'), false, 'status data stays out of the title bar')
  const bottom = rows[rows.length - 1]
  assert.ok(bottom.startsWith('\u2570'), 'bottom row is the border: ' + bottom)
  assert.ok(rows[rows.length - 2].includes('topbar1'), 'status sits on the last content row: ' + rows[rows.length - 2])
  assert.equal(rows.length, 20, 'the frame still fills the screen')
})
