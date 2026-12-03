import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseKey,
  labelOf,
  createKeymap,
  tokenizeKeys,
  normalizeKey,
  DEFAULT_BINDINGS,
  MODIFIER_LABELS,
} from '../src/ui/keymap.mjs'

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
  const expected = process.platform === 'darwin'
    ? MODIFIER_LABELS.ctrl + 'B'
    : MODIFIER_LABELS.ctrl + '+B'
  assert.equal(labelOf('ctrl+b'), expected)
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

test('left and delete parse cleanly and parseKey/labelOf are prototype- and null-safe', () => {
  assert.equal(parseKey('left'), '\u001b[D')
  assert.equal(parseKey('delete'), '\u001b[3~')
  assert.equal(parseKey('Ctrl+B'), '\u0002')
  assert.equal(parseKey('LEFT'), '\u001b[D')
  assert.equal(parseKey('Q'), 'Q')
  assert.equal(parseKey('😀'), '😀')
  assert.equal(parseKey('toString'), null)
  assert.equal(parseKey('constructor'), null)
  assert.equal(parseKey('__proto__'), null)
  assert.equal(parseKey(null), null)
  assert.equal(parseKey(''), null)
  assert.equal(labelOf(null), '')
  assert.equal(labelOf(''), '')
  assert.equal(labelOf('Ctrl+B'), labelOf('ctrl+b'))
})

test('explicit overrides take precedence over un-overridden defaults and null overrides are safe', () => {
  const keymap = createKeymap({ 'app:prefix': 'ctrl+p', 'app:quit': null, 'app:cancel': 'not-valid' })
  assert.equal(keymap.resolve('\u0010', 'global')?.action, 'app:prefix')
  assert.equal(keymap.resolve('\u0004', 'global'), null)
  assert.equal(keymap.spec('app:quit'), null)
  assert.equal(keymap.label('app:quit'), '')
  assert.equal(keymap.spec('app:cancel'), null)

  const safeNull = createKeymap(null)
  assert.equal(safeNull.resolve(null, 'global'), null)
  assert.equal(safeNull.resolve(parseKey('ctrl+b'), 'global')?.action, 'app:prefix')

  // Truthy invalid override must not leave alternate keys (e.g. pgup) bound
  const badScroll = createKeymap({ 'scroll:up': 'toString', 'scroll:down': 'not-a-key' })
  assert.equal(badScroll.spec('scroll:up'), null)
  assert.equal(badScroll.label('scroll:up'), '')
  assert.equal(badScroll.resolve('\u001b[A', 'view'), null)
  assert.equal(badScroll.resolve('\u001b[5~', 'view'), null)
  assert.equal(badScroll.resolve('\u001b[6~', 'view'), null)
})

test('tokenizeKeys handles escapes, bracketed paste, SGR mouse, SS3, CRLF, and grapheme clusters', () => {
  assert.deepEqual(tokenizeKeys(null), [])
  assert.deepEqual(tokenizeKeys(''), [])
  assert.deepEqual(tokenizeKeys(Buffer.from('hi\x1bOA', 'utf8')), ['h', 'i', '\x1bOA'])
  assert.deepEqual(tokenizeKeys('\x1b[200~a\r\nb\x1b[201~'), ['\x1b[200~', 'a', '\r', 'b', '\x1b[201~'])
  assert.deepEqual(tokenizeKeys('\x1b[<64;12;3M\x1b[1;3D'), ['\x1b[<64;12;3M', '\x1b[1;3D'])
  assert.deepEqual(tokenizeKeys('\x1b[13;2:3u\x1b[>4;2m'), ['\x1b[13;2:3u', '\x1b[>4;2m'])
  assert.deepEqual(tokenizeKeys('\x1b\r\x1b\x7f\x1b\x1b[A'), ['\x1b\r', '\x1b\x7f', '\x1b', '\x1b[A'])
  assert.deepEqual(
    tokenizeKeys('a👨‍👩‍👧‍👦e\u0301👋🏽🇨🇳\u2699\uFE0Eb'),
    ['a', '👨‍👩‍👧‍👦', 'e\u0301', '👋🏽', '🇨🇳', '\u2699\uFE0E', 'b'],
  )
})

test('normalizeKey maps SS3 and VT variants to CSI while preserving ctrl+j/ctrl+h', () => {
  assert.equal(normalizeKey('\u001bOA'), '\u001b[A')
  assert.equal(normalizeKey('\u001bOB'), '\u001b[B')
  assert.equal(normalizeKey('\u001bOC'), '\u001b[C')
  assert.equal(normalizeKey('\u001bOD'), '\u001b[D')
  assert.equal(normalizeKey('\u001bOH'), '\u001b[H')
  assert.equal(normalizeKey('\u001b[1~'), '\u001b[H')
  assert.equal(normalizeKey('\u001b[7~'), '\u001b[H')
  assert.equal(normalizeKey('\u001bOF'), '\u001b[F')
  assert.equal(normalizeKey('\u001b[4~'), '\u001b[F')
  assert.equal(normalizeKey('\u001b[8~'), '\u001b[F')
  assert.equal(normalizeKey('\n'), '\n')
  assert.equal(normalizeKey('\b'), '\b')
  assert.equal(normalizeKey(null), '')

  const keymap = createKeymap()
  assert.equal(keymap.resolve('\u001bOA', 'view')?.action, 'scroll:up')
  assert.equal(keymap.resolve('\u001b[4~', 'view')?.action, 'scroll:bottom')
})
test('kitty CSI u codes come back as the bytes the keymap already binds', () => {
  // once the protocol is pushed, Ctrl+C arrives as CSI 99;5u, not 0x03
  assert.equal(normalizeKey('\u001b[99;5u'), '\u0003')
  assert.equal(normalizeKey('\u001b[97;5u'), '\u0001')
  assert.equal(normalizeKey('\u001b[115;5u'), '\u0013')
  // Alt chords keep their ESC prefix
  assert.equal(normalizeKey('\u001b[99;3u'), '\u001bc')
  assert.equal(normalizeKey('\u001b[121;3u'), '\u001by')
  // plain keys
  assert.equal(normalizeKey('\u001b[13u'), '\r')
  assert.equal(normalizeKey('\u001b[97u'), 'a')
  // Shift+Enter keeps its sequence: that is what the newline binding matches
  assert.equal(normalizeKey('\u001b[13;2u'), '\u001b[13;2u')
  // Shift alone on a letter is the capital
  assert.equal(normalizeKey('\u001b[97;2u'), 'A')
})

test('the default bindings still resolve after kitty translation', () => {
  const map = createKeymap()
  assert.equal(map.resolve(normalizeKey('\u001b[100;5u'), 'global')?.action, 'app:quit')
  assert.equal(map.resolve(normalizeKey('\u001b[98;5u'), 'global')?.action, 'app:prefix')
  assert.equal(map.resolve(normalizeKey('\u001b[13;2u'), 'composer')?.action, 'input:newline')
  assert.equal(map.resolve(normalizeKey('\u001b[13u'), 'composer')?.action, 'input:submit')
})

test('kitty lock modifiers (NumLock/CapsLock), Shift+Tab, Alt+Shift, and CSI functional keys normalize cleanly', () => {
  // NumLock (+128) and CapsLock (+64) must not break Shift+Enter, Esc, Ctrl+C, or Alt+Y
  assert.equal(normalizeKey('\u001b[13;130u'), '\u001b[13;2u')
  assert.equal(normalizeKey('\u001b[57414;130u'), '\u001b[13;2u')
  assert.equal(normalizeKey('\u001b[27;129u'), '\u001b')
  assert.equal(normalizeKey('\u001b[27;65u'), '\u001b')
  assert.equal(normalizeKey('\u001b[99;133u'), '\u0003')
  assert.equal(normalizeKey('\u001b[121;131u'), '\u001by')
  assert.equal(normalizeKey('\u001b[121;4u'), '\u001bY')
  // Shift+Tab normalizes to canonical CSI Z
  assert.equal(normalizeKey('\u001b[9;2u'), '\u001b[Z')
  assert.equal(normalizeKey('\u001b[9;130u'), '\u001b[Z')
  // Functional CSI keys with lock bits normalize back to standard bindings
  assert.equal(normalizeKey('\u001b[1;129A'), '\u001b[A')
  assert.equal(normalizeKey('\u001b[1;133A'), '\u001b[1;5A')
  assert.equal(normalizeKey('\u001b[5;129~'), '\u001b[5~')
  assert.equal(normalizeKey('\u001b[1;129R'), '\u001bOR')
  assert.equal(normalizeKey('\u001b[1;130R'), '\u001b[1;2R')
  const map = createKeymap()
  assert.equal(map.resolve(normalizeKey('\u001b[13;130u'), 'composer')?.action, 'input:newline')
  assert.equal(map.resolve(normalizeKey('\u001b[1;129R'), 'view')?.action, 'search:next')
})

test('ctrl+o resolves to tools:cycle-level across raw and kitty sequences with zero DEFAULT_BINDINGS collisions', () => {
  const map = createKeymap()
  assert.equal(parseKey('ctrl+o'), '\x0f')
  assert.equal(map.resolve('\x0f', 'global')?.action, 'tools:cycle-level')
  assert.equal(map.resolve(normalizeKey('\u001b[111;5u'), 'global')?.action, 'tools:cycle-level')
  assert.equal(map.resolve(normalizeKey('\u001b[111;133u'), 'global')?.action, 'tools:cycle-level')

  // Verify zero keybinding collisions across DEFAULT_BINDINGS
  const seen = new Map()
  for (const [action, entry] of Object.entries(DEFAULT_BINDINGS)) {
    for (const spec of entry.keys) {
      const bytes = parseKey(spec)
      const slotKey = entry.context + ':' + bytes
      assert.equal(seen.has(slotKey), false, `key collision on ${spec} between ${seen.get(slotKey)} and ${action}`)
      seen.set(slotKey, action)
    }
  }
})
