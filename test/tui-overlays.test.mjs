import test from 'node:test'
import assert from 'node:assert/strict'
import { renderCard, cardDimensions } from '../src/ui/card.mjs'
import { createToast, TOAST_FADE_IN_MS, TOAST_FADE_OUT_MS } from '../src/ui/toast.mjs'
import { createPendingLayer } from '../src/ui/pending-layer.mjs'
import { createPending } from '../src/session/pending.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { openList, createListLayer } from '../src/ui/list-layer.mjs'
import { createCompletionLayer } from '../src/ui/completion-layer.mjs'
import { Screen } from '../src/ui/screen.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { S } from '../src/render/symbols.mjs'

const palette = paletteOf(createTheme('midnight', { capability: 'ansi256' }), 'ansi256')

test('renderCard draws rounded borders with outer/inner margins, wraps, and sanitizes header/hint', () => {
  const { outerMargin, cardWidth, innerWidth } = cardDimensions(50, 84)
  assert.equal(outerMargin, 1)
  assert.equal(cardWidth, 48)
  assert.equal(innerWidth, 44)

  const lines = renderCard({
    title: '审批\x1b[31m\x07标题',
    badge: '#call_1\x1b]0;x\x07',
    rows: ['这是一段超长的测试内容需要按照内框宽度安全折行并且不能超出右边框'],
    hint: 'y 允许 · \x1b[2KEsc 退出',
    width: 50,
    palette,
  })
  assert.ok(stripAnsi(lines[0]).startsWith(' \u256d\u2500 审批标题'))
  assert.ok(stripAnsi(lines[0]).includes('#call_1'))
  assert.ok(stripAnsi(lines[lines.length - 1]).startsWith(' \u2570\u2500 y 允许'))
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 50, 'overflow: ' + visibleWidth(line))
    assert.equal(/\x1b\]0;/.test(line), false)
    assert.equal(/\x1b\[2K/.test(line), false)
  }
})

test('createToast replaces timers cleanly, unrefs timer, clears per-pane, and renders single-line pill', async () => {
  let redraws = 0
  const toast = createToast(() => { redraws += 1 })
  const first = toast.show('first\x1b]0;bad\x07', { level: 'info', durationMs: 40, paneIndex: 0 })
  assert.equal(first.text, 'first')
  const second = toast.show('已复制 128B', { level: 'success', durationMs: 80, paneIndex: 1 })
  assert.equal(second.text, '已复制 128B')
  assert.equal(redraws, 2)

  // Waiting past first timer (50ms) does NOT clear second timer (80ms)
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.equal(toast.current()?.text, '已复制 128B')

  const pill = toast.render(60, palette)
  assert.ok(pill)
  assert.equal(pill.includes('\n'), false)
  assert.equal(stripAnsi(pill).includes('\u256d'), false, 'no 3-row box')
  assert.ok(stripAnsi(pill).includes('\u2713 已复制 128B'))
  assert.ok(visibleWidth(pill) <= 60)

  // clearForPane ignores mismatched paneIndex and clears matching paneIndex
  assert.equal(toast.clearForPane(0), false)
  assert.equal(toast.current()?.text, '已复制 128B')
  assert.equal(toast.clearForPane(1), true)
  assert.equal(toast.current(), null)

  // error level uses S.error with U+FE0E
  toast.show('boom', { level: 'error', durationMs: 0 })
  const errPill = toast.render(60, palette)
  assert.ok(errPill.includes(S.error))
  toast.dispose()
})

test('createPendingLayer renders approval & question cards with callId/pane badges and gates keys on empty composer', () => {
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-1',
    agentId: 'session-12345678abcd',
    event: 'approval/request',
    request: {
      toolName: '\x1b[31mrun_code\x1b[0m',
      reason: '需要写入路径\x1b]0;evil\x07',
      callId: 'Wjdx9Zc',
      destructive: true,
    },
  })
  const ui = { input: 'drafting reply' }
  const settled = []
  const layer = createPendingLayer({
    pending,
    ui,
    panes: [{ sessionId: 'session-12345678abcd' }, { sessionId: 'session-other' }],
    onSettle: outcome => settled.push(outcome),
    isSplit: () => true,
  })
  assert.equal(layer.id, 'pending')
  assert.equal(layer.priority, 30)

  const lines = layer.lines({ width: 80, palette })
  const plain = lines.map(stripAnsi).join('\n')
  assert.ok(plain.includes('\u256d\u2500'))
  assert.ok(plain.includes('[授权] run_code'))
  assert.ok(plain.includes('窗格 1/2'))
  assert.ok(plain.includes('#Wjdx9Zc'))
  assert.ok(lines[0].includes(palette.error), 'destructive approval uses error border')
  assert.equal(/\x1b\]0;/.test(lines.join('\n')), false)

  // The card must say what actually works while the composer holds text: the bare
  // y/n hint would be a lie, because those keys are typed into the box.
  assert.ok(plain.includes('Alt+Y'), 'typing hint offers Alt chords: ' + plain)
  assert.ok(plain.includes('Alt+N'))
  assert.equal(plain.includes('y \u5141\u8bb8\u4e00\u6b21'), false, 'bare y hint is not shown while typing')

  // While composer is non-empty, y/n/Ctrl+C are NOT hijacked; Esc still defers to 'next'
  assert.equal(layer.handleKey('y'), false)
  assert.equal(layer.handleKey('n'), false)
  assert.equal(layer.handleKey('\u0003'), false)
  assert.equal(layer.handleKey('\u001b'), true)
  assert.deepEqual(settled.pop(), { kind: 'next' })

  // Alt chords do decide, because Alt+Y cannot be mistaken for a typed letter.
  assert.equal(layer.handleKey('\u001by'), true)
  assert.deepEqual(settled.pop(), { kind: 'result', value: 'allowed-once' })
  assert.equal(layer.handleKey('\u001bN'), true)
  assert.deepEqual(settled.pop(), { kind: 'result', value: 'rejected' })
  assert.equal(layer.handleKey('\u001bn'), true, 'reopened: still an approval card')
  settled.pop()

  // When composer is empty, the plain hints come back and y/n work
  ui.input = ''
  const plainEmpty = layer.lines({ width: 80, palette }).map(stripAnsi).join('\n')
  assert.ok(plainEmpty.includes('y \u5141\u8bb8\u4e00\u6b21'), 'empty composer shows the bare chord: ' + plainEmpty)
  assert.equal(layer.handleKey('y'), true)
  assert.deepEqual(settled.pop(), { kind: 'result', value: 'allowed-once' })
  assert.equal(layer.handleKey('\u0003'), true)
  assert.deepEqual(settled.pop(), { kind: 'next' })

  // Switch to question card
  pending.remove('ev-1')
  pending.add({
    type: 'waterfall',
    eventId: 'ev-2',
    agentId: 'session-12345678abcd',
    event: 'user-questions/request',
    request: {
      questions: [{
        id: 'q1',
        question: '选哪一个？',
        options: [{ label: '方案A' }, { label: '方案B' }],
      }],
    },
  })
  const qLines = layer.lines({ width: 80, palette })
  assert.ok(qLines[0].includes(palette.accent), 'question card uses accent border')
  assert.equal(layer.handleKey('2'), true)
  assert.equal(pending.first.selected.has('方案B'), true)
  assert.equal(layer.handleKey('\r'), true)
  assert.deepEqual(settled.pop(), { kind: 'result', value: { answers: [{ id: 'q1', selected: ['方案B'] }] } })
})

test('layers + list-layer + pending-layer + completion route keys top-down and Screen.layerRows preserves bottom layers', () => {
  const ui = { input: '', completions: [{ text: '/help', description: 'help' }], list: null }
  openList(ui, { title: '列表', rows: [{ label: 'A' }, { label: 'B' }] })
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-3',
    agentId: 's1',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'ok' },
  })

  const layers = createLayers()
  const compSeen = []
  layers.push({
    id: 'completion',
    priority: 40,
    lines: () => ['── 补全 1-1/1 ──', ' ▸ /help'],
    handleKey: k => {
      if (k === '\u001b[B' && ui.completions.length > 0) { compSeen.push(k); return true }
      return false
    },
  })
  layers.push(createListLayer(ui))
  layers.push(createPendingLayer({ pending, ui, settlePending: () => {} }))

  // Draw order: list (20) -> pending (30) -> completion (40)
  assert.deepEqual(layers.entries({ width: 70 }).map(e => e.id), ['list', 'pending', 'completion'])

  // Down arrow goes to completion first, not list!
  assert.equal(layers.handleKey('\u001b[B', {}), true)
  assert.deepEqual(compSeen, ['\u001b[B'])
  assert.equal(ui.list.index, 0)

  // Screen.layerRows keeps completion & pending intact when height is tight
  const screen = new Screen({ columns: 70, rows: 14, write() {} })
  const entries = layers.entries({ width: 70, palette })
  const rows = screen.layerRows(entries, 70, 14, 3, 0) // cap = 9
  const text = rows.map(stripAnsi).join('\n')
  assert.ok(text.includes('/help'), 'completion preserved')
  assert.ok(text.includes('[授权] bash'), 'pending preserved')
})

test('renderCard splits embedded newlines cleanly and closes unclosed OSC 8 without SGR', () => {
  const lines = renderCard({
    title: 'T',
    rows: ['first\nsecond\r\nthird', '\x1b]8;;https://example.com\x07click'],
    width: 24,
    palette: null,
  })
  for (const line of lines) {
    assert.equal(line.includes('\n'), false, 'raw newline inside card row: ' + JSON.stringify(line))
    assert.equal(line.includes('\r'), false, 'raw CR inside card row: ' + JSON.stringify(line))
    assert.ok(visibleWidth(line) <= 24)
  }
  const plain = lines.map(stripAnsi).join('\n')
  assert.ok(plain.includes('first') && plain.includes('second') && plain.includes('third'))
  const linkRow = lines.find(l => l.includes('https://example.com'))
  assert.ok(linkRow.includes('\x1b]8;;\x07'), 'OSC 8 closed inside card row: ' + JSON.stringify(linkRow))
})

test('renderCard supports centered card, centered badge/logo/subtitle, dividers, and bg highlight rows', () => {
  const atelierPal = paletteOf(createTheme('midnight', { capability: 'ansi256', artPack: 'atelier' }), 'ansi256')
  const lines = renderCard({
    badge: 'v0.5.6',
    badgeAlign: 'center',
    logo: ['DSH'],
    subtitle: '终端伴侣\x1b]0;bad\x07',
    subtitleDivider: true,
    rows: [
      { text: '▸ 选项一', bg: atelierPal.selectionBg },
      { divider: true },
      '普通行',
    ],
    hint: 'Esc 返回',
    width: 60,
    maxWidth: 40,
    center: true,
    palette: atelierPal,
  })
  const plain = lines.map(stripAnsi)
  // Card width 40 centered inside 60 -> 10-space left margin
  assert.equal(plain[0].match(/^ */)[0].length, 10)
  assert.ok(plain[0].includes('v0.5.6'))
  assert.ok(plain.some(l => l.includes('DSH')))
  assert.ok(plain.some(l => l.includes('终端伴侣')))
  assert.ok(plain.some(l => l.includes('\u251c\u2504')), 'atelier divider uses dashed rule')
  assert.equal(lines.join('\n').includes('\x1b]0;'), false)
  for (const line of lines) assert.ok(visibleWidth(line) <= 60)
})

test('pending-layer does not falsely match pane 1 when agentId and sessionId are missing', () => {
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-missing-agent',
    event: 'approval/request',
    request: { toolName: 't', reason: 'r' },
  })
  const layer = createPendingLayer({
    pending,
    ui: { input: '' },
    panes: [{}, { sessionId: 's2' }],
    isSplit: () => true,
  })
  const plain = layer.lines({ width: 60 }).map(stripAnsi).join('\n')
  assert.equal(plain.includes('窗格 1/2'), false, 'must not match empty sessionId with missing agentId: ' + plain)
})

test('toast.render strictly obeys narrow widths < 10 down to width=1', () => {
  const toast = createToast()
  toast.show('非常长的提示消息测试内容', { level: 'error', durationMs: 0 })
  for (let w = 1; w <= 12; w += 1) {
    const out = toast.render(w, palette)
    assert.ok(visibleWidth(out) <= w, `width=${w} overflowed: vw=${visibleWidth(out)} out=${JSON.stringify(out)}`)
  }
  toast.dispose()
})

test('pending-layer and completion-layer handle kitty CSI u sequences directly', () => {
  const pending = createPending()
  const settled = []
  pending.add({
    type: 'waterfall',
    eventId: 'ev-kitty-pending',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'run' },
  })
  const ui = { input: 'draft' }
  const layer = createPendingLayer({
    pending,
    ui,
    answerApproval: val => { settled.push(val) },
    settlePending: ev => { settled.push(ev.kind) },
  })
  // Alt+Y with NumLock (121;131u) approves even while composer has text
  assert.equal(layer.handleKey('\u001b[121;131u'), true)
  assert.deepEqual(settled, ['allowed-once'])
  // Alt+N (110;3u) rejects
  assert.equal(layer.handleKey('\u001b[110;3u'), true)
  assert.deepEqual(settled, ['allowed-once', 'rejected'])
  // Esc (27u) defers
  assert.equal(layer.handleKey('\u001b[27u'), true)
  assert.deepEqual(settled, ['allowed-once', 'rejected', 'next'])
  // Ctrl+C (99;5u) with empty composer defers
  ui.input = ''
  assert.equal(layer.handleKey('\u001b[99;5u'), true)
  assert.deepEqual(settled, ['allowed-once', 'rejected', 'next', 'next'])

  // completion-layer Shift+Tab (9;2u) cycles backwards
  const compUi = {
    input: '/t',
    cursor: 2,
    completions: [{ replace: '/theme' }, { replace: '/tools' }],
    completionIndex: 0,
  }
  const compLayer = createCompletionLayer({
    ui: compUi,
    refreshCompletions: () => {},
    requestRedraw: () => {},
    submit: () => {},
  })
  assert.equal(compLayer.handleKey('\u001b[9;2u'), true)
  assert.equal(compUi.completionIndex, 1)
})

test('Screen with topBarLines and createPendingLayer caps overlay rows cleanly at tight terminal heights with outerBorder on/off', () => {
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-tight',
    agentId: 's1',
    event: 'approval/request',
    request: { toolName: 'run_command', reason: 'line1\nline2\nline3\nline4\nline5' },
  })
  const ui = { input: 'draft' }
  const layers = createLayers()
  layers.push(createPendingLayer({ pending, ui, settlePending: () => {} }))

  for (const outerBorder of [false, true]) {
    const chunks = []
    const screen = new Screen({ columns: 70, rows: 14, write(t) { chunks.push(t); return true } })
    const entries = layers.entries({ width: outerBorder ? 68 : 70, maxRows: 8, palette })
    screen.draw(['body-1', 'body-2'], {
      outerBorder,
      topBarLines: ['TOP-1', 'TOP-2'],
      ruleLabel: '运行中',
      ruleRight: '^B 分屏',
      input: ui.input,
      layerEntries: entries,
      palette,
    })
    const plainRows = stripAnsi(chunks.join('').replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '')).split('\r\n')
    assert.equal(plainRows.length, 14)
    const joined = plainRows.join('\n')
    assert.ok(joined.includes('TOP-1'))
    assert.ok(joined.includes('TOP-2'))
    assert.ok(joined.includes('draft'))
    for (const r of plainRows) assert.ok(visibleWidth(r) <= 70)
  }
})

test('toast fade-in/steady/fade-out phases preserve stripAnsi invariance across truecolor, ansi256, basic16, and none', () => {
  assert.equal(TOAST_FADE_IN_MS, 150)
  assert.equal(TOAST_FADE_OUT_MS, 250)

  let nowMs = 10_000
  const toast = createToast(() => {}, { now: () => nowMs })
  toast.show('已保存配置', { level: 'success', durationMs: 2600 })

  const truePal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const a256Pal = paletteOf(createTheme('midnight', { capability: 'ansi256' }), 'ansi256')
  const b16Pal = paletteOf(createTheme('midnight', { capability: 'basic16' }), 'basic16')
  const nonePal = paletteOf(createTheme('midnight', { capability: 'none' }), 'none')

  const atIn = nowMs + 50
  const atSteady = nowMs + TOAST_FADE_IN_MS + 100
  const atOut = nowMs + 2600 - 100

  for (const pal of [truePal, a256Pal, b16Pal]) {
    const rIn = toast.render(60, pal, atIn)
    const rSteady = toast.render(60, pal, atSteady)
    const rOut = toast.render(60, pal, atOut)
    assert.notEqual(rIn, rSteady, 'fade-in differs in ANSI styling from steady')
    assert.notEqual(rOut, rSteady, 'fade-out differs in ANSI styling from steady')
    assert.equal(stripAnsi(rIn), stripAnsi(rSteady))
    assert.equal(stripAnsi(rOut), stripAnsi(rSteady))
    assert.ok(visibleWidth(rIn) <= 60)
    assert.ok(visibleWidth(rOut) <= 60)
  }

  // Truecolor blends RGB channels rather than falling back to plain uncolored text
  const tcIn = toast.render(60, truePal, atIn)
  assert.match(tcIn, /\x1b\[38;2;\d+;\d+;\d+m/)
  assert.match(tcIn, /\x1b\[48;2;\d+;\d+;\d+m/)

  // basic16 / ansi256 apply SGR dim
  assert.ok(toast.render(60, b16Pal, atIn).includes(b16Pal.dim))
  assert.ok(toast.render(60, a256Pal, atOut).includes(a256Pal.dim))

  // NO_COLOR / none / null never emit ANSI across any phase
  for (const emptyPal of [nonePal, null]) {
    for (const ts of [atIn, atSteady, atOut]) {
      const out = toast.render(60, emptyPal, ts)
      assert.equal(/\x1b/.test(out), false)
      assert.equal(out, stripAnsi(toast.render(60, truePal, atSteady)))
    }
  }

  // durationMs: 0 stays steady
  toast.show('常驻提示', { level: 'info', durationMs: 0 })
  assert.equal(toast.render(60, truePal, nowMs), toast.render(60, truePal, nowMs + 5000))
  toast.dispose()
})

test('toast clear, clearForPane, and dispose cancel all fade and expiry timers cleanly', async () => {
  let r1 = 0
  let r2 = 0
  let r3 = 0
  let r4 = 0
  const t1 = createToast(() => { r1 += 1 })
  const t2 = createToast(() => { r2 += 1 })
  const t3 = createToast(() => { r3 += 1 })
  const t4 = createToast(() => { r4 += 1 })

  t1.show('one', { durationMs: 600 })
  assert.equal(t1.clear(), true)
  assert.equal(r1, 2)

  t2.show('two', { durationMs: 600, paneIndex: 1 })
  assert.equal(t2.clearForPane(0), false)
  assert.equal(t2.clearForPane(1), true)
  assert.equal(r2, 2)

  t3.show('three', { durationMs: 600 })
  t3.dispose()
  assert.equal(r3, 1)

  // t4 stays active past TOAST_FADE_IN_MS so its fadeInTimer fires once
  t4.show('four', { durationMs: 700 })
  assert.equal(r4, 1)

  await new Promise(resolve => setTimeout(resolve, 210))
  assert.equal(r1, 2, 'clear() cancelled fadeIn/fadeOut/expiry timers')
  assert.equal(r2, 2, 'clearForPane() cancelled fadeIn/fadeOut/expiry timers')
  assert.equal(r3, 1, 'dispose() cancelled fadeIn/fadeOut/expiry timers')
  assert.equal(r4, 2, 'active toast fired fadeIn transition redraw')

  t4.dispose()
})
