// The keymap table is only worth having if keys actually go through it. These
// tests drive the real handler with a fake stdin stream, so a binding that stops
// being wired fails here instead of in someone's terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { attachKeys } from '../src/ui/session-keys.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createBottom } from '../src/ui/bottom.mjs'

const harness = ({ overrides = {}, panes = 2 } = {}) => {
  const input = new EventEmitter()
  input.setEncoding = () => {}
  input.resume = () => {}
  input.pause = () => {}
  const ui = {
    input: '', steer: false, clientId: null, completions: [], completionIndex: 0,
    popupOverride: null,
  }
  const calls = { scroll: [], focus: [], redraw: 0, cancel: 0, submit: 0, restore: 0, anchor: [] }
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
    layout, ui, keymap, layers, details, bottom, config: {},
    pending: { first: null, items: [], add() {}, remove() {} },
    isApproval: () => false,
    answerApproval: async () => {}, answerPending: async () => {}, settlePending: async () => {},
    toggleOption: () => {}, refreshCompletions: () => {},
    redraw: () => { calls.redraw += 1 }, requestRedraw: () => { calls.redraw += 1 },
    noteTimer: () => {}, restore: () => { calls.restore += 1 },
    submit: async () => { calls.submit += 1 }, cancel: async () => { calls.cancel += 1 },
    scrollBy: lines => calls.scroll.push(lines),
    moveAnchor: delta => { calls.anchor.push(delta); return 'e9' },
  }, input)
  return { input, ui, layout, calls, detach, keymap }
}

test('the default prefix key toggles the prefix state', () => {
  const { input, layout } = harness()
  input.emit('data', '\u0002')
  assert.equal(layout.prefix, true)
  input.emit('data', '\u0002')
  assert.equal(layout.prefix, false)
})

test('a configured prefix key replaces the default instead of adding to it', () => {
  const { input, layout } = harness({ overrides: { 'app:prefix': 'ctrl+t' } })
  input.emit('data', '\u0002')
  assert.equal(layout.prefix, false, 'ctrl+b is unbound once ctrl+t takes over')
  input.emit('data', '\u0014')
  assert.equal(layout.prefix, true, 'ctrl+t is the prefix now')
})

test('page keys move ten rows and line keys move one', () => {
  const { input, calls } = harness()
  input.emit('data', '\u001b[5~')
  input.emit('data', '\u001b[A')
  input.emit('data', '\u001b[B')
  input.emit('data', '\u001b[6~')
  assert.deepEqual(calls.scroll, [10, 1, -1, -10])
})

test('a configured scroll binding is honoured', () => {
  const { input, calls } = harness({ overrides: { 'scroll:down': 'ctrl+f' } })
  input.emit('data', '\u0006')
  assert.deepEqual(calls.scroll, [-1])
})

test('ctrl+c clears the draft before cancelling the turn', () => {
  const { input, ui, calls } = harness()
  ui.input = 'half a thought'
  input.emit('data', '\u0003')
  assert.equal(ui.input, '')
  assert.equal(calls.cancel, 0)
  input.emit('data', '\u0003')
  assert.equal(calls.cancel, 1)
})

test('typing reaches the composer and enter submits it', () => {
  const { input, ui, calls } = harness()
  input.emit('data', 'hi')
  assert.equal(ui.input, 'hi')
  input.emit('data', '\r')
  assert.equal(calls.submit, 1)
})

test('the prefix chord still switches focus with the configured prefix', () => {
  const { input, layout, calls } = harness({ overrides: { 'app:prefix': 'ctrl+t' } })
  input.emit('data', '\u0014')
  input.emit('data', 'w')
  assert.deepEqual(calls.focus, [1])
  assert.equal(layout.prefix, false, 'the prefix is consumed by the chord')
})

test('Ctrl+P and Ctrl+N walk the transcript anchor', () => {
  const { input, calls } = harness()
  input.emit('data', '\u0010')
  input.emit('data', '\u000e')
  assert.deepEqual(calls.anchor, [-1, 1])
})

test('Esc gives the anchor up after panels have closed', () => {
  const { input, ui, layout } = harness()
  ui.anchor = 'e5'
  input.emit('data', '\u001b')
  assert.equal(ui.anchor, null)
  assert.equal(layout.prefix, false)
})
