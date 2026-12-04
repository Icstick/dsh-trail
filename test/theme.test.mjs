import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createTheme,
  detectColorCapability,
  DEFAULT_THEME,
  PRESETS,
  PRESET_TOKENS,
  SEMANTIC_ROLES,
} from '../src/ui/theme.mjs'
import { DEFAULT_C, paletteOf } from '../src/ui/palette.mjs'

const ROLES = Object.keys(DEFAULT_THEME)
const PRESET_NAMES = Object.keys(PRESETS)
const stripAnsi = text => String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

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

test('an empty role turns the colour off in the renderer, not just in paint()', () => {
  const palette = paletteOf(createTheme({ user: '' }))
  assert.equal(palette.user, '', 'no escape sequence at all')
  assert.equal(palette.assistant, '\u001b[37m', 'roles that were not overridden keep their colour')
})

test('PRESETS includes all 9 modern and legacy presets', () => {
  for (const name of [
    'default', 'dark', 'light', 'mono',
    'midnight', 'nord-mist', 'catppuccin-mocha', 'paper-light', 'violet-frost',
  ]) {
    assert.ok(Object.hasOwn(PRESETS, name), 'missing preset ' + name)
    assert.ok(Object.hasOwn(PRESET_TOKENS, name), 'missing PRESET_TOKENS ' + name)
  }
})

test('detectColorCapability follows precedence for FORCE_COLOR, NO_COLOR, colorMode, TERM, and TTY', () => {
  const tty = { isTTY: true }
  const nonTty = { isTTY: false }

  // NO_COLOR non-empty vs empty
  assert.equal(detectColorCapability({ NO_COLOR: '1', COLORTERM: 'truecolor' }, tty), 'none')
  assert.equal(detectColorCapability({ NO_COLOR: '', COLORTERM: 'truecolor' }, tty), 'truecolor')

  // TERM=dumb and non-TTY
  assert.equal(detectColorCapability({ TERM: 'dumb', COLORTERM: 'truecolor' }, tty), 'none')
  assert.equal(detectColorCapability({ COLORTERM: 'truecolor' }, nonTty), 'none')
  assert.equal(detectColorCapability({ COLORTERM: 'truecolor' }, null), 'none')

  // FORCE_COLOR overrides NO_COLOR and non-TTY
  assert.equal(detectColorCapability({ FORCE_COLOR: '0', COLORTERM: 'truecolor' }, tty), 'none')
  assert.equal(detectColorCapability({ FORCE_COLOR: 'false', COLORTERM: 'truecolor' }, tty), 'none')
  assert.equal(detectColorCapability({ FORCE_COLOR: '1', NO_COLOR: '1' }, nonTty), 'basic16')
  assert.equal(detectColorCapability({ FORCE_COLOR: 'true', NO_COLOR: '1' }, nonTty), 'basic16')
  assert.equal(detectColorCapability({ FORCE_COLOR: '2', NO_COLOR: '1' }, nonTty), 'ansi256')
  assert.equal(detectColorCapability({ FORCE_COLOR: '3', NO_COLOR: '1' }, nonTty), 'truecolor')

  // TrueColor signals
  assert.equal(detectColorCapability({ COLORTERM: 'truecolor' }, tty), 'truecolor')
  assert.equal(detectColorCapability({ COLORTERM: '24bit' }, tty), 'truecolor')
  assert.equal(detectColorCapability({ WT_SESSION: 'guid-123' }, tty), 'truecolor')
  assert.equal(detectColorCapability({ WT_SESSION: '' }, tty), 'basic16')
  for (const prog of ['iTerm.app', 'WezTerm', 'ghostty', 'vscode', 'Alacritty', 'Hyper', 'WarpTerminal', 'rio', 'Tabby', 'mintty']) {
    assert.equal(detectColorCapability({ TERM_PROGRAM: prog }, tty), 'truecolor', prog)
  }
  assert.equal(detectColorCapability({ TERM_PROGRAM: 'Apple_Terminal' }, tty), 'basic16')
  assert.equal(detectColorCapability({ TERM: 'xterm-direct' }, tty), 'truecolor')
  assert.equal(detectColorCapability({ TERM: 'xterm-24bit' }, tty), 'truecolor')

  // 256-colour and basic16 fallback
  assert.equal(detectColorCapability({ TERM: 'xterm-256color' }, tty), 'ansi256')
  assert.equal(detectColorCapability({}, tty), 'basic16')

  // colorMode explicit override and NO_COLOR precedence
  assert.equal(detectColorCapability({}, nonTty, 'truecolor'), 'truecolor')
  assert.equal(detectColorCapability({}, nonTty, '256'), 'ansi256')
  assert.equal(detectColorCapability({}, nonTty, '16'), 'basic16')
  assert.equal(detectColorCapability({}, tty, 'none'), 'none')
  assert.equal(detectColorCapability({ COLORTERM: 'truecolor' }, tty, 'auto'), 'truecolor')
  assert.equal(detectColorCapability({ NO_COLOR: '1' }, tty, 'truecolor'), 'truecolor')
  assert.equal(detectColorCapability({ NO_COLOR: '1', COLORTERM: 'truecolor' }, tty, 'auto'), 'none')
  assert.equal(detectColorCapability({ FORCE_COLOR: '3', NO_COLOR: '1' }, tty, 'none'), 'truecolor')
})

test('violet-frost and catppuccin-mocha map accurately across truecolor, ansi256, basic16, and none', () => {
  const vfTrue = paletteOf(createTheme('violet-frost', { capability: 'truecolor' }))
  assert.equal(vfTrue.accent, '\u001b[38;2;124;58;237m')
  assert.equal(vfTrue.assistantText, '\u001b[38;2;30;27;75m')
  assert.equal(vfTrue.userBar, '\u001b[38;2;139;92;246m')

  const vf256 = paletteOf(createTheme('violet-frost', { capability: 'ansi256' }))
  assert.equal(vf256.accent, '\u001b[38;5;93m')
  assert.equal(vf256.assistantText, '\u001b[38;5;17m')
  assert.equal(vf256.selectionBg, '\u001b[48;5;255m')

  const vf16 = paletteOf(createTheme('violet-frost', { capability: 'basic16' }))
  assert.equal(vf16.accent, '\u001b[35m')
  assert.equal(vf16.assistantText, '\u001b[30m')

  const cmTrue = paletteOf(createTheme('catppuccin-mocha', { capability: 'truecolor' }))
  assert.equal(cmTrue.accent, '\u001b[38;2;203;166;247m')
  assert.equal(cmTrue.assistantText, '\u001b[38;2;205;214;244m')
  assert.equal(cmTrue.codeSurface, '\u001b[48;2;24;24;37m')

  const cm256 = paletteOf(createTheme('catppuccin-mocha', { capability: 'ansi256' }))
  assert.equal(cm256.accent, '\u001b[38;5;183m')
  assert.equal(cm256.tool, '\u001b[38;5;216m')

  const cm16 = paletteOf(createTheme('catppuccin-mocha', { capability: 'basic16' }))
  assert.equal(cm16.accent, '\u001b[95m')
  assert.equal(cm16.error, '\u001b[91m')
})

test('mono preset emits zero chromatic 256/truecolor codes at all capabilities', () => {
  for (const cap of ['truecolor', 'ansi256', 'basic16']) {
    const pal = paletteOf(createTheme('mono', { capability: cap }))
    for (const role of SEMANTIC_ROLES) {
      assert.doesNotMatch(pal[role], /38;|48;/, 'mono ' + cap + ' ' + role)
    }
  }
})

test('NO_COLOR via env disables paint and empties every palette key including reset/bold/status', () => {
  const theme = createTheme('violet-frost', { env: { NO_COLOR: '1' }, stream: { isTTY: true } })
  assert.equal(theme.capability, 'none')
  assert.equal(theme.paint('accent', 'hello'), 'hello')
  assert.equal(stripAnsi(theme.paint('heading', 'title')), 'title')

  const autoTheme = createTheme('violet-frost', { env: { NO_COLOR: '1' }, stream: { isTTY: true }, colorMode: 'auto' })
  assert.equal(autoTheme.capability, 'none')
  const explicitTheme = createTheme('violet-frost', { env: { NO_COLOR: '1' }, stream: { isTTY: true }, colorMode: 'truecolor' })
  assert.equal(explicitTheme.capability, 'truecolor')

  const pal = paletteOf(theme)
  for (const role of SEMANTIC_ROLES) {
    assert.equal(pal[role], '', 'expected empty string for ' + role)
  }
  const nullNone = paletteOf(null, 'none')
  for (const role of SEMANTIC_ROLES) {
    assert.equal(nullNone[role], '', 'expected empty string for null none ' + role)
  }
})

test('paletteOf exposes all 37 semantic roles and preserves DEFAULT_C', () => {
  assert.deepEqual(Object.keys(DEFAULT_C), [
    'reset', 'dim', 'bold', 'user', 'assistant', 'tool', 'job', 'error', 'reasoning', 'status',
  ])
  assert.equal(SEMANTIC_ROLES.length, 37)

  for (const input of [null, {}]) {
    const pal = paletteOf(input)
    for (const role of SEMANTIC_ROLES) {
      assert.equal(typeof pal[role], 'string', 'missing role ' + role)
    }
    for (const [k, v] of Object.entries(DEFAULT_C)) {
      assert.equal(pal[k], v, 'DEFAULT_C mismatch for ' + k)
    }
    assert.equal(pal.accent, '\u001b[96m')
  }

  for (const name of PRESET_NAMES) {
    for (const cap of ['truecolor', 'ansi256', 'basic16', 'none']) {
      const pal = paletteOf(createTheme(name, { capability: cap }))
      for (const role of SEMANTIC_ROLES) {
        assert.equal(typeof pal[role], 'string', name + '.' + cap + '.' + role)
      }
    }
  }
})

test('paletteOf passes through plain custom values and explicit overrides under truecolor', () => {
  const custom = paletteOf({ values: { accent: '38;5;208' } })
  assert.equal(custom.accent, '\u001b[38;5;208m')
  assert.equal(custom.reset, DEFAULT_C.reset)

  const overridden = createTheme({ user: '35', accent: '', border: '38;5;99' }, { capability: 'truecolor' })
  const pal = paletteOf(overridden)
  assert.equal(pal.user, '\u001b[35m')
  assert.equal(pal.accent, '')
  assert.equal(pal.border, '\u001b[38;5;99m')
})

test('detectColorCapability uses stream.getColorDepth fallback while honoring WT_SESSION="" and Apple_Terminal basic16 contracts', () => {
  const depthStream = depth => ({ isTTY: true, getColorDepth: () => depth })
  assert.equal(detectColorCapability({}, depthStream(24)), 'truecolor')
  assert.equal(detectColorCapability({}, depthStream(8)), 'ansi256')
  assert.equal(detectColorCapability({}, depthStream(4)), 'basic16')
  assert.equal(detectColorCapability({}, depthStream(1)), 'none')

  assert.equal(detectColorCapability({ WT_SESSION: '' }, depthStream(24)), 'basic16')
  assert.equal(detectColorCapability({ TERM_PROGRAM: 'Apple_Terminal' }, depthStream(24)), 'basic16')
  assert.equal(detectColorCapability({ WT_SESSION: '', TERM: 'xterm-256color' }, depthStream(24)), 'ansi256')
  assert.equal(detectColorCapability({ WT_SESSION: '', TERM: 'xterm-direct' }, depthStream(4)), 'truecolor')
})

test('basic16 statusFg and statusPillBg avoid ugly reverse-video pills while keeping status and selectionBg intact', () => {
  const def16 = paletteOf(createTheme('default', { capability: 'basic16' }))
  assert.equal(def16.statusFg, '\u001b[37m')
  assert.equal(def16.statusPillBg, '')
  assert.equal(def16.status, '\u001b[7m')
  assert.equal(def16.selectionBg, '\u001b[7m')

  const mid16 = paletteOf(createTheme('midnight', { capability: 'basic16' }))
  assert.equal(mid16.statusFg, '\u001b[97m')
  assert.equal(mid16.statusPillBg, '')
  assert.equal(mid16.status, '\u001b[7m')
  assert.equal(mid16.selectionBg, '\u001b[7m')
})
