// Shared ANSI / SGR parsing, palette capability sniffing, and O(1) color conversion.
// Note (ADR-0005): Hand-tuned `ansi256` token tables in theme.mjs / art-pack.mjs
// are intentionally preserved; this module only owns shared SGR parsing & conversion.

export const ANSI_SEQ_PATTERN = '\\x1b\\[[0-?]*[ -/]*[@-~]|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)'
export const STRIP_ANSI_RE = new RegExp(ANSI_SEQ_PATTERN, 'g')
export const ANSI_TOKEN_RE = new RegExp('(' + ANSI_SEQ_PATTERN + ')', 'g')
export const SGR_RE = /\x1b\[([0-9;]*)m/gu

const CUBE_LEVELS = Object.freeze([0, 95, 135, 175, 215, 255])

export const BASIC16_TABLE = Object.freeze([
  Object.freeze({ fg: '30', bg: '40', rgb: Object.freeze([0, 0, 0]) }),
  Object.freeze({ fg: '31', bg: '41', rgb: Object.freeze([170, 0, 0]) }),
  Object.freeze({ fg: '32', bg: '42', rgb: Object.freeze([0, 170, 0]) }),
  Object.freeze({ fg: '33', bg: '43', rgb: Object.freeze([170, 85, 0]) }),
  Object.freeze({ fg: '34', bg: '44', rgb: Object.freeze([0, 0, 170]) }),
  Object.freeze({ fg: '35', bg: '45', rgb: Object.freeze([170, 0, 170]) }),
  Object.freeze({ fg: '36', bg: '46', rgb: Object.freeze([0, 170, 170]) }),
  Object.freeze({ fg: '37', bg: '47', rgb: Object.freeze([170, 170, 170]) }),
  Object.freeze({ fg: '90', bg: '100', rgb: Object.freeze([85, 85, 85]) }),
  Object.freeze({ fg: '91', bg: '101', rgb: Object.freeze([255, 85, 85]) }),
  Object.freeze({ fg: '92', bg: '102', rgb: Object.freeze([85, 255, 85]) }),
  Object.freeze({ fg: '93', bg: '103', rgb: Object.freeze([255, 255, 85]) }),
  Object.freeze({ fg: '94', bg: '104', rgb: Object.freeze([85, 85, 255]) }),
  Object.freeze({ fg: '95', bg: '105', rgb: Object.freeze([255, 85, 255]) }),
  Object.freeze({ fg: '96', bg: '106', rgb: Object.freeze([85, 255, 255]) }),
  Object.freeze({ fg: '97', bg: '107', rgb: Object.freeze([255, 255, 255]) }),
])

const TRUECOLOR_PROGRAMS = new Set([
  'iterm.app',
  'wezterm',
  'ghostty',
  'vscode',
  'alacritty',
  'hyper',
  'warpterminal',
  'rio',
  'tabby',
  'mintty',
])

const PALETTE_COLOR_ROLES = [
  'user', 'assistant', 'tool', 'job', 'error', 'reasoning', 'accent',
  'userBar', 'userText', 'userSurface', 'assistantText', 'heading',
  'codeText', 'codeSurface', 'codeHeader', 'codeGutter', 'inlineCode',
  'quoteBar', 'quoteText', 'link', 'systemMuted',
  'border', 'borderFocus', 'surfacePopup', 'selectionBg', 'selectionFg',
  'statusBg', 'statusFg', 'statusPillBg', 'steerAccent',
  'success', 'warning', 'info',
]

/** Wrap bare SGR parameter list (e.g. "1;36") into an escape sequence. */
export const sgr = code => (code ? '\x1b[' + code + 'm' : '')

/** Normalize capability alias string into one of none|basic16|ansi256|truecolor or null. */
export function normalizeCapability(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (normalized === 'none' || normalized === 'off' || normalized === 'false') return 'none'
  if (normalized === 'basic16' || normalized === '16') return 'basic16'
  if (normalized === 'ansi256' || normalized === '256') return 'ansi256'
  if (normalized === 'truecolor' || normalized === '24bit') return 'truecolor'
  return null
}

/** Detect terminal color capability from env, TTY stream, and explicit colorMode. */
export function detectColorCapability(env = process.env, stream = process.stdout, colorMode = 'auto') {
  const e = env ?? {}

  if (e.FORCE_COLOR !== undefined && String(e.FORCE_COLOR).trim() !== '') {
    const fc = String(e.FORCE_COLOR).trim().toLowerCase()
    if (fc === '0' || fc === 'false') return 'none'
    if (fc === '1' || fc === 'true') return 'basic16'
    if (fc === '2') return 'ansi256'
    if (fc === '3') return 'truecolor'
  }

  if (typeof colorMode === 'string') {
    const mode = colorMode.trim().toLowerCase()
    if (mode && mode !== 'auto') {
      const explicit = normalizeCapability(mode)
      if (explicit) return explicit
    }
  }

  if (e.NO_COLOR !== undefined && e.NO_COLOR !== '') return 'none'

  const term = String(e.TERM ?? '').trim().toLowerCase()
  if (term === 'dumb') return 'none'

  if (!stream?.isTTY) return 'none'

  const colorTerm = String(e.COLORTERM ?? '').trim().toLowerCase()
  if (colorTerm === 'truecolor' || colorTerm === '24bit') return 'truecolor'
  if (typeof e.WT_SESSION === 'string' && e.WT_SESSION.length > 0) return 'truecolor'
  const termProgram = String(e.TERM_PROGRAM ?? '').trim().toLowerCase()
  if (TRUECOLOR_PROGRAMS.has(termProgram)) return 'truecolor'
  if (term.includes('truecolor') || term.includes('24bit') || term.includes('-direct')) return 'truecolor'

  if (term.includes('256color')) return 'ansi256'

  if (Object.hasOwn(e, 'WT_SESSION') && e.WT_SESSION === '') return 'basic16'
  if (termProgram === 'apple_terminal') return 'basic16'

  if (typeof stream?.getColorDepth === 'function') {
    const depth = stream.getColorDepth(e)
    if (depth >= 24) return 'truecolor'
    if (depth >= 8) return 'ansi256'
    if (depth >= 4) return 'basic16'
    return 'none'
  }

  return 'basic16'
}

/** True when an SGR escape sequence only performs resets (e.g. \x1b[m, \x1b[0;0m). */
export function isPureSgrReset(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('\x1b[') || !raw.endsWith('m')) return false
  const params = raw.slice(2, -1)
  if (params === '') return true
  const parts = params.split(';')
  for (const part of parts) {
    if (!/^0*$/.test(part)) return false
  }
  return true
}

/** Track incremental active SGR state across wrapped/clipped segments. */
export function applySgrToState(sgrState, raw) {
  if (typeof raw !== 'string' || !raw.startsWith('\x1b[') || !raw.endsWith('m')) return sgrState
  const params = raw.slice(2, -1)
  if (params === '') return ''
  const parts = params.split(';')
  let lastReset = -1
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i]
    if (p === '38' || p === '48' || p === '58') {
      if (parts[i + 1] === '5') { i += 2; continue }
      if (parts[i + 1] === '2') { i += 4; continue }
    }
    if (/^0*$/.test(p)) lastReset = i
  }
  if (lastReset === -1) return sgrState + raw
  const tail = parts.slice(lastReset + 1).filter(Boolean)
  return tail.length > 0 ? '\x1b[' + tail.join(';') + 'm' : ''
}

/**
 * Rewrite an SGR parameter string (without `\x1b[` / `m`), invoking callbacks
 * for extended `38;2`/`48;2` RGB runs, `38;5`/`48;5` 256-color runs, and scalar tokens.
 */
export function rewriteSgrParams(params, { onRgb = null, onAnsi256 = null, onScalar = null } = {}) {
  const parts = String(params ?? '').split(';')
  const out = []
  let touchedRgb = false
  let touched256 = false
  let hasReverse = false

  for (let i = 0; i < parts.length; i += 1) {
    const rawCode = parts[i]
    const code = Number(rawCode)
    if ((code === 38 || code === 48) && parts[i + 1] === '2' && i + 4 < parts.length) {
      const r = Number(parts[i + 2])
      const g = Number(parts[i + 3])
      const b = Number(parts[i + 4])
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        if (onRgb) {
          const next = onRgb(code, [r, g, b])
          if (Array.isArray(next) && next.length === 3) {
            out.push(String(code), '2', String(next[0]), String(next[1]), String(next[2]))
            touchedRgb = true
            i += 4
            continue
          }
        }
        out.push(rawCode, '2', parts[i + 2], parts[i + 3], parts[i + 4])
        i += 4
        continue
      }
    }
    if ((code === 38 || code === 48) && parts[i + 1] === '5' && i + 2 < parts.length) {
      const idx = Number(parts[i + 2])
      if (onAnsi256 && Number.isInteger(idx) && idx >= 16 && idx <= 255) {
        const nextIdx = onAnsi256(code, idx)
        if (Number.isInteger(nextIdx)) {
          out.push(String(code), '5', String(nextIdx))
          touched256 = true
          i += 2
          continue
        }
      }
      out.push(rawCode, parts[i + 1], parts[i + 2])
      i += 2
      continue
    }
    if (rawCode === '7') hasReverse = true
    if (onScalar) {
      const mapped = onScalar(rawCode)
      if (mapped === null) continue
      if (mapped !== undefined) {
        out.push(mapped)
        continue
      }
    }
    out.push(rawCode)
  }

  return { params: out.join(';'), touchedRgb, touched256, hasReverse }
}

/** Strip SGR bold attribute (code `1`) from an SGR string while keeping color codes intact. */
export function stripSgrBold(sgrStr) {
  if (typeof sgrStr !== 'string' || !sgrStr) return ''
  SGR_RE.lastIndex = 0
  return sgrStr.replace(SGR_RE, (_, params) => {
    const { params: next } = rewriteSgrParams(params, {
      onScalar: token => (token === '' || token === '1' ? null : token),
    })
    return next ? '\x1b[' + next + 'm' : ''
  })
}

/** Extract the first extended foreground (`38;...`) or background (`48;...`) sequence token. */
export function extractExtColor(sgrStr, target = 'fg') {
  if (typeof sgrStr !== 'string' || !sgrStr) return null
  const prefix = target === 'bg' ? '48' : '38'
  const re = new RegExp(`(${prefix};2;\\d+;\\d+;\\d+|${prefix};5;\\d+)`, 'u')
  const m = re.exec(sgrStr)
  return m ? m[1] : null
}

/** Extract the first truecolor RGB triplet (`38;2;r;g;b` or `48;2;r;g;b`) from an SGR string. */
export function extractSgrRgb(sgrStr, target = 'any') {
  if (typeof sgrStr !== 'string' || !sgrStr) return null
  const prefix = target === 'fg' ? '38' : (target === 'bg' ? '48' : '(?:38|48)')
  const m = new RegExp(`${prefix};2;(\\d+);(\\d+);(\\d+)`, 'u').exec(sgrStr)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function paramsHaveChromaticSgr(params, fgOnly) {
  const parts = params.split(';')
  for (let i = 0; i < parts.length; i += 1) {
    const code = Number(parts[i])
    if (!Number.isInteger(code)) continue
    if (code === 38 || (!fgOnly && code === 48)) {
      if (parts[i + 1] === '5' && i + 2 < parts.length && /^\d+$/.test(parts[i + 2])) return true
      if (parts[i + 1] === '2' && i + 4 < parts.length
        && /^\d+$/.test(parts[i + 2]) && /^\d+$/.test(parts[i + 3]) && /^\d+$/.test(parts[i + 4])) {
        return true
      }
    }
    if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) return true
    if (!fgOnly && ((code >= 40 && code <= 47) || (code >= 100 && code <= 107))) return true
  }
  return false
}

/** True when an SGR string carries any chromatic foreground (or background) color code. */
export function hasChromaticSgr(sgrStr, { fgOnly = false } = {}) {
  if (typeof sgrStr !== 'string' || !sgrStr) return false
  SGR_RE.lastIndex = 0
  let m
  let foundSeq = false
  while ((m = SGR_RE.exec(sgrStr)) !== null) {
    foundSeq = true
    if (paramsHaveChromaticSgr(m[1], fgOnly)) return true
  }
  return foundSeq ? false : false
}

/** True when a palette has `reset` and at least one chromatic color role. */
export function isChromaticPalette(pal) {
  if (!pal || typeof pal !== 'object' || !pal.reset) return false
  for (const role of PALETTE_COLOR_ROLES) {
    if (hasChromaticSgr(pal[role])) return true
  }
  return false
}

/**
 * True when a palette has `reset`, at least one non-empty SGR styling role,
 * and zero chromatic color codes (i.e. `mono` theme vs `none` empty palette).
 */
export function isMonoPalette(pal) {
  if (!pal || typeof pal !== 'object' || !pal.reset) return false
  let hasStyledRole = false
  for (const role of PALETTE_COLOR_ROLES) {
    const val = pal[role]
    if (typeof val !== 'string' || val.length === 0) continue
    if (hasChromaticSgr(val)) return false
    hasStyledRole = true
  }
  return hasStyledRole
}

/**
 * Detect effective color capability from a resolved palette and optional explicit override.
 * Mono palettes (`isMonoPalette`) and palettes without `reset` always resolve to `'none'`.
 */
export function detectPaletteCapability(pal, explicitCap = null) {
  if (!pal || !pal.reset || explicitCap === 'none') return 'none'
  if (isMonoPalette(pal)) return 'none'
  if (explicitCap === 'basic16' || explicitCap === 'ansi256' || explicitCap === 'truecolor') {
    return explicitCap
  }
  let has256 = false
  let hasBasic = false
  for (const role of PALETTE_COLOR_ROLES) {
    const val = pal[role]
    if (typeof val !== 'string' || !val) continue
    if (val.includes('38;2;') || val.includes('48;2;')) return 'truecolor'
    if (val.includes('38;5;') || val.includes('48;5;')) has256 = true
    else if (hasChromaticSgr(val)) hasBasic = true
  }
  if (has256) return 'ansi256'
  if (hasBasic) return 'basic16'
  return 'basic16'
}

const rgbDistSq = (r1, g1, b1, r2, g2, b2) => {
  const dr = r1 - r2
  const dg = g1 - g2
  const db = b1 - b2
  return dr * dr + dg * dg + db * db
}

/** Convert an ANSI-256 index (`16..255`) into `[r, g, b]`. */
export function ansi256ToRgb(n) {
  if (n >= 16 && n <= 231) {
    const idx = n - 16
    return [
      CUBE_LEVELS[Math.floor(idx / 36)],
      CUBE_LEVELS[Math.floor((idx % 36) / 6)],
      CUBE_LEVELS[idx % 6],
    ]
  }
  const v = 8 + (n - 232) * 10
  return [v, v, v]
}

const nearestCubeIdx = v => (
  v < 48 ? 0 : (v <= 115 ? 1 : Math.min(5, 1 + Math.floor((v - 76) / 40)))
)

const RGB_256_CACHE = new Map()
const OKLAB_256_CACHE = new Map()
const MAX_COLOR_CACHE = 4096

export const BAYER_4X4 = Object.freeze([
  Object.freeze([0, 8, 2, 10]),
  Object.freeze([12, 4, 14, 6]),
  Object.freeze([3, 11, 1, 9]),
  Object.freeze([15, 7, 13, 5]),
])

const clampByte = v => (v <= 0 ? 0 : (v >= 255 ? 255 : Math.round(v)))
const srgbToLinear = u => (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4)

/** Convert sRGB `(0..255)` to perceptual OKLab `[L, a, b]`. */
export function rgbToOklab(r, g, b) {
  const lr = srgbToLinear(Math.max(0, Math.min(1, r / 255)))
  const lg = srgbToLinear(Math.max(0, Math.min(1, g / 255)))
  const lb = srgbToLinear(Math.max(0, Math.min(1, b / 255)))

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)

  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ]
}

/** Squared perceptual distance between two OKLab `[L, a, b]` coordinates. */
export function oklabDistSq(lab1, lab2) {
  const dL = lab1[0] - lab2[0]
  const da = lab1[1] - lab2[1]
  const db = lab1[2] - lab2[2]
  return dL * dL + da * da + db * db
}

let oklabPalL = null
let oklabPalA = null
let oklabPalB = null

function ensureOklabPalette256() {
  if (oklabPalL !== null) return
  const count = 240
  oklabPalL = new Float64Array(count)
  oklabPalA = new Float64Array(count)
  oklabPalB = new Float64Array(count)
  for (let i = 0; i < count; i += 1) {
    const [pr, pg, pb] = ansi256ToRgb(i + 16)
    const [L, a, b] = rgbToOklab(pr, pg, pb)
    oklabPalL[i] = L
    oklabPalA[i] = a
    oklabPalB[i] = b
  }
}

function resolveOklabDitherPair(r, g, b) {
  const cr = clampByte(r)
  const cg = clampByte(g)
  const cb = clampByte(b)
  const key = (cr << 16) | (cg << 8) | cb
  const cached = OKLAB_256_CACHE.get(key)
  if (cached !== undefined) return cached

  ensureOklabPalette256()
  const [L, a, b_] = rgbToOklab(cr, cg, cb)

  let i1 = 0
  let d1 = Infinity
  for (let i = 0; i < 240; i += 1) {
    const dL = L - oklabPalL[i]
    const da = a - oklabPalA[i]
    const db = b_ - oklabPalB[i]
    const d = dL * dL + da * da + db * db
    if (d < d1) {
      d1 = d
      i1 = i
      if (d === 0) break
    }
  }

  const c1 = i1 + 16
  let c2 = c1
  let steps = 0

  if (d1 > 1e-6) {
    const L1 = oklabPalL[i1]
    const a1 = oklabPalA[i1]
    const b1 = oklabPalB[i1]
    const rL = L - L1
    const ra = a - a1
    const rb = b_ - b1
    let bestScore = d1
    let bestAlpha = 0

    for (let i = 0; i < 240; i += 1) {
      if (i === i1) continue
      const vL = oklabPalL[i] - L1
      const va = oklabPalA[i] - a1
      const vb = oklabPalB[i] - b1
      const vLenSq = vL * vL + va * va + vb * vb
      if (vLenSq < 1e-9) continue
      const dot = rL * vL + ra * va + rb * vb
      if (dot <= 0) continue
      const t = Math.min(0.5, dot / vLenSq)
      const eL = rL - t * vL
      const ea = ra - t * va
      const eb = rb - t * vb
      const score = eL * eL + ea * ea + eb * eb + 0.05 * vLenSq
      if (score < bestScore) {
        bestScore = score
        c2 = i + 16
        bestAlpha = t
      }
    }
    steps = Math.max(0, Math.min(8, Math.round(bestAlpha * 16)))
  }

  const packed = c1 | (c2 << 8) | (steps << 16)
  if (OKLAB_256_CACHE.size >= MAX_COLOR_CACHE) OKLAB_256_CACHE.clear()
  OKLAB_256_CACHE.set(key, packed)
  return packed
}

/** Perceptual OKLab nearest-color mapping from RGB `(0..255)` to ANSI-256 (`16..255`). */
export function rgbToAnsi256Oklab(r, g, b) {
  return resolveOklabDitherPair(r, g, b) & 0xff
}

/**
 * Perceptual OKLab ANSI-256 mapping with 4x4 Bayer ordered spatial dithering at pixel `(x, y)`.
 * Uses a bounded cache per `(r, g, b)` so sprite and gradient cells evaluate in O(1).
 */
export function ditherRgbToAnsi256(r, g, b, x = 0, y = 0) {
  const packed = resolveOklabDitherPair(r, g, b)
  const steps = (packed >> 16) & 0x1f
  if (steps === 0) return packed & 0xff
  const threshold = BAYER_4X4[y & 3][x & 3]
  return threshold < steps ? ((packed >> 8) & 0xff) : (packed & 0xff)
}

/** O(1) Euclidean nearest-color mapping from RGB `(0..255)` to ANSI-256 (`16..255`), cached. */
export function rgbToAnsi256(r, g, b) {
  const cacheable = (r | 0) === r && (g | 0) === g && (b | 0) === b
    && r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255
  const key = cacheable ? ((r << 16) | (g << 8) | b) : -1
  if (key >= 0) {
    const hit = RGB_256_CACHE.get(key)
    if (hit !== undefined) return hit
  }

  const ri = nearestCubeIdx(r)
  const gi = nearestCubeIdx(g)
  const bi = nearestCubeIdx(b)
  const cubeCode = 16 + 36 * ri + 6 * gi + bi
  const cubeDist = rgbDistSq(r, g, b, CUBE_LEVELS[ri], CUBE_LEVELS[gi], CUBE_LEVELS[bi])

  const grayApprox = Math.round(((r + g + b) / 3 - 8) / 10)
  const grayIdx = Math.max(0, Math.min(23, grayApprox))
  const grayVal = 8 + grayIdx * 10
  const grayDist = rgbDistSq(r, g, b, grayVal, grayVal, grayVal)

  const res = grayDist < cubeDist ? 232 + grayIdx : cubeCode
  if (key >= 0) {
    if (RGB_256_CACHE.size >= MAX_COLOR_CACHE) RGB_256_CACHE.clear()
    RGB_256_CACHE.set(key, res)
  }
  return res
}

/** Nearest basic-16 ANSI `{ fg, bg }` codes for an RGB triplet. */
export function rgbToBasic16(r, g, b) {
  let best = BASIC16_TABLE[0]
  let bestD = Infinity
  for (const entry of BASIC16_TABLE) {
    const d = rgbDistSq(r, g, b, entry.rgb[0], entry.rgb[1], entry.rgb[2])
    if (d < bestD) {
      bestD = d
      best = entry
    }
  }
  return { fg: best.fg, bg: best.bg }
}
