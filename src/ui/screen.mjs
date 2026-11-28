// Alternate-screen owner: full redraw per frame, viewport scrolling, resize aware.
import process from 'node:process'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { wrap, visibleWidth, clipTo, clipWithEllipsis, padTo, stripAnsi, charWidth } from './width.mjs'
import { paletteOf } from './palette.mjs'

const ESC = '\x1b['
const RESET = ESC + '0m'
const HOME = ESC + 'H'
const CLEAR_LINE = ESC + 'K'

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

const measureComposer = (frame, columns, rows) => {
  const rawInput = String(frame?.input ?? '')
  const typedLines = rawInput.split('\n')
  const rawToast = frame?.toast
  let toastLine = typeof rawToast === 'string' && rawToast.length > 0 ? clipTo(rawToast, columns) : null
  const baseChrome = frame?.noRule ? 2 : 3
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

const renderComposer = (frame, columns, rows, pal, composer, lead = 0, startRow = null) => {
  const sgrReset = pal.reset ?? ''
  let out = ''
  let rowNum = startRow ?? Math.max(1, rows - composer.chromeRows - composer.inputExtra + 1)

  if (composer.toastLine) {
    out += ESC + rowNum + ';1H' + composer.toastLine + sgrReset + CLEAR_LINE + '\r\n'
    rowNum += 1
  }

  if (!frame?.noRule) {
    const ruleStyle = pal.border || pal.dim || ''
    if (frame?.ruleLabel) {
      const label = ' ' + cleanTitleText(frame.ruleLabel) + ' '
      const clippedLabel = clipTo(label, Math.max(1, columns - 1))
      const labelW = visibleWidth(clippedLabel)
      const rightCount = Math.max(0, columns - 1 - labelW)
      const labelStyle = pal.steerAccent || pal.accent || pal.warning || ''
      out += ESC + rowNum + ';1H'
        + ruleStyle + '\u2500' + sgrReset
        + labelStyle + clippedLabel + sgrReset
        + ruleStyle + '\u2500'.repeat(rightCount) + sgrReset + CLEAR_LINE + '\r\n'
    } else {
      out += ESC + rowNum + ';1H' + ruleStyle + '\u2500'.repeat(columns) + sgrReset + CLEAR_LINE + '\r\n'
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
      out += ESC + rowNum + ';1H'
        + inputStyle + prefix + (phText ? phStyle + phText : '')
        + sgrReset + CLEAR_LINE + '\r\n'
    } else {
      out += ESC + rowNum + ';1H' + inputStyle + clipTo(prefix + line, columns) + sgrReset + CLEAR_LINE + '\r\n'
    }
    rowNum += 1
  })

  const statusStyle = (pal.statusBg || pal.statusFg)
    ? ((pal.statusBg ?? '') + (pal.statusFg ?? ''))
    : (pal.status ?? '')
  const rawStatus = String(frame?.status ?? '')
  const statusCols = columns > 20 ? columns - 1 : columns
  const fittedStatus = visibleWidth(rawStatus) > statusCols
    ? clipTo(rawStatus, statusCols, { ellipsis: '\u2026' })
    : rawStatus
  out += ESC + rowNum + ';1H' + statusStyle + padTo(fittedStatus, statusCols) + CLEAR_LINE + sgrReset

  const firstInputRow = rows - 1 - composer.inputExtra
  const defaultCursorRow = firstInputRow + composer.cursorLineOffset
  const cursorRow = frame?.cursorRow ? frame.cursorRow + lead : defaultCursorRow
  const cursorPrefix = (composer.viewStart + composer.cursorLineOffset) === 0 ? prompt : contPrompt
  const cursorColumn = frame?.cursorColumn
    ?? Math.min(columns, visibleWidth(cursorPrefix + composer.cursorColText) + 1)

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
    this.memo = new Map()
    this.memoWidth = 0
  }

  enter() {
    if (this.entered) return
    this.entered = true
    // SGR mouse reporting so the wheel can scroll the viewport.
    this.stream.write(ESC + '?1049h' + ESC + '?25l' + ESC + '2J' + ESC + '?1000h' + ESC + '?1006h' + ESC + '?2004h')
    const resize = () => { this.onResize?.() }
    process.stdout.on('resize', resize)
    this.disposeResize = () => process.stdout.off('resize', resize)
  }

  exit() {
    if (!this.entered) return
    this.entered = false
    this.disposeResize?.()
    this.stream.write(RESET + ESC + '?2004l' + ESC + '?1000l' + ESC + '?1006l' + ESC + '?25h' + ESC + '?1049l' + '\x1b]2;\x07')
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
    const { cacheablePerLine = true, transientTail = 0 } = options ?? {}
    const screenLines = []
    const count = lines.length
    for (let i = 0; i < count; i += 1) {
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
    return { rows: screenLines.slice(start, end), total, bodyRows }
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
      })
    }
    if (frame.orientation === 'horizontal') return this.drawStacked(panes, frame)

    const { columns, rows } = this.size()
    const pal = resolvePalette(frame, this.palette)
    const sgrReset = pal.reset ?? ''
    const composer = measureComposer(frame, columns, rows)
    const layerInput = frame.layerEntries ?? frame.layerLines
    const layerLines = this.layerRows(layerInput, columns, rows, composer.chromeRows, composer.inputExtra)
    const bodyRows = Math.max(1, rows - composer.chromeRows - layerLines.length - composer.inputExtra)

    const count = panes.length
    const cellWidth = Math.max(1, Math.floor((columns - (count - 1) * 3) / count))
    const hasHeader = bodyRows >= 2
    const paneBodyRows = hasHeader ? bodyRows - 1 : bodyRows
    const focusIndex = Math.max(0, Math.min(count - 1, frame.focusIndex ?? 0))
    const divider = (pal.border || pal.dim || '') + ' \u2502 ' + sgrReset

    const metrics = []
    const columns2d = panes.map(pane => {
      const win = this.visibleWindow(
        pane.lines ?? [],
        cellWidth,
        paneBodyRows,
        pane.scroll ?? 0,
        { cacheablePerLine: pane.cacheablePerLine, transientTail: pane.transientTail ?? 0 },
      )
      metrics.push({ total: win.total, bodyRows: win.bodyRows })
      const lead = Math.max(0, paneBodyRows - win.rows.length)
      return Array.from({ length: lead }, () => '').concat(win.rows)
    })

    this.paneMetrics = metrics
    this.paneTotals = metrics.map(m => m.total)
    this.lastTotal = metrics[focusIndex]?.total ?? 0
    this.lastBody = metrics[focusIndex]?.bodyRows ?? paneBodyRows
    this.wrapRecord = this.lastTotal

    let out = HOME
    let rowNum = 1
    if (hasHeader) {
      let headerLine = ''
      let colPos = 1
      panes.forEach((pane, index) => {
        if (index > 0) {
          headerLine += ESC + colPos + 'G' + divider
          colPos += 3
        }
        const focused = index === focusIndex
        const dot = focused ? '\u25cf' : '\u25cb'
        const rawSid = String(pane.sessionId ?? pane.id ?? '').replace(/^session-/, '')
        const shortSid = cleanTitleText(rawSid).slice(0, 8)
        const title = cleanTitleText(pane.title ?? '')
        const parts = [shortSid, title].filter(Boolean).join(' \u00b7 ')
        const focusBadge = focused ? ' [\u7126\u70b9]' : ''
        const text = dot + (parts ? ' ' + parts : '') + focusBadge
        const style = focused
          ? (pal.accent || pal.borderFocus || pal.bold || '')
          : (pal.dim || pal.border || '')
        headerLine += style + padTo(clipTo(text, cellWidth, { ellipsis: '\u2026' }), cellWidth) + sgrReset
        colPos += cellWidth
      })
      out += ESC + rowNum + ';1H' + headerLine + sgrReset + CLEAR_LINE + '\r\n'
      rowNum += 1
    }

    for (let row = 0; row < paneBodyRows; row += 1) {
      let rowOut = ESC + rowNum + ';1H'
      let colPos = 1
      columns2d.forEach((paneRows, index) => {
        const rawCell = paneRows[row] ?? ''
        const cell = padTo(clipTo(rawCell, Math.max(1, cellWidth)), cellWidth)
        if (index > 0) {
          rowOut += ESC + colPos + 'G' + closeCellEscapes(columns2d[index - 1][row] ?? '', sgrReset) + divider
          colPos += 3
        }
        rowOut += cell
        colPos += cellWidth
      })
      const lastCell = columns2d[columns2d.length - 1]?.[row] ?? ''
      out += rowOut + closeCellEscapes(lastCell, sgrReset) + CLEAR_LINE + '\r\n'
      rowNum += 1
    }

    for (const line of layerLines) {
      const clipped = clipTo(line, columns)
      out += ESC + rowNum + ';1H' + clipped + closeCellEscapes(clipped, sgrReset) + CLEAR_LINE + '\r\n'
      rowNum += 1
    }
    out += renderComposer(frame, columns, rows, pal, composer, 0, rowNum)
    this.stream.write(out)
  }

  /** Panes stacked top to bottom, separated by a rule. */
  drawStacked(panes, frame = {}) {
    const { columns, rows } = this.size()
    const pal = resolvePalette(frame, this.palette)
    const sgrReset = pal.reset ?? ''
    const composer = measureComposer(frame, columns, rows)
    const layerInput = frame.layerEntries ?? frame.layerLines
    const layerLines = this.layerRows(layerInput, columns, rows, composer.chromeRows, composer.inputExtra)
    const bodyRows = Math.max(1, rows - composer.chromeRows - layerLines.length - composer.inputExtra)

    const count = panes.length
    const separators = count - 1
    const focusIndex = Math.max(0, Math.min(count - 1, frame.focusIndex ?? 0))
    const ruleStyle = pal.border || pal.dim || ''
    const metrics = []

    let out = HOME
    let rowNum = 1
    if (bodyRows < count + separators) {
      panes.forEach((pane, index) => {
        const height = index === focusIndex ? bodyRows : 0
        const win = this.visibleWindow(
          pane.lines ?? [],
          columns,
          Math.max(1, height),
          pane.scroll ?? 0,
          { cacheablePerLine: pane.cacheablePerLine, transientTail: pane.transientTail ?? 0 },
        )
        metrics.push({ total: win.total, bodyRows: height > 0 ? win.bodyRows : 0 })
        if (height > 0) {
          const lead = Math.max(0, height - win.rows.length)
          for (let row = 0; row < height; row += 1) {
            const cell = clipTo(row < lead ? '' : (win.rows[row - lead] ?? ''), columns)
            out += ESC + rowNum + ';1H' + cell + closeCellEscapes(cell, sgrReset) + CLEAR_LINE + '\r\n'
            rowNum += 1
          }
        }
      })
    } else {
      const room = bodyRows - separators
      const base = Math.floor(room / count)
      const spare = room - base * count
      const heights = panes.map((_, index) => Math.max(1, base + (index < spare ? 1 : 0)))

      panes.forEach((pane, index) => {
        const height = heights[index]
        const win = this.visibleWindow(
          pane.lines ?? [],
          columns,
          height,
          pane.scroll ?? 0,
          { cacheablePerLine: pane.cacheablePerLine, transientTail: pane.transientTail ?? 0 },
        )
        metrics.push({ total: win.total, bodyRows: win.bodyRows })
        const lead = Math.max(0, height - win.rows.length)
        for (let row = 0; row < height; row += 1) {
          const cell = clipTo(row < lead ? '' : (win.rows[row - lead] ?? ''), columns)
          out += ESC + rowNum + ';1H' + cell + closeCellEscapes(cell, sgrReset) + CLEAR_LINE + '\r\n'
          rowNum += 1
        }
        if (index < separators) {
          out += ESC + rowNum + ';1H' + ruleStyle + '\u2500'.repeat(columns) + sgrReset + CLEAR_LINE + '\r\n'
          rowNum += 1
        }
      })
    }

    this.paneMetrics = metrics
    this.paneTotals = metrics.map(m => m.total)
    this.lastTotal = metrics[focusIndex]?.total ?? 0
    this.lastBody = metrics[focusIndex]?.bodyRows ?? 1
    this.wrapRecord = this.lastTotal

    for (const line of layerLines) {
      const clipped = clipTo(line, columns)
      out += ESC + rowNum + ';1H' + clipped + closeCellEscapes(clipped, sgrReset) + CLEAR_LINE + '\r\n'
      rowNum += 1
    }
    out += renderComposer(frame, columns, rows, pal, composer, 0, rowNum)
    this.stream.write(out)
  }

  /**
   * @param lines logical transcript lines (may contain ANSI colour)
   * @param frame { input, cursor, prompt, status, composing, toast, palette, theme, capability }
   */
  draw(lines, frame = {}) {
    const { columns, rows } = this.size()
    const pal = resolvePalette(frame, this.palette)
    const sgrReset = pal.reset ?? ''
    const composer = measureComposer(frame, columns, rows)
    const layerInput = frame.layerEntries ?? frame.layerLines
    const layerLines = this.layerRows(layerInput, columns, rows, composer.chromeRows, composer.inputExtra)
    const bodyRows = Math.max(1, rows - composer.chromeRows - layerLines.length - composer.inputExtra)

    const side = frame.side ?? null
    const rawSideWidth = side ? Math.floor(Number(side.width) || 0) : 0
    const sideCols = side && columns > 12
      ? Math.min(rawSideWidth, Math.max(0, columns - 5))
      : 0
    const showSide = Boolean(side) && sideCols >= 3 && (columns - sideCols - 1) >= 4
    const bodyColumns = showSide ? (columns - sideCols - 1) : columns
    const wrapWidth = showSide ? Math.max(1, bodyColumns - 2) : columns
    const win = this.visibleWindow(
      lines ?? [],
      wrapWidth,
      bodyRows,
      this.scrollFromBottom,
      { cacheablePerLine: frame.cacheablePerLine, transientTail: frame.transientTail ?? 0 },
    )
    this.paneMetrics = [{ total: win.total, bodyRows: win.bodyRows }]
    this.paneTotals = [win.total]

    const lead = frame.align === 'top' ? 0 : Math.max(0, bodyRows - win.rows.length)
    const borderStyle = pal.border || pal.dim || ''
    let out = HOME
    let rowNum = 1
    for (let index = 0; index < bodyRows; index += 1) {
      const line = index < lead ? '' : (win.rows[index - lead] ?? '')
      if (showSide) {
        const bodyInner = Math.max(1, bodyColumns - 1)
        const cell = padTo(clipTo(line, bodyInner), bodyColumns)
        const sideInner = Math.max(1, sideCols - 2)
        const sideText = clipTo(side.body?.[index] ?? '', sideInner)
        // Lock both physical row and │ column so Windows Terminal DirectWrite wide
        // symbols (e.g. ⚙︎ or … in CJK prose) can never shift │ or auto-wrap/scroll.
        out += ESC + rowNum + ';1H'
          + cell
          + ESC + (bodyColumns + 1) + 'G'
          + closeCellEscapes(cell, sgrReset)
          + borderStyle + '\u2502' + sgrReset + ' '
          + sideText + closeCellEscapes(sideText, sgrReset)
          + CLEAR_LINE + '\r\n'
      } else {
        out += ESC + rowNum + ';1H' + line + closeCellEscapes(line, sgrReset) + CLEAR_LINE + '\r\n'
      }
      rowNum += 1
    }
    for (const line of layerLines) {
      const clipped = clipTo(line, columns)
      out += ESC + rowNum + ';1H' + clipped + closeCellEscapes(clipped, sgrReset) + CLEAR_LINE + '\r\n'
      rowNum += 1
    }
    out += renderComposer(frame, columns, rows, pal, composer, lead, rowNum)
    this.stream.write(out)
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

const GUTTER = new Set(['\u258e', '\u2502', '\u276f', '\u25b8'])

function leadingIndentInfo(text, columns) {
  const plain = stripAnsi(text)
  const maxIndent = Math.min(Math.floor(columns * 0.35), Math.max(0, columns - 12))
  if (maxIndent <= 0) return { indent: 0, contPrefix: '' }

  // 1. User / quote vertical rail (▎ or ▎ ❯) -> keep continuous ▎ on wrapped rows.
  const railMatch = /^(\s*)(\u258e)(\s*)(?:(\u276f)(\s*))?/u.exec(plain)
  if (railMatch) {
    const cells = visibleWidth(railMatch[0])
    const indent = Math.min(cells, maxIndent)
    const leadWidth = visibleWidth(railMatch[1])
    if (indent >= leadWidth + 2) {
      const contPrefix = railMatch[1] + '\u258e' + ' '.repeat(indent - leadWidth - 1)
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
