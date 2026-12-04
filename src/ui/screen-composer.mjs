// Composer measurement/rendering and overlay layer compression helpers for Screen.
import { wrap, visibleWidth, clipTo, padTo } from './width.mjs'
import { artPackOf } from './art-pack.mjs'
import {
  ESC,
  RESET,
  CLEAR_LINE,
  cleanTitleText,
  closeCellEscapes,
  buildOuterBottomLine,
} from './screen-layout.mjs'

/** Measure visible input rows, cursor offset, toast line, and chrome row budget. */
export const measureComposer = (frame, columns, rows) => {
  const rawInput = String(frame?.input ?? '')
  const typedLines = rawInput.split('\n')
  const rawToast = frame?.toast
  let toastLine = typeof rawToast === 'string' && rawToast.length > 0 ? clipTo(rawToast, columns) : null
  const hasFooter = typeof frame?.footer === 'string'
  const baseChrome = (frame?.noRule ? 0 : 1) + 1 + (hasFooter ? 1 : 0)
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
    hasFooter,
  }
}

/** Render the toast, divider rule, input rows, optional footer, outer bottom border, and cursor. */
export const renderComposer = (frame, columns, rows, pal, composer, lead = 0, startRow = null, box = null, emitRow = null) => {
  const sgrReset = pal.reset ?? ''
  const outer = Boolean(box?.outerBorder)
  const colOff = box?.colOffset ?? 0
  const rowOff = box?.rowOffset ?? 0
  const outerCols = box?.outerCols ?? columns
  const borderCol = pal.border || pal.dim || ''
  const hasFooter = Boolean(composer?.hasFooter ?? (typeof frame?.footer === 'string'))
  const rowStart = rowNum => ESC + rowNum + ';' + (1 + colOff) + 'H'
  const wrapRow = (rowNum, content, closeSrc = content, addNewline = true, caps = null) => {
    if (typeof emitRow === 'function') return emitRow(rowNum, content, closeSrc, { noNewline: !addNewline, ...(caps ?? {}) })
    const close = closeCellEscapes(closeSrc, sgrReset)
    if (!outer) {
      return rowStart(rowNum) + CLEAR_LINE + content + close + (addNewline ? '\r\n' : '')
    }
    return ESC + rowNum + ';1H' + CLEAR_LINE
      + borderCol + '\u2502' + sgrReset
      + content + close
      + ESC + rowNum + ';' + outerCols + 'H' + borderCol + '\u2502' + sgrReset
      + (addNewline ? '\r\n' : '')
  }

  let out = ''
  let rowNum = startRow ?? (rowOff + Math.max(1, rows - composer.chromeRows - composer.inputExtra + 1))

  if (composer.toastLine) {
    out += wrapRow(rowNum, composer.toastLine, composer.toastLine, true)
    rowNum += 1
  }

  const caps = outer ? { leftGutter: '\u251c', gutter: '\u2524' } : null
  if (!frame?.noRule) {
    const pack = artPackOf(pal)
    const ruleStyle = pal.border || pal.dim || ''
    const ruleChar = pack === 'atelier' ? '\u2504' : '\u2500'
    const rawRuleLabel = typeof frame?.ruleLabel === 'string' ? frame.ruleLabel : ''
    const rawRuleRight = typeof frame?.ruleRight === 'string' ? frame.ruleRight : ''
    if (rawRuleLabel || rawRuleRight) {
      const hasPreStyledLabel = /\x1b\[/.test(rawRuleLabel)
      const hasPreStyledRight = /\x1b\[/.test(rawRuleRight)
      let labelBody = ''
      let labelStyle = ''
      if (rawRuleLabel) {
        if (hasPreStyledLabel) {
          labelBody = ' ' + rawRuleLabel.trim() + ' '
        } else {
          const cleanRule = cleanTitleText(rawRuleLabel)
          if (cleanRule) {
            labelBody = pack === 'engineering'
              ? ' [' + cleanRule + '] '
              : (pack === 'atelier' ? ' \u2726\uFE0E ' + cleanRule + ' \u2726\uFE0E ' : ' ' + cleanRule + ' ')
            const roleKey = frame?.ruleLabelRole
            labelStyle = (roleKey && pal[roleKey]) || pal.steerAccent || pal.accent || pal.warning || ''
          }
        }
      }

      let rightBody = ''
      let rightStyle = ''
      if (rawRuleRight) {
        if (hasPreStyledRight) {
          rightBody = ' ' + rawRuleRight.trim() + ' '
        } else {
          const cleanRight = cleanTitleText(rawRuleRight)
          if (cleanRight) {
            rightBody = ' ' + cleanRight + ' '
            rightStyle = pal.systemMuted || pal.dim || ''
          }
        }
      }

      const leadW = columns >= 4 && labelBody ? 1 : 0
      const trailW = columns >= 4 && rightBody ? 1 : 0
      const avail = Math.max(1, columns - leadW - trailW)

      if (labelBody && rightBody) {
        if (visibleWidth(labelBody) + 1 + visibleWidth(rightBody) > avail) {
          const remForRight = avail - visibleWidth(labelBody) - 1
          if (remForRight >= 6) {
            rightBody = clipTo(rightBody, remForRight)
          } else {
            rightBody = ''
          }
        }
      }
      const actualTrailW = columns >= 4 && rightBody ? 1 : 0
      const labelBudget = Math.max(1, columns - leadW - actualTrailW - (rightBody ? visibleWidth(rightBody) + 1 : 0))
      if (labelBody && visibleWidth(labelBody) > labelBudget) {
        labelBody = clipTo(labelBody, labelBudget)
      }
      if (!labelBody && rightBody && visibleWidth(rightBody) > Math.max(1, columns - actualTrailW)) {
        rightBody = clipTo(rightBody, Math.max(1, columns - actualTrailW))
      }

      const labelW = visibleWidth(labelBody)
      const rightW = visibleWidth(rightBody)
      const midCount = Math.max(0, columns - leadW - labelW - rightW - actualTrailW)

      let ruleText = ''
      if (leadW > 0) ruleText += ruleStyle + ruleChar.repeat(leadW) + sgrReset
      if (labelBody) ruleText += labelStyle + labelBody + (sgrReset || (hasPreStyledLabel ? RESET : ''))
      if (midCount > 0) ruleText += ruleStyle + ruleChar.repeat(midCount) + sgrReset
      if (rightBody) ruleText += rightStyle + rightBody + (sgrReset || (hasPreStyledRight ? RESET : ''))
      if (actualTrailW > 0) ruleText += ruleStyle + ruleChar.repeat(actualTrailW) + sgrReset

      // A full-width rule between the transcript and the composer is a junction in
      // the frame, not a body row: caps are ┤/├, otherwise it reads as a stray line.
      out += wrapRow(rowNum, ruleText, '', true, caps)
    } else {
      out += wrapRow(rowNum, ruleStyle + ruleChar.repeat(columns) + sgrReset, '', true, caps)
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
    const isBottomTerminalRow = !hasFooter && !outer && index === composer.shownLines.length - 1
    const addNewline = !isBottomTerminalRow
    if (absIdx === 0 && line.length === 0 && placeholder) {
      const phAvail = Math.max(0, columns - visibleWidth(prefix) - 1)
      const phText = phAvail > 0 ? clipTo(placeholder, phAvail, { ellipsis: '\u2026' }) : ''
      const phStyle = pal.dim || ''
      const rowText = inputStyle + prefix + (phText ? phStyle + phText : '') + sgrReset
      out += wrapRow(rowNum, rowText, '', addNewline)
    } else {
      const rowText = inputStyle + clipTo(prefix + line, columns) + sgrReset
      out += wrapRow(rowNum, rowText, '', addNewline)
    }
    rowNum += 1
  })

  if (hasFooter) {
    const statusStyle = (pal.statusBg || pal.statusFg)
      ? ((pal.statusBg ?? '') + (pal.statusFg ?? ''))
      : (pal.status ?? '')
    const rawFooter = String(frame?.footer ?? '')
    const statusCols = outer ? columns : (columns > 20 ? columns - 1 : columns)
    const fittedStatus = visibleWidth(rawFooter) > statusCols
      ? clipTo(rawFooter, statusCols, { ellipsis: '\u2026' })
      : rawFooter
    const footerLine = statusStyle + padTo(fittedStatus, statusCols) + (outer ? sgrReset : '')
    if (outer) {
      out += wrapRow(rowNum, footerLine, '', true)
      rowNum += 1
      const bottomLine = buildOuterBottomLine(outerCols, frame, pal, sgrReset)
      out += typeof emitRow === 'function'
        ? emitRow(rowNum, bottomLine, '', { noNewline: true, raw: true })
        : ESC + rowNum + ';1H' + bottomLine
    } else {
      out += typeof emitRow === 'function'
        ? emitRow(rowNum, footerLine, '', { noNewline: true })
        : ESC + rowNum + ';1H' + CLEAR_LINE + footerLine + sgrReset
    }
  } else if (outer) {
    const bottomLine = buildOuterBottomLine(outerCols, frame, pal, sgrReset)
    out += typeof emitRow === 'function'
      ? emitRow(rowNum, bottomLine, '', { noNewline: true, raw: true })
      : ESC + rowNum + ';1H' + bottomLine
  }

  const firstInputRow = rowOff + rows - (hasFooter ? 1 : 0) - composer.inputExtra
  const defaultCursorRow = firstInputRow + composer.cursorLineOffset
  const rawCursorRow = frame?.cursorRow ? frame.cursorRow + rowOff + lead : defaultCursorRow
  const cursorRow = Math.max(1, Math.min(rowOff + rows, rawCursorRow))
  const cursorPrefix = (composer.viewStart + composer.cursorLineOffset) === 0 ? prompt : contPrompt
  const cursorColumn = frame?.cursorColumn !== undefined && frame?.cursorColumn !== null
    ? (frame.cursorColumn + colOff)
    : (Math.min(columns, visibleWidth(cursorPrefix + composer.cursorColText) + 1) + colOff)

  out += ESC + cursorRow + ';' + Math.max(1, cursorColumn) + 'H' + ESC + '?25h'
  return out
}

/** Compress a single wrapped layer block to fit within `avail` terminal rows. */
export const compressLayerBlock = (block, avail, columns) => {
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

/**
 * Wrap overlay rows and cap them so the composer is never pushed off screen.
 * Accepts either layer entry objects `[{ id, priority, lines }]` (preserving
 * bottom/high-priority layers first) or flat `string[]` (preserving bottom tail).
 */
export function computeLayerRows(rawOrEntries = [], columns, rows, chromeRows, inputExtra = 0) {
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
