// Display width without a dependency: East Asian wide glyphs take two cells,
// combining marks and control sequences take none.
const WIDE = [
  [0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff],
  [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
]
const ZERO = [[0x0300, 0x036f], [0x200b, 0x200f], [0xfe00, 0xfe0f]]

export function charWidth(code) {
  if (code === 0) return 0
  for (const [low, high] of ZERO) if (code >= low && code <= high) return 0
  for (const [low, high] of WIDE) if (code >= low && code <= high) return 2
  return 1
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g

export function stripAnsi(text) {
  return String(text).replace(ANSI, '')
}

export function visibleWidth(text) {
  let width = 0
  for (const glyph of stripAnsi(text)) width += charWidth(glyph.codePointAt(0))
  return width
}

/**
 * Split by display width, keeping escape sequences with the text that follows
 * them. The colour in force at a split is repeated at the start of the next
 * piece: the screen resets every row it writes, so without this a wrapped
 * coloured line turns default-coloured from its second row on.
 */
export function wrap(text, columns, indent = 0) {
  const source = String(text)
  if (columns <= 0) return ['']
  // Continuation rows are narrower by `indent`: the caller puts its gutter back
  // in front of them. Wrapping once at the narrow width beats wrapping the tail
  // a second time, which used to leave two-character orphan rows.
  const continuation = Math.max(1, columns - indent)
  const lines = []
  let current = ''
  let currentWidth = 0
  let active = ''
  let index = 0
  while (index < source.length) {
    const rest = source.slice(index)
    const escape = rest.match(/^\x1b\[[0-9;?]*[A-Za-z]/)
    if (escape) {
      current += escape[0]
      active = /\x1b\[[0-9;]*m$/.test(escape[0]) && /\[00m$/.test(escape[0]) ? '' : active + escape[0]
      index += escape[0].length
      continue
    }
    const code = rest.codePointAt(0)
    const glyph = String.fromCodePoint(code)
    const width = charWidth(code)
    const limit = lines.length === 0 ? columns : continuation
    if (currentWidth + width > limit && currentWidth > 0) {
      lines.push(current)
      current = active
      currentWidth = 0
    }
    current += glyph
    currentWidth += width
    index += glyph.length
  }
  lines.push(current)
  return lines
}

/** Pad to a display width using the same width table, or clip when it is wider. */
export function padTo(text, width) {
  const visible = visibleWidth(text)
  if (visible === width) return text
  if (visible > width) return clipTo(text, width)
  return text + ' '.repeat(width - visible)
}

export function clipTo(text, columns) {
  let width = 0
  let out = ''
  for (const glyph of String(text)) {
    const w = charWidth(glyph.codePointAt(0))
    if (width + w > columns) break
    out += glyph
    width += w
  }
  return out
}
