// Palette dimming for modal layers: a truecolor blend where the palette has RGB,
// a faint attribute where it does not.
import test from 'node:test'
import assert from 'node:assert/strict'
import { dimSgr, dimPalette, DIM_TOWARD, LIGHT_DIM_TOWARD } from '../src/ui/dim.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

test('truecolor roles are mixed toward the dark surface', () => {
  // 226 -> 226 + (17 - 226) * 0.45 = 132 (rounded); 232 -> 135; 240 -> 144
  assert.equal(dimSgr('\x1b[38;2;226;232;240m'), '\x1b[38;2;132;135;144m')
})

test('background roles blend on the same ramp', () => {
  assert.equal(dimSgr('\x1b[48;2;30;41;59m'), '\x1b[48;2;24;30;45m')
})

test('a role carrying both foreground and background blends both', () => {
  const dimmed = dimSgr('\x1b[48;2;30;41;59;38;2;226;232;240m')
  assert.match(dimmed, /^\x1b\[48;2;24;30;45;38;2;132;135;144m$/u)
})

test('amount 0 leaves colours alone and amount 1 lands exactly on the target', () => {
  assert.equal(dimSgr('\x1b[38;2;200;100;50m', { amount: 0 }), '\x1b[38;2;200;100;50m')
  assert.equal(dimSgr('\x1b[38;2;200;100;50m', { amount: 1 }), '\x1b[38;2;17;17;27m')
})

test('non-truecolor roles fall back to faint instead of being dropped', () => {
  assert.equal(dimSgr('\x1b[96m'), '\x1b[96;2m')
  assert.equal(dimSgr('\x1b[1;37m'), '\x1b[1;37;2m')
})

test('reset and empty roles pass through untouched, including multi-zero and empty-semicolon resets', () => {
  assert.equal(dimSgr('\x1b[m'), '\x1b[m')
  assert.equal(dimSgr('\x1b[0m'), '\x1b[0m')
  assert.equal(dimSgr('\x1b[0;0m'), '\x1b[0;0m')
  assert.equal(dimSgr('\x1b[00m'), '\x1b[00m')
  assert.equal(dimSgr('\x1b[;m'), '\x1b[;m')
  assert.equal(dimSgr('\x1b[0;;0m'), '\x1b[0;;0m')
  assert.equal(dimSgr(''), '')
  assert.equal(dimSgr(null), null)

  // Combined reset + color and non-reset sequences still dim
  assert.equal(dimSgr('\x1b[0;31m'), '\x1b[0;31;2m')
  assert.equal(dimSgr('\x1b[38;5;208m'), '\x1b[38;5;208;2m')
  assert.equal(dimSgr('\x1b[0;38;2;226;232;240m'), '\x1b[0;38;2;132;135;144m')
})

test('dimPalette dims every role and keeps the art pack attached', () => {
  const palette = { reset: '\x1b[0m', assistant: '\x1b[38;2;226;232;240m', border: '\x1b[90m' }
  Object.defineProperty(palette, 'artPack', { value: 'atelier', enumerable: false })
  const out = dimPalette(palette)
  assert.equal(out.reset, '\x1b[0m')
  assert.equal(out.assistant, '\x1b[38;2;132;135;144m')
  assert.equal(out.border, '\x1b[90;2m')
  assert.equal(out.artPack, 'atelier')
  assert.equal(DIM_TOWARD[0], 17)
  assert.deepEqual(LIGHT_DIM_TOWARD, [244, 245, 248])
})

test('standalone reverse-video SGR 7 does not append ;2 while 256-color index 7 still dims', () => {
  assert.equal(dimSgr('\x1b[7m'), '\x1b[7m')
  assert.equal(dimSgr('\x1b[1;7m'), '\x1b[1;7m')
  assert.equal(dimSgr('\x1b[38;5;7m'), '\x1b[38;5;7;2m')
})

test('dimPalette blends dark-ink light themes toward LIGHT_DIM_TOWARD automatically unless toward is overridden', () => {
  const paper = paletteOf(createTheme('paper-light', { capability: 'truecolor' }))
  const dimmedPaper = dimPalette(paper)
  // paper-light assistantText is 38;2;30;41;59 -> toward [244, 245, 248] at 0.45:
  // 30 + (244-30)*0.45 = 126.3 -> 126; 41 + (245-41)*0.45 = 132.8 -> 133; 59 + (248-59)*0.45 = 144.05 -> 144
  assert.equal(dimmedPaper.assistantText, '\x1b[38;2;126;133;144m')

  const frost = paletteOf(createTheme('violet-frost', { capability: 'truecolor' }))
  const dimmedFrost = dimPalette(frost)
  assert.notEqual(dimmedFrost.assistantText, dimSgr(frost.assistantText, { toward: DIM_TOWARD }))
  assert.equal(dimmedFrost.assistantText, dimSgr(frost.assistantText, { toward: LIGHT_DIM_TOWARD }))

  const midnight = paletteOf(createTheme('midnight', { capability: 'truecolor' }))
  assert.equal(dimPalette(midnight).assistantText, dimSgr(midnight.assistantText, { toward: DIM_TOWARD }))

  const explicit = dimPalette(paper, { toward: [0, 0, 0], amount: 1 })
  assert.equal(explicit.assistantText, '\x1b[38;2;0;0;0m')
})
