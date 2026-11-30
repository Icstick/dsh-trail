// Truecolor Unicode half-block pixel art & 1-cell-safe fallback banners for dsh-trail.
// Uses strictly 1-cell safe block elements (▀ ▄ █) and ASCII spaces only.
import { visibleWidth, clipTo, padTo } from './width.mjs'
import {
  WORDMARK_LINES,
  WHALE_GIRL_SPRITE,
  GEMINI_CAT_SPRITE,
  HOME_CHIBI_SPRITE,
  COMPACT_CHIBI_SPRITE,
} from './ascii-sprites.mjs'

export {
  WORDMARK_LINES,
  WHALE_GIRL_SPRITE,
  GEMINI_CAT_SPRITE,
  HOME_CHIBI_SPRITE,
  COMPACT_CHIBI_SPRITE,
}

const RESET = '\x1b[0m'
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255]
const BASIC16_TABLE = [
  { fg: '30', bg: '40', rgb: [0, 0, 0] },
  { fg: '31', bg: '41', rgb: [170, 0, 0] },
  { fg: '32', bg: '42', rgb: [0, 170, 0] },
  { fg: '33', bg: '43', rgb: [170, 85, 0] },
  { fg: '34', bg: '44', rgb: [0, 0, 170] },
  { fg: '35', bg: '45', rgb: [170, 0, 170] },
  { fg: '36', bg: '46', rgb: [0, 170, 170] },
  { fg: '37', bg: '47', rgb: [170, 170, 170] },
  { fg: '90', bg: '100', rgb: [85, 85, 85] },
  { fg: '91', bg: '101', rgb: [255, 85, 85] },
  { fg: '92', bg: '102', rgb: [85, 255, 85] },
  { fg: '93', bg: '103', rgb: [255, 255, 85] },
  { fg: '94', bg: '104', rgb: [85, 85, 255] },
  { fg: '95', bg: '105', rgb: [255, 85, 255] },
  { fg: '96', bg: '106', rgb: [85, 255, 255] },
  { fg: '97', bg: '107', rgb: [255, 255, 255] },
]

function inferCapability(pal, explicitCap) {
  if (!pal?.reset || explicitCap === 'none') return 'none'
  if (explicitCap === 'truecolor' || explicitCap === 'ansi256' || explicitCap === 'basic16') {
    return explicitCap
  }
  const samples = [pal.accent, pal.heading, pal.user, pal.border].filter(v => typeof v === 'string')
  for (const s of samples) {
    if (s.includes('38;2;')) return 'truecolor'
  }
  for (const s of samples) {
    if (s.includes('38;5;')) return 'ansi256'
  }
  return 'basic16'
}

function rgbDistSq(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2
  const dg = g1 - g2
  const db = b1 - b2
  return dr * dr + dg * dg + db * db
}

export function rgbToAnsi256(r, g, b) {
  const nearestCubeIdx = v => {
    let best = 0
    let bestD = Infinity
    for (let i = 0; i < CUBE_LEVELS.length; i += 1) {
      const d = Math.abs(v - CUBE_LEVELS[i])
      if (d < bestD) { bestD = d; best = i }
    }
    return best
  }
  const ri = nearestCubeIdx(r)
  const gi = nearestCubeIdx(g)
  const bi = nearestCubeIdx(b)
  const cubeCode = 16 + 36 * ri + 6 * gi + bi
  const cubeDist = rgbDistSq(r, g, b, CUBE_LEVELS[ri], CUBE_LEVELS[gi], CUBE_LEVELS[bi])

  const grayApprox = Math.round(((r * 0.299 + g * 0.587 + b * 0.114) - 8) / 10)
  const grayIdx = Math.max(0, Math.min(23, grayApprox))
  const grayVal = 8 + grayIdx * 10
  const grayDist = rgbDistSq(r, g, b, grayVal, grayVal, grayVal)

  return grayDist < cubeDist ? 232 + grayIdx : cubeCode
}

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

const fgCode = (rgb, cap) => {
  const [r, g, b] = rgb
  if (cap === 'truecolor') return `38;2;${r};${g};${b}`
  if (cap === 'ansi256') return `38;5;${rgbToAnsi256(r, g, b)}`
  return rgbToBasic16(r, g, b).fg
}

const bgCode = (rgb, cap) => {
  const [r, g, b] = rgb
  if (cap === 'truecolor') return `48;2;${r};${g};${b}`
  if (cap === 'ansi256') return `48;5;${rgbToAnsi256(r, g, b)}`
  return rgbToBasic16(r, g, b).bg
}

const paint = (text, color, reset) => (text && color && reset ? color + text + reset : text)

const centerLine = (line, width, color = '', reset = '') => {
  const safe = clipTo(line, width)
  const pad = Math.max(0, Math.floor((width - visibleWidth(safe)) / 2))
  return ' '.repeat(pad) + paint(safe, color, reset)
}

/**
 * Render an indexed RGB pixel grid into 2-pixel-per-row Unicode half-blocks (`▀`, `▄`, `█`, ` `).
 * Emits zero ANSI sequences when capability === 'none' and always closes SGR at row end.
 */
export function renderPixelSprite(sprite, capability = 'truecolor') {
  const { width, height, palette, rows } = sprite
  const cap = capability === 'none' ? 'none' : (capability || 'truecolor')
  const out = []

  for (let y = 0; y < height; y += 2) {
    const topRow = rows[y] ?? ''
    const botRow = rows[y + 1] ?? ''
    let line = ''
    let curFg = null
    let curBg = null

    for (let x = 0; x < width; x += 1) {
      const top = palette[topRow[x]] ?? null
      const bot = palette[botRow[x]] ?? null

      let ch = ' '
      let fg = null
      let bg = null
      if (top && !bot) {
        ch = '\u2580'
        fg = top
      } else if (!top && bot) {
        ch = '\u2584'
        fg = bot
      } else if (top && bot) {
        if (top[0] === bot[0] && top[1] === bot[1] && top[2] === bot[2]) {
          ch = '\u2588'
          fg = top
        } else {
          ch = '\u2580'
          fg = top
          bg = bot
        }
      }

      if (cap === 'none') {
        line += ch
        continue
      }

      const nextFg = fg ? fgCode(fg, cap) : null
      const nextBg = bg ? bgCode(bg, cap) : null

      if (nextFg === curFg && nextBg === curBg) {
        line += ch
      } else if (!nextFg && !nextBg) {
        if (curFg !== null || curBg !== null) {
          line += RESET
          curFg = null
          curBg = null
        }
        line += ch
      } else if (curBg !== null && !nextBg) {
        line += `\x1b[0;${nextFg}m` + ch
        curFg = nextFg
        curBg = null
      } else {
        const params = []
        if (nextFg !== curFg) params.push(nextFg)
        if (nextBg !== curBg) params.push(nextBg)
        line += `\x1b[${params.join(';')}m` + ch
        curFg = nextFg
        curBg = nextBg
      }
    }

    if (cap !== 'none' && (curFg !== null || curBg !== null)) {
      line += RESET
    }
    out.push(line)
  }

  return out
}

/**
 * Centered Chibi Whale-Girl pixel banner + half-block wordmark for the Home menu.
 * Returns [] if width is too small or asciiArt is disabled.
 */
export function renderHomeBanner(width, pal = null, { asciiArt = true, compact = false, capability = null } = {}) {
  if (asciiArt === false || width < 26) return []
  const cap = inferCapability(pal, capability)
  const reset = cap === 'none' ? '' : (pal?.reset ?? RESET)
  const titleCol = cap === 'none' ? '' : (pal?.heading || pal?.accent || pal?.bold || '')
  const dimCol = cap === 'none' ? '' : (pal?.dim || '')
  const wmWidth = visibleWidth(WORDMARK_LINES[0])

  if (!compact && width >= 56) {
    const spriteRows = renderPixelSprite(HOME_CHIBI_SPRITE, cap)
    const gap = '   '
    const totalW = HOME_CHIBI_SPRITE.width + gap.length + wmWidth
    const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
    const blankRight = ' '.repeat(wmWidth)
    return spriteRows.map((spriteCell, idx) => {
      let right = blankRight
      if (idx >= 2 && idx <= 4) {
        right = paint(WORDMARK_LINES[idx - 2], titleCol, reset)
      } else if (idx === 6) {
        right = paint(padTo('DeepSeek Harness', wmWidth), dimCol, reset)
      }
      const combined = pad + spriteCell + gap + right
      return visibleWidth(combined) > width ? clipTo(combined, width) : combined
    })
  }

  const spriteRows = renderPixelSprite(COMPACT_CHIBI_SPRITE, cap)
  const gap = '  '
  if (width >= 46) {
    const totalW = COMPACT_CHIBI_SPRITE.width + gap.length + wmWidth
    const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
    return spriteRows.map((spriteCell, idx) => {
      const right = idx < 3
        ? paint(WORDMARK_LINES[idx], titleCol, reset)
        : paint(padTo('DeepSeek Harness', wmWidth), dimCol, reset)
      const combined = pad + spriteCell + gap + right
      return visibleWidth(combined) > width ? clipTo(combined, width) : combined
    })
  }

  const narrowTextW = 9
  const totalW = COMPACT_CHIBI_SPRITE.width + gap.length + narrowTextW
  const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
  const blankRight = ' '.repeat(narrowTextW)
  return spriteRows.map((spriteCell, idx) => {
    let right = blankRight
    if (idx === 1) right = paint('dsh-trail', titleCol, reset)
    else if (idx === 2) right = paint(padTo('DSH TUI', narrowTextW), dimCol, reset)
    const combined = pad + spriteCell + gap + right
    return visibleWidth(combined) > width ? clipTo(combined, width) : combined
  })
}

/**
 * Welcome view for an empty session transcript:
 * DeepSeek Whale-Girl pixel centerpiece + Gemini Cat easter egg on wide panes.
 * Preserves centered '直接输入开始新会话' across all widths.
 */
export function renderEmptySessionArt(width, pal = null, { asciiArt = true, capability = null } = {}) {
  const cap = inferCapability(pal, capability)
  const reset = cap === 'none' ? '' : (pal?.reset ?? RESET)
  const whaleCol = cap === 'none' ? '' : (pal?.accent || pal?.heading || pal?.bold || '')
  const titleCol = cap === 'none' ? '' : (pal?.heading || pal?.accent || pal?.bold || '')
  const dimCol = cap === 'none' ? '' : (pal?.dim || '')
  const borderCol = cap === 'none' ? '' : (pal?.border || pal?.dim || '')

  if (asciiArt !== false && width >= 30) {
    const whaleRows = renderPixelSprite(WHALE_GIRL_SPRITE, cap)
    const withEasterEgg = width >= 52
    let artRows

    if (!withEasterEgg) {
      const pad = ' '.repeat(Math.max(0, Math.floor((width - WHALE_GIRL_SPRITE.width) / 2)))
      artRows = whaleRows.map(row => {
        const line = pad + row
        return visibleWidth(line) > width ? clipTo(line, width) : line
      })
    } else {
      const catRows = renderPixelSprite(GEMINI_CAT_SPRITE, cap)
      const catRowOffset = whaleRows.length - catRows.length
      const gap = '    '
      const totalW = WHALE_GIRL_SPRITE.width + gap.length + GEMINI_CAT_SPRITE.width
      const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
      const blankCat = ' '.repeat(GEMINI_CAT_SPRITE.width)

      artRows = whaleRows.map((whaleLine, idx) => {
        const catIdx = idx - catRowOffset
        const catPart = catIdx >= 0 && catIdx < catRows.length ? catRows[catIdx] : blankCat
        const line = pad + whaleLine + gap + catPart
        return visibleWidth(line) > width ? clipTo(line, width) : line
      })
    }

    return [
      ...artRows,
      '',
      centerLine('dsh-trail', width, titleCol, reset),
      centerLine('\u2500'.repeat(20), width, borderCol, reset),
      centerLine('直接输入开始新会话', width, whaleCol, reset),
      centerLine('@ 文件 · / 命令 · Tab 补全 · /home 菜单', width, dimCol, reset),
    ]
  }

  return [
    '',
    '',
    centerLine('dsh-trail', width, titleCol, reset),
    centerLine('\u2500'.repeat(12), width, borderCol, reset),
    '',
    centerLine('直接输入开始新会话', width, whaleCol, reset),
    centerLine('@ 文件 · / 命令', width, dimCol, reset),
  ]
}
