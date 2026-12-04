// Ten-frame Braille spinner: every frame is a single cell of uniform width,
// which keeps the row diff to one repainted cell per tick without flicker.
export const SPIN_FRAMES = [
  '\u280b', // ⠋
  '\u2819', // ⠙
  '\u2839', // ⠹
  '\u2838', // ⠸
  '\u283c', // ⠼
  '\u2834', // ⠴
  '\u2826', // ⠦
  '\u2827', // ⠧
  '\u2807', // ⠇
  '\u280f', // ⠏
]

export const SPIN_PERIOD_MS = 800

const mod = (n, m) => ((n % m) + m) % m

/** Frame index for a wall-clock instant; stable across readers in one frame. */
export const spinPhase = (now, periodMs = SPIN_PERIOD_MS) => {
  const at = Number.isFinite(now) ? now : 0
  const per = Number.isFinite(periodMs) && periodMs > 0 ? periodMs : SPIN_PERIOD_MS
  return mod(Math.floor(at / (per / SPIN_FRAMES.length)), SPIN_FRAMES.length)
}

export const spinGlyph = phase => SPIN_FRAMES[mod(Math.trunc(Number.isFinite(phase) ? phase : 0), SPIN_FRAMES.length)]

export const BREATH_GLYPH = '\u258d'

/** Alternating 2-phase breathing state (~500ms per half-cycle at 100ms tick). */
export const breathPhase = spin => Math.floor(mod(Math.trunc(Number.isFinite(spin) ? spin : 0), 10) / 5)

/** Render the streaming breathing cursor, or empty string when inactive. */
export const renderBreathCursor = (spin, palette = null) => {
  if (spin === undefined || spin === null) return ''
  if (!palette?.reset) return BREATH_GLYPH
  const color = breathPhase(spin) === 0
    ? (palette.accent || palette.heading || '')
    : (palette.dim || palette.reasoning || '')
  return color ? color + BREATH_GLYPH + palette.reset : BREATH_GLYPH
}
