// Display width, grapheme segmentation, ANSI/OSC-8 tokenization, and CJK kinsoku
// wrapping without external dependencies.
import { stripTerminalControls } from '../render/sanitize.mjs'

const GRAPHEME_SEGMENTER = new Intl.Segmenter('und', { granularity: 'grapheme' })

const WIDE = [
  [0x1100, 0x115f],
  [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693],
  [0x26a1, 0x26a1], [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5],
  [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea], [0x26f2, 0x26f3],
  [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd],
  [0x2705, 0x2705], [0x270a, 0x270b], [0x2728, 0x2728], [0x274c, 0x274c],
  [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55],
  [0x2e80, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff],
  [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f000, 0x1faff], [0x20000, 0x3fffd],
]

const ZERO = [
  [0x0000, 0x001f], [0x007f, 0x009f],
  [0x0300, 0x036f], [0x1160, 0x11ff], [0x1ab0, 0x1aff], [0x1dc0, 0x1dff],
  [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x206f], [0x20d0, 0x20ff],
  [0xd7b0, 0xd7ff], [0xfe00, 0xfe0f], [0xfe20, 0xfe2f], [0xfeff, 0xfeff],
  [0xe0100, 0xe01ef],
]

const NO_START = new Set([...'，。、；：？！…—·’”》」』】）〕〉〗｝］.,;:?!)]}'])
const NO_END = new Set([...'‘“《「『【（〔〈〖｛［([{'])
const SOFT_DELIMS = new Set(['-', '/', '|', '='])

const ANSI_SEQ_PATTERN = '\\x1b\\[[0-?]*[ -/]*[@-~]|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)'
const STRIP_ANSI_RE = new RegExp(ANSI_SEQ_PATTERN, 'g')
const ANSI_TOKEN_RE = new RegExp('(' + ANSI_SEQ_PATTERN + ')', 'g')

export function charWidth(code) {
  if (typeof code !== 'number' || !Number.isFinite(code) || code <= 0) return 0
  for (const [low, high] of ZERO) if (code >= low && code <= high) return 0
  for (const [low, high] of WIDE) if (code >= low && code <= high) return 2
  return 1
}

export function segmentGraphemes(text) {
  if (text === null || text === undefined) return []
  const str = String(text)
  if (str.length === 0) return []
  const out = []
  for (const item of GRAPHEME_SEGMENTER.segment(str)) out.push(item.segment)
  return out
}

function isEmojiSymbolBlock(code) {
  return (code >= 0x2300 && code <= 0x23ff)
    || (code >= 0x2600 && code <= 0x27bf)
    || (code >= 0x2b00 && code <= 0x2bff)
    || (code >= 0x1f000 && code <= 0x1faff)
}

export function graphemeWidth(segment, columnOffset = 0, tabWidth = 8) {
  const seg = typeof segment === 'string' ? segment : String(segment?.segment ?? '')
  if (seg.length === 0) return 0
  if (seg === '\t') {
    const tw = Number.isFinite(tabWidth) && tabWidth > 0 ? tabWidth : 8
    const col = Number.isFinite(columnOffset) && columnOffset >= 0 ? columnOffset : 0
    return tw - (col % tw)
  }
  if (seg === '\n' || seg === '\r' || seg === '\r\n') return 0
  if (seg.length === 1) {
    const c = seg.charCodeAt(0)
    if (c >= 0x20 && c <= 0x7e) return 1
    return charWidth(c)
  }

  const codes = []
  for (const ch of seg) codes.push(ch.codePointAt(0))
  let hasNonZero = false
  let firstNonZero = 0
  let hasVs15 = false
  let hasVs16 = false
  let hasZwj = false
  let hasModifier = false
  for (const code of codes) {
    if (code === 0xfe0e) hasVs15 = true
    else if (code === 0xfe0f) hasVs16 = true
    else if (code === 0x200d) hasZwj = true
    else if (code >= 0x1f3fb && code <= 0x1f3ff) hasModifier = true
    if (!hasNonZero && charWidth(code) > 0) {
      hasNonZero = true
      firstNonZero = code
    }
  }
  if (!hasNonZero) return 0
  if (hasVs16 || hasZwj || hasModifier) return 2
  if (hasVs15) {
    return firstNonZero >= 0x2e80 && !isEmojiSymbolBlock(firstNonZero) ? 2 : 1
  }
  return charWidth(firstNonZero)
}

function isPureSgrReset(raw) {
  const params = raw.slice(2, -1)
  if (params === '') return true
  const parts = params.split(';')
  for (const part of parts) {
    if (!/^0*$/.test(part)) return false
  }
  return true
}

function parseOsc8Uri(raw) {
  const body = raw.endsWith('\x07') ? raw.slice(4, -1) : raw.slice(4, -2)
  const sep = body.indexOf(';')
  return sep === -1 ? '' : body.slice(sep + 1)
}

export function tokenizeAnsi(text) {
  if (text === null || text === undefined) return []
  const str = String(text)
  if (str.length === 0) return []
  if (!str.includes('\x1b')) return [{ type: 'text', raw: str }]
  const tokens = []
  ANSI_TOKEN_RE.lastIndex = 0
  let last = 0
  let match
  while ((match = ANSI_TOKEN_RE.exec(str)) !== null) {
    if (match.index > last) tokens.push({ type: 'text', raw: str.slice(last, match.index) })
    const raw = match[0]
    const isOsc8 = raw.startsWith('\x1b]8;') && raw.indexOf(';', 4) !== -1
    const isSgr = !raw.startsWith('\x1b]') && raw.startsWith('\x1b[') && raw.endsWith('m')
    const osc8Uri = isOsc8 ? parseOsc8Uri(raw) : undefined
    const isReset = isSgr ? isPureSgrReset(raw) : false
    tokens.push({ type: 'ansi', raw, isSgr, isReset, isOsc8, osc8Uri })
    last = match.index + raw.length
  }
  if (last < str.length) tokens.push({ type: 'text', raw: str.slice(last) })
  return tokens
}

export function stripAnsi(text) {
  if (text === null || text === undefined) return ''
  return String(text).replace(STRIP_ANSI_RE, '')
}

export function visibleWidth(text) {
  const plain = stripAnsi(text)
  if (plain.length === 0) return 0
  let width = 0
  for (const item of GRAPHEME_SEGMENTER.segment(plain)) width += graphemeWidth(item.segment, width)
  return width
}

function applySgrToState(sgrState, raw) {
  const params = raw.slice(2, -1)
  if (params === '') return ''
  const parts = params.split(';')
  let lastReset = -1
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i]
    if (p === '38' || p === '48' || p === '58') {
      if (parts[i + 1] === '5') { i += 2; continue }
      if (parts[i + 1] === '2') { i += 4; continue }
    }
    if (/^0*$/.test(p)) lastReset = i
  }
  if (lastReset === -1) return sgrState + raw
  const tail = parts.slice(lastReset + 1).filter(Boolean)
  return tail.length > 0 ? '\x1b[' + tail.join(';') + 'm' : ''
}

function updateStyleState(state, token) {
  if (token.isOsc8) {
    state.osc8 = token.osc8Uri ? token.raw : ''
  } else if (token.isSgr) {
    state.sgr = applySgrToState(state.sgr, token.raw)
  }
}

function isWhitespace(seg) {
  return seg === ' ' || seg === '\t'
}

function isAsciiWord(seg) {
  return seg.length === 1 && ((seg >= 'A' && seg <= 'Z') || (seg >= 'a' && seg <= 'z') || (seg >= '0' && seg <= '9') || seg === '_')
}

function isKinsokuLegal(graphemes, i) {
  return !NO_START.has(graphemes[i].raw) && !NO_END.has(graphemes[i - 1].raw)
}

function isSoftDelimAfter(graphemes, i) {
  const prev = graphemes[i - 1].raw
  if (SOFT_DELIMS.has(prev)) return true
  if (prev === '.' && i < graphemes.length) {
    const next = graphemes[i].raw
    if (next.length === 1 && ((next >= 'A' && next <= 'Z') || (next >= 'a' && next <= 'z') || next === '/')) return true
  }
  return false
}

function chooseBreakIndex(graphemes, start, greedyEnd) {
  const prev = graphemes[greedyEnd - 1].raw
  const next = graphemes[greedyEnd].raw
  if (isKinsokuLegal(graphemes, greedyEnd) && !(isAsciiWord(prev) && isAsciiWord(next))) {
    return greedyEnd
  }
  // Local CJK kinsoku push-down: when greedyEnd is not inside an ASCII word,
  // prefer pulling/pushing adjacent non-ASCII-word graphemes near greedyEnd
  // before backtracking to earlier whitespace/delimiters (e.g. leading "1. ").
  if (!isAsciiWord(prev)) {
    for (
      let i = greedyEnd - 1;
      i > start && !isAsciiWord(graphemes[i].raw) && !isWhitespace(graphemes[i].raw) && !isSoftDelimAfter(graphemes, i + 1);
      i -= 1
    ) {
      if (isKinsokuLegal(graphemes, i)) return i
    }
  }
  // Tier 1: whitespace
  for (let i = greedyEnd; i > start; i -= 1) {
    if (isWhitespace(graphemes[i - 1].raw) && isKinsokuLegal(graphemes, i)) return i
  }
  // Tier 2: soft delimiters (-, /, |, =, or . before [A-Za-z/])
  for (let i = greedyEnd; i > start; i -= 1) {
    if (isSoftDelimAfter(graphemes, i) && isKinsokuLegal(graphemes, i)) return i
  }
  // Tier 3: non-mid-word boundary obeying kinsoku
  for (let i = greedyEnd; i > start; i -= 1) {
    if (!(isAsciiWord(graphemes[i - 1].raw) && isAsciiWord(graphemes[i].raw)) && isKinsokuLegal(graphemes, i)) {
      return i
    }
  }
  // Tier 4: any kinsoku-legal boundary
  for (let i = greedyEnd; i > start; i -= 1) {
    if (isKinsokuLegal(graphemes, i)) return i
  }
  // Tier 5: hard fallback to guarantee progress
  return greedyEnd
}

/**
 * Split by display width, preserving active SGR & OSC 8 state across wrapped
 * lines while respecting CJK kinsoku and soft-wrap break opportunities.
 */
export function wrap(text, columns, indent = 0, _options = {}) {
  const source = text === null || text === undefined ? '' : String(text)
  if (!(columns > 0) || source.length === 0) return ['']
  const safeIndent = Number.isFinite(indent) ? indent : 0
  const continuation = Math.max(1, columns - safeIndent)

  const tokens = tokenizeAnsi(source)
  const graphemes = []
  let pendingPrefix = ''
  for (const token of tokens) {
    if (token.type === 'ansi') {
      const closesStyle = (token.isSgr && token.isReset) || (token.isOsc8 && token.osc8Uri === '')
      if (closesStyle && graphemes.length > 0 && pendingPrefix.length === 0) {
        graphemes[graphemes.length - 1].suffixTokens.push(token)
      } else {
        pendingPrefix += token.raw
        if (!graphemes._pendingTokens) graphemes._pendingTokens = []
        graphemes._pendingTokens.push(token)
      }
    } else {
      const segs = segmentGraphemes(token.raw)
      for (const seg of segs) {
        graphemes.push({
          raw: seg,
          prefix: pendingPrefix,
          prefixTokens: graphemes._pendingTokens ?? [],
          suffixTokens: [],
        })
        pendingPrefix = ''
        graphemes._pendingTokens = null
      }
    }
  }

  if (graphemes.length === 0) return [source]

  const lines = []
  const style = { sgr: '', osc8: '' }
  let start = 0

  while (start < graphemes.length) {
    const limit = lines.length === 0 ? columns : continuation
    let col = 0
    let end = start

    while (end < graphemes.length) {
      const gw = graphemeWidth(graphemes[end].raw, col)
      if (end > start && col + gw > limit) break
      col += gw
      end += 1
      if (col >= limit && end < graphemes.length && graphemeWidth(graphemes[end].raw, col) > 0) break
    }

    const split = end < graphemes.length ? chooseBreakIndex(graphemes, start, end) : end
    let line = (lines.length > 0 ? style.osc8 + style.sgr : '')

    for (let i = start; i < split; i += 1) {
      const g = graphemes[i]
      if (g.prefix) {
        line += g.prefix
        for (const t of g.prefixTokens) updateStyleState(style, t)
      }
      line += g.raw
      for (const t of g.suffixTokens) {
        line += t.raw
        updateStyleState(style, t)
      }
    }

    if (split < graphemes.length) {
      if (style.osc8) line += '\x1b]8;;\x07'
      if (style.sgr) line += '\x1b[0m'
    } else if (pendingPrefix) {
      line += pendingPrefix
    }

    lines.push(line)
    start = split
  }

  return lines
}

export function clipTo(text, columns, { ellipsis = '' } = {}) {
  if (!(columns > 0)) return ''
  const str = text === null || text === undefined ? '' : String(text)
  if (str.length === 0) return ''

  const ell = ellipsis === null || ellipsis === undefined ? '' : String(ellipsis)
  const ellWidth = ell.length > 0 ? visibleWidth(ell) : 0
  const budget = ellWidth <= columns ? columns - ellWidth : columns

  const tokens = tokenizeAnsi(str)
  const style = { sgr: '', osc8: '' }
  let out = ''
  let width = 0
  let pastBudget = false
  let exceeded = false

  for (const token of tokens) {
    if (token.type === 'ansi') {
      if (!pastBudget) {
        out += token.raw
        updateStyleState(style, token)
      }
      continue
    }
    for (const item of GRAPHEME_SEGMENTER.segment(token.raw)) {
      const seg = item.segment
      const gw = graphemeWidth(seg, width)
      if (!pastBudget) {
        if (width + gw <= budget) {
          out += seg
          width += gw
          continue
        }
        pastBudget = true
      }
      if (width + gw > columns) {
        exceeded = true
        break
      }
      width += gw
    }
    if (exceeded) break
  }

  if (!exceeded) return str

  if (style.osc8) out += '\x1b]8;;\x07'
  if (ellWidth <= columns && ell) out += ell
  if (style.sgr) out += '\x1b[0m'
  return out
}

export function clipWithEllipsis(text, maxCols, ellipsis = '\u2026') {
  return clipTo(text, maxCols, { ellipsis })
}

export function clipFlat(text, maxCols, ellipsis = '\u2026') {
  const clean = stripTerminalControls(text, { preserveNewlines: false }).replace(/\s+/g, ' ').trim()
  return clipWithEllipsis(clean, maxCols, ellipsis)
}

export function clipTailTo(text, maxCols, ellipsis = '\u2026') {
  if (!(maxCols > 0)) return ''
  const str = text === null || text === undefined ? '' : String(text)
  if (str.length === 0) return ''
  if (visibleWidth(str) <= maxCols) return str

  const ell = ellipsis === null || ellipsis === undefined ? '' : String(ellipsis)
  const ellWidth = visibleWidth(ell)
  if (ellWidth > maxCols) return clipTo(ell, maxCols)
  const budget = maxCols - ellWidth

  const tokens = tokenizeAnsi(str)
  const entries = []
  for (const token of tokens) {
    if (token.type === 'ansi') {
      entries.push({ type: 'ansi', token })
    } else {
      for (const item of GRAPHEME_SEGMENTER.segment(token.raw)) {
        entries.push({ type: 'grapheme', raw: item.segment, gw: graphemeWidth(item.segment, 0) })
      }
    }
  }

  let acc = 0
  let firstKept = -1
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry.type === 'ansi') continue
    if (acc + entry.gw > budget) break
    acc += entry.gw
    firstKept = i
  }

  if (firstKept === -1) return ell

  const style = { sgr: '', osc8: '' }
  for (let i = 0; i < firstKept; i += 1) {
    const entry = entries[i]
    if (entry.type === 'ansi') updateStyleState(style, entry.token)
  }

  let out = ell + style.osc8 + style.sgr
  for (let i = firstKept; i < entries.length; i += 1) {
    const entry = entries[i]
    if (entry.type === 'ansi') {
      out += entry.token.raw
      updateStyleState(style, entry.token)
    } else {
      out += entry.raw
    }
  }

  if (style.osc8) out += '\x1b]8;;\x07'
  if (style.sgr) out += '\x1b[0m'
  return out
}

/** Pad to a display width using the same width table, or clip when it is wider. */
export function padTo(text, width, align = 'left') {
  if (!(width > 0)) return ''
  const str = text === null || text === undefined ? '' : String(text)
  const visible = visibleWidth(str)
  if (visible === width) return str
  if (visible > width) return clipTo(str, width)
  const diff = width - visible
  if (align === 'right') return ' '.repeat(diff) + str
  if (align === 'center') {
    const left = Math.floor(diff / 2)
    return ' '.repeat(left) + str + ' '.repeat(diff - left)
  }
  return str + ' '.repeat(diff)
}

const escapeRegExp = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Case-insensitively highlight all occurrences of `query` inside ANSI-styled
 * text while preserving active SGR styles, OSC 8 hyperlinks, and visibleWidth.
 */
export function highlightAnsi(text, query, { highlight = '', reset = '\x1b[0m' } = {}) {
  if (text === null || text === undefined) return ''
  const str = String(text)
  const q = typeof query === 'string' ? query : ''
  if (!q || !highlight || !reset || str.length === 0) return str

  const tokens = tokenizeAnsi(str)
  let plain = ''
  for (const token of tokens) {
    if (token.type === 'text') plain += token.raw
  }
  if (plain.length === 0) return str

  const re = new RegExp(escapeRegExp(q), 'giu')
  const matches = []
  let m
  while ((m = re.exec(plain)) !== null) {
    if (m[0].length === 0) break
    matches.push({ start: m.index, end: m.index + m[0].length })
  }
  if (matches.length === 0) return str

  const style = { sgr: '', osc8: '' }
  let out = ''
  let pos = 0
  let matchIdx = 0

  for (const token of tokens) {
    if (token.type === 'ansi') {
      out += token.raw
      updateStyleState(style, token)
      continue
    }
    const tStart = pos
    const tEnd = pos + token.raw.length
    let cur = tStart
    while (matchIdx < matches.length && matches[matchIdx].end <= tStart) matchIdx += 1
    while (cur < tEnd) {
      if (matchIdx < matches.length && matches[matchIdx].start < tEnd) {
        const hit = matches[matchIdx]
        if (hit.start > cur) {
          out += token.raw.slice(cur - tStart, hit.start - tStart)
          cur = hit.start
        }
        const sliceEnd = Math.min(tEnd, hit.end)
        const slice = token.raw.slice(cur - tStart, sliceEnd - tStart)
        out += highlight + slice + reset + style.sgr
        cur = sliceEnd
        if (cur >= hit.end) matchIdx += 1
      } else {
        out += token.raw.slice(cur - tStart)
        cur = tEnd
      }
    }
    pos = tEnd
  }

  return out
}
