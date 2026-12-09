import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sgr,
  normalizeCapability,
  detectColorCapability,
  isPureSgrReset,
  applySgrToState,
  rewriteSgrParams,
  stripSgrBold,
  extractExtColor,
  extractSgrRgb,
  hasChromaticSgr,
  isChromaticPalette,
  isMonoPalette,
  detectPaletteCapability,
  ansi256ToRgb,
  rgbToAnsi256,
  rgbToBasic16,
} from '../src/ui/ansi.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

test('sgr, isPureSgrReset, applySgrToState, stripSgrBold, and extract helpers handle SGR sequences cleanly', () => {
  assert.equal(sgr('1;36'), '\x1b[1;36m')
  assert.equal(sgr(''), '')

  assert.equal(isPureSgrReset('\x1b[m'), true)
  assert.equal(isPureSgrReset('\x1b[0m'), true)
  assert.equal(isPureSgrReset('\x1b[0;00m'), true)
  assert.equal(isPureSgrReset('\x1b[0;31m'), false)
  assert.equal(isPureSgrReset('plain'), false)

  let state = ''
  state = applySgrToState(state, '\x1b[38;2;10;20;30m')
  assert.equal(state, '\x1b[38;2;10;20;30m')
  state = applySgrToState(state, '\x1b[0;38;5;208m')
  assert.equal(state, '\x1b[38;5;208m')
  state = applySgrToState(state, '\x1b[0m')
  assert.equal(state, '')

  assert.equal(stripSgrBold('\x1b[1;38;2;103;232;249m'), '\x1b[38;2;103;232;249m')
  assert.equal(stripSgrBold('\x1b[1m'), '')
  assert.equal(stripSgrBold('\x1b[38;5;117m'), '\x1b[38;5;117m')

  assert.equal(extractExtColor('\x1b[1;38;2;10;20;30;48;5;234m', 'fg'), '38;2;10;20;30')
  assert.equal(extractExtColor('\x1b[1;38;2;10;20;30;48;5;234m', 'bg'), '48;5;234')
  assert.deepEqual(extractSgrRgb('\x1b[48;2;1;2;3;38;2;4;5;6m', 'fg'), [4, 5, 6])
  assert.deepEqual(extractSgrRgb('\x1b[48;2;1;2;3;38;2;4;5;6m', 'bg'), [1, 2, 3])

  const rewritten = rewriteSgrParams('1;38;2;10;20;30;38;5;100;7', {
    onRgb: (_, [r, g, b]) => [r + 1, g + 1, b + 1],
    onAnsi256: (_, idx) => idx + 1,
  })
  assert.equal(rewritten.params, '1;38;2;11;21;31;38;5;101;7')
  assert.equal(rewritten.touchedRgb, true)
  assert.equal(rewritten.touched256, true)
  assert.equal(rewritten.hasReverse, true)
})

test('hasChromaticSgr, isChromaticPalette, isMonoPalette, and detectPaletteCapability disambiguate mono vs none vs chromatic', () => {
  assert.equal(hasChromaticSgr('\x1b[0;1;2;4;7;39;49m'), false)
  assert.equal(hasChromaticSgr('\x1b[44m'), true)
  assert.equal(hasChromaticSgr('\x1b[44m', { fgOnly: true }), false)
  assert.equal(hasChromaticSgr('\x1b[38;5;208m', { fgOnly: true }), true)
  assert.equal(hasChromaticSgr('\x1b[38;2;1;2;3m'), true)

  const tcPal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const a256Pal = paletteOf(createTheme('midnight', { capability: 'ansi256' }), 'ansi256')
  const b16Pal = paletteOf(createTheme('midnight', { capability: 'basic16' }), 'basic16')
  const monoPal = paletteOf(createTheme('mono', { capability: 'truecolor' }), 'truecolor')
  const nonePal = paletteOf(createTheme('midnight', { capability: 'none' }), 'none')
  const resetOnlyPal = { reset: '\x1b[0m' }

  assert.equal(isChromaticPalette(tcPal), true)
  assert.equal(isMonoPalette(tcPal), false)
  assert.equal(detectPaletteCapability(tcPal), 'truecolor')
  assert.equal(detectPaletteCapability(a256Pal), 'ansi256')
  assert.equal(detectPaletteCapability(b16Pal), 'basic16')

  // Mono has styling roles without chromatic hue: never mistaken for truecolor/basic16
  assert.equal(isMonoPalette(monoPal), true)
  assert.equal(isChromaticPalette(monoPal), false)
  assert.equal(detectPaletteCapability(monoPal, 'truecolor'), 'none')
  assert.equal(detectPaletteCapability(monoPal), 'none')

  // None and bare reset-only are non-chromatic and not mono
  assert.equal(isChromaticPalette(nonePal), false)
  assert.equal(isMonoPalette(nonePal), false)
  assert.equal(detectPaletteCapability(nonePal, 'truecolor'), 'none')

  assert.equal(isChromaticPalette(resetOnlyPal), false)
  assert.equal(isMonoPalette(resetOnlyPal), false)

  assert.equal(normalizeCapability('24bit'), 'truecolor')
  assert.equal(detectColorCapability({ COLORTERM: 'truecolor' }, { isTTY: true }), 'truecolor')
})

test('O(1) rgbToAnsi256 matches exact brute-force Euclidean nearest ANSI-256 index', () => {
  const bruteForce256 = (r, g, b) => {
    let bestIdx = 16
    let bestDist = Infinity
    for (let idx = 16; idx <= 255; idx += 1) {
      const [cr, cg, cb] = ansi256ToRgb(idx)
      const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2
      if (d < bestDist) {
        bestDist = d
        bestIdx = idx
        if (d === 0) break
      }
    }
    return bestIdx
  }

  const samples = [0, 24, 47, 48, 95, 114, 115, 135, 154, 155, 175, 194, 195, 215, 234, 235, 255]
  for (const r of samples) {
    for (const g of [0, 48, 128, 200, 255]) {
      for (const b of [0, 95, 175, 255]) {
        assert.equal(rgbToAnsi256(r, g, b), bruteForce256(r, g, b), `rgb(${r},${g},${b})`)
      }
    }
  }

  // Exact grayscale points
  for (let v = 0; v <= 255; v += 5) {
    assert.equal(rgbToAnsi256(v, v, v), bruteForce256(v, v, v), `gray(${v})`)
  }

  assert.equal(rgbToBasic16(255, 255, 255).fg, '97')
  assert.equal(rgbToBasic16(0, 0, 0).fg, '30')
})
