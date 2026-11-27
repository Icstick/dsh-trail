import test from 'node:test'
import assert from 'node:assert/strict'
import { parseKey, labelOf, createKeymap, DEFAULT_BINDINGS, MODIFIER_LABELS } from '../src/ui/keymap.mjs'

test('named keys parse to their byte sequences', () => {
  assert.equal(parseKey('enter'), '\r')
  assert.equal(parseKey('escape'), '\u001b')
  assert.equal(parseKey('pgup'), '\u001b[5~')
  assert.equal(parseKey('shift+enter'), '\u001b[13;2u')
})

test('ctrl+letter parses to the control byte', () => {
  assert.equal(parseKey('ctrl+b'), '\u0002')
  assert.equal(parseKey('ctrl+a'), '\u0001')
  assert.equal(parseKey('ctrl+z'), '\u001a')
})

test('a single character parses to itself', () => {
  assert.equal(parseKey('q'), 'q')
  assert.equal(parseKey('/'), '/')
})

test('unknown specs return null', () => {
  assert.equal(parseKey('ctrl+nonexistent'), null)
  assert.equal(parseKey('not-a-key'), null)
})

test('labelOf renders the platform modifier name', () => {
  assert.equal(labelOf('ctrl+b'), MODIFIER_LABELS.ctrl + '+B')
})

test('every default binding names a key that parses', () => {
  const keymap = createKeymap()
  for (const [action, entry] of Object.entries(DEFAULT_BINDINGS)) {
    for (const spec of entry.keys) {
      assert.ok(parseKey(spec) !== null, action + ' -> ' + spec + ' does not parse')
    }
    assert.ok(keymap.label(action).length > 0, action + ' has no label')
  }
})

test('every default binding has a known context', () => {
  const allowed = new Set(['global', 'composer', 'view'])
  for (const [action, entry] of Object.entries(DEFAULT_BINDINGS)) {
    assert.ok(allowed.has(entry.context), action + ' has context ' + entry.context)
  }
})

test('an override replaces the default for that action', () => {
  const keymap = createKeymap({ 'app:prefix': 'ctrl+t' })
  assert.equal(keymap.label('app:prefix'), labelOf('ctrl+t'))
})

test('resolve finds the action bound to a key', () => {
  const keymap = createKeymap()
  const hit = keymap.resolve(parseKey('ctrl+b'), 'app')
  assert.equal(hit.action, 'app:prefix')
  assert.equal(typeof hit.context, 'string')
})

test('resolve returns null for an unbound key', () => {
  const keymap = createKeymap()
  assert.equal(keymap.resolve('\u0007', 'app'), null)
})
