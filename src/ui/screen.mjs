// Alternate-screen owner: row-diffed frames, viewport scrolling, resize aware.
//
// Every row is written at an absolute position, so a row whose content did not
// change can be skipped entirely — the previous frame is still on screen. Each
// frame is committed inside DECSET 2026 (synchronized output) when the terminal
// understands it, and silently ignored when it does not.
import process from 'node:process'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { wrap, visibleWidth, clipTo, clipWithEllipsis, padTo, stripAnsi, charWidth } from './width.mjs'
import { paletteOf } from './palette.mjs'
import { artPackOf } from './art-pack.mjs'

const ESC = '\x1b['
const RESET = ESC + '0m'
const HOME = ESC + 'H'
const CLEAR_LINE = ESC + 'K'
const SYNC_ON = ESC + '?2026h'
const SYNC_OFF = ESC + '?2026l'
const CURSOR_TAIL_RE = /\x1b\[\d+;\d+H\x1b\[\?25h$/u

export const MIN_VERTICAL_PANE_WIDTH = 20
export const MIN_HORIZONTAL_PANE_HEIGHT = 4
export const DEFAULT_SPLIT_RATIO = 0.5
export const SPLIT_RATIO_STEP = 0.05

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
const edgePlan = window => {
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

const cleanTitleText = title =>
  stripTerminalControls(title ?? '', { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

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

const closeCellEscapes = (text, sgrReset) => {
  const str = String(text ?? '')
  const oscClose = hasOpenOsc8(str) ? '\x1b]8;;\x07' : ''
  const sgrClose = sgrReset || (str.includes('\x1b[') ? RESET : '')
  return oscClose + sgrClose
}

const resolvePalette = (frame, fallbackPalette) =>
  frame?.palette
  ?? (frame?.theme ? paletteOf(frame.theme, frame.capability) : null)
  ?? fallbackPalette
  ?? paletteOf(null, frame?.capability)

const canDrawOuterBorder = (frame, columns, rows) =>
  Boolean(frame?.outerBorder) && columns >= 30 && rows >= 8

const buildOuterTopLine = (columns, frame, pal, sgrReset) => {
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

  // A status line living in the title bar: the top edge is the only row that is
  // always on screen, and it costs no content row.
  const rawStatus = typeof frame?.topStatus === 'string' ? frame.topStatus : ''
  if (rawStatus) {
    const statusBudget = Math.max(0, innerTop - 14)
    const statusText = visibleWidth(rawStatus) > statusBudget
      ? clipTo(rawStatus, statusBudget, { ellipsis: '\u2026' })
      : rawStatus
    const statusW = visibleWidth(statusText)
    const titleBudget = Math.max(0, innerTop - statusW - 7)
    // The badge (session title / split mode) used to live at the right edge; with the
    // status there now it rides along with the name on the left.
    const namedTitle = [title, badge].filter(Boolean).join(' \u00b7 ')
    const titleStr = namedTitle && titleBudget >= 2 ? clipTo(namedTitle, titleBudget, { ellipsis: '\u2026' }) : ''
    const leftText = titleStr ? '\u2500 ' + titleStr + ' ' : '\u2500\u2500'
    const fill = Math.max(1, innerTop - visibleWidth(leftText) - statusW - 2)
    return borderCol + tl + sgrReset + borderCol + leftText + '\u2500'.repeat(fill) + sgrReset
      + statusText + borderCol + ' \u2500' + tr + sgrReset
  }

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

const buildOuterBottomLine = (columns, frame, pal, sgrReset) => {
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

const formatPaneHeaderText = (pane, focused, maxW, pack = 'default') => {
  const dot = pack === 'engineering'
    ? (focused ? '\u25a0' : '\u25a1')
    : (pack === 'atelier' ? (focused ? '\u25c8' : '\u25c7') : (focused ? '\u25cf' : '\u25cb'))
  const rawSid = String(pane?.sessionId ?? pane?.id ?? '').replace(/^session-/, '')
  const shortSid = cleanTitleText(rawSid).slice(0, 8)
  const sidPart = pack === 'engineering' && shortSid ? '[' + shortSid + ']' : shortSid
  const title = cleanTitleText(pane?.title ?? '')
  const parts = [sidPart, title].filter(Boolean).join(' \u00b7 ')
  const focusBadge = focused ? ' [\u7126\u70b9]' : ''
  const stateBadge = (pane?.hasPending ? ' !' : '') + (pane?.running ? ' \u27f3' : '')
  const tailBadge = focusBadge + stateBadge
  const prefixText = dot + (parts ? ' ' : '')
  const partsBudget = Math.max(0, maxW - visibleWidth(prefixText) - visibleWidth(tailBadge))
  const clippedParts = parts && partsBudget > 0 ? clipTo(parts, partsBudget, { ellipsis: '\u2026' }) : ''
  return clipTo(dot + (clippedParts ? ' ' + clippedParts : '') + tailBadge, maxW, { ellipsis: '\u2026' })
}

const measureComposer = (frame, columns, rows) => {
  const rawInput = String(frame?.input ?? '')
  const typedLines = rawInput.split('\n')
  const rawToast = frame?.toast
  let toastLine = typeof rawToast === 'string' && rawToast.length > 0 ? clipTo(rawToast, columns) : null
  const baseChrome = (frame?.noRule ? 2 : 3) - (frame?.statusInTop ? 1 : 0)
  if (toastLine && 1 + baseChrome + 1 > rows) toastLine = null
  const chromeRows = baseChrome + (toastLine ? 1 : 0)
  const maxInputRows = Math.min(8, Math.max(1, Math.min(Math.floor(rows * 0.35), rows - chromeRows)))

  const cursorPos = typeof frame?.cursor === 'number' && Number.isFinite(frame.cursor)
    ? Math.max(0, Math.min(rawInput.length, Math.floor(frame.cursor)))
    : rawInput.length
  const beforeLines = rawInput.slice(0, cursorPos).split('\n')
  const logicalCursorRow = Math.max(0, beforeLines.length - 1)
  const cursorColText = beforeLines[logicalCursorRow] ?? ''

  let viewStart = 0
  if (typedLines.length > maxInputRows) {
    viewStart = Math.max(0, Math.min(typedLines.length - maxInputRows, logicalCursorRow - maxInputRows + 1))
  }
  const shownLines = typedLines.slice(viewStart, viewStart + maxInputRows)
  const inputExtra = Math.max(0, shownLines.length - 1)
  const cursorLineOffset = Math.max(0, Math.min(shownLines.length - 1, logicalCursorRow - viewStart))

  return {
    shownLines,
    viewStart,
    inputExtra,
    cursorLineOffset,
    cursorColText,
    toastLine,
    chromeRows,
  }
}

const renderComposer = (frame, columns, rows, pal, composer, lead = 0, startRow = null, box = null, emitRow = null) => {
  const sgrReset = pal.reset ?? ''
  const outer = Boolean(box?.outerBorder)
  const colOff = box?.colOffset ?? 0
  const rowOff = box?.rowOffset ?? 0
  const outerCols = box?.outerCols ?? columns
  const borderCol = pal.border || pal.dim || ''
  const rowStart = rowNum => ESC + rowNum + ';' + (1 + colOff) + 'H'
  const wrapRow = (rowNum, content, closeSrc = content, addNewline = true) => {
    if (typeof emitRow === 'function') return emitRow(rowNum, content, closeSrc, { noNewline: !addNewline })
    const close = closeCellEscapes(closeSrc, sgrReset)
    if (!outer) {
      return rowStart(rowNum) + content + close + CLEAR_LINE + (addNewline ? '\r\n' : '')
    }
    return ESC + rowNum + ';1H' + borderCol + '\u2502' + sgrReset
      + content + close + CLEAR_LINE
      + ESC + rowNum + ';' + outerCols + 'H' + borderCol + '\u2502' + sgrReset
      + (addNewline ? '\r\n' : '')
  }

  let out = ''
  let rowNum = startRow ?? (rowOff + Math.max(1, rows - composer.chromeRows - composer.inputExtra + 1))

  if (composer.toastLine) {
    out += wrapRow(rowNum, composer.toastLine, composer.toastLine, true)
    rowNum += 1
  }

  if (!frame?.noRule) {
    const pack = artPackOf(pal)
    const ruleStyle = pal.border || pal.dim || ''
    const ruleChar = pack === 'atelier' ? '\u2504' : '\u2500'
    if (frame?.ruleLabel) {
      const cleanRule = cleanTitleText(frame.ruleLabel)
      const label = pack === 'engineering'
        ? ' [' + cleanRule + '] '
        : (pack === 'atelier' ? ' \u2726\uFE0E ' + cleanRule + ' \u2726\uFE0E ' : ' ' + cleanRule + ' ')
      const clippedLabel = clipTo(label, Math.max(1, columns - 1))
      const labelW = visibleWidth(clippedLabel)
      const rightCount = Math.max(0, columns - 1 - labelW)
      const labelStyle = pal.steerAccent || pal.accent || pal.warning || ''
      const ruleText = ruleStyle + ruleChar + sgrReset
        + labelStyle + clippedLabel + sgrReset
        + ruleStyle + ruleChar.repeat(rightCount) + sgrReset
      out += wrapRow(rowNum, ruleText, '', true)
    } else {
      out += wrapRow(rowNum, ruleStyle + ruleChar.repeat(columns) + sgrReset, '', true)
    }
    rowNum += 1
  }

  const prompt = frame?.prompt ?? '\u276f '
  const contPrompt = ' '.repeat(Math.max(1, visibleWidth(prompt)))
  const inputStyle = frame?.composing ? (pal.steerAccent || pal.accent || pal.warning || '') : ''
  const rawInput = String(frame?.input ?? '')
  const placeholder = rawInput.length === 0 && typeof frame?.placeholder === 'string' && frame.placeholder.length > 0
    ? cleanTitleText(frame.placeholder)
    : ''
  composer.shownLines.forEach((line, index) => {
    const absIdx = composer.viewStart + index
    const prefix = absIdx === 0 ? prompt : contPrompt
    if (absIdx === 0 && line.length === 0 && placeholder) {
      const phAvail = Math.max(0, columns - visibleWidth(prefix) - 1)
      const phText = phAvail > 0 ? clipTo(placeholder, phAvail, { ellipsis: '\u2026' }) : ''
      const phStyle = pal.dim || ''
      const rowText = inputStyle + prefix + (phText ? phStyle + phText : '') + sgrReset
      out += wrapRow(rowNum, rowText, '', true)
    } else {
      const rowText = inputStyle + clipTo(prefix + line, columns) + sgrReset
      out += wrapRow(rowNum, rowText, '', true)
    }
    rowNum += 1
  })

  const statusInTop = Boolean(frame?.statusInTop)
  const statusStyle = (pal.statusBg || pal.statusFg)
    ? ((pal.statusBg ?? '') + (pal.statusFg ?? ''))
    : (pal.status ?? '')
  const rawStatus = String(frame?.status ?? '')
  const statusCols = outer ? columns : (columns > 20 ? columns - 1 : columns)
  const fittedStatus = visibleWidth(rawStatus) > statusCols
    ? clipTo(rawStatus, statusCols, { ellipsis: '\u2026' })
    : rawStatus
  const statusLine = statusStyle + padTo(fittedStatus, statusCols) + (outer ? sgrReset : '')
  if (statusInTop) {
    // The status already lives in the title bar; this row is the bottom edge.
    if (outer) {
      const bottomLine = buildOuterBottomLine(outerCols, frame, pal, sgrReset)
      out += typeof emitRow === 'function'
        ? emitRow(rowNum, bottomLine, '', { noNewline: true, raw: true })
        : ESC + rowNum + ';1H' + bottomLine
    }
  } else if (outer) {
    out += wrapRow(rowNum, statusLine, '', true)
    rowNum += 1
    const bottomLine = buildOuterBottomLine(outerCols, frame, pal, sgrReset)
    out += typeof emitRow === 'function'
      ? emitRow(rowNum, bottomLine, '', { noNewline: true, raw: true })
      : ESC + rowNum + ';1H' + bottomLine
  } else {
    out += typeof emitRow === 'function'
      ? emitRow(rowNum, statusLine, '', { noNewline: true })
      : ESC + rowNum + ';1H' + statusLine + CLEAR_LINE + sgrReset
  }

  const firstInputRow = rowOff + rows - 1 - composer.inputExtra
  const defaultCursorRow = firstInputRow + composer.cursorLineOffset
  const cursorRow = frame?.cursorRow ? frame.cursorRow + rowOff + lead : defaultCursorRow
  const cursorPrefix = (composer.viewStart + composer.cursorLineOffset) === 0 ? prompt : contPrompt
  const cursorColumn = frame?.cursorColumn !== undefined && frame?.cursorColumn !== null
    ? (frame.cursorColumn + colOff)
    : (Math.min(columns, visibleWidth(cursorPrefix + composer.cursorColText) + 1) + colOff)

  out += ESC + Math.max(1, cursorRow) + ';' + Math.max(1, cursorColumn) + 'H' + ESC + '?25h'
  return out
}

const compressLayerBlock = (block, avail, columns) => {
  if (avail <= 0) return []
  if (avail === 1) return [clipTo('\u2026 \u8fd8\u6709 ' + block.length + ' \u884c \u2026', columns)]
  if (avail === 2) {
    return [
      block[0],
      clipTo('\u2026 \u8fd8\u6709 ' + (block.length - 1) + ' \u884c \u2026', columns),
    ]
  }
  const omitted = block.length - (avail - 1)
  const headCount = Math.max(1, avail - 2)
  return [
    ...block.slice(0, headCount),
    clipTo('\u2026 \u8fd8\u6709 ' + omitted + ' \u884c \u2026', columns),
    block[block.length - 1],
  ]
}

export class Screen {
  constructor(stream = process.stdout) {
    this.stream = stream
    this.scrollFromBottom = 0
    this.entered = false
    this.onResize = null
    this.paneMetrics = []
    this.paneTotals = []
    this.lastTotal = 0
    this.lastBody = 0
    this.palette = null
    this.layoutMetrics = null
    this.memo = new Map()
    this.memoWidth = 0
    // Row cache: index 0 is the outer top border, 1..rows are body/composer rows.
    this.rowCache = []
    this.rowGeometry = ''
  }

  /** Forget the last frame so the next draw repaints every row. */
  invalidate() {
    this.rowCache = []
    this.rowGeometry = ''
  }

  /**
   * One frame, committed atomically where the terminal supports DECSET 2026.
   * The cursor move is held back until after the flush: placing it inside the
   * synchronized block buys nothing, and keeping it last means the frame still
   * ends with `CUP + show-cursor`, which is what the rest of the code expects.
   */
  writeFrame(out) {
    if (!out) return
    const tail = CURSOR_TAIL_RE.exec(out)
    if (tail) {
      this.stream.write(HOME + SYNC_ON + out.slice(0, tail.index) + SYNC_OFF + tail[0])
      return
    }
    this.stream.write(HOME + SYNC_ON + out + SYNC_OFF)
  }

  _beginBox(frame, pal) {
    const { columns, rows } = this.size()
    const sgrReset = pal.reset ?? ''
    const borderOn = canDrawOuterBorder(frame, columns, rows)
    const innerCols = borderOn ? columns - 2 : columns
    const innerRows = borderOn ? rows - 2 : rows
    const colOffset = borderOn ? 1 : 0
    const rowOffset = borderOn ? 1 : 0
    const borderCol = pal.border || pal.dim || ''
    const box = {
      outerBorder: borderOn,
      colOffset,
      rowOffset,
      outerCols: columns,
      outerRows: rows,
    }
    const geometry = columns + 'x' + rows + (borderOn ? ':b' : '')
    if (geometry !== this.rowGeometry || frame?.fullRepaint) {
      this.rowGeometry = geometry
      this.rowCache = []
    }
    let out = ''
    let rowNum = 1
    if (borderOn) {
      const topLine = buildOuterTopLine(columns, frame, pal, sgrReset)
      if (this.rowCache[0] !== topLine) {
        this.rowCache[0] = topLine
        out += ESC + '1;1H' + topLine + CLEAR_LINE + '\r\n'
      }
      rowNum = 2
    }
    /**
     * One row, skipped when it is byte-identical to what the last frame left on
     * screen. Absolute positioning is what makes the skip safe: a skipped row is
     * never reached by a relative cursor move.
     */
    const emitRow = (r, content, closeSrc = content, opts = {}) => {
      const close = closeCellEscapes(closeSrc, sgrReset)
      const framed = borderOn && !opts.raw
      const gutter = opts.gutter || '\u2502'
      const left = framed ? borderCol + '\u2502' + sgrReset : ''
      const right = framed
        ? ESC + r + ';' + columns + 'H' + borderCol + gutter + sgrReset
        : ''
      const key = left + content + close + right + gutter + (opts.noNewline ? '\u0000' : '') + (opts.raw ? '\u0001' : '')
      if (this.rowCache[r] === key) return ''
      this.rowCache[r] = key
      return ESC + r + ';1H' + left + content + close + CLEAR_LINE + right
        + (opts.noNewline ? '' : '\r\n')
    }
    return { columns, rows, innerCols, innerRows, colOffset, rowOffset, borderOn, sgrReset, box, out, rowNum, emitRow }
  }

  enter() {
    if (this.entered) return
    this.entered = true
    this.invalidate()
    // SGR mouse reporting so the wheel can scroll the viewport.
    // `>1u` asks for the kitty keyboard protocol's "disambiguate" level: Shift+Enter
    // becomes its own sequence instead of the same CR as Enter. Terminals that do
    // not implement it ignore the push, so no probe is needed.
    this.stream.write(ESC + '?1049h' + ESC + '?25l' + ESC + '2J' + ESC + '?1000h' + ESC + '?1006h' + ESC + '?2004h' + ESC + '>1u')
    const resize = () => { this.onResize?.() }
    process.stdout.on('resize', resize)
    this.disposeResize = () => process.stdout.off('resize', resize)
  }

  exit() {
    if (!this.entered) return
    this.entered = false
    this.invalidate()
    // A turn left running when the client quits must not leave the tab spinning.
    if (this.progressKey !== undefined && this.progressKey !== '0') this.setProgress(0)
    this.disposeResize?.()
    this.stream.write(RESET + ESC + '?2004l' + ESC + '?1000l' + ESC + '?1006l' + ESC + '<u' + ESC + '?25h' + ESC + '?1049l' + '\x1b]2;\x07')
  }

  /**
   * Report turn progress to the terminal itself (OSC 9;4), so the tab or taskbar
   * shows a spinner while the agent works. State only changes on transition, and
   * a terminal that does not understand the sequence ignores it.
   */
  setProgress(state = 0, percent = null) {
    const code = Number.isFinite(Number(state)) ? Number(state) : 0
    // Number(null) is 0, so an absent percentage has to be caught before the
    // numeric test or every spinner would claim "0% done".
    const hasPercent = percent !== null && percent !== undefined && Number.isFinite(Number(percent))
    const pct = hasPercent ? Math.max(0, Math.min(100, Math.round(Number(percent)))) : null
    const key = code + (pct === null ? '' : ':' + pct)
    if (this.progressKey === key) return
    this.progressKey = key
    const payload = code === 0 ? '0' : (pct === null ? String(code) : code + ';' + pct)
    this.stream.write('\x1b]9;4;' + payload + '\x07')
  }

  setTitle(title = '') {
    const clean = cleanTitleText(title)
    const clipped = clipWithEllipsis(clean, 120)
    this.stream.write('\x1b]2;' + clipped + '\x07')
  }

  size() {
    return {
      columns: Math.max(20, this.stream.columns || 80),
      rows: Math.max(6, this.stream.rows || 24),
    }
  }

  scroll(delta, totalScreenLines, bodyRows) {
    const max = Math.max(0, totalScreenLines - bodyRows)
    this.scrollFromBottom = Math.min(max, Math.max(0, this.scrollFromBottom + delta))
  }

  follow() { this.scrollFromBottom = 0 }

  /**
   * Screen rows for one logical line, memoised when cacheable. Transient lines
   * (such as streaming deltas) bypass the memo so they do not evict stable history.
   */
  rowsOf(line, columns, { cacheable = true } = {}) {
    if (this.memoWidth !== columns) {
      this.memo = new Map()
      this.memoWidth = columns
    }
    const isObj = line !== null && typeof line === 'object'
    const raw = isObj ? String(line.text ?? '') : String(line ?? '')
    const allowCache = cacheable && (!isObj || line.cacheable !== false)
    if (!allowCache) return wrapLine(raw, columns)

    const hit = this.memo.get(raw)
    if (hit !== undefined) return hit
    const rows = wrapLine(raw, columns)
    if (this.memo.size > 20000) this.memo.clear()
    this.memo.set(raw, rows)
    return rows
  }

  /** Wrap once and return `{ rows, total, bodyRows }`. */
  visibleWindow(lines = [], columns, bodyRows, scroll = 0, options = {}) {
    const { cacheablePerLine = true, transientTail = 0, turnLines = null } = options ?? {}
    const screenLines = []
    const turnStarts = []
    const turnSet = Array.isArray(turnLines) && turnLines.length > 0 ? new Set(turnLines) : null
    const count = lines.length
    for (let i = 0; i < count; i += 1) {
      if (turnSet && turnSet.has(i)) turnStarts.push(screenLines.length)
      const line = lines[i]
      let allowCache = true
      if (typeof cacheablePerLine === 'function') allowCache = Boolean(cacheablePerLine(line, i, lines))
      else if (typeof cacheablePerLine === 'boolean') allowCache = cacheablePerLine
      if (transientTail > 0 && i >= count - transientTail) allowCache = false
      const rows = this.rowsOf(line, columns, { cacheable: allowCache })
      for (const row of rows) screenLines.push(row)
    }
    const total = screenLines.length
    this.wrapRecord = total
    const maxScroll = Math.max(0, total - bodyRows)
    const clamped = Math.min(Math.max(0, scroll), maxScroll)
    this.lastTotal = total
    this.lastBody = bodyRows
    const end = total - clamped
    const start = Math.max(0, end - bodyRows)
    // Turn starts land on screen rows, which is what the gutter can draw on.
    const turnRows = turnStarts.filter(row => row >= start && row < end).map(row => row - start)
    return { rows: screenLines.slice(start, end), total, bodyRows, turnRows, start }
  }

  /** Wrap once and return the visible array with non-enumerable .total/.bodyRows/.rows. */
  visibleRows(lines, columns, bodyRows, scroll, options) {
    const win = this.visibleWindow(lines, columns, bodyRows, scroll, options)
    const out = win.rows
    Object.defineProperties(out, {
      total: { value: win.total, enumerable: false, configurable: true },
      bodyRows: { value: win.bodyRows, enumerable: false, configurable: true },
      rows: { value: out, enumerable: false, configurable: true },
    })
    return out
  }

  /**
   * Wrap overlay rows and cap them so the composer is never pushed off screen.
   * Accepts either layer entry objects `[{ id, priority, lines }]` (preserving
   * bottom/high-priority layers first) or flat `string[]` (preserving bottom tail).
   */
  layerRows(rawOrEntries = [], columns, rows, chromeRows, inputExtra = 0) {
    if (!Array.isArray(rawOrEntries) || rawOrEntries.length === 0) return []
    const rawCap = rows - chromeRows - 2 - inputExtra
    const cap = rawCap >= 1 ? rawCap : Math.max(0, rows - chromeRows - 1 - inputExtra)
    if (cap <= 0) return []

    const isEntryList = typeof rawOrEntries[0] === 'object'
      && rawOrEntries[0] !== null
      && Array.isArray(rawOrEntries[0].lines)

    if (isEntryList) {
      const priorityOf = e => (Number.isFinite(e?.priority) ? e.priority : 0)
      const sorted = rawOrEntries
        .filter(e => e && Array.isArray(e.lines) && e.lines.length > 0)
        .slice()
        .sort((a, b) => priorityOf(a) - priorityOf(b))
      if (sorted.length === 0) return []

      const wrappedEntries = sorted
        .map(entry => ({
          ...entry,
          wrapped: entry.lines.flatMap(line => wrap(line, columns)),
        }))
        .filter(entry => entry.wrapped.length > 0)
      if (wrappedEntries.length === 0) return []

      const keptBlocks = []
      let remaining = cap
      for (let i = wrappedEntries.length - 1; i >= 0; i -= 1) {
        const block = wrappedEntries[i].wrapped
        const sep = keptBlocks.length > 0 ? 1 : 0
        if (remaining <= sep) break
        const avail = remaining - sep
        if (block.length <= avail) {
          keptBlocks.push(block)
          remaining -= (block.length + sep)
        } else {
          keptBlocks.push(compressLayerBlock(block, avail, columns))
          remaining = 0
          break
        }
      }

      keptBlocks.reverse()
      const out = []
      for (const block of keptBlocks) {
        if (out.length > 0) out.push('')
        for (const line of block) out.push(line)
      }
      return out
    }

    const wrapped = []
    for (const line of rawOrEntries) {
      for (const piece of wrap(line, columns)) wrapped.push(piece)
    }
    if (wrapped.length <= cap) return wrapped
    if (cap === 1) return ['\u2026']
    const omitted = wrapped.length - (cap - 1)
    return [
      clipTo('\u2026 \u8fd8\u6709 ' + omitted + ' \u884c \u2026', columns),
      ...wrapped.slice(-(cap - 1)),
    ]
  }

  /**
   * Several panes side by side, each with its own transcript.
   * @param frame panes: [{ lines, status, title, sessionId, scroll }], plus input/prompt
   */
  drawPanes(frame = {}) {
    const panes = frame.panes ?? []
    if (panes.length <= 1) {
      const only = panes[0] ?? { lines: [] }
      this.scrollFromBottom = only.scroll ?? 0
      return this.draw(only.lines, {
        ...frame,
        status: frame.status ?? only.status,
        turnLines: only.turnLines,
      })
    }
    if (frame.orientation === 'horizontal') return this.drawStacked(panes, frame)

    const pal = resolvePalette(frame, this.palette)
    const ctx = this._beginBox(frame, pal)
    const { columns, rows, innerCols, innerRows, colOffset, rowOffset, borderOn, sgrReset, box, emitRow } = ctx
    let { out, rowNum } = ctx

    const composer = measureComposer(frame, innerCols, innerRows)
    const layerInput = frame.layerEntries ?? frame.layerLines
    const layerLines = this.layerRows(layerInput, innerCols, innerRows, composer.chromeRows, composer.inputExtra)
    const bodyRows = Math.max(1, innerRows - composer.chromeRows - layerLines.length - composer.inputExtra)

    const count = panes.length
    const splitRatio = Number.isFinite(frame.splitRatio) ? frame.splitRatio : DEFAULT_SPLIT_RATIO
    const widths = computeVerticalPaneWidths(innerCols, count, splitRatio)
    const cellWidth = widths[0] ?? Math.max(1, Math.floor((innerCols - (count - 1) * 3) / count))
    const paneBounds = []
    let boundCol = 1 + colOffset
    for (let i = 0; i < count; i += 1) {
      const w = widths[i]
      paneBounds.push({ index: i, startCol: boundCol, endCol: boundCol + w - 1, width: w })
      boundCol += w + 3
    }
    const pack = artPackOf(pal)
    const hasHeader = bodyRows >= 2
    const paneBodyRows = hasHeader ? bodyRows - 1 : bodyRows
    const focusIndex = Math.max(0, Math.min(count - 1, frame.focusIndex ?? 0))
    const divGlyph = pack === 'atelier' ? '\u250a' : '\u2502'
    const divider = (pal.border || pal.dim || '') + ' ' + divGlyph + ' ' + sgrReset

    const metrics = []
    const paneWindows = []
    const columns2d = panes.map((pane, index) => {
      const isLastPane = index === count - 1
      const paneW = widths[index] ?? cellWidth
      const wrapW = isLastPane ? Math.max(1, paneW - 1) : paneW
      const win = this.visibleWindow(
        pane.lines ?? [],
        wrapW,
        paneBodyRows,
        pane.scroll ?? 0,
        { cacheablePerLine: pane.cacheablePerLine, transientTail: pane.transientTail ?? 0, turnLines: pane.turnLines },
      )
      paneWindows.push(win)
      metrics.push({ total: win.total, bodyRows: win.bodyRows })
      const lead = Math.max(0, paneBodyRows - win.rows.length)
      return Array.from({ length: lead }, () => '').concat(win.rows)
    })

    this.paneMetrics = metrics
    this.paneTotals = metrics.map(m => m.total)
    this.lastTotal = metrics[focusIndex]?.total ?? 0
    this.lastBody = metrics[focusIndex]?.bodyRows ?? paneBodyRows
    this.wrapRecord = this.lastTotal
    this.layoutMetrics = {
      outerBorder: borderOn,
      columns,
      rows,
      innerCols,
      innerRows,
      colOffset,
      rowOffset,
      orientation: 'vertical',
      paneCount: count,
      cellWidth,
      paneBounds,
      splitRatio,
      bodyStartRow: rowOffset + 1,
      bodyEndRow: rowOffset + bodyRows,
      stackedBounds: null,
    }

    if (hasHeader) {
      let headerLine = ''
      let colPos = 1 + colOffset
      panes.forEach((pane, index) => {
        if (index > 0) {
          headerLine += ESC + colPos + 'G' + divider
          colPos += 3
        }
        const focused = index === focusIndex
        const isLastPane = index === panes.length - 1
        const paneW = widths[index] ?? cellWidth
        const maxHeaderW = isLastPane ? Math.max(1, paneW - 1) : paneW
        const text = formatPaneHeaderText(pane, focused, maxHeaderW, pack)
        const style = focused
          ? ((pack === 'engineering' ? (pal.statusBg || '') : '') + (pal.accent || pal.borderFocus || pal.bold || ''))
          : (pal.dim || pal.border || '')
        const headerCell = isLastPane ? text : padTo(text, paneW)
        headerLine += style + headerCell + sgrReset
        colPos += paneW
      })
      out += emitRow(rowNum, headerLine, '')
      rowNum += 1
    }

    // The gutter follows the focused pane: with several transcripts side by side,
    // "where am I" only has one answer.
    const edge = edgePlan(paneWindows[focusIndex])
    for (let row = 0; row < paneBodyRows; row += 1) {
      let rowOut = ''
      let colPos = 1 + colOffset
      columns2d.forEach((paneRows, index) => {
        const rawCell = paneRows[row] ?? ''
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
      })
      const lastCell = columns2d[columns2d.length - 1]?.[row] ?? ''
      const gutter = edge?.get(row)
      out += emitRow(rowNum, rowOut, lastCell, gutter ? { gutter } : undefined)
      rowNum += 1
    }

    for (const line of layerLines) {
      const clipped = clipTo(line, innerCols)
      out += emitRow(rowNum, clipped, clipped)
      rowNum += 1
    }
    out += renderComposer(frame, innerCols, innerRows, pal, composer, 0, rowNum, box, emitRow)
    this.writeFrame(out)
  }

  /** Panes stacked top to bottom, separated by a rule. */
  drawStacked(panes, frame = {}) {
    const pal = resolvePalette(frame, this.palette)
    const ctx = this._beginBox(frame, pal)
    const { columns, rows, innerCols, innerRows, colOffset, rowOffset, borderOn, sgrReset, box, emitRow } = ctx
    let { out, rowNum } = ctx

    const composer = measureComposer(frame, innerCols, innerRows)
    const layerInput = frame.layerEntries ?? frame.layerLines
    const layerLines = this.layerRows(layerInput, innerCols, innerRows, composer.chromeRows, composer.inputExtra)
    const bodyRows = Math.max(1, innerRows - composer.chromeRows - layerLines.length - composer.inputExtra)

    const pack = artPackOf(pal)
    const stackedDiv = pack === 'engineering' ? '\u2501' : (pack === 'atelier' ? '\u2504' : '\u2500')
    const count = panes.length
    const separators = count - 1
    const splitRatio = Number.isFinite(frame.splitRatio) ? frame.splitRatio : DEFAULT_SPLIT_RATIO
    const focusIndex = Math.max(0, Math.min(count - 1, frame.focusIndex ?? 0))
    const ruleStyle = pal.border || pal.dim || ''
    const showStackedHeaders = panes.some(p => p?.sessionId || p?.id || p?.title)
    const metrics = []
    const stackedBounds = []

    if (bodyRows < count + separators) {
      panes.forEach((pane, index) => {
        const height = index === focusIndex ? bodyRows : 0
        const win = this.visibleWindow(
          pane.lines ?? [],
          innerCols,
          Math.max(1, height),
          pane.scroll ?? 0,
          { cacheablePerLine: pane.cacheablePerLine, transientTail: pane.transientTail ?? 0 },
        )
        metrics.push({ total: win.total, bodyRows: height > 0 ? win.bodyRows : 0 })
        if (height > 0) {
          stackedBounds.push({ index, startRow: rowNum, endRow: rowNum + height - 1 })
          const lead = Math.max(0, height - win.rows.length)
          for (let row = 0; row < height; row += 1) {
            const cell = clipTo(row < lead ? '' : (win.rows[row - lead] ?? ''), innerCols)
            out += emitRow(rowNum, cell, cell)
            rowNum += 1
          }
        }
      })
    } else {
      const heights = computeHorizontalPaneHeights(bodyRows, count, splitRatio)

      panes.forEach((pane, index) => {
        const height = heights[index]
        const focused = index === focusIndex
        const hasPaneHeader = showStackedHeaders && height >= 2
        const paneBodyRows = hasPaneHeader ? height - 1 : height
        const paneStartRow = rowNum

        if (hasPaneHeader) {
          const text = formatPaneHeaderText(pane, focused, innerCols, pack)
          const style = focused
            ? ((pack === 'engineering' ? (pal.statusBg || '') : '') + (pal.accent || pal.borderFocus || pal.bold || ''))
            : (pal.dim || pal.border || '')
          const headerText = pack === 'engineering' ? padTo(text, innerCols) : text
          out += emitRow(rowNum, style + headerText + sgrReset, '')
          rowNum += 1
        }

        const win = this.visibleWindow(
          pane.lines ?? [],
          innerCols,
          paneBodyRows,
          pane.scroll ?? 0,
          { cacheablePerLine: pane.cacheablePerLine, transientTail: pane.transientTail ?? 0 },
        )
        metrics.push({ total: win.total, bodyRows: win.bodyRows })
        const lead = Math.max(0, paneBodyRows - win.rows.length)
        for (let row = 0; row < paneBodyRows; row += 1) {
          const cell = clipTo(row < lead ? '' : (win.rows[row - lead] ?? ''), innerCols)
          out += emitRow(rowNum, cell, cell)
          rowNum += 1
        }
        stackedBounds.push({ index, startRow: paneStartRow, endRow: rowNum - 1 })
        if (index < separators) {
          out += emitRow(rowNum, ruleStyle + stackedDiv.repeat(innerCols) + sgrReset, '')
          rowNum += 1
        }
      })
    }

    this.paneMetrics = metrics
    this.paneTotals = metrics.map(m => m.total)
    this.lastTotal = metrics[focusIndex]?.total ?? 0
    this.lastBody = metrics[focusIndex]?.bodyRows ?? 1
    this.wrapRecord = this.lastTotal
    this.layoutMetrics = {
      outerBorder: borderOn,
      columns,
      rows,
      innerCols,
      innerRows,
      colOffset,
      rowOffset,
      orientation: 'horizontal',
      paneCount: count,
      cellWidth: innerCols,
      paneBounds: stackedBounds,
      splitRatio,
      bodyStartRow: rowOffset + 1,
      bodyEndRow: rowOffset + bodyRows,
      stackedBounds,
    }

    for (const line of layerLines) {
      const clipped = clipTo(line, innerCols)
      out += emitRow(rowNum, clipped, clipped)
      rowNum += 1
    }
    out += renderComposer(frame, innerCols, innerRows, pal, composer, 0, rowNum, box, emitRow)
    this.writeFrame(out)
  }

  /**
   * @param lines logical transcript lines (may contain ANSI colour)
   * @param frame { input, cursor, prompt, status, composing, toast, palette, theme, capability }
   */
  draw(lines, frame = {}) {
    const pal = resolvePalette(frame, this.palette)
    const ctx = this._beginBox(frame, pal)
    const { columns, rows, innerCols, innerRows, colOffset, rowOffset, borderOn, sgrReset, box, emitRow } = ctx
    let { out, rowNum } = ctx

    const composer = measureComposer(frame, innerCols, innerRows)
    const layerInput = frame.layerEntries ?? frame.layerLines
    const layerLines = this.layerRows(layerInput, innerCols, innerRows, composer.chromeRows, composer.inputExtra)
    const bodyRows = Math.max(1, innerRows - composer.chromeRows - layerLines.length - composer.inputExtra)

    const side = frame.side ?? null
    const rawSideWidth = side ? Math.floor(Number(side.width) || 0) : 0
    const sideCols = side && innerCols > 12
      ? Math.min(rawSideWidth, Math.max(0, innerCols - 5))
      : 0
    const showSide = Boolean(side) && sideCols >= 3 && (innerCols - sideCols - 1) >= 4
    const bodyColumns = showSide ? (innerCols - sideCols - 1) : innerCols
    const wrapWidth = showSide ? Math.max(1, bodyColumns - 2) : (borderOn ? Math.max(1, innerCols) : innerCols)
    const win = this.visibleWindow(
      lines ?? [],
      wrapWidth,
      bodyRows,
      this.scrollFromBottom,
      { cacheablePerLine: frame.cacheablePerLine, transientTail: frame.transientTail ?? 0, turnLines: frame.turnLines },
    )
    this.paneMetrics = [{ total: win.total, bodyRows: win.bodyRows }]
    this.paneTotals = [win.total]
    this.layoutMetrics = {
      outerBorder: borderOn,
      columns,
      rows,
      innerCols,
      innerRows,
      colOffset,
      rowOffset,
      orientation: 'single',
      paneCount: 1,
      cellWidth: bodyColumns,
      paneBounds: [{ index: 0, startCol: 1 + colOffset, endCol: colOffset + bodyColumns, width: bodyColumns }],
      bodyStartRow: rowOffset + 1,
      bodyEndRow: rowOffset + bodyRows,
      stackedBounds: null,
    }

    const lead = frame.align === 'top' ? 0 : Math.max(0, bodyRows - win.rows.length)
    const borderStyle = pal.border || pal.dim || ''
    const edge = edgePlan(win)
    for (let index = 0; index < bodyRows; index += 1) {
      const line = index < lead ? '' : (win.rows[index - lead] ?? '')
      if (showSide) {
        const bodyInner = Math.max(1, bodyColumns - 1)
        const cell = padTo(clipTo(line, bodyInner), bodyColumns)
        const sideInner = Math.max(1, sideCols - 2)
        const sideText = clipTo(side.body?.[index] ?? '', sideInner)
        // Lock both physical row and │ column so Windows Terminal DirectWrite wide
        // symbols (e.g. ⚙︎ or … in CJK prose) can never shift │ or auto-wrap/scroll.
        const rowContent = cell
          + ESC + (bodyColumns + 1 + colOffset) + 'G'
          + closeCellEscapes(cell, sgrReset)
          + borderStyle + '\u2502' + sgrReset + ' '
          + sideText
        out += emitRow(rowNum, rowContent, sideText)
      } else {
        const safeLine = borderOn ? clipTo(line, innerCols) : line
        const gutter = edge?.get(index)
        out += emitRow(rowNum, safeLine, safeLine, gutter ? { gutter } : undefined)
      }
      rowNum += 1
    }
    for (const line of layerLines) {
      const clipped = clipTo(line, innerCols)
      out += emitRow(rowNum, clipped, clipped)
      rowNum += 1
    }
    out += renderComposer(frame, innerCols, innerRows, pal, composer, lead, rowNum, box, emitRow)
    this.writeFrame(out)
  }
}

/**
 * One logical line into screen rows. Preserves continuous ▎ rails on wrapped
 * user/quote blocks and hanging indentation for lists/trees.
 */
function wrapLine(line, columns) {
  const { indent, contPrefix } = leadingIndentInfo(line, columns)
  if (indent === 0) return wrap(line, columns)
  const pieces = wrap(line, columns, indent)
  return pieces.map((piece, index) => (index === 0 ? piece : contPrefix + piece))
}

const GUTTER = new Set(['\u258e', '\u2503', '\u2502', '\u276f', '\u25b8'])

function leadingIndentInfo(text, columns) {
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
