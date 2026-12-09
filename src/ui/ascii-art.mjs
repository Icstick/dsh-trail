// Truecolor Unicode half-block pixel art & 1-cell-safe fallback banners for dsh-trail.
// Uses strictly 1-cell safe block elements (▀ ▄ █) and ASCII spaces only.
import { visibleWidth, clipTo, padTo } from './width.mjs'
import { artPackOf } from './art-pack.mjs'
import {
  BASIC16_TABLE,
  ansi256ToRgb,
  detectPaletteCapability,
  ditherRgbToAnsi256,
  extractExtColor,
  extractSgrRgb,
  rgbToAnsi256,
  rgbToAnsi256Oklab,
  rgbToBasic16,
} from './ansi.mjs'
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
  getDuoSceneSprite,
  MASCOT_POSES,
} from './ascii-sprites.mjs'
import { defineLabels } from '../i18n.mjs'

// Empty-session prompts and the mascot preview chrome.
const LABELS = defineLabels('asciiArt', {
  startPrompt: '直接输入开始新会话',
  startPromptWithSep: ' · 直接输入开始新会话',
  hintMascot: '@ 文件 · / 命令 · /mascot 切换姿态 · /home 主菜单',
  hintPlain: '@ 文件 · / 命令 · Tab 补全 · /home 菜单',
  hintShort: '@ 文件 · / 命令',
  mascotPreview: '看板娘预览',
  escClose: ' · Esc 关闭',
})

export {
  rgbToAnsi256,
  rgbToAnsi256Oklab,
  ditherRgbToAnsi256,
  rgbToBasic16,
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
  getDuoSceneSprite,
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

const fgCode = (rgb, cap, x = 0, y = 0, dither = true) => {
  const [r, g, b] = rgb
  if (cap === 'truecolor') return `38;2;${r};${g};${b}`
  if (cap === 'ansi256') {
    const idx = dither ? ditherRgbToAnsi256(r, g, b, x, y) : rgbToAnsi256Oklab(r, g, b)
    return `38;5;${idx}`
  }
  return rgbToBasic16(r, g, b).fg
}

const paint = (text, color, reset) => (text && color && reset ? color + text + reset : text)

const WORDMARK_GRADIENTS = Object.freeze({
  midnight: Object.freeze({
    default: Object.freeze([Object.freeze([56, 156, 248]), Object.freeze([192, 108, 246])]),
    engineering: Object.freeze([Object.freeze([56, 189, 248]), Object.freeze([59, 130, 246])]),
    atelier: Object.freeze([Object.freeze([56, 178, 248]), Object.freeze([244, 114, 182])]),
  }),
  'nord-mist': Object.freeze({
    default: Object.freeze([Object.freeze([136, 192, 208]), Object.freeze([129, 161, 193])]),
    engineering: Object.freeze([Object.freeze([136, 192, 208]), Object.freeze([94, 129, 172])]),
    atelier: Object.freeze([Object.freeze([136, 192, 208]), Object.freeze([196, 142, 188])]),
  }),
  'catppuccin-mocha': Object.freeze({
    default: Object.freeze([Object.freeze([137, 180, 250]), Object.freeze([203, 166, 247])]),
    engineering: Object.freeze([Object.freeze([137, 220, 235]), Object.freeze([116, 148, 232])]),
    atelier: Object.freeze([Object.freeze([137, 180, 250]), Object.freeze([245, 194, 231])]),
  }),
  'paper-light': Object.freeze({
    default: Object.freeze([Object.freeze([29, 78, 216]), Object.freeze([91, 33, 182])]),
    engineering: Object.freeze([Object.freeze([12, 92, 128]), Object.freeze([30, 64, 175])]),
    atelier: Object.freeze([Object.freeze([15, 96, 98]), Object.freeze([157, 23, 77])]),
  }),
  'violet-frost': Object.freeze({
    default: Object.freeze([Object.freeze([67, 56, 202]), Object.freeze([109, 40, 217])]),
    engineering: Object.freeze([Object.freeze([12, 88, 142]), Object.freeze([67, 56, 202])]),
    atelier: Object.freeze([Object.freeze([29, 78, 216]), Object.freeze([162, 28, 175])]),
  }),
})

const sgrColorRgb = (sgrStr, target = 'fg') => {
  if (typeof sgrStr !== 'string' || !sgrStr) return null
  const rgb = extractSgrRgb(sgrStr, target)
  if (rgb) return rgb
  const ext = extractExtColor(sgrStr, target)
  if (ext) {
    const parts = ext.split(';')
    if (parts[1] === '5') {
      const idx = Number(parts[2])
      if (Number.isInteger(idx) && idx >= 16 && idx <= 255) return ansi256ToRgb(idx)
    }
  }
  const m = /\x1b\[([0-9;]*)m/u.exec(sgrStr)
  if (!m) return null
  const codes = m[1].split(';')
  for (const raw of codes) {
    const entry = BASIC16_TABLE.find(e => (target === 'bg' ? e.bg === raw : e.fg === raw))
    if (entry) return [...entry.rgb]
  }
  return null
}

const rgbLuma = rgb => (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255

const normalizePresetName = raw => {
  if (typeof raw !== 'string') return null
  const k = raw.trim().toLowerCase()
  if (k === 'default' || k === 'dark' || k === 'midnight') return 'midnight'
  if (k === 'light' || k === 'paper-light') return 'paper-light'
  if (k === 'nord-mist' || k === 'catppuccin-mocha' || k === 'violet-frost') return k
  return null
}

function resolveThemePreset(pal, themeHint = null) {
  const hintName = typeof themeHint === 'string'
    ? themeHint
    : (themeHint?.name ?? themeHint?.preset ?? pal?.theme ?? pal?.themeName ?? pal?.preset ?? pal?.name)
  const explicit = normalizePresetName(hintName)
  if (explicit) return explicit

  const bgRgb = sgrColorRgb(pal?.surfacePopup, 'bg')
    ?? sgrColorRgb(pal?.statusBg, 'bg')
    ?? sgrColorRgb(pal?.codeSurface, 'bg')
  const fgRgb = sgrColorRgb(pal?.assistant, 'fg') ?? sgrColorRgb(pal?.assistantText, 'fg')
  const isLight = (bgRgb ? rgbLuma(bgRgb) >= 0.55 : false) || (fgRgb ? rgbLuma(fgRgb) <= 0.4 : false)

  const accentRgb = sgrColorRgb(pal?.accent, 'fg') ?? sgrColorRgb(pal?.heading, 'fg')
  const isViolet = Boolean(
    accentRgb && accentRgb[0] > accentRgb[1] + 15 && accentRgb[2] > accentRgb[1] + 30,
  )

  if (isLight) return isViolet ? 'violet-frost' : 'paper-light'
  if (isViolet) return 'catppuccin-mocha'
  if (accentRgb && accentRgb[0] >= 115 && accentRgb[1] >= 150 && accentRgb[2] - accentRgb[0] <= 90) {
    return 'nord-mist'
  }
  return 'midnight'
}

/** Resolve the theme- and artPack-adapted `[leftRgb, rightRgb]` gradient stops for Logo B. */
export function resolveWordmarkGradient(pal = null, artPack = null, theme = null) {
  const pack = artPackOf(artPack ?? pal)
  const preset = resolveThemePreset(pal, theme)
  const byTheme = WORDMARK_GRADIENTS[preset] ?? WORDMARK_GRADIENTS.midnight
  return byTheme[pack] ?? byTheme.default
}

function paintGradientLine(line, rowIdx, totalRows, cap, fallbackCol, reset, gradient = WORDMARK_GRADIENTS.midnight.default) {
  if (!line || cap === 'none') return line
  if (cap !== 'truecolor' && cap !== 'ansi256') return paint(line, fallbackCol, reset)
  const [leftRgb, rightRgb] = gradient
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
    const r = Math.max(0, Math.min(255, Math.round((leftRgb[0] + (rightRgb[0] - leftRgb[0]) * t) * vf)))
    const g = Math.max(0, Math.min(255, Math.round((leftRgb[1] + (rightRgb[1] - leftRgb[1]) * t) * vf)))
    const b = Math.max(0, Math.min(255, Math.round((leftRgb[2] + (rightRgb[2] - leftRgb[2]) * t) * vf)))
    const nextFg = fgCode([r, g, b], cap, cx, rowIdx, true)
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

const resolveCellColor = (rgb, cap, x, y, dither) => {
  const [r, g, b] = rgb
  if (cap === 'truecolor') {
    return { fg: `38;2;${r};${g};${b}`, bg: `48;2;${r};${g};${b}`, key: (r << 16) | (g << 8) | b }
  }
  if (cap === 'ansi256') {
    const idx = dither ? ditherRgbToAnsi256(r, g, b, x, y) : rgbToAnsi256Oklab(r, g, b)
    return { fg: `38;5;${idx}`, bg: `48;5;${idx}`, key: idx }
  }
  const basic = rgbToBasic16(r, g, b)
  return { fg: basic.fg, bg: basic.bg, key: basic.fg }
}

/**
 * Render an indexed RGB pixel grid into 2-pixel-per-row Unicode half-blocks (`▀`, `▄`, `█`, ` `).
 * In `ansi256` mode, uses OKLab perceptual distance + 4x4 Bayer ordered spatial dithering.
 * Emits zero ANSI sequences when capability === 'none' and always closes SGR at row end.
 */
export function renderPixelSprite(sprite, capability = 'truecolor', { dither = true } = {}) {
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

      if (cap === 'none') {
        if (top && !bot) line += '\u2580'
        else if (!top && bot) line += '\u2584'
        else if (top && bot) {
          line += (top[0] === bot[0] && top[1] === bot[1] && top[2] === bot[2]) ? '\u2588' : '\u2580'
        } else {
          line += ' '
        }
        continue
      }

      let ch = ' '
      let nextFg = null
      let nextBg = null
      if (top && !bot) {
        ch = '\u2580'
        nextFg = resolveCellColor(top, cap, x, y, dither).fg
      } else if (!top && bot) {
        ch = '\u2584'
        nextFg = resolveCellColor(bot, cap, x, y + 1, dither).fg
      } else if (top && bot) {
        const tc = resolveCellColor(top, cap, x, y, dither)
        const bc = resolveCellColor(bot, cap, x, y + 1, dither)
        if (tc.key === bc.key) {
          ch = '\u2588'
          nextFg = tc.fg
        } else {
          ch = '\u2580'
          nextFg = tc.fg
          nextBg = bc.bg
        }
      }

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
export function renderHomeBanner(width, pal = null, { asciiArt = true, compact = false, capability = null, artPack = null, theme = null } = {}) {
  if (asciiArt === false || width < 26) return []
  const pack = artPackOf(artPack ?? pal)
  const cap = detectPaletteCapability(pal, capability)
  const gradient = cap === 'truecolor' || cap === 'ansi256'
    ? resolveWordmarkGradient(pal, pack, theme)
    : null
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
        mid = paintGradientLine(WORDMARK_LINES[idx - 1], idx - 1, wmRows, cap, titleCol, reset, gradient)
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
        right = paintGradientLine(WORDMARK_LINES[idx - 1], idx - 1, wmRows, cap, titleCol, reset, gradient)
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
        ? paintGradientLine(COMPACT_WORDMARK_LINES[idx], idx, compactWmRows, cap, titleCol, reset, gradient)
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
  const cap = detectPaletteCapability(pal, capability)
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
  const cap = detectPaletteCapability(pal, capability)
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
