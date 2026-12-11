// Zero-dependency opaque-box assertion helpers for dsh-trail E2E tests.
import assert from 'node:assert/strict'

const SELECTOR = '\uFE0E'
const RISKY_GLYPHS = ['\u2699', '\u2696', '\u2726', '\u2716']

const ANSI_SEQ_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
const OSC52_RE = /\x1b\]52;([^;]*);([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/g

const GRAPHEME_SEGMENTER = new Intl.Segmenter('und', { granularity: 'grapheme' })

const WIDE_RANGES = [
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

const ZERO_RANGES = [
  [0x0000, 0x001f], [0x007f, 0x009f],
  [0x0300, 0x036f], [0x1160, 0x11ff], [0x1ab0, 0x1aff], [0x1dc0, 0x1dff],
  [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x206f], [0x20d0, 0x20ff],
  [0xd7b0, 0xd7ff], [0xfe00, 0xfe0f], [0xfe20, 0xfe2f], [0xfeff, 0xfeff],
  [0xe0100, 0xe01ef],
]

function codeWidth(code) {
  if (typeof code !== 'number' || !Number.isFinite(code) || code <= 0) return 0
  for (const [low, high] of ZERO_RANGES) if (code >= low && code <= high) return 0
  for (const [low, high] of WIDE_RANGES) if (code >= low && code <= high) return 2
  return 1
}

function isEmojiSymbolBlock(code) {
  return (code >= 0x2300 && code <= 0x23ff)
    || (code >= 0x2600 && code <= 0x27bf)
    || (code >= 0x2b00 && code <= 0x2bff)
    || (code >= 0x1f000 && code <= 0x1faff)
}

export function graphemeWidth(seg, columnOffset = 0, tabWidth = 8) {
  if (!seg) return 0
  if (seg === '\t') return tabWidth - (columnOffset % tabWidth)
  if (seg === '\n' || seg === '\r' || seg === '\r\n') return 0
  if (seg.length === 1) {
    const c = seg.charCodeAt(0)
    if (c >= 0x20 && c <= 0x7e) return 1
    return codeWidth(c)
  }
  let hasNonZero = false
  let firstNonZero = 0
  let hasVs15 = false
  let hasVs16 = false
  let hasZwj = false
  let hasModifier = false
  for (const ch of seg) {
    const code = ch.codePointAt(0)
    if (code === 0xfe0e) hasVs15 = true
    else if (code === 0xfe0f) hasVs16 = true
    else if (code === 0x200d) hasZwj = true
    else if (code >= 0x1f3fb && code <= 0x1f3ff) hasModifier = true
    if (!hasNonZero && codeWidth(code) > 0) {
      hasNonZero = true
      firstNonZero = code
    }
  }
  if (!hasNonZero) return 0
  if (hasVs16 || hasZwj || hasModifier) return 2
  if (hasVs15) {
    return firstNonZero >= 0x2e80 && !isEmojiSymbolBlock(firstNonZero) ? 2 : 1
  }
  return codeWidth(firstNonZero)
}

export function visibleWidth(text) {
  const plain = stripAnsi(text)
  if (plain.length === 0) return 0
  let width = 0
  for (const item of GRAPHEME_SEGMENTER.segment(plain)) {
    width += graphemeWidth(item.segment, width)
  }
  return width
}

/**
 * Strip CSI, OSC (BEL or ST terminated), and single-character ESC sequences.
 */
export function stripAnsi(text) {
  if (text === null || text === undefined) return ''
  return String(text).replace(ANSI_SEQ_RE, '')
}

/**
 * Parse all OSC 52 clipboard escape sequences from raw terminal output.
 * @returns {Array<{ target: string, base64: string, text: string, bytes: number }>}
 */
export function parseOsc52(rawText) {
  const input = String(rawText ?? '')
  const out = []
  OSC52_RE.lastIndex = 0
  let match
  while ((match = OSC52_RE.exec(input)) !== null) {
    const target = match[1]
    const base64 = match[2]
    const buf = Buffer.from(base64, 'base64')
    const text = buf.toString('utf8')
    out.push({
      target,
      base64,
      text,
      bytes: buf.length,
    })
  }
  return out
}

function decodeJsUnicodeEscapes(line) {
  return line
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => {
      const cp = parseInt(hex, 16)
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : _
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}

/**
 * Verify terminal symbol safety matching test/symbols.test.mjs rules:
 * every occurrence of U+2699, U+2696, U+2726, U+2716 must be immediately
 * followed by U+FE0E (VS15 text presentation selector).
 *
 * @param {string} textOrSource
 * @param {{ mode?: 'source'|'rendered', label?: string, forbidBareEmoji?: boolean }} [options]
 */
export function assertSymbolSafety(textOrSource, options = {}) {
  const mode = options.mode ?? 'rendered'
  const label = options.label ?? 'symbolSafety'
  const input = String(textOrSource ?? '')
  const violations = []

  if (mode === 'source') {
    const lines = input.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      const trimmed = line.trim()
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue
      const decoded = decodeJsUnicodeEscapes(line)
      for (const glyph of RISKY_GLYPHS) {
        let at = decoded.indexOf(glyph)
        while (at !== -1) {
          if (decoded[at + 1] !== SELECTOR) {
            violations.push(`${label}:${i + 1} bare ${glyph} (U+${glyph.codePointAt(0).toString(16).toUpperCase()}) missing U+FE0E`)
          }
          at = decoded.indexOf(glyph, at + 1)
        }
      }
      if (options.forbidBareEmoji) {
        for (const ch of decoded) {
          const cp = ch.codePointAt(0)
          if (cp >= 0x1f300 && cp <= 0x1faff && cp !== 0x1f4c1) {
            violations.push(`${label}:${i + 1} supplementary emoji U+${cp.toString(16).toUpperCase()}`)
          }
        }
      }
    }
  } else if (mode === 'rendered') {
    const plain = stripAnsi(input)
    for (const glyph of RISKY_GLYPHS) {
      let at = plain.indexOf(glyph)
      while (at !== -1) {
        if (plain[at + 1] !== SELECTOR) {
          violations.push(`${label}: rendered bare ${glyph} (U+${glyph.codePointAt(0).toString(16).toUpperCase()}) missing U+FE0E`)
        }
        at = plain.indexOf(glyph, at + 1)
      }
    }
    if (options.forbidBareEmoji) {
      for (const ch of plain) {
        const cp = ch.codePointAt(0)
        if (cp >= 0x1f300 && cp <= 0x1faff && cp !== 0x1f4c1) {
          violations.push(`${label}: rendered supplementary emoji U+${cp.toString(16).toUpperCase()}`)
        }
      }
    }
  } else {
    throw new RangeError(`Unsupported assertSymbolSafety mode: ${mode}`)
  }

  assert.deepEqual(violations, [], `${label} failed symbol safety:\n${violations.join('\n')}`)
  return { ok: true, mode }
}

const HTML_NAMED_ENTITIES = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  semi: ';',
  quot: '"',
  apos: "'",
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: '\u00a0',
}

function decodeHtmlEntities(value) {
  return String(value ?? '').replace(/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z]+);)/g, (full, hex, dec, named) => {
    if (hex !== undefined) {
      const cp = parseInt(hex, 16)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD'
    }
    if (dec !== undefined) {
      const cp = parseInt(dec, 10)
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD'
    }
    const mapped = HTML_NAMED_ENTITIES[named.toLowerCase()]
    return mapped !== undefined ? mapped : full
  })
}

const URI_ATTR_NAMES = new Set(['href', 'src', 'action', 'formaction', 'data', 'xlink:href', 'poster', 'background'])
const HTML_TAG_NAME_RE = /^([a-zA-Z][^\t\n\f\r />]*)(?=[\t\n\f\r />])/
const HTML_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])
const HTML_RCDATA_RAWTEXT_TAGS = new Set([
  'title', 'textarea', 'xmp', 'noembed', 'noframes', 'noscript', 'style',
])
const RAW_END_TAG_RES = new Map(
  [...HTML_RCDATA_RAWTEXT_TAGS].map(name => [name, new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi')]),
)
const FOREIGN_BREAKOUT_TAGS = new Set([
  'b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt',
  'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li',
  'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span',
  'strong', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var',
])
const SVG_INTEGRATION_TAGS = new Set(['foreignobject', 'desc', 'title'])
const MATH_TEXT_INTEGRATION_TAGS = new Set(['mi', 'mo', 'mn', 'ms', 'mtext'])
const HTML_SPECIAL_TAGS = new Set([
  'address', 'applet', 'area', 'article', 'aside', 'base', 'basefont', 'bgsound',
  'blockquote', 'body', 'br', 'button', 'caption', 'center', 'col', 'colgroup',
  'dd', 'details', 'dir', 'div', 'dl', 'dt', 'embed', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5',
  'h6', 'head', 'header', 'hgroup', 'hr', 'html', 'iframe', 'img', 'input',
  'keygen', 'li', 'link', 'listing', 'main', 'marquee', 'menu', 'meta', 'nav',
  'noembed', 'noframes', 'noscript', 'object', 'ol', 'p', 'param', 'plaintext',
  'pre', 'script', 'section', 'select', 'source', 'style', 'summary', 'table',
  'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'title', 'tr',
  'track', 'ul', 'wbr', 'xmp',
])

function isHtmlWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r'
}

/**
 * Find the end index (immediately after comment close, or html.length if unclosed)
 * for an HTML5 comment starting at `lt` ('<!--'), per WHATWG HTML5 §13.2.5.45-48.
 */
function findHtmlCommentEnd(html, lt) {
  if (html.startsWith('<!-->', lt)) return lt + 5
  if (html.startsWith('<!--->', lt)) return lt + 6
  const searchFrom = lt + 4
  const endNormal = html.indexOf('-->', searchFrom)
  const endBang = html.indexOf('--!>', searchFrom)
  const candA = endNormal === -1 ? Infinity : endNormal + 3
  const candB = endBang === -1 ? Infinity : endBang + 4
  const earliest = Math.min(candA, candB)
  return Number.isFinite(earliest) ? earliest : html.length
}

/**
 * Unified WHATWG HTML5 tag & attribute tokenizer state machine (§13.2.5.32-38).
 * Parses `<tag ...>` or `</tag ...>` starting at `ltIndex`.
 *
 * @returns {{ tagName: string, isClosing: boolean, endIndex: number, selfClosing: boolean, closed: boolean, rawAttrs: string, attrs: Array<{ name: string, hasValue: boolean, value: string }> } | null}
 */
function parseHtmlTagAt(html, ltIndex) {
  const n = html.length
  if (ltIndex < 0 || ltIndex >= n || html[ltIndex] !== '<') return null

  let pos = ltIndex + 1
  let isClosing = false
  if (pos < n && html[pos] === '/') {
    isClosing = true
    pos += 1
  }

  const nameMatch = HTML_TAG_NAME_RE.exec(html.slice(pos))
  if (!nameMatch) return null

  const tagName = nameMatch[1].replace(/\0/g, '\uFFFD').toLowerCase()
  pos += nameMatch[1].length
  const attrStart = pos

  const attrs = []
  let state = 'beforeName'
  let attrName = ''
  let attrValue = ''
  let lastSlashBeforeGt = false
  let selfClosing = false
  let closed = false
  let endIndex = n

  while (pos < n) {
    const ch = html[pos]
    if (state === 'beforeName') {
      if (isHtmlWhitespace(ch)) {
        lastSlashBeforeGt = false
        pos += 1
      } else if (ch === '/') {
        lastSlashBeforeGt = true
        pos += 1
      } else if (ch === '>') {
        selfClosing = lastSlashBeforeGt
        closed = true
        endIndex = pos + 1
        break
      } else {
        lastSlashBeforeGt = false
        attrName = ch
        state = 'name'
        pos += 1
      }
    } else if (state === 'name') {
      if (isHtmlWhitespace(ch)) {
        state = 'afterName'
        pos += 1
      } else if (ch === '=') {
        state = 'beforeValue'
        pos += 1
      } else if (ch === '/') {
        attrs.push({ name: attrName.toLowerCase(), hasValue: false, value: '' })
        attrName = ''
        lastSlashBeforeGt = true
        state = 'beforeName'
        pos += 1
      } else if (ch === '>') {
        attrs.push({ name: attrName.toLowerCase(), hasValue: false, value: '' })
        attrName = ''
        selfClosing = false
        closed = true
        endIndex = pos + 1
        break
      } else {
        attrName += ch
        pos += 1
      }
    } else if (state === 'afterName') {
      if (isHtmlWhitespace(ch)) {
        pos += 1
      } else if (ch === '=') {
        state = 'beforeValue'
        pos += 1
      } else if (ch === '/') {
        attrs.push({ name: attrName.toLowerCase(), hasValue: false, value: '' })
        attrName = ''
        lastSlashBeforeGt = true
        state = 'beforeName'
        pos += 1
      } else if (ch === '>') {
        attrs.push({ name: attrName.toLowerCase(), hasValue: false, value: '' })
        attrName = ''
        selfClosing = false
        closed = true
        endIndex = pos + 1
        break
      } else {
        attrs.push({ name: attrName.toLowerCase(), hasValue: false, value: '' })
        attrName = ch
        state = 'name'
        pos += 1
      }
    } else if (state === 'beforeValue') {
      if (isHtmlWhitespace(ch)) {
        pos += 1
      } else if (ch === '"') {
        attrValue = ''
        state = 'doubleQuoted'
        pos += 1
      } else if (ch === "'") {
        attrValue = ''
        state = 'singleQuoted'
        pos += 1
      } else if (ch === '>') {
        attrs.push({ name: attrName.toLowerCase(), hasValue: true, value: '' })
        attrName = ''
        selfClosing = false
        closed = true
        endIndex = pos + 1
        break
      } else {
        attrValue = ch
        state = 'unquoted'
        pos += 1
      }
    } else if (state === 'doubleQuoted') {
      if (ch === '"') {
        attrs.push({ name: attrName.toLowerCase(), hasValue: true, value: attrValue })
        attrName = ''
        attrValue = ''
        lastSlashBeforeGt = false
        state = 'beforeName'
        pos += 1
      } else {
        attrValue += ch
        pos += 1
      }
    } else if (state === 'singleQuoted') {
      if (ch === "'") {
        attrs.push({ name: attrName.toLowerCase(), hasValue: true, value: attrValue })
        attrName = ''
        attrValue = ''
        lastSlashBeforeGt = false
        state = 'beforeName'
        pos += 1
      } else {
        attrValue += ch
        pos += 1
      }
    } else if (state === 'unquoted') {
      if (isHtmlWhitespace(ch)) {
        attrs.push({ name: attrName.toLowerCase(), hasValue: true, value: attrValue })
        attrName = ''
        attrValue = ''
        lastSlashBeforeGt = false
        state = 'beforeName'
        pos += 1
      } else if (ch === '>') {
        attrs.push({ name: attrName.toLowerCase(), hasValue: true, value: attrValue })
        attrName = ''
        attrValue = ''
        selfClosing = false
        closed = true
        endIndex = pos + 1
        break
      } else {
        attrValue += ch
        pos += 1
      }
    }
  }

  if (!closed) {
    if (state === 'name' || state === 'afterName') {
      attrs.push({ name: attrName.toLowerCase(), hasValue: false, value: '' })
    } else if (state === 'beforeValue') {
      attrs.push({ name: attrName.toLowerCase(), hasValue: true, value: '' })
    } else if (state === 'doubleQuoted' || state === 'singleQuoted' || state === 'unquoted') {
      attrs.push({ name: attrName.toLowerCase(), hasValue: true, value: attrValue })
    }
  }

  const rawAttrs = html.slice(attrStart, closed ? endIndex - 1 : n)
  return { tagName, isClosing, endIndex, selfClosing, closed, rawAttrs, attrs }
}

function isForeignBreakoutTag(tag) {
  if (FOREIGN_BREAKOUT_TAGS.has(tag.tagName)) return true
  if (tag.tagName === 'font') {
    return tag.attrs.some(a => a.name === 'color' || a.name === 'face' || a.name === 'size')
  }
  return false
}

function isForeignCdataContext(stack) {
  return stack.length > 0 && stack[stack.length - 1].ns !== 'html'
}

function isSpecialElement(entry) {
  if (entry.ns === 'html') return HTML_SPECIAL_TAGS.has(entry.tagName)
  if (entry.ns === 'svg') return SVG_INTEGRATION_TAGS.has(entry.tagName)
  if (entry.ns === 'math') return MATH_TEXT_INTEGRATION_TAGS.has(entry.tagName) || entry.tagName === 'annotation-xml'
  return false
}

/**
 * Advance the WHATWG HTML5 §13.2.6.4.7 namespace stack for a parsed tag.
 * Stack entries: `{ ns: 'svg'|'math'|'html', tagName: string, integration: boolean }`.
 *
 * @returns {{ isHtmlRawElement: boolean }}
 */
function stepHtmlNamespaceStack(stack, tag) {
  const top = stack.length > 0 ? stack[stack.length - 1] : null

  if (tag.isClosing) {
    if (!top) return { isHtmlRawElement: false }
    if (top.ns !== 'html' && !top.integration && (tag.tagName === 'br' || tag.tagName === 'p')) {
      while (stack.length > 0) {
        const cur = stack[stack.length - 1]
        if (cur.ns === 'html' || cur.integration) break
        stack.pop()
      }
      return { isHtmlRawElement: false }
    }
    if (top.ns === 'html') {
      for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
        const entry = stack[idx]
        if (entry.tagName === tag.tagName) {
          stack.length = idx
          break
        }
        if (isSpecialElement(entry)) break
      }
    } else {
      let inHtmlMode = Boolean(top.integration)
      for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
        const entry = stack[idx]
        if (entry.ns === 'html') inHtmlMode = true
        if (entry.tagName === tag.tagName) {
          stack.length = idx
          break
        }
        if (inHtmlMode && isSpecialElement(entry)) break
      }
    }
    return { isHtmlRawElement: false }
  }

  // Foreign mode (not in HTML namespace and not an integration point)
  if (top && top.ns !== 'html' && !top.integration) {
    if (isForeignBreakoutTag(tag)) {
      while (stack.length > 0) {
        const cur = stack[stack.length - 1]
        if (cur.ns === 'html' || cur.integration) break
        stack.pop()
      }
    } else {
      if (!tag.selfClosing) {
        if (top.ns === 'svg' && SVG_INTEGRATION_TAGS.has(tag.tagName)) {
          stack.push({ ns: 'svg', tagName: tag.tagName, integration: true })
        } else if (top.ns === 'math' && MATH_TEXT_INTEGRATION_TAGS.has(tag.tagName)) {
          stack.push({ ns: 'math', tagName: tag.tagName, integration: true })
        } else if (top.ns === 'math' && tag.tagName === 'annotation-xml') {
          const encAttr = tag.attrs.find(a => a.name === 'encoding')
          const enc = encAttr && encAttr.hasValue ? encAttr.value.trim().toLowerCase() : ''
          const integration = enc === 'text/html' || enc === 'application/xhtml+xml'
          stack.push({ ns: 'math', tagName: tag.tagName, integration })
        } else {
          stack.push({ ns: top.ns, tagName: tag.tagName, integration: false })
        }
      }
      return { isHtmlRawElement: false }
    }
  }

  // HTML mode (empty stack, HTML frame, or HTML/MathML-text integration point)
  const curTop = stack.length > 0 ? stack[stack.length - 1] : null
  if (
    curTop
    && curTop.ns === 'math'
    && curTop.integration
    && MATH_TEXT_INTEGRATION_TAGS.has(curTop.tagName)
    && (tag.tagName === 'mglyph' || tag.tagName === 'malignmark')
  ) {
    if (!tag.selfClosing) {
      stack.push({ ns: 'math', tagName: tag.tagName, integration: false })
    }
    return { isHtmlRawElement: false }
  }

  if (tag.tagName === 'svg' || tag.tagName === 'math') {
    if (!tag.selfClosing) {
      stack.push({ ns: tag.tagName, tagName: tag.tagName, integration: false })
    }
    return { isHtmlRawElement: false }
  }

  if (HTML_RCDATA_RAWTEXT_TAGS.has(tag.tagName)) {
    return { isHtmlRawElement: true }
  }

  if (!HTML_VOID_TAGS.has(tag.tagName)) {
    stack.push({ ns: 'html', tagName: tag.tagName, integration: false })
  }
  return { isHtmlRawElement: false }
}

/**
 * Scan forward from `fromIndex` for the closing tag of an HTML-namespace RCDATA/RAWTEXT
 * element (`title`, `textarea`, `xmp`, `noembed`, `noframes`, `noscript`, `style`)
 * per WHATWG HTML5 §13.2.5.11-17, without interpreting `<!--` comments or nested tags.
 */
function findHtmlRawElementEnd(html, tagName, fromIndex) {
  const re = RAW_END_TAG_RES.get(tagName)
  if (!re) return { found: false, endIndex: html.length }
  re.lastIndex = fromIndex
  const match = re.exec(html)
  if (!match) return { found: false, endIndex: html.length }
  const endTag = parseHtmlTagAt(html, match.index)
  if (!endTag || !endTag.isClosing || endTag.tagName !== tagName || !endTag.closed) {
    return { found: false, endIndex: html.length }
  }
  return { found: true, startIndex: match.index, endIndex: endTag.endIndex }
}

function scanHtmlTags(html) {
  const tags = []
  const stack = []
  const n = html.length
  let i = 0
  while (i < n) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break

    if (html.startsWith('<!--', lt)) {
      i = findHtmlCommentEnd(html, lt)
      continue
    }

    if (isForeignCdataContext(stack) && html.startsWith('<![CDATA[', lt)) {
      const cdataEnd = html.indexOf(']]>', lt + 9)
      i = cdataEnd === -1 ? n : cdataEnd + 3
      continue
    }

    if (html.startsWith('</>', lt)) {
      i = lt + 3
      continue
    }

    if (
      html.startsWith('<!', lt)
      || html.startsWith('<?', lt)
      || (html.startsWith('</', lt) && lt + 2 < n && html[lt + 2] !== '>' && !/[a-zA-Z]/.test(html[lt + 2]))
    ) {
      const gt = html.indexOf('>', lt + 2)
      i = gt === -1 ? n : gt + 1
      continue
    }

    const tag = parseHtmlTagAt(html, lt)
    if (!tag) {
      i = lt + 1
      continue
    }

    const { isHtmlRawElement } = stepHtmlNamespaceStack(stack, tag)
    if (tag.isClosing) {
      i = tag.endIndex
      continue
    }

    tags.push(tag)
    if (isHtmlRawElement) {
      const end = findHtmlRawElementEnd(html, tag.tagName, tag.endIndex)
      i = end.endIndex
      continue
    }

    i = tag.endIndex
  }
  return tags
}

/**
 * Strip HTML-namespace RCDATA/RAWTEXT bodies (`style`, `title`, `textarea`, `xmp`,
 * `noembed`, `noframes`, `noscript`) while:
 * 1) honoring HTML5 end-tag delimiters via `parseHtmlTagAt`,
 * 2) preserving opening-tag attributes for tag/attribute scanning,
 * 3) skipping HTML5 comments (<!-->, <!--->, -->, --!>) and foreign-content CDATA (<![CDATA[...]]>), and
 * 4) tracking WHATWG §13.2.6.4.7 foreign breakout & integration points so foreign `<style>`/`<title>`
 *    is NOT treated as HTML RCDATA/RAWTEXT and `<style>` inside `<title>`/`<textarea>` cannot smuggle tags.
 */
function stripHtmlRawtextStyleBodies(html) {
  const n = html.length
  const stack = []
  let out = ''
  let copyFrom = 0
  let i = 0

  while (i < n) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break

    if (html.startsWith('<!--', lt)) {
      i = findHtmlCommentEnd(html, lt)
      continue
    }

    if (isForeignCdataContext(stack) && html.startsWith('<![CDATA[', lt)) {
      const cdataEnd = html.indexOf(']]>', lt + 9)
      i = cdataEnd === -1 ? n : cdataEnd + 3
      continue
    }

    if (html.startsWith('</>', lt)) {
      i = lt + 3
      continue
    }

    if (
      html.startsWith('<!', lt)
      || html.startsWith('<?', lt)
      || (html.startsWith('</', lt) && lt + 2 < n && html[lt + 2] !== '>' && !/[a-zA-Z]/.test(html[lt + 2]))
    ) {
      const gt = html.indexOf('>', lt + 2)
      i = gt === -1 ? n : gt + 1
      continue
    }

    const tag = parseHtmlTagAt(html, lt)
    if (!tag) {
      i = lt + 1
      continue
    }

    const { isHtmlRawElement } = stepHtmlNamespaceStack(stack, tag)
    if (!tag.isClosing && isHtmlRawElement) {
      const end = findHtmlRawElementEnd(html, tag.tagName, tag.endIndex)
      out += html.slice(copyFrom, tag.endIndex)
      if (end.found) {
        out += `</${tag.tagName}>`
        copyFrom = end.endIndex
        i = copyFrom
      } else {
        copyFrom = n
        i = n
      }
      continue
    }

    i = tag.endIndex
  }

  if (copyFrom === 0) return html
  return out + html.slice(copyFrom)
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isPayloadEscapedInHtml(html, payload) {
  const minEscaped = payload
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  if (html.includes(minEscaped)) return true

  const ltOnlyEscaped = payload.replace(/</g, '&lt;')
  if (html.includes(ltOnlyEscaped)) return true

  let pattern = ''
  for (const ch of payload) {
    if (ch === '<') pattern += '(?:&lt;|&LT;|&#0*60;|&#[xX]0*3[cC];)'
    else if (ch === '>') pattern += '(?:&gt;|&GT;|&#0*62;|&#[xX]0*3[eE];|>)'
    else if (ch === '&') pattern += '(?:&amp;|&AMP;|&#0*38;|&#[xX]0*26;|&)'
    else if (ch === '"') pattern += '(?:&quot;|&QUOT;|&#0*34;|&#[xX]0*22;|")'
    else if (ch === "'") pattern += "(?:&#0*39;|&#[xX]0*27;|&apos;|')"
    else pattern += escapeRegExp(ch)
  }
  return new RegExp(pattern).test(html)
}

/**
 * Verify standalone HTML export structure and XSS escaping safety.
 *
 * @param {string} html
 * @param {string[]} [untrustedPayloads]
 * @param {{ label?: string, requireEscapedPresence?: boolean }} [options]
 */
export function assertHtmlXssSafe(html, untrustedPayloads = [], options = {}) {
  const label = options.label ?? 'htmlXssSafe'
  assert.equal(typeof html, 'string', `${label}: expected HTML string`)
  assert.ok(html.trim().length > 0, `${label}: HTML output is empty`)
  assert.match(html, /<!doctype\s+html>/i, `${label}: missing <!doctype html>`)
  assert.match(html, /<html[\s>]/i, `${label}: missing <html> root`)
  assert.match(html, /<\/html>/i, `${label}: missing </html> closing tag`)

  // Strip benign HTML <style>...</style> body text while preserving <style ...> attributes and <svg>/<math> foreign content.
  const withoutStyle = stripHtmlRawtextStyleBodies(html)

  // Standalone HTML export must never emit <script> elements.
  assert.equal(/<script\b/i.test(withoutStyle), false, `${label}: unescaped <script> tag found`)

  // Scan actual HTML tags (<tag ...>) for inline event handlers or dangerous URIs.
  for (const { tagName, rawAttrs, attrs } of scanHtmlTags(withoutStyle)) {
    assert.notEqual(tagName, 'script', `${label}: <script> tag forbidden`)
    assert.notEqual(tagName, 'iframe', `${label}: <iframe> tag forbidden`)
    for (const attr of attrs) {
      assert.equal(
        attr.hasValue && /^on[a-z]+$/i.test(attr.name),
        false,
        `${label}: dangerous inline event handler in <${tagName}>: ${rawAttrs}`,
      )
      if (attr.hasValue && URI_ATTR_NAMES.has(attr.name)) {
        const normalizedUri = decodeHtmlEntities(attr.value).replace(/[\x00-\x20]+/g, '')
        assert.equal(
          /^(?:javascript|vbscript):/i.test(normalizedUri),
          false,
          `${label}: dangerous javascript/vbscript URI in <${tagName}>: ${rawAttrs}`,
        )
        assert.equal(
          /^data:text\/html\b/i.test(normalizedUri),
          false,
          `${label}: dangerous data:text/html URI in <${tagName}>: ${rawAttrs}`,
        )
      }
    }
  }

  for (const payload of untrustedPayloads) {
    if (typeof payload !== 'string' || payload.length === 0) continue
    if (/[<>"]/.test(payload) || /javascript:/i.test(payload)) {
      if (/[<>]/.test(payload)) {
        assert.equal(
          html.includes(payload),
          false,
          `${label}: raw unescaped payload leaked into HTML: ${payload}`,
        )
      }
      if (options.requireEscapedPresence !== false && payload.includes('<')) {
        const hasEscaped = isPayloadEscapedInHtml(html, payload)
        assert.equal(
          hasEscaped,
          true,
          `${label}: expected entity-escaped representation of payload: ${payload}`,
        )
      }
    }
  }

  return { ok: true }
}

/**
 * Extract the latest rendered frame rows (from the final \x1b[H or \x1b[2J\x1b[H)
 * and assert rows <= maxRows and every row visibleWidth <= columns.
 */
export function assertFrameBounds(rawText, columns, rows, label = 'frame') {
  const input = String(rawText ?? '')
  // Isolate the latest full frame if accumulated terminal output was passed.
  const homeIdx = input.lastIndexOf('\x1b[H')
  let frame = homeIdx !== -1 ? input.slice(homeIdx + 3) : input
  // Strip any trailing screen exit cleanup if captured at process exit.
  const exitIdx = frame.indexOf('\x1b[0m\x1b[?2004l')
  if (exitIdx !== -1) frame = frame.slice(0, exitIdx)
  // Strip trailing cursor positioning & show-cursor sequence from Screen.draw().
  frame = frame.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '')
  frame = frame.replace(/^(?:\x1b\]2;[^\x07]*\x07)*/u, '')

  const frameRows = frame.split('\r\n')
  assert.ok(frameRows.length <= rows, `${label}: row count ${frameRows.length} > ${rows}`)

  const plainRows = []
  for (let i = 0; i < frameRows.length; i += 1) {
    const plain = stripAnsi(frameRows[i])
    const vw = visibleWidth(plain)
    assert.ok(vw <= columns, `${label} row ${i}: visibleWidth ${vw} > ${columns}: ${JSON.stringify(plain)}`)
    plainRows.push(plain)
  }

  return { frameRows, plainRows }
}

function getJsonType(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function matchesType(value, expectedType) {
  if (expectedType === 'null') return value === null
  if (expectedType === 'array') return Array.isArray(value)
  if (expectedType === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
  if (expectedType === 'integer') return typeof value === 'number' && Number.isInteger(value)
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (expectedType === 'string') return typeof value === 'string'
  if (expectedType === 'boolean') return typeof value === 'boolean'
  return false
}

function deepEqualJson(a, b) {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false
    }
    return true
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false
      if (!deepEqualJson(a[k], b[k])) return false
    }
    return true
  }
  return false
}

/**
 * Zero-dependency JSON Schema validator covering Draft 7 / 2020-12 core keywords
 * used by MCP tool inputSchema / payload contracts.
 *
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateJsonSchema(value, schema, path = '$') {
  const errors = []

  if (schema === true) return { valid: true, errors }
  if (schema === false) return { valid: false, errors: [`${path}: schema is false`] }
  if (!schema || typeof schema !== 'object') {
    return { valid: false, errors: [`${path}: invalid schema`] }
  }

  if (schema.nullable === true && value === null) {
    return { valid: true, errors }
  }

  if ('const' in schema && !deepEqualJson(value, schema.const)) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`)
  }

  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some(candidate => deepEqualJson(value, candidate))
    if (!matched) {
      errors.push(`${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`)
    }
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type]
    const matched = allowed.some(t => matchesType(value, t))
    if (!matched) {
      errors.push(`${path}: expected type ${allowed.join('|')}, got ${getJsonType(value)}`)
      return { valid: false, errors }
    }
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${path}: string length ${value.length} < minLength ${schema.minLength}`)
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${path}: string length ${value.length} > maxLength ${schema.maxLength}`)
    }
    if (typeof schema.pattern === 'string') {
      const re = new RegExp(schema.pattern)
      if (!re.test(value)) {
        errors.push(`${path}: string ${JSON.stringify(value)} does not match pattern ${schema.pattern}`)
      }
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`)
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`)
    }
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
      errors.push(`${path}: ${value} <= exclusiveMinimum ${schema.exclusiveMinimum}`)
    }
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
      errors.push(`${path}: ${value} >= exclusiveMaximum ${schema.exclusiveMaximum}`)
    }
    if (typeof schema.multipleOf === 'number' && schema.multipleOf > 0) {
      const rem = Math.abs(value % schema.multipleOf)
      if (rem > 1e-9 && Math.abs(rem - schema.multipleOf) > 1e-9) {
        errors.push(`${path}: ${value} is not a multipleOf ${schema.multipleOf}`)
      }
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${path}: array length ${value.length} < minItems ${schema.minItems}`)
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(`${path}: array length ${value.length} > maxItems ${schema.maxItems}`)
    }
    if (schema.uniqueItems) {
      for (let i = 0; i < value.length; i += 1) {
        for (let j = i + 1; j < value.length; j += 1) {
          if (deepEqualJson(value[i], value[j])) {
            errors.push(`${path}: duplicate items at [${i}] and [${j}]`)
            break
          }
        }
      }
    }
    if (schema.items !== undefined) {
      if (Array.isArray(schema.items)) {
        for (let i = 0; i < schema.items.length && i < value.length; i += 1) {
          const res = validateJsonSchema(value[i], schema.items[i], `${path}[${i}]`)
          errors.push(...res.errors)
        }
      } else {
        for (let i = 0; i < value.length; i += 1) {
          const res = validateJsonSchema(value[i], schema.items, `${path}[${i}]`)
          errors.push(...res.errors)
        }
      }
    }
  }

  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value)
    if (typeof schema.minProperties === 'number' && keys.length < schema.minProperties) {
      errors.push(`${path}: property count ${keys.length} < minProperties ${schema.minProperties}`)
    }
    if (typeof schema.maxProperties === 'number' && keys.length > schema.maxProperties) {
      errors.push(`${path}: property count ${keys.length} > maxProperties ${schema.maxProperties}`)
    }
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, reqKey) || value[reqKey] === undefined) {
          errors.push(`${path}: missing required property '${reqKey}'`)
        }
      }
    }
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {}
    for (const [k, propVal] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        const res = validateJsonSchema(propVal, props[k], `${path}.${k}`)
        errors.push(...res.errors)
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}: unexpected additional property '${k}'`)
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        const res = validateJsonSchema(propVal, schema.additionalProperties, `${path}.${k}`)
        errors.push(...res.errors)
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (let i = 0; i < schema.allOf.length; i += 1) {
      const res = validateJsonSchema(value, schema.allOf[i], `${path}.allOf[${i}]`)
      errors.push(...res.errors)
    }
  }

  if (Array.isArray(schema.anyOf)) {
    const passed = schema.anyOf.some(sub => validateJsonSchema(value, sub, path).valid)
    if (!passed) {
      errors.push(`${path}: value did not match anyOf`)
    }
  }

  if (Array.isArray(schema.oneOf)) {
    let matches = 0
    for (const sub of schema.oneOf) {
      if (validateJsonSchema(value, sub, path).valid) matches += 1
    }
    if (matches !== 1) {
      errors.push(`${path}: expected exactly 1 oneOf match, got ${matches}`)
    }
  }

  if (schema.not !== undefined) {
    if (validateJsonSchema(value, schema.not, path).valid) {
      errors.push(`${path}: value must not match 'not' schema`)
    }
  }

  return { valid: errors.length === 0, errors }
}

export function assertJsonSchema(value, schema, label = '$') {
  const res = validateJsonSchema(value, schema, label)
  assert.equal(res.valid, true, `Schema validation failed for ${label}:\n${res.errors.join('\n')}`)
  return res
}

const SGR_SEQ_RE = /\x1b\[([0-9;:]*)m/g

function isByteInt(n) {
  return Number.isInteger(n) && n >= 0 && n <= 255
}

function parseSgrTokens(line) {
  const input = String(line ?? '')
  const truecolors = []
  const indexed256 = []
  const basicColors = []
  let hasDim = false

  SGR_SEQ_RE.lastIndex = 0
  let match
  while ((match = SGR_SEQ_RE.exec(input)) !== null) {
    const raw = match[1]
    if (!raw) continue
    const parts = raw.split(';')
    let i = 0
    while (i < parts.length) {
      const token = parts[i]
      if (token.includes(':')) {
        const sub = token.split(':').map(x => (x === '' ? 0 : Number(x)))
        const head = sub[0]
        if (head === 38 || head === 48 || head === 58) {
          if (sub[1] === 2) {
            let r, g, b
            if (sub.length >= 6) {
              r = sub[3]; g = sub[4]; b = sub[5]
            } else if (sub.length === 5) {
              r = sub[2]; g = sub[3]; b = sub[4]
            }
            if (isByteInt(r) && isByteInt(g) && isByteInt(b) && (head === 38 || head === 48)) {
              truecolors.push({ kind: head === 38 ? 'fg' : 'bg', r, g, b })
            }
          } else if (sub[1] === 5 && sub.length >= 3) {
            const n = sub[2]
            if (isByteInt(n) && (head === 38 || head === 48)) {
              indexed256.push({ kind: head === 38 ? 'fg' : 'bg', n })
            }
          }
        }
        i += 1
        continue
      }

      const code = token === '' ? 0 : Number(token)
      if (!Number.isInteger(code)) {
        i += 1
        continue
      }

      if (code === 38 || code === 48 || code === 58) {
        if (parts[i + 1] === '2' && i + 4 < parts.length) {
          const r = Number(parts[i + 2])
          const g = Number(parts[i + 3])
          const b = Number(parts[i + 4])
          if (isByteInt(r) && isByteInt(g) && isByteInt(b) && (code === 38 || code === 48)) {
            truecolors.push({ kind: code === 38 ? 'fg' : 'bg', r, g, b })
          }
          i += 5
          continue
        }
        if (parts[i + 1] === '5' && i + 2 < parts.length) {
          const n = Number(parts[i + 2])
          if (isByteInt(n) && (code === 38 || code === 48)) {
            indexed256.push({ kind: code === 38 ? 'fg' : 'bg', n })
          }
          i += 3
          continue
        }
      } else if (code === 2) {
        hasDim = true
      } else if (
        (code >= 30 && code <= 37)
        || (code >= 40 && code <= 47)
        || (code >= 90 && code <= 97)
        || (code >= 100 && code <= 107)
      ) {
        basicColors.push(code)
      }
      i += 1
    }
  }

  return { truecolors, indexed256, basicColors, hasDim }
}

/**
 * Returns true if the line contains at least one 24-bit SGR foreground or background color (38;2;... / 48;2;... or colon variant).
 */
export function hasSgrTruecolor(line) {
  return parseSgrTokens(line).truecolors.length > 0
}

/**
 * Returns true if the line contains any SGR color sequence (truecolor, 256-color, or basic 16-color).
 */
export function hasAnySgrColor(line) {
  const tokens = parseSgrTokens(line)
  return tokens.truecolors.length > 0 || tokens.indexed256.length > 0 || tokens.basicColors.length > 0
}

/**
 * Verify that `dimLine` exhibits SGR dim (code 2) or darkened truecolor RGB values compared to `brightLine`.
 */
export function hasDimSgrOrDarkenedRgb(dimLine, brightLine) {
  const dim = parseSgrTokens(dimLine)
  if (dim.hasDim) return true
  if (brightLine === undefined || brightLine === null) return false

  const bright = parseSgrTokens(brightLine)
  const dimFg = dim.truecolors.filter(c => c.kind === 'fg')
  const brightFg = bright.truecolors.filter(c => c.kind === 'fg')
  const dimSet = dimFg.length > 0 && brightFg.length > 0 ? dimFg : dim.truecolors
  const brightSet = dimFg.length > 0 && brightFg.length > 0 ? brightFg : bright.truecolors
  if (dimSet.length === 0 || brightSet.length === 0) return false

  const lum = c => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
  const maxCh = c => Math.max(c.r, c.g, c.b)
  const sumCh = c => c.r + c.g + c.b
  const avg = (arr, fn) => arr.reduce((acc, item) => acc + fn(item), 0) / arr.length
  const maxOf = (arr, fn) => arr.reduce((m, item) => Math.max(m, fn(item)), -Infinity)

  if (avg(dimSet, lum) > avg(brightSet, lum) + 1) return false
  return (
    avg(dimSet, lum) < avg(brightSet, lum) - 0.5
    || maxOf(dimSet, lum) < maxOf(brightSet, lum) - 0.5
    || avg(dimSet, maxCh) < avg(brightSet, maxCh) - 1
    || avg(dimSet, sumCh) < avg(brightSet, sumCh) - 1
  )
}
