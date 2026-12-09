// Bounded rounded-border card frame for overlays, menus, and centered cards.
import { cleanInline } from '../render/text-utils.mjs'
import { wrap, padTo, clipWithEllipsis, visibleWidth } from './width.mjs'
import { artPackOf } from './art-pack.mjs'

const hasOpenOsc8 = text => {
  const idx = text.lastIndexOf('\x1b]8;')
  if (idx === -1) return false
  const rest = text.slice(idx + 4)
  const bel = rest.indexOf('\x07')
  const st = rest.indexOf('\x1b\\')
  let end = -1
  if (bel !== -1 && st !== -1) end = Math.min(bel, st)
  else if (bel !== -1) end = bel
  else if (st !== -1) end = st
  if (end === -1) return true
  const body = rest.slice(0, end)
  const sep = body.indexOf(';')
  if (sep === -1) return false
  return body.slice(sep + 1).length > 0
}

const centerPiece = (piece, innerWidth) => {
  const w = visibleWidth(piece)
  if (w >= innerWidth) return piece
  const left = Math.floor((innerWidth - w) / 2)
  return ' '.repeat(left) + piece
}

export function cardDimensions(width = 80, maxWidth = 84) {
  const total = Math.max(6, Math.floor(Number(width) || 80))
  const cap = Math.max(6, Math.floor(Number(maxWidth) || 84))
  const outerMargin = total >= 10 ? 1 : 0
  const cardWidth = Math.min(cap, Math.max(6, total - outerMargin * 2))
  const innerWidth = Math.max(1, cardWidth - 4)
  return { outerMargin, cardWidth, innerWidth }
}

/**
 * Render a rounded card with optional header title/badge, centered logo/subtitle,
 * dividers, row background overrides, and footer hint.
 * Callers sanitize untrusted row strings before applying palette SGR.
 */
export function renderCard({
  title = '',
  badge = '',
  subtitle = '',
  logo = null,
  rows = [],
  hint = '',
  width = 80,
  palette = null,
  borderRole = 'borderFocus',
  titleRole = 'bold',
  maxWidth = 84,
  center = false,
  badgeAlign = 'right',
  subtitleAlign = 'center',
  subtitleDivider = false,
  badgeMaxRatio = 0.4,
  badgePreferFull = false,
} = {}) {
  const totalWidth = Math.max(6, Math.floor(Number(width) || 80))
  const { outerMargin, cardWidth, innerWidth } = cardDimensions(totalWidth, maxWidth)
  const leftMarginCols = center ? Math.max(0, Math.floor((totalWidth - cardWidth) / 2)) : outerMargin
  const margin = ' '.repeat(leftMarginCols)
  const pal = palette ?? {}
  const pack = artPackOf(pal)
  const border = pal[borderRole] || pal.borderFocus || pal.border || ''
  const reset = pal.reset ?? ''
  const titleStyle = titleRole === 'heading'
    ? (pal.heading || pal.accent || pal.bold || '')
    : (pal.bold || pal.heading || '')
  const badgeStyle = pack === 'atelier' ? (pal.accent || pal.dim || '') : (pal.dim || '')
  const hintStyle = pal.dim || ''
  const surface = pack === 'atelier' && reset ? (pal.surfacePopup || '') : ''

  const rawTitle = cleanInline(title)
  const rawBadge = cleanInline(badge)
  const rawHint = cleanInline(hint)
  const rawSubtitle = cleanInline(subtitle)
  const cleanTitle = pack === 'atelier' && rawTitle ? '\u2726\uFE0E ' + rawTitle : rawTitle
  const cleanBadge = pack === 'engineering' && rawBadge
    ? '[' + rawBadge + ']'
    : (pack === 'atelier' && rawBadge ? '\u25c8 ' + rawBadge : rawBadge)
  const cleanHint = pack === 'atelier' && rawHint ? '\u25c7 ' + rawHint : rawHint

  const tl = pack === 'engineering' ? '\u250c' : '\u256d'
  const tr = pack === 'engineering' ? '\u2510' : '\u256e'
  const bl = pack === 'engineering' ? '\u2514' : '\u2570'
  const br = pack === 'engineering' ? '\u2518' : '\u256f'
  const divFill = pack === 'atelier' ? '\u2504' : '\u2500'

  const innerTop = cardWidth - 2
  let topLine = ''

  if (cleanTitle && cleanBadge && innerTop >= 8) {
    let badgeBudget = Math.max(1, Math.min(visibleWidth(cleanBadge), Math.floor(innerTop * badgeMaxRatio)))
    if (badgePreferFull && innerTop >= 12) {
      const minTitleCols = Math.min(visibleWidth(cleanTitle), Math.max(8, innerTop - 10))
      const maxBadge = Math.max(1, innerTop - 7 - minTitleCols)
      badgeBudget = Math.max(1, Math.min(visibleWidth(cleanBadge), Math.max(Math.floor(innerTop * badgeMaxRatio), maxBadge)))
    }
    const badgeText = clipWithEllipsis(cleanBadge, badgeBudget)
    const badgeW = visibleWidth(badgeText)
    const titleAvail = innerTop - 7 - badgeW
    if (titleAvail >= 1) {
      const titleText = clipWithEllipsis(cleanTitle, titleAvail)
      const gap = Math.max(1, innerTop - 6 - visibleWidth(titleText) - badgeW)
      topLine =
        margin +
        border + tl + '\u2500 ' + reset +
        titleStyle + titleText + reset +
        border + ' ' + '\u2500'.repeat(gap) + ' ' + reset +
        badgeStyle + badgeText + reset +
        border + ' \u2500' + tr + reset
    }
  }

  if (!topLine && cleanTitle && innerTop >= 5) {
    const titleText = clipWithEllipsis(cleanTitle, innerTop - 4)
    const fill = Math.max(1, innerTop - 3 - visibleWidth(titleText))
    topLine =
      margin +
      border + tl + '\u2500 ' + reset +
      titleStyle + titleText + reset +
      border + ' ' + '\u2500'.repeat(fill) + tr + reset
  }

  if (!topLine && cleanBadge && innerTop >= 5) {
    const badgeText = clipWithEllipsis(cleanBadge, innerTop - 4)
    const fill = Math.max(1, innerTop - 4 - visibleWidth(badgeText))
    if (badgeAlign === 'center' && fill >= 2) {
      const leftFill = Math.floor(fill / 2)
      const rightFill = fill - leftFill
      topLine =
        margin +
        border + tl + '\u2500'.repeat(leftFill) + ' ' + reset +
        badgeStyle + badgeText + reset +
        border + ' ' + '\u2500'.repeat(rightFill) + tr + reset
    } else {
      const rightEdgeFill = Math.max(1, innerTop - 3 - visibleWidth(badgeText))
      topLine =
        margin +
        border + tl + '\u2500'.repeat(rightEdgeFill) + ' ' + reset +
        badgeStyle + badgeText + reset +
        border + ' \u2500' + tr + reset
    }
  }

  if (!topLine) {
    topLine = margin + border + tl + '\u2500'.repeat(innerTop) + tr + reset
  }

  const out = [topLine]
  const bodyList = []

  if (logo !== null && logo !== undefined) {
    const logoRows = Array.isArray(logo) ? logo : String(logo).split(/\r?\n|\r/u)
    for (const logoRow of logoRows) {
      const cleanLogo = String(logoRow ?? '')
      if (!cleanLogo) continue
      const centered = wrap(cleanLogo, innerWidth).map(piece => centerPiece(piece, innerWidth))
      for (const piece of centered) bodyList.push(piece)
    }
  }

  if (rawSubtitle) {
    const clippedSub = clipWithEllipsis(rawSubtitle, innerWidth)
    const subPiece = subtitleAlign === 'center' ? centerPiece(clippedSub, innerWidth) : clippedSub
    bodyList.push(hintStyle ? hintStyle + subPiece + reset : subPiece)
    if (subtitleDivider && Array.isArray(rows) && rows.length > 0) {
      bodyList.push({ divider: true })
    }
  }

  if (Array.isArray(rows)) {
    for (const row of rows) bodyList.push(row)
  }

  for (const row of bodyList) {
    if (row && typeof row === 'object' && row.divider) {
      out.push(margin + border + '\u251c' + divFill.repeat(innerTop) + '\u2524' + reset)
      continue
    }
    const isRowObj = Boolean(row && typeof row === 'object')
    const rawRow = isRowObj ? (row.text ?? '') : row
    const rowBg = isRowObj ? (row.bg ?? '') : ''
    const logicalRows = String(rawRow ?? '').split(/\r?\n|\r/u)
    for (const logicalRow of logicalRows) {
      const wrapped = wrap(logicalRow, innerWidth)
      for (const piece of wrapped) {
        const cell = padTo(piece, innerWidth)
        const oscClose = hasOpenOsc8(cell) ? '\x1b]8;;\x07' : ''
        const cellReset = reset || (cell.includes('\x1b[') ? '\x1b[0m' : '')
        let bodyCell
        if (rowBg && reset) {
          bodyCell = rowBg + ' ' + cell + oscClose + ' ' + reset
        } else if (surface) {
          bodyCell = surface + ' ' + cell.replaceAll(reset, reset + surface) + oscClose + ' ' + reset
        } else {
          bodyCell = ' ' + cell + oscClose + cellReset + ' '
        }
        out.push(
          margin +
          border + '\u2502' + reset +
          bodyCell +
          border + '\u2502' + reset,
        )
      }
    }
  }

  let bottomLine = ''
  if (cleanHint && innerTop >= 5) {
    const hintText = clipWithEllipsis(cleanHint, innerTop - 4)
    const fill = Math.max(1, innerTop - 3 - visibleWidth(hintText))
    bottomLine =
      margin +
      border + bl + '\u2500 ' + reset +
      hintStyle + hintText + reset +
      border + ' ' + '\u2500'.repeat(fill) + br + reset
  } else {
    bottomLine = margin + border + bl + '\u2500'.repeat(innerTop) + br + reset
  }
  out.push(bottomLine)
  return out
}
