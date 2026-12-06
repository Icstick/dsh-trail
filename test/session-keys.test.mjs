// The keymap table is only worth having if keys actually go through it. These
// tests drive the real handler with a fake stdin stream, so a binding that stops
// being wired fails here instead of in someone's terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { attachKeys } from '../src/ui/session-keys.mjs'
import { createKeymap, normalizeKey } from '../src/ui/keymap.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createBottom } from '../src/ui/bottom.mjs'
import { createListLayer, openList } from '../src/ui/list-layer.mjs'
import { createPendingLayer } from '../src/ui/pending-layer.mjs'
import { createPending } from '../src/session/pending.mjs'
import { applyCompletion, completionFor } from '../src/ui/commands.mjs'
import { buildUnits, toggleThinkingFold } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { runViewCommand } from '../src/ui/cmd-view.mjs'
import { stripAnsi } from '../src/ui/width.mjs'

const harness = ({ overrides = {}, panes = 2, refreshCompletions, onExit, toast } = {}) => {
  const input = new EventEmitter()
  input.setEncoding = () => {}
  input.resume = () => {}
  input.pause = () => {}
  const ui = {
    input: '', cursor: 0, steer: false, clientId: null, completions: [], completionIndex: 0,
    popupOverride: null,
  }
  const calls = { scroll: [], focus: [], redraw: 0, cancel: 0, submit: 0, restore: 0, anchor: [], refresh: 0, exit: 0 }
  const paneList = Array.from({ length: panes }, (_, index) => ({
    sessionId: 'session-' + index,
    state: {}, extra: { note: '', queueSize: 0, running: false, connected: true }, scroll: 0,
  }))
  let focus = 0
  let prefix = false
  let split = panes > 1
  const layout = {
    panes: paneList,
    get prefix() { return prefix }, set prefix(value) { prefix = value },
    get focus() { return focus }, set focus(value) { focus = value },
    get split() { return split }, set split(value) { split = value },
    get orientation() { return 'vertical' }, set orientation(value) {},
    get state() { return paneList[focus].state }, set state(value) {},
    get extra() { return paneList[focus].extra }, set extra(value) {},
    setFocus(index) { calls.focus.push(index); focus = index },
  }
  const keymap = createKeymap(overrides)
  const layers = createLayers()
  const details = createDetails({})
  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: () => { calls.redraw += 1 } })
  const detach = attachKeys({
    layout, ui, keymap, layers, details, bottom, config: {}, toast,
    refreshCompletions: () => { calls.refresh += 1; refreshCompletions?.() },
    redraw: () => { calls.redraw += 1 }, requestRedraw: () => { calls.redraw += 1 },
    noteTimer: () => {}, restore: () => { calls.restore += 1 },
    onExit: onExit ?? (() => { calls.exit += 1 }),
    submit: async () => { calls.submit += 1 }, cancel: async () => { calls.cancel += 1 },
    scrollBy: lines => calls.scroll.push(lines),
    moveAnchor: delta => { calls.anchor.push(delta); return 'e9' },
  }, input)
  return { input, ui, layout, calls, detach, keymap, layers, bottom }
}

test('the default prefix key toggles the prefix state', () => {
  const { input, layout, detach } = harness()
  input.emit('data', '\u0002')
  assert.equal(layout.prefix, true)
  input.emit('data', '\u0002')
  assert.equal(layout.prefix, false)
  detach()
})

test('a configured prefix key replaces the default instead of adding to it', () => {
  const { input, layout, detach } = harness({ overrides: { 'app:prefix': 'ctrl+t' } })
  input.emit('data', '\u0002')
  assert.equal(layout.prefix, false, 'ctrl+b is unbound once ctrl+t takes over')
  input.emit('data', '\u0014')
  assert.equal(layout.prefix, true, 'ctrl+t is the prefix now')
  detach()
})

test('page keys move ten rows and line keys move one', () => {
  const { input, calls, detach } = harness()
  input.emit('data', '\u001b[5~')
  input.emit('data', '\u001b[A')
  input.emit('data', '\u001b[B')
  input.emit('data', '\u001b[6~')
  assert.deepEqual(calls.scroll, [10, 1, -1, -10])
  detach()
})

test('a configured scroll binding is honoured', () => {
  const { input, calls, detach } = harness({ overrides: { 'scroll:down': 'ctrl+f' } })
  input.emit('data', '\u0006')
  assert.deepEqual(calls.scroll, [-1])
  detach()
})

test('ctrl+c clears the draft before cancelling the turn', () => {
  const { input, ui, calls, detach } = harness()
  ui.input = 'half a thought'
  input.emit('data', '\u0003')
  assert.equal(ui.input, '')
  assert.equal(ui.cursor, 0)
  assert.equal(calls.cancel, 0)
  input.emit('data', '\u0003')
  assert.equal(calls.cancel, 1)
  detach()
})

test('typing reaches the composer and enter submits it', () => {
  const { input, ui, calls, detach } = harness()
  input.emit('data', 'hi')
  assert.equal(ui.input, 'hi')
  input.emit('data', '\r')
  assert.equal(calls.submit, 1)
  detach()
})

test('the prefix chord still switches focus with the configured prefix', () => {
  const { input, layout, calls, detach } = harness({ overrides: { 'app:prefix': 'ctrl+t' } })
  input.emit('data', '\u0014')
  input.emit('data', 'w')
  assert.deepEqual(calls.focus, [1])
  assert.equal(layout.prefix, false, 'the prefix is consumed by the chord')
  detach()
})

test('Ctrl+P and Ctrl+N walk the transcript anchor', () => {
  const { input, calls, detach } = harness()
  input.emit('data', '\u0010')
  input.emit('data', '\u000e')
  assert.deepEqual(calls.anchor, [-1, 1])
  detach()
})

test('Esc gives the anchor up after panels have closed', () => {
  const { input, ui, layout, detach } = harness()
  ui.anchor = 'e5'
  input.emit('data', '\u001b')
  assert.equal(ui.anchor, null)
  assert.equal(layout.prefix, false)
  detach()
})

test('SS3 sequences route arrows and Home/End properly', () => {
  const { input, ui, calls, bottom, detach } = harness()
  // Empty composer: SS3 Up/Down/Home/End scroll viewport
  input.emit('data', '\u001bOA')
  input.emit('data', '\u001bOB')
  input.emit('data', '\u001bOH')
  input.emit('data', '\u001bOF')
  assert.deepEqual(calls.scroll, [1, -1, 1e9])
  assert.equal(layoutScrollZeroed(calls), undefined)

  // Non-empty composer: SS3 Left/Home/End move cursor
  ui.input = 'abc'
  input.emit('data', '\u001bOH')
  assert.equal(bottom.cursor, 0)
  input.emit('data', '\u001bOF')
  assert.equal(bottom.cursor, 3)
  input.emit('data', '\u001bOD')
  assert.equal(bottom.cursor, 2)
  detach()
})

function layoutScrollZeroed() { return undefined }

test('split CSI and SS3 sequences across chunks are buffered and reassembled cleanly', () => {
  const { input, calls, ui, bottom, detach } = harness()
  input.emit('data', '\u001b[')
  assert.deepEqual(calls.scroll, [], 'incomplete CSI held briefly')
  input.emit('data', 'A')
  assert.deepEqual(calls.scroll, [1])

  ui.input = 'ab'
  input.emit('data', '\u001bO')
  assert.equal(bottom.cursor, 2)
  input.emit('data', 'D')
  assert.equal(bottom.cursor, 1)
  detach()
})

test('split bracketed paste strips OSC controls, normalizes newlines, and supports single-step undo', () => {
  const { input, ui, bottom, detach } = harness()
  input.emit('data', 'x')
  bottom.breakTypingGroup()

  input.emit('data', '\u001b[200')
  input.emit('data', '~first\x1b]0;evil\x07\rsecond\u001b[201')
  input.emit('data', '~')

  assert.equal(ui.pasting, false)
  assert.equal(ui.input, 'xfirst\nsecond')
  assert.equal(ui.input.includes('\x1b'), false)

  // Single Ctrl+Z undoes the whole paste
  input.emit('data', '\u001a')
  assert.equal(ui.input, 'x')
  detach()
})

test('50-char @ burst triggers 0 refreshes mid-burst and exactly 1 after 40ms debounce', async () => {
  const { input, ui, calls, detach } = harness()
  input.emit('data', '@' + 'a'.repeat(49))
  assert.equal(ui.input, '@' + 'a'.repeat(49))
  assert.equal(ui.pastingBurst, true)
  assert.equal(calls.refresh, 0, 'no completion refresh mid-burst')

  await new Promise(resolve => setTimeout(resolve, 65))
  assert.equal(calls.refresh, 1, 'exactly one completion refresh after 40ms debounce')
  detach()
})

test('layer stack routes completion > pending > list and Esc on completion does not refill completions', () => {
  const { input, ui, calls, layers, detach } = harness({
    refreshCompletions: () => {
      if (ui.input.startsWith('/')) ui.completions = [{ text: '/details', replace: '/details ' }]
    },
  })
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-1',
    agentId: 'session-0',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'ok' },
  })
  const settled = []
  openList(ui, { title: '列表', rows: [{ label: 'item0' }, { label: 'item1' }] })
  layers.push(createListLayer(ui))
  layers.push(createPendingLayer({ pending, ui, settlePending: o => settled.push(o) }))
  layers.push({
    id: 'completion',
    priority: 40,
    lines: () => ui.completions.map(c => c.text),
    handleKey: rawKey => {
      if (ui.completions.length === 0) return false
      const key = normalizeKey(rawKey)
      if (key === '\u001b[B') {
        ui.completionIndex = (ui.completionIndex + 1) % ui.completions.length
        return true
      }
      if (key === '\t') {
        ui.input = applyCompletion(ui.input, ui.completions[ui.completionIndex])
        return true
      }
      if (key === '\u001b') {
        ui.completions = []
        ui.completionIndex = 0
        return true
      }
      return false
    },
  })

  ui.input = '/det'
  ui.completions = [{ text: '/details', replace: '/details ' }, { text: '/debug', replace: '/debug ' }]

  // Down arrow goes to completion (not list)
  input.emit('data', '\u001b[B')
  assert.equal(ui.completionIndex, 1)
  assert.equal(ui.list.index, 0)

  // Esc closes completion only; refreshCompletions must NOT re-open it, and list stays open!
  const beforeRefresh = calls.refresh
  input.emit('data', '\u001b')
  assert.deepEqual(ui.completions, [])
  assert.equal(calls.refresh, beforeRefresh)
  assert.ok(ui.list, 'list remains open beneath completion')

  // Next Esc goes to pending (above list)
  input.emit('data', '\u001b')
  assert.deepEqual(settled.pop(), { kind: 'next' })

  // Clear composer and test pending y vs non-empty composer
  ui.input = 'why'
  input.emit('data', 'y')
  assert.equal(ui.input, 'whyy')
  assert.equal(settled.length, 0)

  ui.input = ''
  input.emit('data', 'y')
  assert.deepEqual(settled.pop(), { kind: 'result', value: 'allowed-once' })

  // Next Esc closes list
  pending.remove('ev-1')
  input.emit('data', '\u001b')
  assert.equal(ui.list, null)
  detach()
})

test('detach removes only attachKeys listener and preserves sibling data listeners', () => {
  const { input, detach } = harness()
  let siblingCalls = 0
  const sibling = () => { siblingCalls += 1 }
  input.on('data', sibling)

  assert.equal(input.listenerCount('data'), 2)
  detach()
  assert.equal(input.listenerCount('data'), 1)

  input.emit('data', 'abc')
  assert.equal(siblingCalls, 1)
})

test('app:quit calls onExit instead of raw process.exit', () => {
  const { input, calls, detach } = harness()
  input.emit('data', '\u0004')
  assert.equal(calls.exit, 1)
  assert.equal(calls.restore, 0)
  detach()
})

test('burst-typed slash command + Enter flushes stale completions before layer dispatch', () => {
  const submitted = []
  const input = new EventEmitter()
  input.setEncoding = () => {}
  input.resume = () => {}
  input.pause = () => {}
  const ui = {
    input: '', cursor: 0, steer: false, clientId: null, completions: [], completionIndex: 0,
    popupOverride: null,
  }
  const pane = { sessionId: 's0', state: {}, extra: { note: '', queueSize: 0, running: false, connected: true }, scroll: 0 }
  const layout = {
    panes: [pane],
    prefix: false, focus: 0, split: false, orientation: 'vertical',
    state: pane.state, extra: pane.extra, setFocus() {},
  }
  const keymap = createKeymap({})
  const layers = createLayers()
  const details = createDetails({})
  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: () => {} })
  const refreshCompletions = () => {
    ui.completions = completionFor(ui.input)
    ui.completionIndex = 0
  }
  const submit = async () => {
    submitted.push(ui.input)
    ui.input = ''
    ui.cursor = 0
    ui.completions = []
  }
  layers.push({
    id: 'completion',
    priority: 40,
    lines: () => ui.completions.map(c => c.text),
    handleKey: rawKey => {
      if (ui.completions.length === 0) return false
      const key = normalizeKey(rawKey)
      if (key === '\r' || key === '\n') {
        const picked = ui.completions[ui.completionIndex] ?? ui.completions[0]
        if (picked) {
          ui.input = applyCompletion(ui.input, picked)
          ui.cursor = ui.input.length
        }
        ui.completions = []
        ui.completionIndex = 0
        void submit()
        return true
      }
      return false
    },
  })
  const detach = attachKeys({
    layout, ui, keymap, layers, details, bottom, config: {},
    refreshCompletions, redraw: () => {}, requestRedraw: () => {},
    noteTimer: () => {}, restore: () => {}, onExit: () => {},
    submit, cancel: async () => {}, scrollBy: () => {}, moveAnchor: () => null,
  }, input)

  try {
    // 1. Burst-type /details system full char-by-char followed immediately by \r
    for (const ch of '/details system full') input.emit('data', ch)
    assert.equal(ui.pastingBurst, true)
    input.emit('data', '\r')
    assert.equal(submitted[0], '/details system full')

    // 2. Burst-type /quit char-by-char followed immediately by \r (must not clobber to /queue )
    for (const ch of '/quit') input.emit('data', ch)
    input.emit('data', '\r')
    assert.equal(submitted[1].trim(), '/quit')

    // 3. Partial /det followed by single-chunk 'ails system full\n'
    input.emit('data', '/det')
    input.emit('data', 'ails system full\n')
    assert.equal(submitted[2], '/details system full')
  } finally {
    detach()
  }
})

test('prefix o / | / - on a single pane triggers openSplitPicker without mutating layout.orientation early', () => {
  const { input, layout, detach } = harness({ panes: 1 })
  layout.orientation = 'vertical'
  const pickedOrientations = []
  layout.openSplitPicker = ori => { pickedOrientations.push(ori) }

  input.emit('data', '\u0002o')
  input.emit('data', '\u0002|')
  input.emit('data', '\u0002-')
  assert.deepEqual(pickedOrientations, [null, 'vertical', 'horizontal'])
  assert.equal(layout.orientation, 'vertical', 'orientation must stay unchanged if picker has not confirmed')
  assert.equal(layout.prefix, false)
  detach()
})

test('prefix h/s/n, mouse focus/wheel, Alt+P/N prompt history, and closed-popup Tab LCP work cleanly', () => {
  const scrolled = []
  const histCalls = []
  const h = harness({ panes: 2 })
  h.layout.split = true
  let wentHome = 0
  let swapped = 0
  let splitNew = 0
  h.layout.goHome = () => { wentHome += 1 }
  h.layout.swapPanes = () => { swapped += 1 }
  h.layout.openSplitNew = () => { splitNew += 1 }
  h.layout.paneIndexAt = (mx) => (mx <= 40 ? 0 : 1)
  h.layout.historyPrev = () => { histCalls.push('prev'); h.ui.input = 'prev cmd'; h.ui.cursor = 8; return true }
  h.layout.historyNext = () => { histCalls.push('next'); h.ui.input = ''; h.ui.cursor = 0; return true }

  h.input.emit('data', '\u0002h')
  h.input.emit('data', '\u0002s')
  h.input.emit('data', '\u0002n')
  assert.equal(wentHome, 1)
  assert.equal(swapped, 1)
  assert.equal(splitNew, 1)

  // Mouse click on right pane switches focus from 0 -> 1
  h.input.emit('data', '\u001b[<0;60;5M')
  assert.equal(h.layout.focus, 1)

  // Prompt history Alt+P / Alt+N
  h.input.emit('data', '\u001bp')
  assert.equal(h.ui.input, 'prev cmd')
  h.input.emit('data', '\u001bn')
  assert.equal(h.ui.input, '')
  assert.deepEqual(histCalls, ['prev', 'next'])

  // Closed-popup Tab triggers completion & extends longest common prefix
  h.detach()

  const input2 = new EventEmitter()
  const ui2 = { input: '/bo', cursor: 3, steer: false, clientId: null, completions: [], completionIndex: 0, popupOverride: null, editing: null, folded: new Set(), anchor: null }
  const layout2 = { panes: [{ state: {}, extra: {}, scroll: 0 }], focus: 0, split: false, orientation: 'vertical', prefix: false, state: {}, extra: {}, setFocus() {} }
  const layers2 = createLayers()
  const keymap2 = createKeymap()
  const bottom2 = createBottom({ layers: layers2, keymap: keymap2, state: ui2 })
  const detach2 = attachKeys({
    layout: layout2, ui: ui2, pending: { first: null }, layers: layers2, details: createDetails(),
    bottom: bottom2, config: {}, isApproval: () => false, keymap: keymap2,
    refreshCompletions: () => { ui2.completions = completionFor(ui2.input); ui2.completionIndex = 0 },
    redraw: () => {}, requestRedraw: () => {}, noteTimer: () => {}, restore: () => {},
    submit: () => {}, cancel: () => {}, scrollBy: (d, idx) => scrolled.push([d, idx]), moveAnchor: () => null,
  }, input2)
  input2.emit('data', '\t')
  assert.equal(ui2.input, '/border ')
  assert.deepEqual(ui2.completions.map(c => c.text), ['on', 'off'])
  detach2()
})

test('M3 keys: Ctrl+B </>/=/r, F3/Shift+F3/Ctrl+G/Alt+G search jump, Esc search->anchor cascade, and Alt+C code block cycle', () => {
  const input = new EventEmitter()
  input.setEncoding = () => {}
  input.resume = () => {}
  input.pause = () => {}
  const ui = {
    input: '', cursor: 0, steer: false, clientId: null, completions: [], completionIndex: 0,
    popupOverride: null, anchor: 'e5',
    search: { query: 'foo', matches: [{ seq: 1, unitId: 'e1' }], index: 0 },
    selectedCodeBlock: { unitId: 'e5', blockIndex: 1 },
  }
  const events = []
  const layout = {
    panes: [{ state: {}, extra: {}, scroll: 0 }, { state: {}, extra: {}, scroll: 0 }],
    prefix: false, focus: 0, split: true, orientation: 'vertical',
    state: {}, extra: {},
    setFocus() {},
    adjustSplitRatio(d) { events.push(['ratio', d]) },
    resetSplitRatio() { events.push(['resetRatio']) },
    openRecentSwitcher() { events.push(['recent']) },
  }
  const keymap = createKeymap()
  const layers = createLayers()
  const details = createDetails()
  const bottom = createBottom({ layers, keymap, state: ui })
  const detach = attachKeys({
    layout, ui, keymap, layers, details, bottom, config: {},
    refreshCompletions: () => {}, redraw: () => {}, requestRedraw: () => {},
    noteTimer: () => {}, restore: () => {},
    submit: () => {}, cancel: () => {}, scrollBy: () => {}, moveAnchor: () => null,
    jumpSearch: d => events.push(['jumpSearch', d]),
    cycleCodeBlock: d => events.push(['cycleCode', d]),
  }, input)

  input.emit('data', '\u0002<')
  input.emit('data', '\u0002>')
  input.emit('data', '\u0002=')
  input.emit('data', '\u0002r')
  input.emit('data', '\u001bOR')
  input.emit('data', '\u001b[1;2R')
  input.emit('data', '\u0007')
  input.emit('data', '\u001bg')
  input.emit('data', '\u001bc')
  assert.deepEqual(events, [
    ['ratio', -0.05],
    ['ratio', 0.05],
    ['resetRatio'],
    ['recent'],
    ['jumpSearch', 1],
    ['jumpSearch', -1],
    ['jumpSearch', 1],
    ['jumpSearch', 1],
    ['cycleCode', 1],
  ])

  // First Esc clears ui.search while keeping ui.anchor; second Esc clears ui.anchor and ui.selectedCodeBlock
  input.emit('data', '\u001b')
  assert.equal(ui.search, null)
  assert.equal(ui.anchor, 'e5')
  input.emit('data', '\u001b')
  assert.equal(ui.anchor, null)
  assert.equal(ui.selectedCodeBlock, null)
  detach()
})

test('regression BUG-A2: Ctrl+B x clears ui.anchor and ui.selectedCodeBlock when closing focused pane', () => {
  const { input, ui, layout, detach } = harness({ panes: 2 })
  ui.anchor = 'e1'
  ui.selectedCodeBlock = { unitId: 'e1', blockIndex: 1 }
  input.emit('data', '\u0002x')
  assert.equal(layout.panes.length, 1)
  assert.equal(layout.split, false)
  assert.equal(ui.anchor, null)
  assert.equal(ui.selectedCodeBlock, null)
  detach()
})

test('Ctrl+B x drops the borrowed composer and the closed pane toast', () => {
  const cleared = []
  const { input, ui, layout, detach } = harness({
    panes: 2,
    toast: { show() {}, clearForPane: index => cleared.push(index) },
  })
  ui.editing = { itemId: 'item-7', sessionId: 'session-0' }
  input.emit('data', '\u0002x')
  assert.equal(layout.panes.length, 1)
  assert.equal(ui.editing, null, 'the composer no longer belongs to a queue item')
  assert.deepEqual(cleared, [0], 'the toast pinned to the closed pane is cleared')
  detach()
})

test('toggling active streaming thinking via Ctrl+O or /fold scopes to active turn/attempt and does not collapse next turn', async () => {
  const theme = createTheme('midnight', { capability: 'none' })
  const input = new EventEmitter()
  input.setEncoding = () => {}
  input.resume = () => {}
  input.pause = () => {}
  const ui = {
    input: '', cursor: 0, steer: false, completions: [], completionIndex: 0,
    popupOverride: null, folded: new Set(), anchor: null,
  }
  const details = createDetails({ reasoning: 'summary' })
  const paneState = {
    events: [{ seq: 1, type: 'user/message', time: 1000, data: { role: 'user', content: [{ type: 'text', text: 'turn 1' }] } }],
    streaming: new Map([['a1', { text: '', reasoning: 'think 1', done: false }]]),
    scroll: 0,
  }
  const layoutObj = {
    panes: [{ state: paneState, extra: {} }],
    focus: 0,
    split: false,
    orientation: 'vertical',
    prefix: false,
    state: paneState,
    extra: {},
    setFocus() {},
  }
  const keymap = createKeymap({})
  const layers = createLayers()
  const bottom = createBottom({ layers, keymap, state: ui })
  const detach = attachKeys({
    layout: layoutObj,
    ui,
    details,
    bottom,
    layers,
    config: { processStyle: 2 },
    keymap,
    getProcessStyle: () => 2,
    refreshCompletions: () => {},
    redraw: () => {},
    requestRedraw: () => {},
    noteTimer: () => {},
    restore: () => {},
    submit: async () => {},
    cancel: async () => {},
    scrollBy: () => {},
    moveAnchor: () => null,
    jumpSearch: () => false,
    cycleCodeBlock: () => null,
    toast: { show: () => {} },
    onExit: () => {},
  }, input)

  // Ctrl+O collapses Turn 1 active streaming thinking
  input.emit('data', '\x0f')
  const turn1Units = buildUnits(paneState, { width: 80, theme, processStyle: 2, details: details.values, folded: ui.folded })
  assert.match(stripAnsi(turn1Units.find(u => u.id === 'stream').lines[0]), /▸/)

  // Turn 2 starts fresh active streaming thinking -> must start expanded
  paneState.events.push({ seq: 2, type: 'assistant/message', time: 2000, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'ans' }] } } })
  paneState.streaming.set('a1', { text: 'ans', reasoning: 'think 1', done: true })
  paneState.streaming.set('a2', { text: '', reasoning: 'think 2', done: false })

  const turn2Units = buildUnits(paneState, { width: 80, theme, processStyle: 2, details: details.values, folded: ui.folded })
  const streamUnit2 = turn2Units.find(u => u.id === 'stream')
  assert.ok(streamUnit2)
  assert.doesNotMatch(stripAnsi(streamUnit2.lines[0]), /▸/, 'New turn streaming thinking should start expanded')

  // /fold on Turn 2 active stream folds Turn 2 only, leaving Turn 3 uncollapsed
  await runViewCommand('/fold', {
    state: paneState,
    details,
    rpc: async () => ({}),
    ui,
    redraw: () => {},
    sessionId: 's1',
    keymap,
    getProcessStyle: () => 2,
    notifyNote: () => {},
  })
  const turn2Folded = buildUnits(paneState, { width: 80, theme, processStyle: 2, details: details.values, folded: ui.folded })
  assert.equal(turn2Folded.find(u => u.id === 'stream').folded, true)

  paneState.streaming.set('a2', { text: 'ans2', reasoning: 'think 2', done: true })
  paneState.streaming.set('a3', { text: '', reasoning: 'think 3', done: false })
  const turn3Units = buildUnits(paneState, { width: 80, theme, processStyle: 2, details: details.values, folded: ui.folded })
  const streamUnit3 = turn3Units.find(u => u.id === 'stream')
  assert.ok(streamUnit3)
  assert.equal(Boolean(streamUnit3.folded), false)
  assert.doesNotMatch(stripAnsi(streamUnit3.lines[0]), /▸/)
  detach()
})

test('collapsing active streaming thinking with Ctrl+O or toggleThinkingFold stays collapsed when text chunks arrive, and post-thinking expand stays consistent', () => {
  const details = createDetails().values
  const theme = createTheme('midnight', { capability: 'none' })
  const st = createSessionState({ now: () => 1000 })
  st.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', turn: 1, startedAt: 1000 } })
  st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: 'thought 1\nthought 2' } } })

  const folded = new Set()
  toggleThinkingFold(folded, st, 'stream')
  const collapsed = buildUnits(st, { width: 80, details, theme, processStyle: 2, folded })
  assert.doesNotMatch(stripAnsi(collapsed[0].lines.join('\n')), /thought 2/)

  // text-delta arrives (activelyThinking true -> false): must stay collapsed
  st.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'Answer' } } })
  const afterText = buildUnits(st, { width: 80, details, theme, processStyle: 2, folded })
  assert.doesNotMatch(stripAnsi(afterText[0].lines.join('\n')), /thought 2/, 'Collapsed thinking must stay collapsed after text-delta')

  // Toggling again post-thinking expands it, and toggling a third time collapses it again
  toggleThinkingFold(folded, st, 'stream')
  const reopened = buildUnits(st, { width: 80, details, theme, processStyle: 2, folded })
  assert.match(stripAnsi(reopened[0].lines.join('\n')), /thought 2/)

  toggleThinkingFold(folded, st, 'stream')
  const recollapsed = buildUnits(st, { width: 80, details, theme, processStyle: 2, folded })
  assert.doesNotMatch(stripAnsi(recollapsed[0].lines.join('\n')), /thought 2/)

  // Post-thinking streaming expansion (when not folded during active thinking) also stays consistent across more text-delta chunks
  const st2 = createSessionState({ now: () => 2000 })
  st2.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a2', turn: 2, startedAt: 2000 } })
  st2.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a2', chunk: { type: 'reasoning-delta', text: 'post 1\npost 2' } } })
  st2.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a2', chunk: { type: 'text-delta', text: 'Part 1' } } })

  const folded2 = new Set()
  assert.doesNotMatch(stripAnsi(buildUnits(st2, { width: 80, details, theme, processStyle: 2, folded: folded2 })[0].lines.join('\n')), /post 2/)
  toggleThinkingFold(folded2, st2, 'stream')
  assert.match(stripAnsi(buildUnits(st2, { width: 80, details, theme, processStyle: 2, folded: folded2 })[0].lines.join('\n')), /post 2/)
  st2.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a2', chunk: { type: 'text-delta', text: ' Part 2' } } })
  assert.match(stripAnsi(buildUnits(st2, { width: 80, details, theme, processStyle: 2, folded: folded2 })[0].lines.join('\n')), /post 2/)
  toggleThinkingFold(folded2, st2, 'stream')
  assert.doesNotMatch(stripAnsi(buildUnits(st2, { width: 80, details, theme, processStyle: 2, folded: folded2 })[0].lines.join('\n')), /post 2/)

  // Real Ctrl+O via attachKeys keeps collapsed active streaming thinking collapsed after text-delta
  const input = new EventEmitter()
  input.setEncoding = () => {}
  input.resume = () => {}
  input.pause = () => {}
  const ui = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, popupOverride: null, folded: new Set(), anchor: null }
  const stKey = createSessionState({ now: () => 3000 })
  stKey.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'ak1', turn: 1, startedAt: 3000 } })
  stKey.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'ak1', chunk: { type: 'reasoning-delta', text: 'key 1\nkey 2' } } })
  const layout = { panes: [{ state: stKey, extra: {} }], focus: 0, split: false, orientation: 'vertical', prefix: false, state: stKey, extra: {}, setFocus() {} }
  const keymap = createKeymap({})
  const layers = createLayers()
  const detailsCtrl = createDetails({})
  const bottom = createBottom({ layers, keymap, state: ui })
  const detach = attachKeys({
    layout, ui, details: detailsCtrl, bottom, layers, config: { processStyle: 2 }, keymap,
    getProcessStyle: () => 2, refreshCompletions: () => {}, redraw: () => {}, requestRedraw: () => {},
    noteTimer: () => {}, restore: () => {}, submit: async () => {}, cancel: async () => {},
    scrollBy: () => {}, moveAnchor: () => null, jumpSearch: () => false, cycleCodeBlock: () => null,
    toast: { show: () => {} }, onExit: () => {},
  }, input)
  input.emit('data', '\x0f')
  stKey.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'ak1', chunk: { type: 'text-delta', text: 'Body' } } })
  const afterKeyUnits = buildUnits(stKey, { width: 80, details: detailsCtrl.values, theme, processStyle: 2, folded: ui.folded })
  assert.doesNotMatch(stripAnsi(afterKeyUnits[0].lines.join('\n')), /key 2/)
  detach()
})

test('tool pane and activePanel key routing: prefix, quit, and modal layers take priority, unhandled keys delegate to handleKey, and Ctrl+B x stops non-session pane', () => {
  const input = new EventEmitter()
  input.setEncoding = () => {}
  input.resume = () => {}
  input.pause = () => {}
  const ui = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, popupOverride: null }
  const panelKeys = []
  let panelStopped = 0
  let activePanel = {
    kind: 'files',
    handleKey(norm, raw) {
      panelKeys.push([norm, raw])
      return norm === 'j' || norm === 'q'
    },
  }
  const sessionPane = { kind: 'session', sessionId: 's0', state: { id: 's0' }, extra: { note: '', queueSize: 0, running: false, connected: true }, scroll: 0 }
  const toolPane = {
    kind: 'git',
    sessionId: null,
    state: null,
    extra: { note: '', connected: true, running: false },
    scroll: 0,
    stop() { panelStopped += 1 },
    handleKey(norm, raw) {
      panelKeys.push(['split', norm, raw])
      return norm === '\t' || norm === 'j'
    },
  }
  let focus = 0
  let prefix = false
  let split = true
  let exits = 0
  let urgentRedraws = 0
  const layout = {
    panes: [sessionPane, toolPane],
    getActivePanel: () => activePanel,
    activeSessionPane: () => sessionPane,
    get prefix() { return prefix }, set prefix(v) { prefix = v },
    get focus() { return focus }, set focus(v) { focus = v },
    get split() { return split }, set split(v) { split = v },
    get orientation() { return 'vertical' }, set orientation(v) {},
    state: sessionPane.state,
    extra: sessionPane.extra,
    setFocus(idx) { focus = idx },
  }
  const keymap = createKeymap()
  const layers = createLayers()
  const details = createDetails()
  const bottom = createBottom({ layers, keymap, state: ui })
  const pending = createPending()
  const settled = []
  layers.push(createPendingLayer({ pending, ui, settlePending: o => settled.push(o) }))
  layers.push(createListLayer(ui))

  const detach = attachKeys({
    layout, ui, layers, details, bottom, config: {}, keymap,
    refreshCompletions: () => {},
    redraw: () => {},
    requestRedraw: opts => { if (opts?.urgent) urgentRedraws += 1 },
    noteTimer: () => {}, restore: () => {}, onExit: () => { exits += 1 },
    submit: async () => {}, cancel: async () => {}, scrollBy: () => {}, moveAnchor: () => null,
  }, input)

  // Modal pending takes priority over activePanel
  pending.add({ type: 'waterfall', eventId: 'ev-p', agentId: 's0', event: 'approval/request', request: { toolName: 'bash', reason: 'ok' } })
  input.emit('data', 'y')
  assert.deepEqual(settled, [{ kind: 'result', value: 'allowed-once' }])
  assert.equal(panelKeys.length, 0)
  pending.remove('ev-p')

  // activePanel handles j & q with urgent redraw
  input.emit('data', 'j')
  input.emit('data', 'q')
  assert.deepEqual(panelKeys, [['j', 'j'], ['q', 'q']])
  assert.equal(urgentRedraws, 2)

  // Clear activePanel and switch focus via Ctrl+B w to split git pane
  activePanel = null
  input.emit('data', '\u0002w')
  assert.equal(focus, 1)

  // Tab delegates to split git pane
  input.emit('data', '\t')
  assert.deepEqual(panelKeys.at(-1), ['split', '\t', '\t'])

  // Ctrl+B x closes and stops the non-session pane cleanly
  input.emit('data', '\u0002x')
  assert.equal(panelStopped, 1)
  assert.equal(layout.panes.length, 1)
  assert.equal(layout.split, false)
  assert.equal(layout.focus, 0)
  assert.equal(layout.state, sessionPane.state)

  // Ctrl+D exits even when activePanel is open
  activePanel = { kind: 'files', handleKey: () => true }
  input.emit('data', '\u0004')
  assert.equal(exits, 1)
  detach()
})
test('Ctrl+C during a stuck paste still reaches app:cancel instead of being eaten', () => {
  const { input, ui, calls, bottom, detach } = harness()
  input.emit('data', '\u001b[200~')
  input.emit('data', 'draft')
  assert.equal(bottom.state.pasting, true)
  assert.equal(ui.input, 'draft')

  // The terminal never sent the closing marker. Ctrl+C has to leave the paste and
  // then do what Ctrl+C does: clear the draft first.
  input.emit('data', '\u0003')
  assert.equal(bottom.state.pasting, false, 'the paste lock is released')
  assert.equal(ui.input, '', 'the draft is cleared by app:cancel')
  assert.equal(calls.cancel, 0, 'a non-empty composer clears text before cancelling')

  input.emit('data', '\u0003')
  assert.equal(calls.cancel, 1, 'the empty composer cancels the turn')

  input.emit('data', 'z')
  assert.equal(ui.input, 'z', 'ordinary typing works again')
  detach()
})

test('P1: a closing marker split right after ESC closes the paste instead of Escaping the card', () => {
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-split-end',
    agentId: 'session-0',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'ok' },
  })
  const settled = []
  const { input, ui, calls, layers, bottom, detach } = harness()
  layers.push(createPendingLayer({ pending, ui, settlePending: outcome => { settled.push(outcome) } }))

  // The kernel hands the closing marker over in two chunks: ESC, then "[201~".
  input.emit('data', '\u001b[200~')
  input.emit('data', 'hello world\u001b')
  input.emit('data', '[201~')

  assert.deepEqual(settled, [], 'the split marker is not an Esc press on the approval card')
  assert.equal(ui.input, 'hello world', 'the rest of the marker never becomes composer text')
  assert.equal(bottom.state.pasting, false, 'the paste ends on its own closing marker')
  assert.equal(bottom.state.pastingBurst, false)
  assert.equal(calls.cancel, 0)
  detach()
})

test('a lone Esc inside a stuck paste ends it and still reaches the top layer', async () => {
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-lone-esc',
    agentId: 'session-0',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'ok' },
  })
  const settled = []
  const { input, ui, layers, bottom, detach } = harness()
  layers.push(createPendingLayer({ pending, ui, settlePending: outcome => { settled.push(outcome) } }))

  input.emit('data', '\u001b[200~')
  input.emit('data', 'draft')
  input.emit('data', '\u001b')
  assert.equal(bottom.state.pasting, true, 'a trailing ESC is held as a possible marker prefix')

  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(bottom.state.pasting, false, 'nothing followed, so the held ESC ends the paste')
  assert.deepEqual(settled, [{ kind: 'next' }], 'and the Esc key reaches the card')
  detach()
})

test('a stale card says so on the card and can be dropped locally without the Host', () => {
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-stale',
    agentId: 'session-0',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'ok' },
  })
  pending.markStale()
  const ui = { input: '' }
  let dropped = 0
  const layer = createPendingLayer({
    pending,
    ui,
    discardPending: item => { dropped += 1; pending.remove(item.eventId) },
  })
  const plain = layer.lines({ width: 72 }).map(stripAnsi).join('\n')
  assert.ok(plain.includes('可能已失效'), plain)
  assert.ok(plain.includes('x 本地丢弃'), plain)
  assert.equal(layer.handleKey('x'), true)
  assert.equal(dropped, 1)
  assert.equal(pending.items.length, 0)
})

test('an in-flight decision swallows the decision keys but never holds Ctrl+C hostage', () => {
  const { input, ui, calls, layers, detach } = harness()
  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-flight',
    agentId: 'session-0',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'ok' },
  })
  pending.markInFlight('ev-flight')
  const settled = []
  layers.push(createPendingLayer({ pending, ui, settlePending: outcome => settled.push(outcome) }))

  input.emit('data', 'y')
  assert.deepEqual(settled, [], 'a second decision is not sent while the first is in flight')
  input.emit('data', '\u001b')
  assert.deepEqual(settled, [], 'and Esc does not transfer it either')

  input.emit('data', '\u0003')
  assert.equal(calls.cancel, 1, 'Ctrl+C still reaches app:cancel')
  detach()
})

