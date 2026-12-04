import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SPIN_FRAMES,
  SPIN_PERIOD_MS,
  spinPhase,
  spinGlyph,
  BREATH_GLYPH,
  breathPhase,
  renderBreathCursor,
} from '../src/ui/spin.mjs'
import { visibleWidth } from '../src/ui/width.mjs'

test('every spinner frame is one cell wide', () => {
  assert.equal(SPIN_FRAMES.length, 10)
  assert.equal(SPIN_PERIOD_MS, 800)
  for (const frame of SPIN_FRAMES) assert.equal(visibleWidth(frame), 1, frame)
})

test('the phase advances one frame per period/frames and wraps', () => {
  const step = SPIN_PERIOD_MS / SPIN_FRAMES.length
  assert.equal(spinPhase(0), 0)
  assert.equal(spinPhase(step), 1)
  assert.equal(spinPhase(step * (SPIN_FRAMES.length - 1)), SPIN_FRAMES.length - 1)
  assert.equal(spinPhase(step * SPIN_FRAMES.length), 0, 'wraps back to the first frame')
  assert.equal(spinPhase(-step), SPIN_FRAMES.length - 1, 'negative time still lands on a frame')
})

test('spinGlyph clamps nonsense input instead of returning undefined', () => {
  assert.equal(spinGlyph(0), SPIN_FRAMES[0])
  assert.equal(spinGlyph(SPIN_FRAMES.length + 2), SPIN_FRAMES[2])
  assert.equal(spinGlyph(-1), SPIN_FRAMES[SPIN_FRAMES.length - 1])
  assert.equal(spinGlyph(Number.NaN), SPIN_FRAMES[0])
  assert.equal(spinGlyph(undefined), SPIN_FRAMES[0])
})

test('BREATH_GLYPH is one cell wide and breathPhase alternates 0/1 every 5 ticks', () => {
  assert.equal(BREATH_GLYPH, '\u258d')
  assert.equal(visibleWidth(BREATH_GLYPH), 1)
  for (let i = 0; i < 5; i += 1) assert.equal(breathPhase(i), 0)
  for (let i = 5; i < 10; i += 1) assert.equal(breathPhase(i), 1)
  assert.equal(breathPhase(10), 0)
  assert.equal(breathPhase(15), 1)
  assert.equal(breathPhase(-1), 1)
  assert.equal(breathPhase(Number.NaN), 0)
})

test('renderBreathCursor hides on nullish spin, strips ANSI without reset, and alternates palette roles', () => {
  const pal = { accent: '\x1b[96m', heading: '\x1b[1;37m', dim: '\x1b[2m', reasoning: '\x1b[90m', reset: '\x1b[0m' }
  assert.equal(renderBreathCursor(null, pal), '')
  assert.equal(renderBreathCursor(undefined, pal), '')
  assert.equal(renderBreathCursor(0, null), BREATH_GLYPH)
  assert.equal(renderBreathCursor(5, { accent: '', dim: '', reset: '' }), BREATH_GLYPH)
  assert.equal(renderBreathCursor(0, pal), '\x1b[96m\u258d\x1b[0m')
  assert.equal(renderBreathCursor(4, pal), '\x1b[96m\u258d\x1b[0m')
  assert.equal(renderBreathCursor(5, pal), '\x1b[2m\u258d\x1b[0m')
  assert.equal(renderBreathCursor(9, pal), '\x1b[2m\u258d\x1b[0m')

  const fallbackPal = { heading: '\x1b[1;37m', reasoning: '\x1b[90m', reset: '\x1b[0m' }
  assert.equal(renderBreathCursor(0, fallbackPal), '\x1b[1;37m\u258d\x1b[0m')
  assert.equal(renderBreathCursor(5, fallbackPal), '\x1b[90m\u258d\x1b[0m')
})
