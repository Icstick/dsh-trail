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
  rgbToOklab,
  oklabDistSq,
  rgbToAnsi256Oklab,
  ditherRgbToAnsi256,
  BAYER_4X4,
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

  // Repeated calls hit cache and remain consistent
  assert.equal(rgbToAnsi256(123, 188, 241), bruteForce256(123, 188, 241))
  assert.equal(rgbToAnsi256(123, 188, 241), bruteForce256(123, 188, 241))

  assert.equal(rgbToBasic16(255, 255, 255).fg, '97')
  assert.equal(rgbToBasic16(0, 0, 0).fg, '30')
})

test('OKLab conversion, perceptual ANSI-256 mapping, and 4x4 Bayer dithering work cleanly', () => {
  const blackLab = rgbToOklab(0, 0, 0)
  const whiteLab = rgbToOklab(255, 255, 255)
  const grayLab = rgbToOklab(128, 128, 128)
  assert.ok(Math.abs(blackLab[0]) < 1e-6)
  assert.ok(Math.abs(whiteLab[0] - 1) < 1e-4)
  assert.ok(Math.abs(grayLab[1]) < 1e-4 && Math.abs(grayLab[2]) < 1e-4)
  assert.ok(oklabDistSq(blackLab, grayLab) < oklabDistSq(blackLab, whiteLab))

  // Exact ANSI-256 palette colors map back to themselves in OKLab space
  for (const idx of [16, 39, 75, 110, 183, 231, 232, 244, 255]) {
    const [r, g, b] = ansi256ToRgb(idx)
    assert.equal(rgbToAnsi256Oklab(r, g, b), idx, `exact ansi256 ${idx}`)
    // Exact palette colors should not speckle under Bayer dithering
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        assert.equal(ditherRgbToAnsi256(r, g, b, x, y), idx, `no speckle for exact ${idx} at (${x},${y})`)
      }
    }
  }

  // 4x4 Bayer matrix is a complete permutation of 0..15
  const flatBayer = BAYER_4X4.flat().sort((a, b) => a - b)
  assert.deepEqual(flatBayer, Array.from({ length: 16 }, (_, i) => i))

  // Mid-tone between gray steps 247 (188) and 248 (198) dithers spatially across a 4x4 tile
  const seen = new Set()
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const idx = ditherRgbToAnsi256(193, 193, 193, x, y)
      assert.ok(idx >= 16 && idx <= 255)
      seen.add(idx)
    }
  }
  assert.equal(seen.size, 2, 'intermediate gray should dither between 2 adjacent palette levels')

  // Chromatic intermediate color (wordmark sky-blue) also dithers across 4x4 tile
  const blueSeen = new Set()
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      blueSeen.add(ditherRgbToAnsi256(56, 156, 248, x, y))
    }
  }
  assert.ok(blueSeen.size >= 2, 'intermediate chromatic color should dither spatially')
})
