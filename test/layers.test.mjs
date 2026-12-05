import test from 'node:test'
import assert from 'node:assert/strict'
import { createLayers } from '../src/ui/layers.mjs'

test('a pushed layer is present and top', () => {
  const layers = createLayers()
  assert.equal(layers.has('a'), false)
  layers.push({ id: 'a', lines: () => ['x'] })
  assert.equal(layers.has('a'), true)
  assert.equal(layers.top().id, 'a')
})

test('pushing the same id replaces instead of stacking', () => {
  const layers = createLayers()
  layers.push({ id: 'a', lines: () => ['first'] })
  layers.push({ id: 'a', lines: () => ['second'] })
  assert.equal(layers.all.length, 1)
  assert.deepEqual(layers.lines(), ['second'])
})

test('a replaced layer moves to the top', () => {
  const layers = createLayers()
  layers.push({ id: 'a', lines: () => [] })
  layers.push({ id: 'b', lines: () => [] })
  layers.push({ id: 'a', lines: () => [] })
  assert.equal(layers.top().id, 'a')
})

test('remove reports whether it removed anything', () => {
  const layers = createLayers()
  layers.push({ id: 'a', lines: () => [] })
  assert.equal(layers.remove('a'), true)
  assert.equal(layers.remove('a'), false)
  assert.equal(layers.all.length, 0)
})

test('lines concatenates every layer in push order, separated by a blank row', () => {
  const layers = createLayers()
  layers.push({ id: 'a', lines: () => ['a1', 'a2'] })
  layers.push({ id: 'b', lines: () => ['b1'] })
  assert.deepEqual(layers.lines(), ['a1', 'a2', '', 'b1'])
})

test('an empty layer adds no blank row of its own', () => {
  const layers = createLayers()
  layers.push({ id: 'a', lines: () => [] })
  layers.push({ id: 'b', lines: () => ['b1'] })
  assert.deepEqual(layers.lines(), ['b1'], 'no leading blank when the first layer is empty')
})

test('a layer without lines contributes nothing', () => {
  const layers = createLayers()
  layers.push({ id: 'a' })
  assert.deepEqual(layers.lines(), [])
})

test('the top layer sees a key first and can consume it', () => {
  const layers = createLayers()
  const seen = []
  layers.push({ id: 'bottom', lines: () => [''], handleKey: key => { seen.push('bottom:' + key); return false } })
  layers.push({ id: 'top', lines: () => [''], handleKey: key => { seen.push('top:' + key); return true } })
  assert.equal(layers.handleKey('x', {}), true)
  assert.deepEqual(seen, ['top:x'])
})

test('a layer that declines lets the one below handle it', () => {
  const layers = createLayers()
  const seen = []
  layers.push({ id: 'bottom', lines: () => [''], handleKey: key => { seen.push('bottom:' + key); return true } })
  layers.push({ id: 'top', lines: () => [''], handleKey: key => { seen.push('top:' + key); return false } })
  assert.equal(layers.handleKey('x', {}), true)
  assert.deepEqual(seen, ['top:x', 'bottom:x'])
})

test('an empty stack consumes nothing', () => {
  assert.equal(createLayers().handleKey('x', {}), false)
})

test('priority orders layers bottom-to-top regardless of push order and dispatches keys in reverse', () => {
  const layers = createLayers()
  const seen = []
  layers.push({ id: 'completion', priority: 40, lines: () => ['c1'], handleKey: k => { seen.push('completion:' + k); return false } })
  layers.push({ id: 'trajectory', priority: 10, lines: () => ['t1'], handleKey: k => { seen.push('trajectory:' + k); return false } })
  layers.push({ id: 'pending', priority: 30, lines: () => ['p1'], handleKey: k => { seen.push('pending:' + k); return k === 'y' } })
  layers.push({ id: 'list', priority: 20, lines: () => ['l1'], handleKey: k => { seen.push('list:' + k); return false } })

  assert.deepEqual(layers.entries().map(e => e.id), ['trajectory', 'list', 'pending', 'completion'])
  assert.deepEqual(layers.lines(), ['t1', '', 'l1', '', 'p1', '', 'c1'])

  assert.equal(layers.handleKey('y', {}), true)
  assert.deepEqual(seen, ['completion:y', 'pending:y'])
})

test('equal-priority layers preserve push order and entries() skips empty layers', () => {
  const layers = createLayers()
  layers.push({ id: 'empty', priority: 20, lines: () => [] })
  layers.push({ id: 'first', priority: 20, lines: () => ['a'] })
  layers.push({ id: 'second', priority: 20, lines: () => ['b'] })
  assert.deepEqual(layers.entries().map(e => e.id), ['first', 'second'])
  assert.deepEqual(layers.lines(), ['a', '', 'b'])
})
test('between two open layers the one opened last takes the key, not the higher priority', () => {
  const layers = createLayers()
  const seen = []
  let cardOpen = false
  let listOpen = false
  // Fixed priority would put the card (30) over the list (20) for its whole life.
  layers.push({
    id: 'list',
    priority: 20,
    modal: true,
    isOpen: () => listOpen,
    lines: () => (listOpen ? ['l1'] : []),
    handleKey: key => { seen.push('list:' + key); return false },
  })
  layers.push({
    id: 'pending',
    priority: 30,
    modal: true,
    isOpen: () => cardOpen,
    lines: () => (cardOpen ? ['p1'] : []),
    handleKey: key => { seen.push('pending:' + key); return false },
  })

  cardOpen = true
  layers.handleKey('x', {})
  listOpen = true
  layers.handleKey('y', {})
  assert.deepEqual(seen, ['pending:x', 'list:y'])

  // And when the card goes away and comes back, it is the newest layer again.
  cardOpen = false
  layers.handleKey('z', {})
  cardOpen = true
  layers.handleKey('w', {})
  assert.deepEqual(seen, ['pending:x', 'list:y', 'list:z', 'pending:w'])
})

test('a modal that refuses a key stops the scan: the layers under it never see it', () => {
  const layers = createLayers()
  const seen = []
  let cardOpen = false
  let listOpen = false
  layers.push({
    id: 'pending',
    priority: 30,
    modal: true,
    isOpen: () => cardOpen,
    lines: () => (cardOpen ? ['p1'] : []),
    // The card would happily take a digit -- that is exactly the leak to stop.
    handleKey: key => { seen.push('pending:' + key); return key === '1' },
  })
  layers.push({
    id: 'list',
    priority: 20,
    modal: true,
    isOpen: () => listOpen,
    lines: () => (listOpen ? ['l1'] : []),
    handleKey: key => { seen.push('list:' + key); return false },
  })

  cardOpen = true
  layers.handleKey('x', {})
  listOpen = true
  assert.equal(layers.handleKey('1', {}), false, 'the list refused it and the card must not act on it')
  assert.deepEqual(seen, ['pending:x', 'list:1'])
})

test('blocksBelow:false lets a declined key reach the layer underneath', () => {
  const layers = createLayers()
  const seen = []
  let panelOpen = false
  let cardOpen = false
  layers.push({
    id: 'pending',
    priority: 30,
    modal: true,
    isOpen: () => cardOpen,
    lines: () => (cardOpen ? ['p1'] : []),
    handleKey: key => { seen.push('pending:' + key); return key === 'y' },
  })
  layers.push({
    id: 'panel',
    priority: 10,
    modal: true,
    isOpen: () => panelOpen,
    lines: () => (panelOpen ? ['q1'] : []),
    // A reader panel covering the card hands the key back instead of eating it.
    blocksBelow: () => false,
    handleKey: key => { seen.push('panel:' + key); return key === '\u001b' },
  })

  cardOpen = true
  layers.handleKey('x', {})
  panelOpen = true
  assert.equal(layers.handleKey('y', {}), true, 'the key fell through the panel to the card')
  assert.deepEqual(seen, ['pending:x', 'panel:y', 'pending:y'])
})

