// One rotating arc, six frames.
//
// The glyph advances a quarter turn at a time around the same circle, so the
// status line reads as alive without flicker: every frame is a single cell of
// the same width, which keeps the row diff to one repainted row per tick.
export const SPIN_FRAMES = [
  '\u25dc', // ◜ upper left
  '\u25e0', // ◠ upper half
  '\u25dd', // ◝ upper right
  '\u25de', // ◞ lower right
  '\u25e1', // ◡ lower half
  '\u25df', // ◟ lower left
]

export const SPIN_PERIOD_MS = 600

const mod = (n, m) => ((n % m) + m) % m

/** Frame index for a wall-clock instant; stable across readers in one frame. */
export const spinPhase = (now, periodMs = SPIN_PERIOD_MS) => {
  const at = Number.isFinite(now) ? now : 0
  const per = Number.isFinite(periodMs) && periodMs > 0 ? periodMs : SPIN_PERIOD_MS
  return mod(Math.floor(at / (per / SPIN_FRAMES.length)), SPIN_FRAMES.length)
}

export const spinGlyph = phase => SPIN_FRAMES[mod(Math.trunc(Number.isFinite(phase) ? phase : 0), SPIN_FRAMES.length)]
