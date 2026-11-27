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
