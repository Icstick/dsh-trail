import test from 'node:test'
import assert from 'node:assert/strict'
import { createTheme, DEFAULT_THEME, PRESETS, PRESET_NAMES } from '../src/ui/theme.mjs'

const ROLES = Object.keys(DEFAULT_THEME)

test('every preset defines every role', () => {
  for (const name of PRESET_NAMES) {
    for (const role of ROLES) {
      assert.ok(typeof PRESETS[name][role] === 'string', name + '.' + role + ' is missing')
      assert.match(PRESETS[name][role], /^[0-9;]+$/, name + '.' + role + ' is not an SGR code')
    }
  }
})

test('a preset name resolves to that preset', () => {
  assert.equal(createTheme('light').values.assistant, PRESETS.light.assistant)
  assert.equal(createTheme('mono').values.tool, PRESETS.mono.tool)
})

test('no argument means the default preset', () => {
  assert.deepEqual(createTheme().values, DEFAULT_THEME)
})

test('an unknown preset name falls back to the default', () => {
  assert.deepEqual(createTheme('nonexistent').values, DEFAULT_THEME)
})

test('an object overrides one role and leaves the rest alone', () => {
  const theme = createTheme({ user: '35' })
  assert.equal(theme.values.user, '35')
  assert.equal(theme.values.assistant, DEFAULT_THEME.assistant)
})

test('an invalid code is ignored rather than rendered literally', () => {
  const theme = createTheme({ user: 'not-a-code' })
  assert.equal(theme.values.user, DEFAULT_THEME.user)
})

test('an unknown role is ignored', () => {
  const theme = createTheme({ nonsense: '31' })
  assert.equal(theme.values.nonsense, undefined)
})

test('paint wraps the text and resets afterwards', () => {
  const theme = createTheme({ user: '36' })
  assert.equal(theme.paint('user', 'x'), '\u001b[36mx\u001b[0m')
})

test('paint on a role with no code returns the text unchanged', () => {
  const theme = createTheme({ user: '' })
  assert.equal(theme.paint('user', 'x'), 'x')
})

test('the presets are actually different from each other', () => {
  const signatures = PRESET_NAMES.map(name => JSON.stringify(PRESETS[name]))
  assert.equal(new Set(signatures).size, signatures.length, 'two presets are identical')
})
