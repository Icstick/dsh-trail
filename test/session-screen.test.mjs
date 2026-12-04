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
import { createPending } from '../src/session/pending.mjs'
import { createPendingLayer } from '../src/ui/pending-layer.mjs'
import { createSplitController } from '../src/ui/session-split.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { SPIN_FRAMES } from '../src/ui/spin.mjs'
import { VirtualScreen } from './e2e/harness/tui-runner.mjs'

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
  statusBarLayout = 'C',
  processStyle = 2,
  showSessionId = true,
  showBranch = true,
  showSparkline = true,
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
    statusBarLayout,
    processStyle,
    showSessionId,
    showBranch,
    showSparkline,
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
  assert.ok(plain.includes('#alpha111 · 主任务 [焦点]'))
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
test('outerBorder is decoupled from top status bar and session bottom status row is removed', () => {
  const event = { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '正文' }] } } }
  const h = makeScreenHarness({
    columns: 100,
    rows: 20,
    outerBorder: true,
    panes: [makePane('session-topbar1', { title: '验收', events: [event] })],
  })
  h.view.draw()
  const rows = stripAnsi(h.stream.text.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '')).split('\r\n')
  assert.ok(rows[0].startsWith('\u256d'), 'row 0 is the outer top border: ' + rows[0])
  assert.equal(rows[0].includes('验收'), false, 'session title stays out of outer border')
  assert.equal(rows[0].includes('ctx'), false, 'status data stays out of outer border')
  assert.ok(rows[1].includes('验收') && rows[1].includes('#topbar1'), 'row 1 is the top status bar: ' + rows[1])
  const bottom = rows[rows.length - 1]
  assert.ok(bottom.startsWith('\u2570'), 'bottom row is the outer border: ' + bottom)
  assert.ok(rows[rows.length - 2].includes('\u276f'), 'last inner row is the composer input (0 bottom status row): ' + rows[rows.length - 2])
  assert.equal(rows.length, 20, 'the frame still fills the screen')
})

test('createScreenView tracks normalized live appearance getters safely', () => {
  let layout = 'top-double'
  let style = 'pill'
  let showId = false
  let showBranch = true
  let showSpark = false
  const h = makeScreenHarness({
    panes: [makePane('s-appear')],
  })
  assert.equal(h.view.getStatusBarLayout(), 'C')
  assert.equal(h.view.getProcessStyle(), 2)
  assert.equal(h.view.getShowSessionId(), true)
  assert.equal(h.view.getShowBranch(), true)
  assert.equal(h.view.getShowSparkline(), true)

  const dynamic = createScreenView({
    screen: h.screen,
    keymap: h.keymap,
    details: h.details,
    theme: createTheme('midnight', { capability: 'none' }),
    capability: 'none',
    panes: [makePane('s-appear2')],
    layers: h.layers,
    ui: h.ui,
    getStatusBarLayout: () => layout,
    getProcessStyle: () => style,
    getShowSessionId: () => showId,
    getShowBranch: () => showBranch,
    getShowSparkline: () => showSpark,
    focus: () => 0,
    split: () => false,
    orientation: () => 'vertical',
    prefix: () => false,
    state: () => ({ header: {}, projections: {}, events: [], streaming: new Map() }),
    extra: () => ({}),
  })
  assert.equal(dynamic.getStatusBarLayout(), 'B')
  assert.equal(dynamic.getProcessStyle(), 3)
  assert.equal(dynamic.getShowSessionId(), false)
  assert.equal(dynamic.getShowBranch(), true)
  assert.equal(dynamic.getShowSparkline(), false)

  layout = 'bogus'
  style = 99
  showId = true
  showBranch = false
  showSpark = true
  assert.equal(dynamic.getStatusBarLayout(), 'C')
  assert.equal(dynamic.getProcessStyle(), 2)
  assert.equal(dynamic.getShowSessionId(), true)
  assert.equal(dynamic.getShowBranch(), false)
  assert.equal(dynamic.getShowSparkline(), true)
})

test('Layout B renders 2-row top bar and Layout C keeps top row static across streaming ticks', () => {
  const paneB = makePane('session-b111', {
    title: '双行顶栏',
    events: [
      { seq: 1, type: 'job/registered', data: { jobId: 'j1', kind: 'shell' } },
      { seq: 2, type: 'subagent/start', data: { subagentId: 'a1', name: 'auditor' } },
    ],
    running: true,
  })
  paneB.extra.spin = 1
  const hB = makeScreenHarness({
    columns: 100,
    rows: 20,
    statusBarLayout: 'B',
    panes: [paneB],
  })
  hB.view.draw()
  assert.equal(hB.screen.layoutMetrics.topBarRows, 2)
  const plainB = stripAnsi(hB.stream.text)
  assert.ok(plainB.includes('双行顶栏'))
  assert.ok(plainB.includes('1 job · 1 agent'))

  // Layout C streaming stability: top bar row 1 does not repaint when spin/stream changes
  const paneC = makePane('session-c222', { title: '静态顶栏', running: true })
  paneC.extra.spin = 0
  paneC.state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'att-1' } })
  paneC.state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', text: '第一段' } } })
  const hC = makeScreenHarness({
    columns: 100,
    rows: 20,
    statusBarLayout: 'C',
    panes: [paneC],
  })
  hC.view.draw()
  assert.equal(hC.screen.layoutMetrics.topBarRows, 1)
  assert.ok(hC.stream.text.includes('\x1b[1;1H'), 'initial frame paints top bar row 1')

  paneC.extra.spin = 3
  paneC.state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', text: '第二段' } } })
  hC.stream.clear()
  hC.view.draw()
  assert.equal(hC.stream.text.includes('\x1b[1;1H'), false, 'Layout C top bar row 1 is cached and NOT repainted on streaming/spin tick')
  assert.ok(stripAnsi(hC.stream.text).includes('运行中'), 'bottom divider updates with live spin/state')
})

test('paneIndexAt mouse hit-testing aligns with Layout B and Layout C topBarRows and outerBorder', () => {
  for (const layout of ['B', 'C']) {
    for (const outerBorder of [false, true]) {
      for (const orientation of ['vertical', 'horizontal']) {
        const p0 = makePane('session-p0', { title: '左', running: true })
        const p1 = makePane('session-p1', { title: '右', running: false })
        p1.extra.lastTurnDurationMs = 3100
        const h = makeScreenHarness({
          columns: 100,
          rows: 24,
          panes: [p0, p1],
          split: true,
          orientation,
          outerBorder,
          statusBarLayout: layout,
        })
        h.view.draw()
        const splitter = createSplitController({
          panes: h.panes,
          rpc: async () => ({}),
          ui: h.ui,
          toast: null,
          screen: h.screen,
          workspaces: null,
          getFocus: () => 0,
          setFocus: () => {},
          setOrientation: () => {},
          setSplit: () => {},
          syncFocusedRefs: () => {},
          isFinished: () => false,
          createPaneFor: () => p0,
          openInPane: () => () => {},
          requestRedraw: () => {},
        })
        const m = h.screen.layoutMetrics
        const expectedTop = layout === 'B' ? 2 : 1
        assert.equal(m.topBarRows, expectedTop)
        assert.equal(m.bodyStartRow, (outerBorder ? 1 : 0) + 1 + expectedTop)
        // Clicking the top status bar row must NOT match any pane
        assert.equal(splitter.paneIndexAt(10, (outerBorder ? 2 : 1)), null)
        // Clicking inside pane 0 and pane 1 hits 0 and 1
        assert.equal(splitter.paneIndexAt(m.colOffset + 2, m.bodyStartRow), 0)
        if (orientation === 'vertical') {
          assert.equal(splitter.paneIndexAt(m.paneBounds[1].startCol + 1, m.bodyStartRow), 1)
        } else {
          assert.equal(splitter.paneIndexAt(m.colOffset + 2, m.stackedBounds[1].startRow), 1)
        }
      }
    }
  }
})

test('modal approval card with pending-layer and composer draft dims transcript while keeping top bar, divider, draft, and Alt hints bright', () => {
  const event = {
    seq: 1,
    type: 'assistant/message',
    data: { message: { role: 'assistant', content: [{ type: 'text', text: '需要审批的正文内容' }] } },
  }
  const pane = makePane('session-modal1', { title: '审批测试', events: [event] })
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-m1',
    agentId: 'session-modal1',
    event: 'approval/request',
    request: { toolName: 'run_command', callId: 'call_9821', reason: 'git status' },
  })
  const h = makeScreenHarness({
    columns: 100,
    rows: 22,
    capability: 'truecolor',
    themeName: 'midnight',
    outerBorder: true,
    panes: [pane],
  })
  h.ui.input = '等测试通过后继续'
  h.layers.push(createPendingLayer({
    pending,
    ui: h.ui,
    panes: h.panes,
    settlePending: () => {},
  }))
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const dimmedAssistant = dimPalette({ assistant: pal.assistant }).assistant

  h.view.draw()
  const plain = stripAnsi(h.stream.text)
  assert.ok(h.stream.text.includes(dimmedAssistant), 'transcript is dimmed under modal approval')
  assert.ok(plain.includes('[授权] run_command'))
  assert.ok(plain.includes('Alt+Y'))
  assert.ok(plain.includes('等测试通过后继续'))
  assert.ok(plain.includes('审批测试'))
})

test('createScreenView forwards pane.extra.spin and now to buildUnits so running steps animate spinner and elapsed timer across styles', () => {
  const origNow = Date.now
  try {
    let fakeNow = 10_000
    Date.now = () => fakeNow

    for (const style of [1, 2, 3]) {
      fakeNow = 11_200
      const pane = makePane('session-spin-' + style, {
        title: '动画测试',
        running: true,
        events: [
          { seq: 1, type: 'tool/call', time: 10_000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'src/a.mjs' } } },
        ],
      })
      pane.state.streaming.set('att-1', {
        reasoning: '正在推演步骤',
        text: '',
        done: false,
        startedAt: 10_000,
        reasoningStartedAt: 10_000,
      })
      pane.extra.spin = 0

      const h = makeScreenHarness({
        columns: 100,
        rows: 22,
        capability: 'none',
        processStyle: style,
        panes: [pane],
      })
      h.view.draw()
      const plain1 = stripAnsi(h.stream.text)
      assert.ok(plain1.includes(SPIN_FRAMES[0]), `style=${style}: initial spin frame 0 (${SPIN_FRAMES[0]}) rendered`)
      assert.ok(plain1.includes('1.2s'), `style=${style}: initial elapsed 1.2s rendered`)

      fakeNow = 13_400
      pane.extra.spin = 2
      h.stream.clear()
      h.view.draw()
      const plain2 = stripAnsi(h.stream.text)
      assert.ok(plain2.includes(SPIN_FRAMES[2]), `style=${style}: updated spin frame 2 (${SPIN_FRAMES[2]}) rendered`)
      assert.ok(plain2.includes('3.4s'), `style=${style}: updated elapsed 3.4s rendered`)
    }
  } finally {
    Date.now = origNow
  }
})

test('whitespace/control-only/non-string/hidden reasoning or empty committed messages fall back to empty session welcome art', () => {
  const cases = [
    { name: 'whitespace streaming reasoning', entry: { done: false, text: '', reasoning: '   \n\t ' }, running: true },
    { name: 'ansi streaming reasoning', entry: { done: false, text: '', reasoning: '\x1b[31m\x1b[0m   ' }, running: true },
    { name: 'ansi streaming text', entry: { done: false, text: '\x1b[31m\x1b[0m   ', reasoning: '' }, running: false },
    { name: 'numeric streaming reasoning', entry: { done: false, text: '', reasoning: 0 }, running: true },
    { name: 'hidden streaming reasoning', entry: { done: false, text: '', reasoning: 'secret thinking' }, reasoningLevel: 'hidden', running: true },
    {
      name: 'committed ansi-only reasoning',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '\x1b[31m\x1b[0m' }] } } }],
      running: false,
    },
  ]

  for (const tc of cases) {
    const pane = makePane('session-empty-' + tc.name, { events: tc.events ?? [], running: tc.running })
    if (tc.entry) pane.state.streaming.set('s1', tc.entry)
    const h = makeScreenHarness({ columns: 80, rows: 24, panes: [pane] })
    if (tc.reasoningLevel) h.details.set('reasoning', tc.reasoningLevel)
    h.view.draw()
    const plain = stripAnsi(h.stream.text)
    assert.ok(plain.includes('直接输入开始新会话'), `${tc.name} should render empty session welcome art`)
  }

  // Streaming control-only text transitions cleanly to real text on subsequent delta
  const transPane = makePane('session-trans', { running: true })
  transPane.state.streaming.set('s1', { done: false, text: '\x1b[31m\x1b[0m', reasoning: '' })
  const h = makeScreenHarness({ columns: 80, rows: 24, panes: [transPane] })
  h.view.draw()
  assert.ok(stripAnsi(h.stream.text).includes('直接输入开始新会话'))

  transPane.state.streaming.set('s1', { done: false, text: '\x1b[31m\x1b[0mhello', reasoning: '' })
  h.stream.clear()
  h.view.draw()
  const after = stripAnsi(h.stream.text)
  assert.equal(after.includes('直接输入开始新会话'), false)
  assert.ok(after.includes('hello'))
})

test('regression BUG-A2: split-pane draw isolates ui.anchor marker to focused pane only', () => {
  const p0 = makePane('session-anchor-0', {
    title: '左格',
    events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'LEFT_ROW' }] } }],
  })
  const p1 = makePane('session-anchor-1', {
    title: '右格',
    events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'RIGHT_ROW' }] } }],
  })
  const h = makeScreenHarness({
    columns: 100,
    rows: 20,
    panes: [p0, p1],
    split: true,
    focus: 0,
    capability: 'none',
  })
  h.ui.anchor = 'e1'
  h.view.draw()

  const rows1 = stripAnsi(h.stream.text).split('\r\n')
  const row1 = rows1.find(r => r.includes('LEFT_ROW') && r.includes('RIGHT_ROW'))
  assert.ok(row1, 'both panes render on the same vertical split row')
  const [leftCell1, rightCell1] = row1.split('\u2502')
  assert.ok(leftCell1.includes('\u25b8'), 'focused pane 0 renders anchor marker: ' + leftCell1)
  assert.equal(rightCell1.includes('\u25b8'), false, 'unfocused pane 1 must NOT render anchor marker: ' + rightCell1)

  // Moving focus to pane 1 isolates anchor marker to pane 1 only
  h.setFocus(1)
  h.stream.clear()
  h.view.draw()
  const rows2 = stripAnsi(h.stream.text).split('\r\n')
  const row2 = rows2.find(r => r.includes('LEFT_ROW') && r.includes('RIGHT_ROW'))
  assert.ok(row2, 'both panes render after focus switch')
  const [leftCell2, rightCell2] = row2.split('\u2502')
  assert.equal(leftCell2.includes('\u25b8'), false, 'unfocused pane 0 must clear anchor marker: ' + leftCell2)
  assert.ok(rightCell2.includes('\u25b8'), 'focused pane 1 renders anchor marker: ' + rightCell2)
})

test('regression BUG-T3-1: moveAnchor, jumpToUnit, and cycleCodeBlock match Style 2 group memberIds after style switch', () => {
  const events = [
    { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Turn 1' }] } },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Reply 1' }] } } },
    { seq: 3, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 4, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok1' }] } } },
    { seq: 5, type: 'tool/call', time: 1200, data: { callId: 'c2', name: 'bash', arguments: { command: 'ls' } } },
    { seq: 6, type: 'tool/result', time: 1300, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: 'ok2' }] } } },
    { seq: 7, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Final Reply\n```js\nconst x = 1\n```' }] } } },
  ]
  const pane = makePane('session-style-anchor', { events })
  const stream = fakeStream(100, 24)
  const screen = new Screen(stream)
  const keymap = createKeymap()
  const details = createDetails({})
  const theme = createTheme('midnight', { capability: 'none' })
  const layers = createLayers()
  const ui = {
    input: '', cursor: 0, steer: false, completions: [], completionIndex: 0,
    popupOverride: null, editing: null, folded: new Set(), anchor: null, selectedCodeBlock: null,
  }
  const bottom = createBottom({ layers, keymap, state: ui })
  let activeStyle = 1
  const view = createScreenView({
    screen,
    keymap,
    details,
    theme,
    capability: 'none',
    panes: [pane],
    layers,
    ui,
    getProcessStyle: () => activeStyle,
    cursor: () => bottom.cursor,
    focus: () => 0,
    split: () => false,
    orientation: () => 'vertical',
    prefix: () => false,
    state: () => pane.state,
    extra: () => pane.extra,
  })
  view.draw()

  // In Style 1: moveAnchor(-1) twice anchors e7 then e5
  assert.equal(view.moveAnchor(-1), 'e7')
  assert.equal(view.moveAnchor(-1), 'e5')

  // Switch to Style 2 (merges e3..e6 into group e3 with memberIds ['e3','e4','e5','e6'])
  activeStyle = 2
  view.draw()
  // moveAnchor(-1) from member e5 moves to e2 (Reply 1), NOT index 0 (Turn 1)
  assert.equal(view.moveAnchor(-1), 'e2')

  // jumpToUnit('e5') resolves Style 2 group e3
  assert.equal(view.jumpToUnit('e5'), true)
  assert.equal(ui.anchor, 'e3')

  // cycleCodeBlock(1) when anchored on member ID 'e5' works cleanly and selects code block in e7 if e3..e6 lack one
  ui.anchor = 'e5'
  const picked = view.cycleCodeBlock(1)
  assert.deepEqual(picked, { unitId: 'e7', blockIndex: 1 })
})

test('regression BUG-T3-4: createScreenView isolates ui.folded to focused pane when panes share unit IDs', () => {
  const p0 = makePane('session-fold-0', {
    title: '左格',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'U0' }] } },
      { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'LEFT_STEP' } } },
      { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
    ],
  })
  const p1 = makePane('session-fold-1', {
    title: '右格',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'U1' }] } },
      { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c2', name: 'bash', arguments: { command: 'RIGHT_STEP' } } },
      { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: 'ok' }] } } },
    ],
  })
  const h = makeScreenHarness({
    columns: 110,
    rows: 22,
    panes: [p0, p1],
    split: true,
    focus: 0,
    capability: 'none',
    processStyle: 2,
  })
  h.ui.folded = new Set(['e2'])
  h.view.draw()
  const plain = stripAnsi(h.stream.text)
  assert.ok(plain.includes('LEFT_STEP'), 'focused pane 0 expands e2')
  assert.equal(plain.includes('RIGHT_STEP'), false, 'unfocused pane 1 must NOT expand colliding e2')
})

test('wide-screen single-pane with work-state sidepanel aligns wrapWidth with bodyInner for outerBorder true and false', () => {
  for (const [columns, outerBorder] of [[120, false], [122, true]]) {
    const vs = new VirtualScreen(columns, 24)
    const stream = {
      isTTY: true,
      columns,
      rows: 24,
      write(chunk) { vs.feed(String(chunk)); return true },
    }
    const screen = new Screen(stream, { altScreen: false, outerBorder })
    const keymap = createKeymap()
    const details = createDetails({})
    const theme = createTheme('midnight', { capability: 'none' })
    const layers = createLayers()
    const ui = {
      input: '', cursor: 0, steer: false, completions: [], completionIndex: 0,
      popupOverride: null, editing: null, folded: new Set(), anchor: null,
    }
    const bottom = createBottom({ layers, keymap, state: ui })
    const pane = makePane('s1', {
      title: 'TestSession',
      events: [
        { seq: 1, type: 'user/message', time: 500, data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } },
        { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'Read', arguments: '{"path":"a.txt"}' } },
        { seq: 3, type: 'tool/result', time: 1118, data: { message: { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
      ],
    })
    const view = createScreenView({
      screen,
      keymap,
      details,
      theme,
      capability: 'none',
      panes: [pane],
      layers,
      ui,
      outerBorder,
      statusBarLayout: 'C',
      processStyle: 2,
      sidepanelWorkState: true,
      cursor: () => bottom.cursor,
      focus: () => 0,
      split: () => false,
      orientation: () => 'vertical',
      prefix: () => false,
      state: () => pane.state,
      extra: () => pane.extra,
    })
    view.draw()
    const plain = vs.snapshot().plainRows
    const orphanDurationLine = plain.find(line => /^\s*│?\s+118ms\s+│/.test(line))
    assert.equal(orphanDurationLine, undefined, `outerBorder=${outerBorder}: right-aligned duration wrapped onto orphan row:\n${plain.join('\n')}`)
    assert.ok(plain.some(line => line.includes('工具链已完成') && line.includes('118ms')), `outerBorder=${outerBorder}: expected 118ms on summary row`)
    const bw = view.bodyWidth()
    assert.equal(bw.each, screen.layoutMetrics.cellWidth - 1)
    assert.equal(view.jumpToSeq(2), true)
  }
})

test('hasContent renders turn/error, tool, approval, job, and subagent-only panes instead of welcome art', () => {
  const cases = [
    {
      name: 'turn/error',
      events: [{ seq: 1, type: 'turn/error', time: 1000, data: { error: { message: 'Host crashed' } } }],
      needle: /Host crashed/,
    },
    {
      name: 'tool/call',
      events: [{ seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'only-tool.mjs' } } }],
      needle: /only-tool\.mjs/,
    },
    {
      name: 'approval/asked',
      events: [{ seq: 1, type: 'approval/asked', time: 1000, data: { id: 'a1', toolName: 'bash', reason: 'confirm-only' } }],
      needle: /bash 请求授权/,
    },
    {
      name: 'job/registered',
      events: [{ seq: 1, type: 'job/registered', time: 1000, data: { jobId: 'j1', kind: 'pwsh', label: 'job-only' } }],
      needle: /job-only/,
    },
    {
      name: 'subagent/start',
      events: [{ seq: 1, type: 'subagent/start', time: 1000, data: { subagentId: 'sa1', name: 'agent-only' } }],
      needle: /agent-only/,
    },
  ]
  for (const tc of cases) {
    const h = makeScreenHarness({ columns: 80, rows: 20, panes: [makePane('s-' + tc.name, { events: tc.events })], capability: 'none' })
    h.view.draw()
    const body = stripAnsi(h.stream.text)
    assert.match(body, tc.needle, `${tc.name} should render event content`)
    assert.doesNotMatch(body, /直接输入开始新会话/, `${tc.name} must not show empty-session welcome art`)
  }
})

test('narrow vertical and horizontal split-panes (< 20 cols per pane) align wrapWidth with Screen.drawPanes without orphan duration wrap', () => {
  const cols = 32
  const rows = 14
  const vs = new VirtualScreen(cols, rows)
  const stream = { columns: cols, rows, isTTY: true, write(d) { vs.feed(String(d)); return true } }
  const screen = new Screen(stream)
  const events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 2, type: 'tool/result', time: 1118, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
  ]
  const p1 = { sessionId: 's1', state: { header: { id: 's1', title: 'P1' }, events, streaming: new Map() }, extra: { connected: true }, scroll: 0 }
  const p2 = { sessionId: 's2', state: { header: { id: 's2', title: 'P2' }, events, streaming: new Map() }, extra: { connected: true }, scroll: 0 }
  let orientation = 'vertical'
  const sv = createScreenView({
    screen, keymap: createKeymap(), details: createDetails(), theme: createTheme('midnight', { capability: 'none' }),
    capability: 'none', panes: [p1, p2], layers: createLayers(), ui: { input: '', cursor: 0, folded: new Set() },
    outerBorder: false, statusBarLayout: 'C', processStyle: 2,
    focus: () => 0, split: () => true, orientation: () => orientation, prefix: () => false, state: () => p1.state, extra: () => p1.extra,
  })
  sv.draw()
  assert.equal(sv.bodyWidth().each, screen.layoutMetrics.cellWidth)
  assert.equal(sv.bodyWidth().each, 14)
  const plain = vs.snapshot().plainRows
  assert.equal(plain.find(l => /^\s*118ms\s*│/.test(l)), undefined, `Orphan duration row:\n${plain.join('\n')}`)
  assert.equal(sv.jumpToSeq(1), true)

  // Narrow horizontal split aligns with Screen.drawStacked innerCols (Screen.size clamps columns >= 20)
  orientation = 'horizontal'
  stream.columns = 18
  sv.draw()
  const hNarrow = sv.bodyWidth()
  assert.equal(hNarrow.each, screen.layoutMetrics.cellWidth)
  assert.equal(hNarrow.each, 20)
})

test('createScreenView renders fullscreen activePanel and split tool panes safely with null state/sessionId', () => {
  const sessionPane = makePane('session-main', { title: '主会话' })
  const toolPane = {
    kind: 'files',
    id: 'files-1',
    sessionId: null,
    state: null,
    extra: { connected: true, running: false, note: '' },
    scroll: 0,
    get title() { return '文件浏览 · ./src' },
    renderLines(width, pal, { height, focused }) {
      return {
        lines: [
          `HEADER w=${width} h=${height} f=${focused}`,
          '▸ alpha.mjs',
          '  beta.mjs',
        ],
        scroll: 0,
      }
    },
  }

  let activePanel = {
    kind: 'git',
    id: 'git-fs',
    sessionId: null,
    state: null,
    extra: { connected: true, running: false, note: '' },
    scroll: 0,
    title: 'Git · main',
    renderLines(width, pal, { height, focused }) {
      return {
        lines: [
          `[状态] [提交]  main (w=${width},h=${height},f=${focused})`,
          '  M  src/app.mjs',
        ],
        scroll: 0,
      }
    },
  }

  const stream = fakeStream(100, 22)
  const screen = new Screen(stream)
  let curFocus = 0
  let curSplit = false
  const panes = [sessionPane]
  const view = createScreenView({
    screen,
    keymap: createKeymap(),
    details: createDetails(),
    theme: createTheme('midnight', { capability: 'none' }),
    capability: 'none',
    panes,
    layers: createLayers(),
    ui: { input: '', cursor: 0, folded: new Set(), anchor: null },
    getActivePanel: () => activePanel,
    getActiveSessionPane: () => sessionPane,
    focus: () => curFocus,
    split: () => curSplit,
    orientation: () => 'vertical',
    prefix: () => false,
    state: () => sessionPane.state,
    extra: () => sessionPane.extra,
  })

  // 1. Fullscreen activePanel renders top-aligned with session top bar
  view.draw()
  const fsPlain = stripAnsi(stream.text)
  assert.ok(fsPlain.includes('[状态] [提交]  main'))
  assert.ok(fsPlain.includes('M  src/app.mjs'))
  assert.ok(fsPlain.includes('主会话'))

  // 2. Split view with focused tool pane (state: null, sessionId: null)
  activePanel = null
  panes.push(toolPane)
  curSplit = true
  curFocus = 1
  stream.clear()
  view.draw()
  const splitPlain = stripAnsi(stream.text)
  assert.ok(splitPlain.includes('文件浏览 · ./src [焦点]'))
  assert.ok(splitPlain.includes('▸ alpha.mjs'))
  assert.equal(view.moveAnchor(-1), null)
  assert.equal(view.cycleCodeBlock(1), null)
  assert.equal(view.jumpToSeq(1), false)
})
