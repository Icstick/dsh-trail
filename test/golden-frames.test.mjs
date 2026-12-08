// Golden-frame verification across the 4 Doc 3 §8.2 target resolutions:
//   1. 145x40 (wide: single pane + sidepanel + CJK table + borderless code block + collapsed obs + Layout C top statusBar)
//   2. 100x30 (normal split: global top statusBar + 2 vertical panes + headers + │ padding + list-layer card + Toast pill)
//   3. 50x24  (narrow: CJK/ZWJ composer + compact completion + pending rounded card stacked above)
//   4. 80x24  (empty-session centered CJK wordmark w/ bg exclusion + CJK/ZWJ cursor + list-layer alignment)
//   5. 120x35 (wide overlay depth under a truecolor theme: transcript + side panel repainted dimmed,
//             card/top bar/composer bright, restored on close)
//   6. 120x28 (same overlay depth on ansi256: the dim falls back to SGR 2 faint)
// Note: home.mjs and picker.mjs 80x24 screens belong to M-TUI-5A (home.test.mjs / picker.test.mjs) and M-FINAL.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Screen } from '../src/ui/screen.mjs'
import { createScreenView } from '../src/ui/session-screen.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { dimPalette, dimSgr } from '../src/ui/dim.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createBottom } from '../src/ui/bottom.mjs'
import { createToast } from '../src/ui/toast.mjs'
import { createListLayer, openList } from '../src/ui/list-layer.mjs'
import { createPendingLayer } from '../src/ui/pending-layer.mjs'
import { completionLines } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { createPending } from '../src/session/pending.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const fakeStream = (columns, rows) => {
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

const extractFrameRows = rawText => {
  const withoutCursor = rawText.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '')
  const body = withoutCursor.replace(/^(?:\x1b\]2;[^\x07]*\x07)*\x1b\[H/u, '')
  return body.split('\r\n')
}

const parseCursor = rawText => {
  const m = /\x1b\[(\d+);(\d+)H\x1b\[\?25h$/u.exec(rawText)
  assert.ok(m, 'expected cursor position sequence at end of frame')
  return { row: Number(m[1]), col: Number(m[2]) }
}

const assertFrameBounds = (rawText, columns, rows, label) => {
  const frameRows = extractFrameRows(rawText)
  assert.ok(frameRows.length <= rows, `${label}: row count ${frameRows.length} > ${rows}`)
  for (let i = 0; i < frameRows.length; i += 1) {
    const plain = stripAnsi(frameRows[i])
    const vw = visibleWidth(plain)
    assert.ok(vw <= columns, `${label} row ${i}: width ${vw} > ${columns}: ${JSON.stringify(plain)}`)
  }
  return { frameRows, plainRows: frameRows.map(stripAnsi) }
}

test('Golden Frame 1 (145x40 wide): sidepanel + CJK table + borderless code block + collapsed obs + Layout C top statusBar', () => {
  const state = createSessionState()
  state.ingest({
    type: 'snapshot',
    header: { id: 'session-wide1450', agentPreset: 'engineer', title: '架构评审' },
    projections: {
      values: {
        title: '架构评审',
        contextPressure: { projectedTokens: 42000, contextWindow: 128000 },
        modelSelection: { next: { provider: 'openai', model: 'gpt-5', reasoningEffort: 'high' } },
        tokenUsage: { outputTokens: 1280 },
      },
    },
    cursor: 4,
    hasMore: true,
    records: [
      {
        event: {
          seq: 1,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 完成黄金帧回归\nnext: 校验代码块无右框' }] }] },
        },
      },
      {
        event: {
          seq: 2,
          type: 'user/message',
          data: { role: 'user', content: [{ type: 'text', text: '请对比表与代码实现' }] },
        },
      },
      {
        event: {
          seq: 3,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ content: [{ type: 'text', text: '[acp:observation | id=obs_987654] 后台扫描完成 12 个模块' }] }] },
        },
      },
      {
        event: {
          seq: 4,
          type: 'assistant/message',
          data: {
            message: {
              role: 'assistant',
              content: [{
                type: 'text',
                text: [
                  '| 模块 | 状态 | 说明 |',
                  '| --- | --- | --- |',
                  '| 宽度引擎 | 完成 | 支持 CJK 与 ZWJ |',
                  '',
                  '```js',
                  'const sum = (a, b) => a + b',
                  '```',
                ].join('\n'),
              }],
            },
          },
        },
      },
    ],
  })

  const stream = fakeStream(145, 40)
  const screen = new Screen(stream)
  const details = createDetails({})
  const theme = createTheme('midnight', { capability: 'truecolor' })
  const keymap = createKeymap()
  const layers = createLayers()
  const ui = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, folded: new Set(), anchor: null }
  const panes = [{ sessionId: 'session-wide1450', state, extra: { connected: true, running: false, note: '', queueSize: 0 }, scroll: 0 }]

  const view = createScreenView({
    screen, keymap, details, theme, capability: 'truecolor', panes, layers, ui,
    syntaxHighlight: true,
    codeBlockPrefix: false, // pure-copy mode
    sidepanelWorkState: true,
    focus: () => 0, split: () => false, orientation: () => 'vertical', prefix: () => false,
    state: () => state, extra: () => panes[0].extra,
  })
  view.draw()

  const { plainRows } = assertFrameBounds(stream.text, 145, 40, '145x40')
  const joined = plainRows.join('\n')

  // Sidepanel + 1-col padding around │ divider
  assert.ok(joined.includes('当前进展'))
  assert.ok(joined.includes('完成黄金帧回归'))
  assert.ok(plainRows.some(r => r.includes(' \u2502 ') && r.includes('上下文')))

  // CJK table & borderless-right/bottom code block under codeBlockPrefix=false
  assert.ok(joined.includes('宽度引擎'))
  const codeLine = plainRows.find(r => r.includes('const sum = (a, b) => a + b'))
  assert.ok(codeLine, 'code line rendered')
  const codeMainPart = codeLine.split(' \u2502 ')[0].trimEnd()
  assert.equal(codeMainPart.trimStart(), 'const sum = (a, b) => a + b', 'pure copy without left gutter or right border')
  assert.equal(joined.includes('\u2570\u2500'), false, 'no bottom box border on code block')

  // Collapsed observation capsule (no user arrow)
  assert.ok(joined.includes('\u2514 观测'))
  assert.ok(joined.includes('#987654'))
  assert.equal(joined.includes('\u258e \u276f [acp:observation'), false)

  // Layout C top statusBar at row 0 (omits 已连接 & 更多历史) + bottom divider & composer input (0 bottom status row).
  const topPlain = plainRows[0]
  assert.ok(topPlain.includes('\u25cf'))
  assert.ok(topPlain.includes('架构评审'))
  assert.ok(topPlain.includes('#wide1450'))
  assert.ok(topPlain.includes('engineer'))
  assert.ok(topPlain.includes('gpt-5'))
  assert.ok(topPlain.includes('ctx 33%'))
  assert.equal(topPlain.includes('已连接'), false)
  assert.equal(topPlain.includes('更多历史'), false)

  const dividerPlain = plainRows[plainRows.length - 2]
  assert.ok(dividerPlain.startsWith('\u2500'), 'composer divider sits on second-to-last row')
  assert.ok(dividerPlain.includes('^O 折叠'), 'bottom divider carries compact keyhints')
  assert.ok(plainRows[plainRows.length - 1].startsWith('\u276f '), 'last row is composer input (no bottom status bar)')
})

test('Golden Frame 2 (100x30 split): dual panes + per-pane headers + │ padding + list-layer card + single-line Toast pill', () => {
  const s0 = createSessionState()
  s0.ingest({
    type: 'snapshot',
    header: { id: 'session-alpha1111', title: '前端样式' },
    projections: { values: { title: '前端样式' } },
    cursor: 1,
    hasMore: false,
    records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '左窗格消息' }] } } }],
  })
  const s1 = createSessionState()
  s1.ingest({
    type: 'snapshot',
    header: { id: 'session-beta2222', title: '后端连接' },
    projections: { values: { title: '后端连接' } },
    cursor: 1,
    hasMore: false,
    records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '右窗格消息' }] } } }],
  })

  const stream = fakeStream(100, 30)
  const screen = new Screen(stream)
  const details = createDetails({})
  const theme = createTheme('catppuccin-mocha', { capability: 'ansi256' })
  const keymap = createKeymap()
  const layers = createLayers()
  const ui = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, folded: new Set(), anchor: null }
  openList(ui, {
    title: '会话列表',
    hint: '↑↓ 选 · Enter 切 · Esc 关',
    rows: [{ label: '前端样式 · dsh-trail' }, { label: '后端连接 · dsh-trail' }],
  })
  layers.push(createListLayer(ui))

  const toast = createToast(() => {})
  toast.show('已复制 64B', { level: 'success', durationMs: 0, paneIndex: 0 })

  const panes = [
    { sessionId: 'session-alpha1111', state: s0, extra: { connected: true, running: true, note: '', queueSize: 2 }, scroll: 0 },
    { sessionId: 'session-beta2222', state: s1, extra: { connected: true, running: false, note: '', queueSize: 0 }, scroll: 0 },
  ]
  const view = createScreenView({
    screen, keymap, details, theme, capability: 'ansi256', panes, layers, ui, toast,
    focus: () => 0, split: () => true, orientation: () => 'vertical', prefix: () => false,
    state: () => s0, extra: () => panes[0].extra,
  })
  view.draw()

  const { plainRows } = assertFrameBounds(stream.text, 100, 30, '100x30')
  const joined = plainRows.join('\n')

  // Global Layout C top status bar + per-pane headers with #ID & 1-col padding on divider
  assert.ok(plainRows[0].includes('\u25cf 前端样式'))
  assert.ok(plainRows[0].includes('#alpha111'))
  assert.ok(plainRows[1].includes('\u25cf #alpha111 \u00b7 前端样式 [焦点]'))
  assert.ok(plainRows[1].includes('\u25cb #beta2222 \u00b7 后端连接'))
  assert.ok(plainRows[1].includes(' \u2502 '))

  // Modal list-layer uses rounded box
  assert.ok(joined.includes('\u256d\u2500 会话列表'))
  assert.ok(joined.includes('\u2570\u2500 ↑↓ 选'))

  // Single-line toast pill appears above composer divider (with 队列 2), followed by composer input
  const toastRowIdx = plainRows.findIndex(r => r.includes('\u2713 已复制 64B'))
  assert.ok(toastRowIdx >= 0, 'single-line toast rendered')
  assert.ok(plainRows[toastRowIdx + 1].startsWith('\u2500'), 'composer rule follows single-line toast')
  assert.ok(plainRows[toastRowIdx + 1].includes('队列 2'), 'composer divider displays queue size')
  assert.ok(plainRows[plainRows.length - 1].startsWith('\u276f '), 'composer input occupies bottom row')

  toast.dispose()
})

test('Golden Frame 3 (50x24 narrow): CJK/ZWJ input + compact completion + pending rounded card stacked above', () => {
  const state = createSessionState()
  state.ingest({
    type: 'snapshot',
    header: { id: 'session-narrow50' },
    projections: {},
    cursor: 1,
    hasMore: false,
    records: [{ event: { seq: 1, type: 'assistant/message', data: { role: 'assistant', content: [{ type: 'text', text: '窄屏正文' }] } } }],
  })

  const stream = fakeStream(50, 24)
  const screen = new Screen(stream)
  const details = createDetails({})
  const theme = createTheme('violet-frost', { capability: 'truecolor' })
  const keymap = createKeymap()
  const layers = createLayers()
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-narrow',
    agentId: 'session-narrow50',
    event: 'approval/request',
    request: { toolName: 'run_shell', callId: 'c9', reason: '需要确认窄屏下中文提示折行对齐' },
  })
  const ui = {
    input: '你好👨‍👩‍👧‍👦测试窄屏中文输入',
    cursor: 0,
    steer: false,
    completions: [
      { text: '/details', description: '调整详细程度', replace: '/details ' },
      { text: '/sessions', description: '列出本机会话', replace: '/sessions ' },
    ],
    completionIndex: 0,
    folded: new Set(),
    anchor: null,
  }
  const bottom = createBottom({ layers, keymap, state: ui })
  ui.cursor = bottom.cursor
  const panes = [{ sessionId: 'session-narrow50', state, extra: { connected: true, running: false, note: '', queueSize: 0 }, scroll: 0 }]

  layers.push(createPendingLayer({ pending, ui, panes, settlePending: () => {} }))
  layers.push({ id: 'completion', priority: 40, lines: ctx => completionLines(ui, ctx) })

  const view = createScreenView({
    screen, keymap, details, theme, capability: 'truecolor', panes, layers, ui,
    cursor: () => bottom.cursor,
    focus: () => 0, split: () => false, orientation: () => 'vertical', prefix: () => false,
    state: () => state, extra: () => panes[0].extra,
  })
  view.draw()

  const { plainRows } = assertFrameBounds(stream.text, 50, 24, '50x24')
  const pendingTopIdx = plainRows.findIndex(r => r.includes('\u256d\u2500') && r.includes('[授权] run_shell'))
  const pendingBotIdx = plainRows.findIndex(r => r.includes('\u2570\u2500') && r.includes('允许一次'))
  const compHeaderIdx = plainRows.findIndex(r => r.includes('\u2500\u2500 补全'))
  const ruleIdx = plainRows.findIndex((r, idx) => idx > compHeaderIdx && /^\u2500{10,}$/.test(r.trim()))

  assert.ok(pendingTopIdx >= 0, 'pending rounded card top rendered')
  assert.ok(pendingBotIdx > pendingTopIdx, 'pending rounded card bottom rendered')
  assert.ok(compHeaderIdx > pendingBotIdx, 'compact completion stacked below pending card')
  assert.ok(ruleIdx > compHeaderIdx, 'composer rule sits directly below compact completion')
  // Compact completion must NOT have rounded borders of its own
  const compSlice = plainRows.slice(compHeaderIdx, ruleIdx).join('\n')
  assert.equal(compSlice.includes('\u256d'), false)
  assert.equal(compSlice.includes('\u2570'), false)
})

test('Golden Frame 4 (80x24): empty-session centered CJK wordmark + CJK/ZWJ cursor alignment + list-layer CJK alignment', () => {
  const state = createSessionState()
  state.ingest({
    type: 'snapshot',
    header: { id: 'session-80x24' },
    projections: {},
    cursor: 1,
    hasMore: false,
    records: [
      {
        event: {
          seq: 1,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: hidden from empty welcome' }] }] },
        },
      },
    ],
  })

  const stream = fakeStream(80, 24)
  const screen = new Screen(stream)
  const details = createDetails({})
  const theme = createTheme('nord-mist', { capability: 'ansi256' })
  const keymap = createKeymap()
  const layers = createLayers()
  const inputText = '查看 👨‍👩‍👧‍👦 汉字'
  const ui = {
    input: inputText,
    cursor: inputText.length,
    steer: false,
    completions: [],
    completionIndex: 0,
    folded: new Set(),
    anchor: null,
  }
  const bottom = createBottom({ layers, keymap, state: ui })
  openList(ui, {
    title: '选择工作区会话',
    hint: '↑↓ · Enter · Esc',
    rows: [
      { label: '中文项目 👨‍👩‍👧‍👦 · src/main.mjs' },
      { label: '文档审校 · docs/设计.md' },
    ],
  })
  layers.push(createListLayer(ui))

  const panes = [{ sessionId: 'session-80x24', state, extra: { connected: true, running: false, note: '', queueSize: 0 }, scroll: 0 }]
  const view = createScreenView({
    screen, keymap, details, theme, capability: 'ansi256', panes, layers, ui,
    cursor: () => bottom.cursor,
    focus: () => 0, split: () => false, orientation: () => 'vertical', prefix: () => false,
    state: () => state, extra: () => panes[0].extra,
  })
  view.draw()

  const { plainRows } = assertFrameBounds(stream.text, 80, 24, '80x24')

  // 1. Centered CJK wordmark (unaffected by background [work-state])
  const welcomeRow = plainRows.find(r => r.includes('直接输入开始新会话'))
  assert.ok(welcomeRow)
  assert.equal(welcomeRow.match(/^ */)[0].length, 31)

  // 2. Cursor lands right after '❯ 查看 👨‍👩‍👧‍👦 汉字'
  const cursor = parseCursor(stream.text)
  assert.equal(cursor.col, visibleWidth('\u276f ' + inputText) + 1)

  // 3. List-layer card right border aligns vertically across all CJK/ZWJ rows
  const cardRows = plainRows.filter(r => r.trimStart().startsWith('\u256d') || r.trimStart().startsWith('\u2502') || r.trimStart().startsWith('\u2570'))
  assert.ok(cardRows.length >= 4)
  const widths = new Set(cardRows.map(r => visibleWidth(r)))
  assert.equal(widths.size, 1, 'all rounded card rows share identical right-edge alignment: ' + JSON.stringify([...widths]))
})

// ---------------------------------------------------------------------------
// Overlay depth (B4): a modal card pushes the transcript *back* by repainting it
// with a palette mixed toward the darkest surface. A terminal has no alpha
// channel, so "dimmed" means different SGR bytes for the same characters -- never
// an extra colour layer painted on top. The side panel sits on that same surface,
// so it is pushed back together with the transcript, while the card, the top bar
// and the composer keep the full-brightness palette.

const rowOf = (frameText, needle) =>
  frameText.split('\r\n').find(row => stripAnsi(row).includes(needle)) ?? ''

/** The SGR sequence in effect immediately before `needle` inside one raw row. */
const sgrBefore = (row, needle) => {
  const at = row.indexOf(needle)
  if (at < 0) return ''
  const seqs = [...row.slice(0, at).matchAll(/\x1b\[[0-9;]*m/gu)]
  return seqs.length > 0 ? seqs[seqs.length - 1][0] : ''
}

/** Bright frame, the same frame with a list card open, and the frame after closing it. */
const overlayScene = ({ themeName = 'midnight', capability = 'truecolor', columns = 120, rows = 35 } = {}) => {
  const state = createSessionState()
  state.ingest({
    type: 'snapshot',
    header: { id: 'session-overlay120', title: '遮罩景深' },
    projections: { values: { title: '遮罩景深', contextPressure: { projectedTokens: 42000, contextWindow: 128000 } } },
    cursor: 2,
    hasMore: false,
    records: [
      {
        event: {
          seq: 1,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 压暗侧栏\nnext: B4 浮层遮罩' }] }] },
        },
      },
      {
        event: {
          seq: 2,
          type: 'assistant/message',
          data: { message: { role: 'assistant', content: [{ type: 'text', text: 'OVERLAY_BODY_MARKER 浮层下的正文' }] } },
        },
      },
    ],
  })

  const stream = fakeStream(columns, rows)
  const screen = new Screen(stream)
  const theme = createTheme(themeName, { capability })
  const layers = createLayers()
  const ui = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, folded: new Set(), anchor: null }
  const panes = [{
    sessionId: 'session-overlay120',
    state,
    extra: { connected: true, running: false, note: '', queueSize: 0 },
    scroll: 0,
  }]
  const view = createScreenView({
    screen, keymap: createKeymap(), details: createDetails({}), theme, capability, panes, layers, ui,
    sidepanelWorkState: true,
    focus: () => 0, split: () => false, orientation: () => 'vertical', prefix: () => false,
    state: () => state, extra: () => panes[0].extra,
  })

  const frames = {}
  view.draw()
  frames.bright = stream.text
  stream.clear()
  openList(ui, {
    title: '会话列表',
    hint: '↑↓ 选 · Enter 切 · Esc 关',
    rows: [{ label: '遮罩景深 · dsh-trail' }, { label: '侧栏压暗 · dsh-trail' }],
  })
  layers.push(createListLayer(ui))
  view.draw()
  frames.overlay = stream.text
  stream.clear()
  ui.list = null
  view.draw()
  frames.restored = stream.text

  const pal = paletteOf(theme, capability)
  return { frames, pal, dim: dimPalette(pal) }
}

test('Golden Frame 5 (120x35 wide): a modal card repaints the transcript and the side panel with the dimmed palette, keeps the card and chrome bright, and restores on close', () => {
  const { frames, pal, dim } = overlayScene()
  const { bright, overlay, restored } = frames
  assertFrameBounds(bright, 120, 35, '120x35/bright')
  assertFrameBounds(overlay, 120, 35, '120x35/overlay')
  assert.notEqual(dim.assistantText, pal.assistantText, 'the blend actually changes the colour')

  // 1. Baseline: transcript and side panel values use the full palette.
  const brightBody = rowOf(bright, 'OVERLAY_BODY_MARKER')
  const brightGoal = rowOf(bright, 'goal')
  assert.equal(sgrBefore(brightBody, 'OVERLAY_BODY_MARKER'), pal.assistantText)
  assert.equal(sgrBefore(brightGoal, '压暗侧栏'), pal.assistantText)

  // 2. Under the card the same characters are repainted with the dimmed palette ...
  const dimBody = rowOf(overlay, 'OVERLAY_BODY_MARKER')
  const dimGoal = rowOf(overlay, 'goal')
  assert.equal(sgrBefore(dimBody, 'OVERLAY_BODY_MARKER'), dim.assistantText)
  assert.equal(sgrBefore(dimGoal, '压暗侧栏'), dim.assistantText)
  // ... and only the colours changed: same text, same columns, nothing laid on top.
  assert.equal(stripAnsi(dimBody), stripAnsi(brightBody))
  assert.equal(visibleWidth(stripAnsi(dimBody)), visibleWidth(stripAnsi(brightBody)))
  const railPart = row => {
    const plain = stripAnsi(row)
    const at = plain.lastIndexOf('\u2502')
    return at >= 0 ? plain.slice(at) : plain
  }
  assert.equal(railPart(dimGoal), railPart(brightGoal), 'the side panel keeps its text, only its colours are pushed back')
  assert.equal(overlay.includes(pal.assistantText + '  OVERLAY_BODY_MARKER'), false)

  // 3. The card itself stays at full brightness (borderFocus, not the dimmed one).
  const cardRow = rowOf(overlay, '会话列表')
  assert.ok(cardRow.includes(pal.borderFocus + '\u256d\u2500 '), 'the card border keeps the bright palette')
  assert.equal(cardRow.includes(dim.borderFocus), false)

  // 4. Chrome is not repainted at all: what was bright on screen stays bright bytes.
  assert.equal(stripAnsi(overlay).includes('\u25cf 遮罩景深'), false, 'top status bar is not repainted')
  assert.equal(stripAnsi(overlay).includes('输入消息 \u00b7 @ 文件'), false, 'composer is not repainted')

  // 5. Closing the card puts the transcript and the panel back on the bright palette.
  assert.equal(sgrBefore(rowOf(restored, 'OVERLAY_BODY_MARKER'), 'OVERLAY_BODY_MARKER'), pal.assistantText)
  assert.equal(sgrBefore(rowOf(restored, 'goal'), '压暗侧栏'), pal.assistantText)
  assert.equal(restored.includes(dim.assistantText), false, 'no dimmed role survives the close')
})

test('Golden Frame 6 (120x28 wide, ansi256): the same overlay depth falls back to SGR 2 faint on transcript and side panel while the card stays unfainted', () => {
  const { frames, pal } = overlayScene({ themeName: 'catppuccin-mocha', capability: 'ansi256', rows: 28 })
  const { bright, overlay } = frames
  assertFrameBounds(bright, 120, 28, '120x28/bright')
  assertFrameBounds(overlay, 120, 28, '120x28/overlay')

  const faint = dimSgr(pal.assistantText)
  assert.equal(faint, pal.assistantText.slice(0, -1) + ';2m', '256-colour roles gain the faint attribute, not a blend')
  assert.equal(sgrBefore(rowOf(bright, 'OVERLAY_BODY_MARKER'), 'OVERLAY_BODY_MARKER'), pal.assistantText)
  assert.equal(sgrBefore(rowOf(overlay, 'OVERLAY_BODY_MARKER'), 'OVERLAY_BODY_MARKER'), faint)
  assert.equal(sgrBefore(rowOf(overlay, 'goal'), '压暗侧栏'), faint)
  assert.ok(rowOf(overlay, '会话列表').includes(pal.borderFocus + '\u256d\u2500 '), 'the card border keeps the untouched role')
})
