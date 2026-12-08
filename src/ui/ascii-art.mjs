// Truecolor Unicode half-block pixel art & 1-cell-safe fallback banners for dsh-trail.
// Uses strictly 1-cell safe block elements (▀ ▄ █) and ASCII spaces only.
import { visibleWidth, clipTo, padTo } from './width.mjs'
import { artPackOf } from './art-pack.mjs'
import {
  WORDMARK_LINES,
  COMPACT_WORDMARK_LINES,
  WHALE_GIRL_SPRITE,
  GEMINI_CAT_SPRITE,
  HOME_CHIBI_SPRITE,
  COMPACT_CHIBI_SPRITE,
  COMPACT_CAT_SPRITE,
  WHALE_GIRL_SLACKING_SPRITE,
  GEMINI_CAT_SLACKING_SPRITE,
  WHALE_GIRL_WORKING_SPRITE,
  GEMINI_CAT_WORKING_SPRITE,
  WHALE_GIRL_DUO_SPRITE,
  GEMINI_CAT_DUO_SPRITE,
  MASCOT_DUO_SCENE_SPRITE,
  MASCOT_POSES,
} from './ascii-sprites.mjs'

// Empty-session prompts and the mascot preview chrome.
const LABELS = Object.freeze({
  startPrompt: '直接输入开始新会话',
  startPromptWithSep: ' · 直接输入开始新会话',
  hintMascot: '@ 文件 · / 命令 · /mascot 切换姿态 · /home 主菜单',
  hintPlain: '@ 文件 · / 命令 · Tab 补全 · /home 菜单',
  hintShort: '@ 文件 · / 命令',
  mascotPreview: '看板娘预览',
  escClose: ' · Esc 关闭',
})

export {
  WORDMARK_LINES,
  COMPACT_WORDMARK_LINES,
  WHALE_GIRL_SPRITE,
  GEMINI_CAT_SPRITE,
  HOME_CHIBI_SPRITE,
  COMPACT_CHIBI_SPRITE,
  COMPACT_CAT_SPRITE,
  WHALE_GIRL_SLACKING_SPRITE,
  GEMINI_CAT_SLACKING_SPRITE,
  WHALE_GIRL_WORKING_SPRITE,
  GEMINI_CAT_WORKING_SPRITE,
  WHALE_GIRL_DUO_SPRITE,
  GEMINI_CAT_DUO_SPRITE,
  MASCOT_DUO_SCENE_SPRITE,
  MASCOT_POSES,
}

export const MASCOT_MODES = Object.freeze(['auto', 'idle', 'slacking', 'working', 'duo'])

export function resolveMascotPose({ mode = 'idle', running = false, now = new Date() } = {}) {
  const norm = typeof mode === 'string' ? mode.trim().toLowerCase() : 'idle'
  if (norm !== 'auto') {
    return Object.hasOwn(MASCOT_POSES, norm) ? norm : 'idle'
  }
  if (running) return 'working'
  const date = now instanceof Date ? now : new Date(now)
  const hour = Number.isFinite(date.getTime()) ? date.getHours() : 12
  if (hour >= 22 || hour < 7 || hour === 12 || hour === 13) return 'slacking'
  if (hour >= 19 && hour <= 21) return 'duo'
  return 'idle'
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

const CHROMATIC_SGR_RE = /(?:^|\[|;)(?:3[0-8]|4[0-8]|9[0-7]|10[0-7])(?:;|m|$)/
function isMonoPalette(pal) {
  if (!pal || typeof pal !== 'object' || !pal.reset) return false
  const keys = ['user', 'assistant', 'tool', 'job', 'error', 'accent', 'heading', 'border']
  const hasAny = keys.some(k => typeof pal[k] === 'string' && pal[k].length > 0)
  if (!hasAny) return false
  return !keys.some(k => CHROMATIC_SGR_RE.test(pal[k]))
}

function inferCapability(pal, explicitCap) {
  if (!pal?.reset || explicitCap === 'none' || isMonoPalette(pal)) return 'none'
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

const WORDMARK_LEFT_RGB = [56, 156, 248]
const WORDMARK_RIGHT_RGB = [192, 108, 246]

function paintGradientLine(line, rowIdx, totalRows, cap, fallbackCol, reset) {
  if (!line || cap === 'none') return line
  if (cap !== 'truecolor' && cap !== 'ansi256') return paint(line, fallbackCol, reset)
  const chars = [...line]
  const cols = chars.length
  const vf = totalRows <= 1 ? 1 : 1 - 0.14 * (rowIdx / (totalRows - 1))
  let out = ''
  let curFg = null
  for (let cx = 0; cx < cols; cx += 1) {
    const ch = chars[cx]
    if (ch === ' ') {
      if (curFg !== null) {
        out += RESET
        curFg = null
      }
      out += ' '
      continue
    }
    const t = cols <= 1 ? 0 : cx / (cols - 1)
    const r = Math.max(0, Math.min(255, Math.round((WORDMARK_LEFT_RGB[0] + (WORDMARK_RIGHT_RGB[0] - WORDMARK_LEFT_RGB[0]) * t) * vf)))
    const g = Math.max(0, Math.min(255, Math.round((WORDMARK_LEFT_RGB[1] + (WORDMARK_RIGHT_RGB[1] - WORDMARK_LEFT_RGB[1]) * t) * vf)))
    const b = Math.max(0, Math.min(255, Math.round((WORDMARK_LEFT_RGB[2] + (WORDMARK_RIGHT_RGB[2] - WORDMARK_LEFT_RGB[2]) * t) * vf)))
    const nextFg = fgCode([r, g, b], cap)
    if (nextFg !== curFg) {
      out += `\x1b[${nextFg}m`
      curFg = nextFg
    }
    out += ch
  }
  if (curFg !== null) out += RESET
  return out
}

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
 * Centered Chibi Whale-Girl pixel banner + Quadrant wordmark for the Home menu.
 * Returns [] if width is too small or asciiArt is disabled.
 */
export function renderHomeBanner(width, pal = null, { asciiArt = true, compact = false, capability = null, artPack = null } = {}) {
  if (asciiArt === false || width < 26) return []
  const pack = artPackOf(artPack ?? pal)
  const cap = inferCapability(pal, capability)
  const reset = cap === 'none' ? '' : (pal?.reset ?? RESET)
  const titleCol = cap === 'none' ? '' : (pal?.heading || pal?.accent || pal?.bold || '')
  const dimCol = cap === 'none' ? '' : (pal?.dim || '')
  const borderCol = cap === 'none' ? '' : (pal?.border || pal?.dim || '')
  const wmWidth = visibleWidth(WORDMARK_LINES[0])
  const wmRows = WORDMARK_LINES.length
  const compactWmWidth = visibleWidth(COMPACT_WORDMARK_LINES[0])
  const compactWmRows = COMPACT_WORDMARK_LINES.length
  const gap = pack === 'engineering' ? paint(' \u2502 ', borderCol, reset) : (pack === 'atelier' ? '  ' : '   ')
  const gapW = pack === 'atelier' ? 2 : 3

  if (pack === 'atelier' && !compact && width >= 84) {
    const spriteRows = renderPixelSprite(HOME_CHIBI_SPRITE, cap)
    const catRows = renderPixelSprite(COMPACT_CAT_SPRITE, cap)
    const catOffset = spriteRows.length - catRows.length
    const blankCat = ' '.repeat(COMPACT_CAT_SPRITE.width)
    const totalW = HOME_CHIBI_SPRITE.width + gapW + wmWidth + gapW + COMPACT_CAT_SPRITE.width
    const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
    const blankMid = ' '.repeat(wmWidth)
    return spriteRows.map((spriteCell, idx) => {
      let mid = blankMid
      if (idx >= 1 && idx <= wmRows) {
        mid = paintGradientLine(WORDMARK_LINES[idx - 1], idx - 1, wmRows, cap, titleCol, reset)
      } else if (idx === 7) {
        mid = paint(padTo('\u2726\uFE0E DeepSeek Atelier · Whale & Cat', wmWidth), dimCol, reset)
      }
      const cIdx = idx - catOffset
      const catCell = cIdx >= 0 && cIdx < catRows.length ? catRows[cIdx] : blankCat
      const combined = pad + spriteCell + gap + mid + gap + catCell
      return visibleWidth(combined) > width ? clipTo(combined, width) : combined
    })
  }

  const wideSub = pack === 'engineering'
    ? 'DeepSeek Harness [TUI]'
    : (pack === 'atelier' ? '\u2726\uFE0E DeepSeek Atelier' : 'DeepSeek Harness')

  if (!compact && width >= 70) {
    const spriteRows = renderPixelSprite(HOME_CHIBI_SPRITE, cap)
    const totalW = HOME_CHIBI_SPRITE.width + gapW + wmWidth
    const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
    const blankRight = ' '.repeat(wmWidth)
    return spriteRows.map((spriteCell, idx) => {
      let right = blankRight
      if (idx >= 1 && idx <= wmRows) {
        right = paintGradientLine(WORDMARK_LINES[idx - 1], idx - 1, wmRows, cap, titleCol, reset)
      } else if (idx === 7) {
        right = paint(padTo(wideSub, wmWidth), dimCol, reset)
      }
      const combined = pad + spriteCell + gap + right
      return visibleWidth(combined) > width ? clipTo(combined, width) : combined
    })
  }

  const spriteRows = renderPixelSprite(COMPACT_CHIBI_SPRITE, cap)
  const compactGap = pack === 'engineering' ? gap : '  '
  const compactGapW = pack === 'engineering' ? 3 : 2
  if (width >= 48) {
    const totalW = COMPACT_CHIBI_SPRITE.width + compactGapW + compactWmWidth
    const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
    return spriteRows.map((spriteCell, idx) => {
      const right = idx < compactWmRows
        ? paintGradientLine(COMPACT_WORDMARK_LINES[idx], idx, compactWmRows, cap, titleCol, reset)
        : paint(padTo(wideSub, compactWmWidth), dimCol, reset)
      const combined = pad + spriteCell + compactGap + right
      return visibleWidth(combined) > width ? clipTo(combined, width) : combined
    })
  }

  const narrowTextW = pack === 'atelier' ? 11 : 9
  const narrowTitle = pack === 'atelier' ? '\u2726\uFE0E dsh-trail' : 'dsh-trail'
  const narrowSub = pack === 'engineering' ? '[DSH TUI]' : (pack === 'atelier' ? 'Whale & Cat' : 'DSH TUI')
  const totalW = COMPACT_CHIBI_SPRITE.width + compactGapW + narrowTextW
  const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
  const blankRight = ' '.repeat(narrowTextW)
  return spriteRows.map((spriteCell, idx) => {
    let right = blankRight
    if (idx === 1) right = paint(narrowTitle, titleCol, reset)
    else if (idx === 2) right = paint(padTo(narrowSub, narrowTextW), dimCol, reset)
    const combined = pad + spriteCell + compactGap + right
    return visibleWidth(combined) > width ? clipTo(combined, width) : combined
  })
}

/**
 * Welcome view for an empty session transcript:
 * DeepSeek Whale-Girl pixel centerpiece + Gemini Cat easter egg on wide panes.
 * Preserves centered '直接输入开始新会话' across all widths.
 */
export function renderEmptySessionArt(width, pal = null, { asciiArt = true, capability = null, pose = 'idle', artPack = null, maxRows = null } = {}) {
  const pack = artPackOf(artPack ?? pal)
  const cap = inferCapability(pal, capability)
  const reset = cap === 'none' ? '' : (pal?.reset ?? RESET)
  const whaleCol = cap === 'none' ? '' : (pal?.accent || pal?.heading || pal?.bold || '')
  const titleCol = cap === 'none' ? '' : (pal?.heading || pal?.accent || pal?.bold || '')
  const dimCol = cap === 'none' ? '' : (pal?.dim || '')
  const borderCol = cap === 'none' ? '' : (pal?.border || pal?.dim || '')
  const poseKey = Object.hasOwn(MASCOT_POSES, pose) ? pose : 'idle'
  const spec = MASCOT_POSES[poseKey]

  const resolvePromptHint = () => {
    if (poseKey === 'idle') return LABELS.startPrompt
    if (pack === 'default') return spec.caption
    const full = spec.caption + LABELS.startPromptWithSep
    return visibleWidth(full) <= width ? full : LABELS.startPrompt
  }

  const fullHeight = (spec.whale.height / 2) + 5
  const compactHeight = (HOME_CHIBI_SPRITE.height / 2) + 5
  const rowCap = (typeof maxRows === 'number' && Number.isFinite(maxRows) && maxRows > 0) ? maxRows : Infinity
  const useCompactHeight = rowCap < fullHeight && rowCap >= compactHeight
  const allowSprite = asciiArt !== false && width >= 30 && rowCap >= compactHeight

  if (allowSprite) {
    let artRows
    if (useCompactHeight) {
      const whaleRows = renderPixelSprite(HOME_CHIBI_SPRITE, cap)
      const withCat = width >= 38
      if (!withCat) {
        const pad = ' '.repeat(Math.max(0, Math.floor((width - HOME_CHIBI_SPRITE.width) / 2)))
        artRows = whaleRows.map(row => {
          const line = pad + row
          return visibleWidth(line) > width ? clipTo(line, width) : line
        })
      } else {
        const catRows = renderPixelSprite(COMPACT_CAT_SPRITE, cap)
        const catRowOffset = whaleRows.length - catRows.length
        const gap = '   '
        const totalW = HOME_CHIBI_SPRITE.width + gap.length + COMPACT_CAT_SPRITE.width
        const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
        const blankCat = ' '.repeat(COMPACT_CAT_SPRITE.width)
        artRows = whaleRows.map((whaleLine, idx) => {
          const catIdx = idx - catRowOffset
          const catPart = catIdx >= 0 && catIdx < catRows.length ? catRows[catIdx] : blankCat
          const line = pad + whaleLine + gap + catPart
          return visibleWidth(line) > width ? clipTo(line, width) : line
        })
      }
    } else {
      const withEasterEgg = width >= 62
      if (!withEasterEgg) {
        const whaleRows = renderPixelSprite(spec.whale, cap)
        const pad = ' '.repeat(Math.max(0, Math.floor((width - spec.whale.width) / 2)))
        artRows = whaleRows.map(row => {
          const line = pad + row
          return visibleWidth(line) > width ? clipTo(line, width) : line
        })
      } else if (spec.combined) {
        const combinedRows = renderPixelSprite(spec.combined, cap)
        const pad = ' '.repeat(Math.max(0, Math.floor((width - spec.combined.width) / 2)))
        artRows = combinedRows.map(row => {
          const line = pad + row
          return visibleWidth(line) > width ? clipTo(line, width) : line
        })
      } else {
        const whaleRows = renderPixelSprite(spec.whale, cap)
        const catRows = renderPixelSprite(spec.cat, cap)
        const catRowOffset = whaleRows.length - catRows.length
        const gap = '    '
        const totalW = spec.whale.width + gap.length + spec.cat.width
        const pad = ' '.repeat(Math.max(0, Math.floor((width - totalW) / 2)))
        const blankCat = ' '.repeat(spec.cat.width)

        artRows = whaleRows.map((whaleLine, idx) => {
          const catIdx = idx - catRowOffset
          const catPart = catIdx >= 0 && catIdx < catRows.length ? catRows[catIdx] : blankCat
          const line = pad + whaleLine + gap + catPart
          return visibleWidth(line) > width ? clipTo(line, width) : line
        })
      }
    }

    const titleLabel = pack === 'engineering'
      ? '[ dsh-trail ]'
      : (pack === 'atelier'
        ? (width >= 40 ? '\u2726\uFE0E dsh-trail · Whale & Cat Atelier \u2726\uFE0E' : '\u2726\uFE0E dsh-trail \u2726\uFE0E')
        : 'dsh-trail')
    const ruleStr = pack === 'engineering'
      ? '\u2500'.repeat(Math.max(16, Math.min(28, width - 8)))
      : (pack === 'atelier'
        ? (() => { const s = Math.max(4, Math.min(12, Math.floor((width - 10) / 2))); return '\u2500'.repeat(s) + ' \u25c8 ' + '\u2500'.repeat(s) })()
        : '\u2500'.repeat(20))
    const subHint = pack === 'atelier'
      ? LABELS.hintMascot
      : LABELS.hintPlain

    return [
      ...artRows,
      '',
      centerLine(titleLabel, width, titleCol, reset),
      centerLine(ruleStr, width, borderCol, reset),
      centerLine(resolvePromptHint(), width, whaleCol, reset),
      centerLine(subHint, width, dimCol, reset),
    ]
  }

  const narrowTitle = pack === 'engineering'
    ? '[ dsh-trail ]'
    : (pack === 'atelier' ? '\u2726\uFE0E dsh-trail \u2726\uFE0E' : 'dsh-trail')
  const narrowRule = pack === 'engineering'
    ? '\u2500'.repeat(Math.max(8, Math.min(16, width - 4)))
    : (pack === 'atelier' ? '\u2500\u2500\u2500\u2500 \u25c8 \u2500\u2500\u2500\u2500' : '\u2500'.repeat(12))

  return [
    '',
    '',
    centerLine(narrowTitle, width, titleCol, reset),
    centerLine(narrowRule, width, borderCol, reset),
    '',
    centerLine(resolvePromptHint(), width, whaleCol, reset),
    centerLine(LABELS.hintShort, width, dimCol, reset),
  ]
}

/** Render a standalone mascot pose preview block for `/mascot preview`. */
export function renderMascotPreview(pose = 'idle', width = 60, pal = null, { capability = null, artPack = null } = {}) {
  const pack = artPackOf(artPack ?? pal)
  const poseKey = Object.hasOwn(MASCOT_POSES, pose) ? pose : 'idle'
  const spec = MASCOT_POSES[poseKey]
  const cap = inferCapability(pal, capability)
  const reset = cap === 'none' ? '' : (pal?.reset ?? RESET)
  const titleCol = cap === 'none' ? '' : (pal?.heading || pal?.accent || pal?.bold || '')
  const dimCol = cap === 'none' ? '' : (pal?.dim || '')
  const borderCol = cap === 'none' ? '' : (pal?.border || pal?.dim || '')
  const safeW = Math.max(24, Number.isFinite(width) && width > 0 ? width : 60)

  let spriteLines
  if (safeW >= 60) {
    if (spec.combined) {
      spriteLines = renderPixelSprite(spec.combined, cap).map(r => '  ' + clipTo(r, safeW - 2))
    } else {
      const wRows = renderPixelSprite(spec.whale, cap)
      const cRows = renderPixelSprite(spec.cat, cap)
      const offset = wRows.length - cRows.length
      const blankC = ' '.repeat(spec.cat.width)
      spriteLines = wRows.map((wLine, idx) => {
        const cIdx = idx - offset
        const cPart = cIdx >= 0 && cIdx < cRows.length ? cRows[cIdx] : blankC
        return '  ' + clipTo(wLine + '  ' + cPart, safeW - 2)
      })
    }
  } else {
    spriteLines = renderPixelSprite(spec.compact, cap).map(r => '  ' + clipTo(r, safeW - 2))
  }

  if (pack === 'engineering') {
    return [
      paint(clipTo('\u250c\u2500 ' + LABELS.mascotPreview + ' · ' + spec.label + ' [' + spec.id + ']', safeW), titleCol, reset),
      paint(clipTo('\u2502 ' + spec.description, safeW), dimCol, reset),
      '',
      ...spriteLines,
      '',
      paint(clipTo('\u2514\u2500 ' + spec.caption + LABELS.escClose, safeW), borderCol || dimCol, reset),
    ]
  }

  if (pack === 'atelier') {
    return [
      paint(clipTo('\u256d\u2500 \u2726\uFE0E ' + LABELS.mascotPreview + ' · ' + spec.label + ' (' + spec.id + ')', safeW), titleCol, reset),
      paint(clipTo('\u2502 ' + spec.description, safeW), dimCol, reset),
      '',
      ...spriteLines,
      '',
      paint(clipTo('\u2570\u2500 \u25c7 ' + spec.caption + LABELS.escClose, safeW), borderCol || dimCol, reset),
    ]
  }

  return [
    paint(clipTo(LABELS.mascotPreview + ' · ' + spec.label + ' (' + spec.id + ')', safeW), titleCol, reset),
    paint(clipTo('  ' + spec.description, safeW), dimCol, reset),
    '',
    ...spriteLines,
    '',
    paint(clipTo('  ' + spec.caption + LABELS.escClose, safeW), dimCol, reset),
  ]
}
