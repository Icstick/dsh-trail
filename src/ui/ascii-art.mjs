// Strictly 1-cell-safe ASCII-Art banners & empty-session welcome art.
// Uses pure ASCII + box-drawing glyphs (no wide emojis or ambiguous characters).
import { visibleWidth, clipFlat } from './width.mjs'

export const HOME_LOGO_LINES = [
  '  /\\_/\\    ___     _        _           _ _ ',
  ' ( o.o )  |   \\ __| |_  ___| |_ _ _ __ _(_) |',
  "  > ^ <   | |) (_-< ' \\|___|  _| '_/ _` | | |",
  '          |___//__/_||_|    \\__|_| \\__,_|_|_|',
]

export const COMPACT_LOGO_LINES = [
  '  /\\_/\\   dsh-trail',
  ' ( o.o )  attach to a running DSH host',
]

const centerLine = (line, width, color = '', reset = '') => {
  const safe = clipFlat(line, width)
  const pad = Math.max(0, Math.floor((width - visibleWidth(safe)) / 2))
  const styled = color && reset ? color + safe + reset : safe
  return ' '.repeat(pad) + styled
}

/**
 * Centered ASCII-Art banner for the Home Menu workbench.
 * Returns [] if width is too small or asciiArt is disabled.
 */
export function renderHomeBanner(width, pal = null, { asciiArt = true, compact = false } = {}) {
  if (asciiArt === false || width < 32) return []
  const reset = pal?.reset ?? ''
  const catCol = pal?.accent || pal?.heading || pal?.bold || ''
  const titleCol = pal?.heading || pal?.accent || pal?.bold || ''
  const dimCol = pal?.dim || ''

  if (!compact && width >= 48) {
    return HOME_LOGO_LINES.map((raw, idx) => {
      const safe = clipFlat(raw, width)
      const pad = Math.max(0, Math.floor((width - visibleWidth(safe)) / 2))
      if (!reset) return ' '.repeat(pad) + safe
      const catPart = safe.slice(0, 10)
      const logoPart = safe.slice(10)
      const c1 = catCol ? catCol + catPart + reset : catPart
      const c2 = (idx === 0 ? titleCol : (titleCol || dimCol))
        ? (idx === 0 ? titleCol : (titleCol || dimCol)) + logoPart + reset
        : logoPart
      return ' '.repeat(pad) + c1 + c2
    })
  }

  return COMPACT_LOGO_LINES.map((raw, idx) =>
    centerLine(raw, width, idx === 0 ? titleCol : dimCol, reset),
  )
}

/**
 * Welcome view for an empty session transcript.
 * Preserves centered text invariants (e.g. '直接输入开始新会话') across all widths.
 */
export function renderEmptySessionArt(width, pal = null, { asciiArt = true } = {}) {
  const reset = pal?.reset ?? ''
  const accentCol = pal?.accent || pal?.heading || pal?.bold || ''
  const dimCol = pal?.dim || ''
  const borderCol = pal?.border || pal?.dim || ''

  if (asciiArt !== false && width >= 48) {
    const banner = renderHomeBanner(width, pal, { asciiArt: true, compact: false })
    return [
      '',
      ...banner,
      centerLine('dsh-trail  ·  attach to a running DSH host', width, dimCol, reset),
      centerLine('\u2500'.repeat(28), width, borderCol, reset),
      '',
      centerLine('直接输入开始新会话', width, accentCol, reset),
      centerLine('输入 @ 引用文件/目录 · /new 选择工作区', width, dimCol, reset),
      centerLine('Tab 补全命令 · /split 分屏 · /find 搜索 · /home 主菜单', width, dimCol, reset),
    ]
  }

  const lines = [
    '',
    '',
    'dsh-trail',
    '\u2500'.repeat(12),
    'attach to a running DSH host',
    '',
    '直接输入开始新会话',
    '输入 @ 引用文件/目录 · /new 选择工作区',
  ]
  return lines.map(line => centerLine(line, width))
}
