import test from 'node:test'
import assert from 'node:assert/strict'
import { SPIN_FRAMES, SPIN_PERIOD_MS, spinPhase, spinGlyph } from '../src/ui/spin.mjs'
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
