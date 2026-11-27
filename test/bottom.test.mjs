import test from 'node:test'
import assert from 'node:assert/strict'
import { createBottom } from '../src/ui/bottom.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'

const setup = (options = {}) => {
  const layers = createLayers()
  const keymap = createKeymap()
  const ui = { input: '', steer: false, completions: [], completionIndex: 0, completionsKind: 'command', popupOverride: null }
  const seen = { submits: 0, redraws: 0 }
  const bottom = createBottom({
    layers, keymap, state: ui,
    onRedraw: () => { seen.redraws += 1 },
  })
  const press = (key, ctx = {}) => bottom.handleKey(key, {
    onSubmit: () => { seen.submits += 1 },
    ...ctx,
  })
  return { layers, keymap, ui, bottom, seen, press }
}

test('printable keys land in the input', () => {
  const { ui, press } = setup()
  press('h'); press('i')
  assert.equal(ui.input, 'hi')
})

test('ctrl+z undoes a whole burst of typing, not one character', () => {
  const { ui, press } = setup()
  press('a'); press('b'); press('c')
  assert.equal(ui.input, 'abc')
  press('\u001a')
  assert.equal(ui.input, '')
})

test('ctrl+z with nothing to undo is a no-op', () => {
  const { ui, press } = setup()
  assert.equal(press('\u001a'), false)
  assert.equal(ui.input, '')
})

test('ctrl+u clears the line', () => {
  const { ui, press } = setup()
  press('a'); press('b')
  press('\u0015')
  assert.equal(ui.input, '')
})

test('backspace removes the last character and stops at empty', () => {
  const { ui, press } = setup()
  press('a'); press('b')
  press('\u007f')
  assert.equal(ui.input, 'a')
  press('\u007f')
  press('\u007f')
  assert.equal(ui.input, '')
})

test('enter submits through the callback', () => {
  const { seen, press } = setup()
  press('\r')
  assert.equal(seen.submits, 1)
})

test('a second slash at the start of a command is ignored', () => {
  const { ui, press } = setup()
  press('/')
  press('/')
  assert.equal(ui.input, '/')
})

test('a slash after a space is kept', () => {
  const { ui, press } = setup()
  press('/'); press('a'); press(' '); press('/')
  assert.equal(ui.input, '/a /')
})

test('a layer claims the key before the keymap does', () => {
  const { layers, ui, press } = setup()
  let claimed = 0
  layers.push({ id: 'x', lines: () => ['popup'], handleKey: () => { claimed += 1; return true } })
  press('a')
  assert.equal(claimed, 1)
  assert.equal(ui.input, '')
})

test('a layer that does not handle the key lets it through', () => {
  const { layers, ui, press } = setup()
  layers.push({ id: 'x', lines: () => ['popup'], handleKey: () => false })
  press('a')
  assert.equal(ui.input, 'a')
})

test('bracketed paste text goes into the input verbatim', () => {
  const { ui, press } = setup()
  press('\u001b[200~')
  press('a'); press('\r'); press('b')
  press('\u001b[201~')
  assert.equal(ui.input, 'a\nb')
})
