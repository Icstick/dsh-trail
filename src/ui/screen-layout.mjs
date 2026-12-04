// Pure layout, framing, header, scrollbar, and line-wrapping helpers for Screen.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { formatDuration } from '../render/text-utils.mjs'
import { wrap, visibleWidth, clipTo, padTo, stripAnsi, charWidth } from './width.mjs'
import { paletteOf } from './palette.mjs'
import { artPackOf } from './art-pack.mjs'
import { spinGlyph } from './spin.mjs'

export const ESC = '\x1b['
export const RESET = ESC + '0m'
export const CLEAR_LINE = ESC + 'K'

export const MIN_VERTICAL_PANE_WIDTH = 20
export const MIN_HORIZONTAL_PANE_HEIGHT = 4
export const DEFAULT_SPLIT_RATIO = 0.5
export const SPLIT_RATIO_STEP = 0.05

/** Clamp a pane split ratio within `[0.1, 0.9]` and minimum pixel/cell bounds. */
export function clampSplitRatio(ratio, avail, minSize) {
  const r = Number.isFinite(ratio) ? ratio : DEFAULT_SPLIT_RATIO
  const clampedBase = Math.max(0.1, Math.min(0.9, r))
  if (!Number.isFinite(avail) || avail <= 0 || !Number.isFinite(minSize) || minSize <= 0) {
    return clampedBase
  }
  if (avail <= minSize * 2) return DEFAULT_SPLIT_RATIO
  const minR = minSize / avail
  const maxR = (avail - minSize) / avail
  return Math.max(minR, Math.min(maxR, clampedBase))
}

/** Compute vertical split column widths for `count` side-by-side panes. */
export function computeVerticalPaneWidths(innerCols, count = 2, splitRatio = DEFAULT_SPLIT_RATIO) {
  if (count <= 1) return [Math.max(1, innerCols)]
  const sepCols = (count - 1) * 3
  const avail = Math.max(count, innerCols - sepCols)
  if (count !== 2) {
    const each = Math.max(1, Math.floor(avail / count))
    return Array.from({ length: count }, () => each)
  }
  const minW = avail >= count * MIN_VERTICAL_PANE_WIDTH
    ? MIN_VERTICAL_PANE_WIDTH
    : Math.max(1, Math.floor(avail / count))
  const ratio = clampSplitRatio(splitRatio, avail, minW)
  const rawW0 = Math.floor(avail * ratio)
  const w0 = Math.max(minW, Math.min(avail - minW, rawW0))
  const w1 = Math.max(minW, avail - w0)
  return [w0, w1]
}

/** Compute horizontal split row heights for `count` stacked panes. */
export function computeHorizontalPaneHeights(bodyRows, count = 2, splitRatio = DEFAULT_SPLIT_RATIO) {
  if (count <= 1) return [Math.max(1, bodyRows)]
  const room = Math.max(count, bodyRows - (count - 1))
  if (count !== 2) {
    const base = Math.floor(room / count)
    const spare = room - base * count
    return Array.from({ length: count }, (_, idx) => Math.max(1, base + (idx < spare ? 1 : 0)))
  }
  const minH = room >= count * MIN_HORIZONTAL_PANE_HEIGHT
    ? MIN_HORIZONTAL_PANE_HEIGHT
    : Math.max(1, Math.floor(room / count))
  const ratio = clampSplitRatio(splitRatio, room, minH)
  const rawH0 = Math.round(room * ratio)
  const h0 = Math.max(minH, Math.min(room - minH, rawH0))
  const h1 = Math.max(minH, room - h0)
  return [h0, h1]
}

/**
 * A one-column map for the right edge: where the thumb sits, and which rows open a
 * new turn. A transcript with no scroll room gets no plan, so the border stays a
 * border.
 */
export function edgePlan(window) {
  const total = Number(window?.total) || 0
  const bodyRows = Number(window?.bodyRows) || 0
  if (total <= bodyRows || bodyRows <= 0) return null
  const plan = new Map()
  const maxScroll = Math.max(1, total - bodyRows)
  const thumbLen = Math.max(1, Math.round((bodyRows * bodyRows) / total))
  const thumbTop = Math.round((Math.max(0, window.start) / maxScroll) * (bodyRows - thumbLen))
  // Turn ticks win over the thumb: a bar with a notch says "a turn starts here"
  // even when that row happens to be inside the thumb.
  for (const row of window.turnRows ?? []) {
    if (row >= 0 && row < bodyRows) plan.set(row, '\u2577')
  }
  for (let row = thumbTop; row < thumbTop + thumbLen && row < bodyRows; row += 1) {
    if (!plan.has(row)) plan.set(row, '\u2588')
  }
  return plan
}

/** Strip terminal control sequences and collapse whitespace for frame titles/labels. */
export const cleanTitleText = title =>
  stripTerminalControls(title ?? '', { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

/** Return true if `text` leaves an OSC 8 hyperlink open at the end of the string. */
export const hasOpenOsc8 = text => {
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

/** Close any open OSC 8 hyperlink and SGR styling left by a rendered cell. */
export const closeCellEscapes = (text, sgrReset) => {
  const str = String(text ?? '')
  const oscClose = hasOpenOsc8(str) ? '\x1b]8;;\x07' : ''
  const sgrClose = sgrReset || (str.includes('\x1b[') ? RESET : '')
  return oscClose + sgrClose
}

/** Resolve the effective color palette for a frame. */
export const resolvePalette = (frame, fallbackPalette) =>
  frame?.palette
  ?? (frame?.theme ? paletteOf(frame.theme, frame.capability) : null)
  ?? fallbackPalette
  ?? paletteOf(null, frame?.capability)

/** Return true when outer viewport borders fit the terminal dimensions. */
export const canDrawOuterBorder = (frame, columns, rows) =>
  Boolean(frame?.outerBorder) && columns >= 30 && rows >= 8

/** Build the top border row for `outerBorder` mode. */
export const buildOuterTopLine = (columns, frame, pal, sgrReset) => {
  const pack = artPackOf(pal)
  const borderCol = pal.border || pal.dim || ''
  const titleCol = pal.heading || pal.accent || pal.bold || ''
  const dimCol = pack === 'atelier' ? (pal.accent || pal.dim || '') : (pal.dim || '')
  const innerTop = Math.max(2, columns - 2)
  const rawTitle = cleanTitleText(frame?.outerTitle || 'dsh-trail')
  const rawBadge = cleanTitleText(frame?.outerBadge || '')
  const title = pack === 'atelier' && rawTitle ? '\u2726\uFE0E ' + rawTitle : rawTitle
  const badge = pack === 'engineering' && rawBadge
    ? '[' + rawBadge + ']'
    : (pack === 'atelier' && rawBadge ? '\u25c8 ' + rawBadge : rawBadge)
  const tl = pack === 'engineering' ? '\u250c' : '\u256d'
  const tr = pack === 'engineering' ? '\u2510' : '\u256e'

  if (title && badge && innerTop >= 14) {
    const maxBadge = Math.max(1, Math.floor(innerTop * 0.45))
    const badgeStr = clipTo(badge, maxBadge, { ellipsis: '\u2026' })
    const badgeW = visibleWidth(badgeStr)
    const titleAvail = innerTop - 7 - badgeW
    if (titleAvail >= 2) {
      const titleStr = clipTo(title, titleAvail, { ellipsis: '\u2026' })
      const gap = Math.max(1, innerTop - 6 - visibleWidth(titleStr) - badgeW)
      return borderCol + tl + '\u2500 ' + sgrReset
        + titleCol + titleStr + sgrReset
        + borderCol + ' ' + '\u2500'.repeat(gap) + ' ' + sgrReset
        + dimCol + badgeStr + sgrReset
        + borderCol + ' \u2500' + tr + sgrReset
    }
  }
  if (title && innerTop >= 6) {
    const titleStr = clipTo(title, innerTop - 4, { ellipsis: '\u2026' })
    const fill = Math.max(1, innerTop - 3 - visibleWidth(titleStr))
    return borderCol + tl + '\u2500 ' + sgrReset
      + titleCol + titleStr + sgrReset
      + borderCol + ' ' + '\u2500'.repeat(fill) + tr + sgrReset
  }
  return borderCol + tl + '\u2500'.repeat(innerTop) + tr + sgrReset
}

/** Build the bottom border row for `outerBorder` mode. */
export const buildOuterBottomLine = (columns, frame, pal, sgrReset) => {
  const pack = artPackOf(pal)
  const borderCol = pal.border || pal.dim || ''
  const dimCol = pal.dim || ''
  const innerBot = Math.max(2, columns - 2)
  const rawFooter = cleanTitleText(frame?.outerFooter || '')
  const footer = pack === 'atelier' && rawFooter ? '\u25c7 ' + rawFooter : rawFooter
  const bl = pack === 'engineering' ? '\u2514' : '\u2570'
  const br = pack === 'engineering' ? '\u2518' : '\u256f'
  if (footer && innerBot >= 10) {
    const footStr = clipTo(footer, innerBot - 4, { ellipsis: '\u2026' })
    const fill = Math.max(1, innerBot - 3 - visibleWidth(footStr))
    return borderCol + bl + '\u2500 ' + sgrReset
      + dimCol + footStr + sgrReset
      + borderCol + ' ' + '\u2500'.repeat(fill) + br + sgrReset
  }
  return borderCol + bl + '\u2500'.repeat(innerBot) + br + sgrReset
}

/** Compute plain-text left/right parts and gap for a split-pane header row. */
export const buildPaneHeaderParts = (pane, focused, maxW, pack = 'default') => {
  const dot = pack === 'engineering'
    ? (focused ? '\u25a0' : '\u25a1')
    : (pack === 'atelier' ? (focused ? '\u25c8' : '\u25c7') : (focused ? '\u25cf' : '\u25cb'))
  const rawSid = String(pane?.sessionId ?? pane?.id ?? '').replace(/^session-/, '')
  const shortSid = cleanTitleText(rawSid).slice(0, 8)
  const sidPart = shortSid
    ? (pack === 'engineering' ? '[#' + shortSid + ']' : '#' + shortSid)
    : ''
  const title = cleanTitleText(pane?.title ?? '')
  const parts = [sidPart, title].filter(Boolean).join(' \u00b7 ')
  const focusBadge = focused ? ' [\u7126\u70b9]' : ''
  const pendingPrefix = pane?.hasPending ? '! ' : ''
  const rawElapsed = pane?.elapsedMs ?? pane?.lastTurnDurationMs
  const hasElapsed = typeof rawElapsed === 'number' && Number.isFinite(rawElapsed) && rawElapsed >= 0

  let rightPlain = ''
  let rightKind = 'none'
  if (pane?.running) {
    const runMark = pane?.spin === undefined || pane?.spin === null ? '\u27f3' : spinGlyph(pane.spin)
    rightPlain = pendingPrefix + runMark
    rightKind = 'running'
  } else {
    const idleFull = pendingPrefix + (hasElapsed ? '\u7a7a\u95f2 \u00b7 ' + formatDuration(rawElapsed) : '\u7a7a\u95f2')
    const idleShort = pendingPrefix + '\u7a7a\u95f2'
    const minLeftNeed = visibleWidth(dot) + visibleWidth(focusBadge) + (parts ? 4 : 0)
    if (visibleWidth(idleFull) + 1 + minLeftNeed <= maxW) {
      rightPlain = idleFull
      rightKind = 'idle'
    } else if (visibleWidth(idleShort) + 1 + minLeftNeed <= maxW) {
      rightPlain = idleShort
      rightKind = 'idle'
    } else if (pendingPrefix.trim()) {
      rightPlain = pendingPrefix.trim()
      rightKind = 'idle'
    }
  }

  let leftPlain = ''
  if (rightPlain && maxW > visibleWidth(rightPlain) + 2) {
    const leftBudget = maxW - visibleWidth(rightPlain) - 1
    const partsBudget = Math.max(0, leftBudget - visibleWidth(dot) - (parts ? 1 : 0) - visibleWidth(focusBadge))
    const clippedParts = parts && partsBudget > 0 ? clipTo(parts, partsBudget, { ellipsis: '\u2026' }) : ''
    leftPlain = clipTo(dot + (clippedParts ? ' ' + clippedParts : '') + focusBadge, leftBudget, { ellipsis: '\u2026' })
  } else {
    rightPlain = ''
    rightKind = 'none'
    const partsBudget = Math.max(0, maxW - visibleWidth(dot) - (parts ? 1 : 0) - visibleWidth(focusBadge))
    const clippedParts = parts && partsBudget > 0 ? clipTo(parts, partsBudget, { ellipsis: '\u2026' }) : ''
    leftPlain = clipTo(dot + (clippedParts ? ' ' + clippedParts : '') + focusBadge, maxW, { ellipsis: '\u2026' })
  }

  const gap = rightPlain ? Math.max(1, maxW - visibleWidth(leftPlain) - visibleWidth(rightPlain)) : 0
  const text = rightPlain ? clipTo(leftPlain + ' '.repeat(gap) + rightPlain, maxW) : leftPlain
  return { leftPlain, rightPlain, gap, rightKind, text }
}

/** Format a plain-text pane header string (supports both positional and options signatures). */
export function formatPaneHeaderText(pane, focusedOrWidth, maxWOrOpts, pack = 'default') {
  if (typeof focusedOrWidth === 'number') {
    const opts = maxWOrOpts && typeof maxWOrOpts === 'object' ? maxWOrOpts : {}
    const focused = Boolean(opts.focused ?? pane?.focused)
    const resolvedPack = opts.pack ?? 'default'
    return buildPaneHeaderParts(pane, focused, focusedOrWidth, resolvedPack).text
  }
  return buildPaneHeaderParts(pane, Boolean(focusedOrWidth), maxWOrOpts, pack).text
}

/** Format a styled pane header cell with optional right-padding to `padWidth`. */
export function formatStyledPaneHeader(pane, focused, maxHeaderW, pack, pal, sgrReset, padWidth = 0) {
  const hdr = buildPaneHeaderParts(pane, focused, maxHeaderW, pack)
  const engBg = (pack === 'engineering' && focused) ? (pal.statusBg || '') : ''
  const leftStyle = focused
    ? (engBg + (pal.accent || pal.borderFocus || pal.bold || ''))
    : (pal.dim || pal.border || '')
  const rightStyle = hdr.rightKind === 'running'
    ? (engBg + (pal.warning || pal.steerAccent || pal.accent || ''))
    : (hdr.rightKind === 'idle' ? (engBg + (pal.systemMuted || pal.dim || '')) : leftStyle)
  let styledHeader = ''
  if (hdr.rightPlain) {
    const gapStr = engBg && sgrReset
      ? engBg + ' '.repeat(hdr.gap) + sgrReset
      : ' '.repeat(hdr.gap)
    styledHeader = leftStyle + hdr.leftPlain + sgrReset
      + gapStr
      + rightStyle + hdr.rightPlain + sgrReset
  } else {
    styledHeader = leftStyle + hdr.leftPlain + sgrReset
  }
  const padCount = Math.max(0, padWidth - visibleWidth(hdr.text))
  const padRight = padCount > 0
    ? (engBg && sgrReset ? engBg + ' '.repeat(padCount) + sgrReset : ' '.repeat(padCount))
    : ''
  return styledHeader + padRight
}

/** Clamp `frame.topBarLines` to at most 2 rows while leaving space for the body. */
export const resolveTopBar = (frame, innerRows) => {
  const raw = Array.isArray(frame?.topBarLines) ? frame.topBarLines : []
  if (raw.length === 0) return []
  const maxTop = Math.max(0, innerRows - 2)
  return raw.slice(0, Math.min(2, maxTop))
}

/** Emit the resolved top bar rows into a `_beginBox` render context. */
export const emitTopBar = (ctx, topBarLines) => {
  for (const line of topBarLines) {
    const fitted = clipTo(String(line ?? ''), ctx.innerCols)
    ctx.out += ctx.emitRow(ctx.rowNum, fitted, fitted)
    ctx.rowNum += 1
  }
}

/**
 * One logical line into screen rows. Preserves continuous ▎ rails on wrapped
 * user/quote blocks and hanging indentation for lists/trees.
 */
export function wrapLine(line, columns) {
  const { indent, contPrefix } = leadingIndentInfo(line, columns)
  if (indent === 0) return wrap(line, columns)
  const pieces = wrap(line, columns, indent)
  return pieces.map((piece, index) => (index === 0 ? piece : contPrefix + piece))
}

const GUTTER = new Set(['\u258e', '\u2503', '\u2502', '\u276f', '\u25b8'])

/** Compute hanging indent width and continuation prefix for wrapped transcript lines. */
export function leadingIndentInfo(text, columns) {
  const plain = stripAnsi(text)
  const maxIndent = Math.min(Math.floor(columns * 0.35), Math.max(0, columns - 12))
  if (maxIndent <= 0) return { indent: 0, contPrefix: '' }

  // 1. User / quote vertical rail (▎ or ┃ or ▎ ❯) -> keep continuous rail on wrapped rows.
  const railMatch = /^(\s*)([\u258e\u2503])(\s*)(?:(\u276f)(\s*))?/u.exec(plain)
  if (railMatch) {
    const cells = visibleWidth(railMatch[0])
    const indent = Math.min(cells, maxIndent)
    const leadWidth = visibleWidth(railMatch[1])
    if (indent >= leadWidth + 2) {
      const contPrefix = railMatch[1] + railMatch[2] + ' '.repeat(indent - leadWidth - 1)
      return { indent, contPrefix }
    }
    return { indent, contPrefix: ' '.repeat(indent) }
  }

  // 2. Markdown bullet / ordered list hanging indent
  const listMatch = /^(\s*(?:[\u2022\-*+]|\d+[.)])\s+)/u.exec(plain)
  if (listMatch) {
    const indent = Math.min(visibleWidth(listMatch[1]), maxIndent)
    return { indent, contPrefix: ' '.repeat(indent) }
  }

  // 3. Tree / folded line hanging indent (└, ↳, ⤴)
  const treeMatch = /^(\s*[\u2514\u21b3\u2934]\s+)/u.exec(plain)
  if (treeMatch) {
    const indent = Math.min(visibleWidth(treeMatch[1]), maxIndent)
    return { indent, contPrefix: ' '.repeat(indent) }
  }

  // 4. Fallback gutter characters
  let cells = 0
  for (const glyph of plain) {
    if (glyph === ' ') cells += 1
    else if (GUTTER.has(glyph)) cells += charWidth(glyph.codePointAt(0))
    else break
    if (cells >= maxIndent) break
  }
  const indent = Math.min(cells, maxIndent)
  return { indent, contPrefix: ' '.repeat(indent) }
}

/** Build column bounds for side-by-side panes separated by 3-column dividers. */
export function computePaneBounds(widths, colOffset) {
  const bounds = []
  let boundCol = 1 + colOffset
  for (let i = 0; i < widths.length; i += 1) {
    const w = widths[i]
    bounds.push({ index: i, startCol: boundCol, endCol: boundCol + w - 1, width: w })
    boundCol += w + 3
  }
  return bounds
}

/** Build the `Screen.layoutMetrics` snapshot shared by single, vertical, and stacked draws. */
export function buildLayoutMetrics(ctx, topBarRows, bodyRows, extra) {
  return {
    outerBorder: ctx.borderOn,
    columns: ctx.columns,
    rows: ctx.rows,
    innerCols: ctx.innerCols,
    innerRows: ctx.innerRows,
    colOffset: ctx.colOffset,
    rowOffset: ctx.rowOffset,
    topBarRows,
    bodyStartRow: ctx.rowOffset + 1 + topBarRows,
    bodyEndRow: ctx.rowOffset + topBarRows + bodyRows,
    ...extra,
  }
}

/** Format one row across vertical split panes with dividers and cell escape closure. */
export function formatVerticalPaneRow(columns2d, row, widths, cellWidth, colOffset, sgrReset, divider) {
  let rowOut = ''
  let colPos = 1 + colOffset
  for (let index = 0; index < columns2d.length; index += 1) {
    const rawCell = columns2d[index][row] ?? ''
    const isLastPane = index === columns2d.length - 1
    const paneW = widths[index] ?? cellWidth
    const cell = isLastPane
      ? clipTo(rawCell, Math.max(1, paneW - 1))
      : padTo(clipTo(rawCell, Math.max(1, paneW)), paneW)
    if (index > 0) {
      rowOut += ESC + colPos + 'G' + closeCellEscapes(columns2d[index - 1][row] ?? '', sgrReset) + divider
      colPos += 3
    }
    rowOut += cell
    colPos += paneW
  }
  return rowOut
}

/** Format one single-pane body row spliced beside a right-hand side panel. */
export function formatSidePanelRow(line, bodyInner, bodyColumns, colOffset, borderStyle, sgrReset, sideText) {
  const cell = padTo(clipTo(line, bodyInner), bodyColumns)
  // Lock both physical row and │ column so Windows Terminal DirectWrite wide
  // symbols (e.g. ⚙︎ or … in CJK prose) can never shift │ or auto-wrap/scroll.
  return cell
    + ESC + (bodyColumns + 1 + colOffset) + 'G'
    + closeCellEscapes(cell, sgrReset)
    + borderStyle + '\u2502' + sgrReset + ' '
    + sideText
}

function matchesBodyShift(nextKeys, prevKeys, blankKey, count, nextOffset, prevOffset) {
  let hasNonEmpty = false
  for (let i = 0; i < count; i += 1) {
    const k = nextKeys[i + nextOffset]
    if (k !== prevKeys[i + prevOffset]) return false
    if (k !== blankKey) hasNonEmpty = true
  }
  return hasNonEmpty
}

/** Detect a uniform vertical scroll shift between previous and next body row keys. */
export function detectBodyScrollShift(nextKeys, prevKeys, blankKey, bodyRows) {
  if (nextKeys.every((k, i) => k === prevKeys[i])) return null
  const maxShift = Math.min(Math.floor(bodyRows / 2), bodyRows - 2)
  for (let d = 1; d <= maxShift; d += 1) {
    const overlap = bodyRows - d
    if (matchesBodyShift(nextKeys, prevKeys, blankKey, overlap, 0, d)) {
      return { dir: 'up', count: d }
    }
    if (matchesBodyShift(nextKeys, prevKeys, blankKey, overlap, d, 0)) {
      return { dir: 'down', count: d }
    }
  }
  return null
}
