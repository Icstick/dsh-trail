// Unified streaming & committed Markdown renderer for assistant prose:
// fenced code blocks (no right/bottom border), headings, nested lists,
// blockquotes, horizontal rules, CJK-aligned tables, inline styles & safe OSC 8.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { highlightCodeLine } from './syntax.mjs'
import { isDiffLanguage, renderDiffBlock } from './diff.mjs'
import { clipTo, padTo, visibleWidth, wrap } from './width.mjs'
import { artPackOf } from './art-pack.mjs'

const FENCE_OPEN = /^\s*(\u0060{3,}|~{3,})(.*)$/
const HEADING = /^(#{1,6})\s+(.*)$/
const BULLET = /^(\s*)([-*+])\s+(.*)$/
const ORDERED = /^(\s*)(\d+[.)])\s+(.*)$/
const QUOTE = /^\s*(>+)\s?(.*)$/
const HR = /^\s*(?:(-{3,})|(\*{3,})|(_{3,}))\s*$/
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_SEP = /^\s*\|(?:\s*:?-{1,}:?\s*\|)+\s*$/

const isSafeHttpUrl = rawUrl => {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed || /[\x00-\x1f\x7f\x80-\x9f\x07\x1b]/.test(trimmed)) return null
  if (stripTerminalControls(trimmed, { preserveNewlines: false }) !== trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return trimmed
  } catch {
    return null
  }
}

const findClosing = (str, marker, from) => {
  let i = from
  while (i < str.length) {
    if (str[i] === '\\' && i + 1 < str.length) { i += 2; continue }
    if (str.startsWith(marker, i)) return i
    i += 1
  }
  return -1
}

const findClosingParen = (str, from) => {
  let depth = 1
  for (let i = from; i < str.length; i += 1) {
    if (str[i] === '\\' && i + 1 < str.length) { i += 1; continue }
    if (str[i] === '(') depth += 1
    else if (str[i] === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

const CHROMATIC_SGR_RE = /\x1b\[[0-9;]*(?:3[0-7]|9[0-7]|38;[25];)[0-9;]*m/

const isChromaticPalette = palette =>
  Boolean(palette?.reset) && CHROMATIC_SGR_RE.test(palette?.accent || palette?.heading || '')

const extractHeadingFg = heading => {
  if (typeof heading !== 'string' || !heading) return ''
  return heading.replace(/\x1b\[([0-9;]*)m/g, (_, params) => {
    const parts = params.split(';')
    const kept = []
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i]
      if ((p === '38' || p === '48') && parts[i + 1] === '2' && i + 4 < parts.length) {
        kept.push(parts[i], parts[i + 1], parts[i + 2], parts[i + 3], parts[i + 4])
        i += 4
        continue
      }
      if ((p === '38' || p === '48') && parts[i + 1] === '5' && i + 2 < parts.length) {
        kept.push(parts[i], parts[i + 1], parts[i + 2])
        i += 2
        continue
      }
      if (p !== '' && p !== '1') kept.push(p)
    }
    return kept.length > 0 ? '\x1b[' + kept.join(';') + 'm' : ''
  })
}

function renderInline(text, palette, { osc8 = true, baseColor = '', attrs = {} } = {}) {
  const str = String(text ?? '')
  const noColor = Boolean(palette && !palette.reset)
  const reset = palette?.reset ?? '\x1b[0m'
  const allowSgr = !noColor
  const allowOsc8 = osc8 !== false && !noColor
  const isChromatic = isChromaticPalette(palette)
  const inlineCodeCol = allowSgr ? (palette?.inlineCode || '') : ''
  const linkCol = allowSgr ? (palette?.link || '') : ''
  const boldFg = allowSgr && isChromatic ? extractHeadingFg(palette?.heading) : ''
  const italicFg = allowSgr && isChromatic ? (palette?.quoteText || '') : ''
  const activeAttrs = allowSgr
    ? (attrs.bold ? '\x1b[1m' : '') + (attrs.italic ? '\x1b[3m' : '') + (attrs.strike ? '\x1b[9m' : '')
    : ''
  const restore = baseColor + activeAttrs
  const sgrWrap = (openCodes, closeCodes, inner) => (
    allowSgr && openCodes.length > 0
      ? '\x1b[' + openCodes.join(';') + 'm' + inner + '\x1b[' + closeCodes.join(';') + 'm'
      : inner
  )

  let out = ''
  let i = 0
  while (i < str.length) {
    if (str[i] === '\\' && i + 1 < str.length && /[\\`*_{}[\]()#+\-.!~|]/.test(str[i + 1])) {
      out += str[i + 1]
      i += 2
      continue
    }

    if (str[i] === '`') {
      const end = str.indexOf('`', i + 1)
      if (end > i + 1) {
        const code = str.slice(i + 1, end)
        out += inlineCodeCol
          ? (isChromatic && palette?.codeSurface ? palette.codeSurface : '') + inlineCodeCol + code + reset + restore
          : '`' + code + '`'
        i = end + 1
        continue
      }
    }

    if (str[i] === '[') {
      const closeBracket = str.indexOf(']', i + 1)
      if (closeBracket > i + 1 && str[closeBracket + 1] === '(') {
        const closeParen = findClosingParen(str, closeBracket + 2)
        if (closeParen !== -1) {
          const rawLabel = str.slice(i + 1, closeBracket)
          const rawUrl = str.slice(closeBracket + 2, closeParen)
          const safeUrl = isSafeHttpUrl(rawUrl)
          if (!safeUrl) {
            out += str.slice(i, closeParen + 1)
          } else if (!allowOsc8) {
            const label = renderInline(rawLabel, palette, { osc8: false, baseColor, attrs })
            out += label === safeUrl ? safeUrl : label + ' (' + safeUrl + ')'
          } else {
            const label = renderInline(rawLabel, palette, { osc8: false, baseColor, attrs })
            const colored = linkCol ? linkCol + label + reset + restore : label
            out += '\x1b]8;;' + safeUrl + '\x07' + colored + '\x1b]8;;\x07'
          }
          i = closeParen + 1
          continue
        }
      }
    }

    if (str.startsWith('***', i)) {
      const end = findClosing(str, '***', i + 3)
      if (end > i + 3) {
        const open = []
        const close = []
        if (!attrs.bold) { open.push('1'); close.push('22') }
        if (!attrs.italic) { open.push('3'); close.push('23') }
        const inner = renderInline(str.slice(i + 3, end), palette, { osc8, baseColor, attrs: { ...attrs, bold: true, italic: true } })
        const wrapped = sgrWrap(open, close, inner)
        out += open.length > 0 && isChromatic && boldFg
          ? boldFg + wrapped + reset + restore
          : wrapped
        i = end + 3
        continue
      }
    }

    if (str.startsWith('**', i)) {
      const end = findClosing(str, '**', i + 2)
      if (end > i + 2) {
        const inner = renderInline(str.slice(i + 2, end), palette, { osc8, baseColor, attrs: { ...attrs, bold: true } })
        if (!attrs.bold) {
          const wrapped = sgrWrap(['1'], ['22'], inner)
          out += isChromatic && boldFg ? boldFg + wrapped + reset + restore : wrapped
        } else {
          out += inner
        }
        i = end + 2
        continue
      }
    }

    if (str[i] === '*') {
      const end = findClosing(str, '*', i + 1)
      if (end > i + 1) {
        const inner = renderInline(str.slice(i + 1, end), palette, { osc8, baseColor, attrs: { ...attrs, italic: true } })
        if (!attrs.italic) {
          const wrapped = sgrWrap(['3'], ['23'], inner)
          out += isChromatic && italicFg ? italicFg + wrapped + reset + restore : wrapped
        } else {
          out += inner
        }
        i = end + 1
        continue
      }
    }

    if (str.startsWith('~~', i)) {
      const end = findClosing(str, '~~', i + 2)
      if (end > i + 2) {
        const inner = renderInline(str.slice(i + 2, end), palette, { osc8, baseColor, attrs: { ...attrs, strike: true } })
        out += !attrs.strike ? sgrWrap(['9'], ['29'], inner) : inner
        i = end + 2
        continue
      }
    }

    out += str[i]
    i += 1
  }
  return out
}

const splitPipeCells = row => {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells = []
  let cur = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|'
      i += 1
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += trimmed[i]
    }
  }
  cells.push(cur.trim())
  return cells
}

const parseAlignments = sepRow => splitPipeCells(sepRow).map(cell => {
  if (cell.startsWith(':') && cell.endsWith(':')) return 'center'
  if (cell.endsWith(':')) return 'right'
  return 'left'
})

function renderTable(rawRows, sepRow, width, palette, osc8) {
  const aligns = parseAlignments(sepRow)
  const colCount = aligns.length
  const reset = palette?.reset || ''
  const borderCol = reset && palette?.border ? palette.border : ''
  const headCol = reset && palette?.heading ? palette.heading : ''
  const bodyCol = reset ? (palette?.assistantText || palette?.assistant || '') : ''

  const normalizeRow = (cells, baseColor) => {
    const out = []
    for (let c = 0; c < colCount; c += 1) {
      out.push(renderInline(cells[c] ?? '', palette, { osc8, baseColor }))
    }
    return out
  }

  const parsedRows = rawRows.map((row, idx) =>
    normalizeRow(splitPipeCells(row), idx === 0 ? headCol : bodyCol))

  const colWidths = Array(colCount).fill(1)
  for (const row of parsedRows) {
    for (let c = 0; c < colCount; c += 1) {
      colWidths[c] = Math.max(colWidths[c], visibleWidth(row[c]))
    }
  }

  const paintBorder = text => (borderCol ? borderCol + text + reset : text)

  if (width > 0) {
    const overhead = 3 * colCount + 1
    if (width < overhead + colCount) {
      const sep = paintBorder('\u2502')
      const out = []
      parsedRows.forEach((cells, rowIdx) => {
        const colStyle = rowIdx === 0 ? headCol : bodyCol
        const joined = cells.map(c => (colStyle ? colStyle + c + reset : c)).join(' ' + sep + ' ')
        const rowLine = clipTo(joined, width)
        out.push({ line: rowLine, kind: 'table', meta: { part: rowIdx === 0 ? 'header' : 'row' } })
        if (rowIdx === 0 && width >= 3) {
          const ruleLen = Math.min(width, Math.max(1, visibleWidth(rowLine)))
          out.push({ line: paintBorder('\u2500'.repeat(ruleLen)), kind: 'table', meta: { part: 'border' } })
        }
      })
      return out
    }
    const budget = width - overhead
    const minCol = budget >= colCount * 4 ? 4 : budget >= colCount * 2 ? 2 : 1
    let total = colWidths.reduce((a, b) => a + b, 0)
    while (total > budget) {
      let maxIdx = -1
      let maxVal = minCol
      for (let c = 0; c < colCount; c += 1) {
        if (colWidths[c] > maxVal) {
          maxVal = colWidths[c]
          maxIdx = c
        }
      }
      if (maxIdx === -1) break
      colWidths[maxIdx] -= 1
      total -= 1
    }
  }

  const pipe = paintBorder('\u2502')
  const fitRow = line => (width > 0 && visibleWidth(line) > width ? clipTo(line, width) : line)
  const out = []

  out.push({
    line: fitRow(paintBorder('\u250c\u2500' + colWidths.map(w => '\u2500'.repeat(w)).join('\u2500\u252c\u2500') + '\u2500\u2510')),
    kind: 'table',
    meta: { part: 'border' },
  })

  parsedRows.forEach((cells, rowIdx) => {
    const wrappedCells = cells.map((cell, c) => wrap(cell, colWidths[c]))
    const rowHeight = Math.max(1, ...wrappedCells.map(w => w.length))
    const colStyle = rowIdx === 0 ? headCol : bodyCol
    for (let sub = 0; sub < rowHeight; sub += 1) {
      const rendered = colWidths.map((w, c) => {
        const padded = padTo(wrappedCells[c][sub] ?? '', w, aligns[c])
        return colStyle ? colStyle + padded + reset : padded
      })
      out.push({
        line: fitRow(pipe + ' ' + rendered.join(' ' + pipe + ' ') + ' ' + pipe),
        kind: 'table',
        meta: { part: rowIdx === 0 ? 'header' : 'row' },
      })
    }
    if (rowIdx === 0) {
      out.push({
        line: fitRow(paintBorder('\u251c\u2500' + colWidths.map(w => '\u2500'.repeat(w)).join('\u2500\u253c\u2500') + '\u2500\u2524')),
        kind: 'table',
        meta: { part: 'border' },
      })
    }
  })

  out.push({
    line: fitRow(paintBorder('\u2514\u2500' + colWidths.map(w => '\u2500'.repeat(w)).join('\u2500\u2534\u2500') + '\u2500\u2518')),
    kind: 'table',
    meta: { part: 'border' },
  })
  return out
}

/**
 * @param text one assistant text block
 * @param options { width, palette, streaming, osc8, syntaxHighlight, codeBlockPrefix }
 * @returns {{ line: string, kind: 'text'|'code'|'heading'|'list'|'quote'|'hr'|'table', meta: object }[]}
 */
export function markdownLines(text, options = {}) {
  const {
    width = 0,
    palette = null,
    streaming = false,
    osc8 = true,
    syntaxHighlight = true,
    codeBlockPrefix = true,
    codeBlockNumbers = false,
    codeBlockCounter = null,
    codeBlockStart = 1,
  } = options && typeof options === 'object' ? options : {}

  const clean = stripTerminalControls(String(text ?? ''), { preserveNewlines: true })
  const lines = clean.split('\n')
  const out = []
  const reset = palette?.reset || ''
  const isChromatic = isChromaticPalette(palette)
  const baseBody = reset ? (palette?.assistantText || palette?.assistant || '') : ''

  let fenced = false
  let fenceChar = ''
  let fenceLen = 0
  let fenceLabel = 'code'
  let syntaxState = null
  // Diff blocks are buffered: the emphasis needs the neighbouring line, which a
  // line-at-a-time highlighter never sees.
  let diffBuffer = null
  let blockCount = codeBlockCounter && typeof codeBlockCounter.value === 'number'
    ? codeBlockCounter.value
    : (Number.isFinite(codeBlockStart) ? codeBlockStart - 1 : 0)

  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx]

    if (fenced) {
      const closeRe = new RegExp('^\\s*' + fenceChar + '{' + fenceLen + ',}\\s*$')
      if (closeRe.test(raw)) {
        if (diffBuffer) {
          out.push(...renderDiffBlock(diffBuffer, {
            palette,
            codeBlockPrefix,
            blockIndex: blockCount,
          }))
          diffBuffer = null
        }
        fenced = false
        fenceChar = ''
        fenceLen = 0
        syntaxState = null
        continue
      }
      if (isDiffLanguage(fenceLabel)) {
        if (!diffBuffer) diffBuffer = []
        diffBuffer.push(raw)
        continue
      }
      const hi = highlightCodeLine(raw, fenceLabel, palette, { enabled: syntaxHighlight, state: syntaxState })
      syntaxState = hi.state
      const codeCol = reset ? (palette?.codeText || '') : ''
      const surfaceCol = reset ? (palette?.codeSurface || '') : ''
      const gutterCol = reset ? (palette?.codeGutter || '') : ''
      const bodyPrefix = codeBlockPrefix !== false
        ? (gutterCol ? gutterCol + '\u258e' + reset + surfaceCol + codeCol + ' ' : codeCol + '\u258e ')
        : codeCol
      let codeLine = hi.line
      if (reset && (surfaceCol || codeCol || hi.line !== raw || (codeBlockPrefix !== false && gutterCol))) {
        codeLine = surfaceCol + bodyPrefix + hi.line + reset
      } else {
        codeLine = (codeBlockPrefix !== false ? '\u258e ' : '') + hi.line
      }
      out.push({ line: codeLine, kind: 'code', meta: { lang: fenceLabel, codeHeader: false, blockIndex: blockCount } })
      continue
    }

    const open = raw.match(FENCE_OPEN)
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fenced = true
      fenceChar = open[1][0]
      fenceLen = open[1].length
      const langMatch = open[2].trim().match(/^([^\s`~]+)/)
      fenceLabel = langMatch ? langMatch[1] : 'code'
      syntaxState = null
      blockCount += 1
      if (codeBlockCounter && typeof codeBlockCounter === 'object') codeBlockCounter.value = blockCount
      const pack = artPackOf(palette)
      const codePrefix = pack === 'engineering'
        ? '\u2500\u2500 [CODE] \u2500\u2500 '
        : (pack === 'atelier' ? '\u2500\u2500 \u2726\uFE0E \u2500\u2500 ' : '\u2500\u2500 ')
      const header = codeBlockNumbers
        ? codePrefix + fenceLabel + ' \u00b7 #' + blockCount + ' \u2500\u2500'
        : codePrefix + fenceLabel + ' \u2500\u2500'
      const headerCol = reset ? (palette?.codeHeader || '') : ''
      out.push({
        line: headerCol ? headerCol + header + reset : header,
        kind: 'code',
        meta: { codeHeader: true, lang: fenceLabel, blockIndex: blockCount },
      })
      continue
    }

    const heading = raw.match(HEADING)
    if (heading) {
      const level = heading[1].length
      const pack = artPackOf(palette)
      const hCol = reset
        ? (level === 1 ? (palette?.heading || '') : level === 2 ? (palette?.accent || palette?.heading || '') : (palette?.bold || ''))
        : ''
      const hPrefix = pack === 'engineering'
        ? (level === 1 ? '\u25a0 ' : level === 2 ? '\u25b8 ' : '')
        : (pack === 'atelier' ? (level === 1 ? '\u2726\uFE0E ' : level === 2 ? '\u25c8 ' : '\u25b8 ') : '')
      out.push({
        line: (hPrefix ? (hCol ? hCol + hPrefix + reset + hCol : hPrefix) : '') + renderInline(heading[2].trim(), palette, { osc8, baseColor: hCol }),
        kind: 'heading',
        meta: { level },
      })
      continue
    }

    if (HR.test(raw)) {
      const pack = artPackOf(palette)
      const ruleLen = width > 0 ? Math.max(8, Math.min(width - 4, 48)) : 24
      let hrLine = '\u2500'.repeat(ruleLen)
      if (pack === 'engineering') {
        hrLine = '\u2501'.repeat(ruleLen)
      } else if (pack === 'atelier') {
        const side = Math.max(2, Math.floor((ruleLen - 3) / 2))
        hrLine = '\u2500'.repeat(side) + ' \u2726\uFE0E ' + '\u2500'.repeat(side)
      }
      out.push({ line: hrLine, kind: 'hr', meta: {} })
      continue
    }

    if (TABLE_ROW.test(raw) && idx + 1 < lines.length && TABLE_SEP.test(lines[idx + 1])) {
      const tableRows = [raw]
      const sepRow = lines[idx + 1]
      let endIdx = idx + 1
      while (endIdx + 1 < lines.length && TABLE_ROW.test(lines[endIdx + 1])) {
        endIdx += 1
        tableRows.push(lines[endIdx])
      }
      out.push(...renderTable(tableRows, sepRow, width, palette, osc8))
      idx = endIdx
      continue
    }

    if (streaming && idx === lines.length - 1 && TABLE_ROW.test(raw)) {
      out.push({ line: renderInline(raw, palette, { osc8, baseColor: baseBody }), kind: 'text', meta: {} })
      continue
    }

    const quote = raw.match(QUOTE)
    if (quote) {
      const depth = quote[1].length
      const qBar = reset ? (palette?.quoteBar || '') : ''
      const qText = reset ? (palette?.quoteText || '') : ''
      const barUnit = qBar ? qBar + '\u258e ' + reset : '\u258e '
      const body = renderInline(quote[2], palette, { osc8, baseColor: qText })
      const needsReset = Boolean(reset && (qBar || qText || body.includes('\x1b[')))
      const rawLine = barUnit.repeat(depth) + (qText || '') + body
      const line = needsReset && !rawLine.endsWith(reset) ? rawLine + reset : rawLine
      out.push({ line, kind: 'quote', meta: { depth } })
      continue
    }

    const bullet = raw.match(BULLET)
    if (bullet) {
      const depth = Math.floor(bullet[1].length / 2)
      const glyph = depth === 0 ? '\u2022' : depth === 1 ? '\u25e6' : '\u25aa'
      const body = renderInline(bullet[3], palette, { osc8, baseColor: baseBody })
      const markerCol = reset && isChromatic
        ? (depth === 0 ? palette.accent : (palette.info || palette.accent))
        : ''
      const marker = markerCol ? markerCol + glyph + reset + (baseBody || '') : glyph
      out.push({ line: bullet[1] + marker + ' ' + body, kind: 'list', meta: { ordered: false, depth } })
      continue
    }

    const ordered = raw.match(ORDERED)
    if (ordered) {
      const depth = Math.floor(ordered[1].length / 2)
      const body = renderInline(ordered[3], palette, { osc8, baseColor: baseBody })
      const markerCol = reset && isChromatic
        ? (depth === 0 ? palette.accent : (palette.info || palette.accent))
        : ''
      const marker = markerCol ? markerCol + ordered[2] + reset + (baseBody || '') : ordered[2]
      out.push({ line: ordered[1] + marker + ' ' + body, kind: 'list', meta: { ordered: true } })
      continue
    }

    out.push({ line: renderInline(raw, palette, { osc8, baseColor: baseBody }), kind: 'text', meta: {} })
  }

  // An unterminated fence at the end of a streaming chunk still has to show what
  // arrived — the emphasis pairs simply wait for their partner on the next frame.
  if (diffBuffer) {
    out.push(...renderDiffBlock(diffBuffer, { palette, codeBlockPrefix, blockIndex: blockCount }))
    diffBuffer = null
  }

  return out
}

export const renderAssistantMarkdown = markdownLines
