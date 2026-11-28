// Bounded rounded-border card frame for modal overlays (pending & list-layer).
import { stripTerminalControls } from '../render/sanitize.mjs'
import { wrap, padTo, clipWithEllipsis, visibleWidth } from './width.mjs'

const cleanInline = value =>
  stripTerminalControls(value ?? '', { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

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

export function cardDimensions(width = 80, maxWidth = 84) {
  const total = Math.max(6, Math.floor(Number(width) || 80))
  const cap = Math.max(6, Math.floor(Number(maxWidth) || 84))
  const outerMargin = total >= 10 ? 1 : 0
  const cardWidth = Math.min(cap, Math.max(6, total - outerMargin * 2))
  const innerWidth = Math.max(1, cardWidth - 4)
  return { outerMargin, cardWidth, innerWidth }
}

/**
 * Render a rounded card with optional header title/badge and footer hint.
 * Callers sanitize untrusted row strings before applying palette SGR.
 */
export function renderCard({
  title = '',
  badge = '',
  rows = [],
  hint = '',
  width = 80,
  palette = null,
  borderRole = 'borderFocus',
  maxWidth = 84,
} = {}) {
  const { outerMargin, cardWidth, innerWidth } = cardDimensions(width, maxWidth)
  const margin = ' '.repeat(outerMargin)
  const pal = palette ?? {}
  const border = pal[borderRole] || pal.borderFocus || pal.border || ''
  const reset = pal.reset ?? ''
  const titleStyle = pal.bold || pal.heading || ''
  const badgeStyle = pal.dim || ''
  const hintStyle = pal.dim || ''

  const cleanTitle = cleanInline(title)
  const cleanBadge = cleanInline(badge)
  const cleanHint = cleanInline(hint)

  const innerTop = cardWidth - 2
  let topLine = ''

  if (cleanTitle && cleanBadge && innerTop >= 8) {
    const badgeBudget = Math.max(1, Math.min(visibleWidth(cleanBadge), Math.floor(innerTop * 0.4)))
    const badgeText = clipWithEllipsis(cleanBadge, badgeBudget)
    const badgeW = visibleWidth(badgeText)
    const titleAvail = innerTop - 7 - badgeW
    if (titleAvail >= 1) {
      const titleText = clipWithEllipsis(cleanTitle, titleAvail)
      const gap = Math.max(1, innerTop - 6 - visibleWidth(titleText) - badgeW)
      topLine =
        margin +
        border + '\u256d\u2500 ' + reset +
        titleStyle + titleText + reset +
        border + ' ' + '\u2500'.repeat(gap) + ' ' + reset +
        badgeStyle + badgeText + reset +
        border + ' \u2500\u256e' + reset
    }
  }

  if (!topLine && cleanTitle && innerTop >= 5) {
    const titleText = clipWithEllipsis(cleanTitle, innerTop - 4)
    const fill = Math.max(1, innerTop - 3 - visibleWidth(titleText))
    topLine =
      margin +
      border + '\u256d\u2500 ' + reset +
      titleStyle + titleText + reset +
      border + ' ' + '\u2500'.repeat(fill) + '\u256e' + reset
  }

  if (!topLine && cleanBadge && innerTop >= 5) {
    const badgeText = clipWithEllipsis(cleanBadge, innerTop - 4)
    const fill = Math.max(1, innerTop - 3 - visibleWidth(badgeText))
    topLine =
      margin +
      border + '\u256d' + '\u2500'.repeat(fill) + ' ' + reset +
      badgeStyle + badgeText + reset +
      border + ' \u2500\u256e' + reset
  }

  if (!topLine) {
    topLine = margin + border + '\u256d' + '\u2500'.repeat(innerTop) + '\u256e' + reset
  }

  const out = [topLine]
  const bodyList = Array.isArray(rows) ? rows : []
  for (const row of bodyList) {
    const logicalRows = String(row ?? '').split(/\r?\n|\r/u)
    for (const logicalRow of logicalRows) {
      const wrapped = wrap(logicalRow, innerWidth)
      for (const piece of wrapped) {
        const cell = padTo(piece, innerWidth)
        const oscClose = hasOpenOsc8(cell) ? '\x1b]8;;\x07' : ''
        const cellReset = reset || (cell.includes('\x1b[') ? '\x1b[0m' : '')
        out.push(
          margin +
          border + '\u2502' + reset +
          ' ' + cell + oscClose + cellReset + ' ' +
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
      border + '\u2570\u2500 ' + reset +
      hintStyle + hintText + reset +
      border + ' ' + '\u2500'.repeat(fill) + '\u256f' + reset
  } else {
    bottomLine = margin + border + '\u2570' + '\u2500'.repeat(innerTop) + '\u256f' + reset
  }
  out.push(bottomLine)
  return out
}
