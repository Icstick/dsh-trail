// The panel layer: a cursor, a few keys, and nothing about the Host.
import test from 'node:test'
import assert from 'node:assert/strict'
import { openList, closeList, listLines, handleListKey, createListLayer } from '../src/ui/list-layer.mjs'

const state = () => ({ list: null })
const withRows = (rows, extra = {}) => {
  const ui = state()
  openList(ui, { title: '测试', rows, ...extra })
  return ui
}

test('opening a panel puts the cursor on the first row', () => {
  const ui = withRows([{ label: 'a' }, { label: 'b' }])
  assert.equal(ui.list.index, 0)
  assert.deepEqual(listLines(ui), ['测试', ' ▸ a', '   b'])
})

test('down moves the cursor and wraps at the end', () => {
  const ui = withRows([{ label: 'a' }, { label: 'b' }])
  assert.equal(handleListKey(ui, '\u001b[B'), true)
  assert.equal(ui.list.index, 1)
  handleListKey(ui, '\u001b[B')
  assert.equal(ui.list.index, 0, 'wraps around')
  handleListKey(ui, 'j')
  handleListKey(ui, 'k')
  assert.equal(ui.list.index, 0)
})

test('escape closes the panel', () => {
  const ui = withRows([{ label: 'a' }])
  assert.equal(handleListKey(ui, '\u001b'), true)
  assert.equal(ui.list, null)
  assert.equal(handleListKey(ui, '\u001b'), false, 'nothing left to close')
})

test('enter runs the row and reports that it was used', () => {
  let picked = ''
  const ui = withRows([
    { label: 'a', onEnter: () => { picked = 'a' } },
    { label: 'b', onEnter: () => { picked = 'b' } },
  ])
  handleListKey(ui, '\u001b[B')
  assert.equal(handleListKey(ui, '\r'), true)
  assert.equal(picked, 'b')
})

test('a row without onEnter lets enter fall through', () => {
  const ui = withRows([{ label: 'a' }])
  assert.equal(handleListKey(ui, '\r'), false)
})

test('a letter on the row runs that row\'s verb, not another row\'s', () => {
  const seen = []
  const ui = withRows([
    { label: 'a', keystrokes: { d: () => seen.push('a') } },
    { label: 'b', keystrokes: { d: () => seen.push('b') } },
  ])
  handleListKey(ui, '\u001b[B')
  assert.equal(handleListKey(ui, 'd'), true)
  assert.deepEqual(seen, ['b'])
})

test('an unclaimed letter goes to the panel handler, then falls through', () => {
  const seen = []
  const ui = withRows([{ label: 'a' }], { onKey: (key) => { seen.push(key); return key === 'x' } })
  assert.equal(handleListKey(ui, 'x'), true)
  assert.equal(handleListKey(ui, 'q'), false)
  assert.deepEqual(seen, ['x', 'q'])
})

test('the layer reports itself closed when there is no panel', () => {
  const ui = state()
  assert.deepEqual(listLines(ui), [])
  assert.equal(handleListKey(ui, '\u001b[A'), false)
  const layer = createListLayer(ui)
  assert.deepEqual(layer.lines(), [])
  assert.equal(layer.handleKey('\u001b[B'), false)
})

test('closing clears the panel so the composer gets its keys back', () => {
  const ui = withRows([{ label: 'a' }])
  closeList(ui)
  assert.equal(ui.list, null)
  assert.equal(handleListKey(ui, 'd'), false)
})
