// Alternate-screen owner: full redraw per frame, viewport scrolling, resize aware.
import process from 'node:process'
import { wrap, visibleWidth, clipTo, padTo, charWidth } from './width.mjs'

const ESC = '\x1b['
const RESET = ESC + '0m'
const HOME = ESC + 'H'
const CLEAR_LINE = ESC + 'K'

export class Screen {
  constructor(stream = process.stdout) {
    this.stream = stream
    this.scrollFromBottom = 0
    this.entered = false
    this.onResize = null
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
    this.stream.write(RESET + ESC + '?2004l' + ESC + '?1000l' + ESC + '?1006l' + ESC + '?25h' + ESC + '?1049l')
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
   * Screen rows for one logical line, memoised by the line itself. The wrap only
   * depends on the text and the width, so the key can be the text: a Map lookup
   * with an existing string allocates nothing, while re-wrapping 2500 lines every
   * keystroke cost 21ms a frame on a long session.
   */
  rowsOf(line, columns) {
    if (this.memoWidth !== columns) {
      this.memo = new Map()
      this.memoWidth = columns
    }
    const hit = this.memo.get(line)
    if (hit !== undefined) return hit
    const rows = wrapLine(line, columns)
    // A pathological producer could keep inventing new lines; the transcript
    // itself is the real bound, this is only a backstop.
    if (this.memo.size > 20000) this.memo.clear()
    this.memo.set(line, rows)
    return rows
  }

  /** Wrap once and return only the rows that fit the viewport. */
  visibleRows(lines, columns, bodyRows, scroll) {
    const screenLines = []
    for (const line of lines) {
      const rows = this.rowsOf(line, columns)
      for (const row of rows) screenLines.push(row)
    }
    this.wrapRecord = screenLines.length
    const maxScroll = Math.max(0, screenLines.length - bodyRows)
    const clamped = Math.min(scroll, maxScroll)
    this.lastTotal = screenLines.length
    this.lastBody = bodyRows
    const end = screenLines.length - clamped
    const start = Math.max(0, end - bodyRows)
    return screenLines.slice(start, end)
  }

  /**
   * Wrap the popup rows and cap them so the composer can never be pushed off the
   * screen. A long approval reason used to be cut mid-sentence by clipTo; now it
   * wraps, and only a stack taller than the screen loses its tail.
   */
  layerRows(raw = [], columns, rows, chromeRows, inputExtra = 0) {
    const cap = Math.max(1, rows - chromeRows - 2 - inputExtra)
    const out = []
    let truncated = false
    for (const line of raw) {
      if (out.length >= cap) { truncated = true; break }
      for (const piece of wrap(line, columns)) {
        if (out.length >= cap) { truncated = true; break }
        out.push(piece)
      }
    }
    if (truncated && out.length > 0) out[out.length - 1] = '…'
    return out
  }

  /**
   * Several panes side by side, each with its own transcript.
   * @param frame panes: [{ lines, status, title }], plus input/prompt for the focused one
   */
  drawPanes(frame = {}) {
    const panes = frame.panes ?? []
    if (panes.length <= 1) {
      const only = panes[0] ?? { lines: [] }
      this.scrollFromBottom = only.scroll ?? 0
      return this.draw(only.lines, {
        input: frame.input, prompt: frame.prompt, composing: frame.composing,
        layerLines: frame.layerLines,
        side: frame.side,
        align: frame.align,
        // Prefer the assembled status: it carries the key hints and focus marker
        // that the per-pane string does not know about.
        status: frame.status ?? only.status,
      })
    }
    if (frame.orientation === 'horizontal') return this.drawStacked(panes, frame)
    const { columns, rows } = this.size()
    const layerLines = this.layerRows(frame.layerLines, columns, rows, 2, 0)
    const bodyRows = Math.max(1, rows - 2 - layerLines.length)
    const count = panes.length
    const width = Math.max(12, Math.floor((columns - (count - 1)) / count))
    const totals = []
    const columns2d = panes.map(pane => {
      const visible = this.visibleRows(pane.lines ?? [], width, bodyRows, pane.scroll ?? 0)
      totals.push(this.wrapRecord ?? 0)
      // Same rule as the single-pane view: a short transcript sits at the bottom
      // of its pane instead of hanging off the top with a gap underneath.
      const lead = Math.max(0, bodyRows - visible.length)
      return Array.from({ length: lead }, () => '').concat(visible)
    })
    this.paneTotals = totals
    let out = HOME
    for (let row = 0; row < bodyRows; row += 1) {
      const cells = columns2d.map(paneRows => padTo(paneRows[row] ?? '', width))
      out += cells.join('\u2502') + RESET + CLEAR_LINE + '\r\n'
    }
    for (const line of layerLines) out += clipTo(line, columns) + RESET + CLEAR_LINE + '\r\n'
    const prompt = frame.prompt ?? '❯ '
    const typed = frame.input ?? ''
    out += (frame.composing ? '\x1b[33m' : '') + clipTo(prompt + typed, columns) + RESET + CLEAR_LINE + '\r\n'
    out += ESC + '7m' + clipStatus(frame.status ?? '', columns) + RESET + CLEAR_LINE
    const cursorColumn = Math.min(columns, visibleWidth(prompt + typed) + 1)
    out += ESC + (rows - 1) + ';' + cursorColumn + 'H' + ESC + '?25h'
    this.stream.write(out)
  }

  /** Panes stacked top to bottom, separated by a rule. */
  drawStacked(panes, frame = {}) {
    const { columns, rows } = this.size()
    const layerLines = this.layerRows(frame.layerLines, columns, rows, 2, 0)
    const bodyRows = Math.max(1, rows - 2 - layerLines.length)
    const count = panes.length
    const separators = count - 1
    // Panes plus their rules must fill the body exactly. Floor division used to
    // drop a row: the last screen row was never rewritten, so a previous frame
    // stayed there.
    const room = Math.max(1, bodyRows - separators)
    const base = Math.floor(room / count)
    const spare = room - base * count
    const heights = panes.map((_, index) => Math.max(1, base + (index < spare ? 1 : 0)))
    let out = HOME
    panes.forEach((pane, index) => {
      const height = heights[index]
      const visible = this.visibleRows(pane.lines ?? [], columns, height, pane.scroll ?? 0)
      // Same bottom-align rule as the single-pane view.
      const lead = Math.max(0, height - visible.length)
      for (let row = 0; row < height; row += 1) {
        out += clipTo(row < lead ? '' : (visible[row - lead] ?? ''), columns) + RESET + CLEAR_LINE + '\r\n'
      }
      if (index < separators) out += '\u2500'.repeat(columns) + RESET + CLEAR_LINE + '\r\n'
    })
    for (const line of layerLines) out += clipTo(line, columns) + RESET + CLEAR_LINE + '\r\n'
    const prompt = frame.prompt ?? '❯ '
    const typed = frame.input ?? ''
    out += (frame.composing ? '\x1b[33m' : '') + clipTo(prompt + typed, columns) + RESET + CLEAR_LINE + '\r\n'
    out += ESC + '7m' + clipStatus(frame.status ?? '', columns) + RESET + CLEAR_LINE
    const cursorColumn = Math.min(columns, visibleWidth(prompt + typed) + 1)
    out += ESC + (rows - 1) + ';' + cursorColumn + 'H' + ESC + '?25h'
    this.stream.write(out)
  }

  /**
   * @param lines logical transcript lines (may contain ANSI colour)
   * @param frame { input, prompt, status, composing }
   */
  draw(lines, frame = {}) {
    const { columns, rows } = this.size()
    const typedLines = String(frame.input ?? '').split('\n')
    const inputExtra = Math.max(0, typedLines.length - 1)
    // One row for the rule that separates the transcript from the composer.
    const chrome = frame.noRule ? 2 : 3
    // Popup rows wrap now, so their height depends on the width: size them first
    // and give the transcript whatever is left.
    const layerLines = this.layerRows(frame.layerLines, columns, rows, chrome, inputExtra)
    const bodyRows = Math.max(1, rows - chrome - layerLines.length - inputExtra)
    // The side panel is pinned to the screen, not to the transcript: it belongs
    // beside whatever rows happen to be visible right now, so it is spliced here
    // after the viewport has been cut, never into the logical line list.
    const side = frame.side ?? null
    const bodyColumns = side ? Math.max(10, columns - side.width - 1) : columns
    const window = this.visibleRows(lines, bodyColumns, bodyRows, this.scrollFromBottom)
    // Short transcripts sit at the bottom of the viewport, the way a terminal
    // does. Leaving them at the top makes a new Session look empty: the text is
    // up there, off the top of what you are looking at.
    // Callers that already centred their block (the home screen) opt out of the
    // bottom-align rule; otherwise their padding is applied twice and the block
    // ends up glued to the bottom of the screen.
    const lead = frame.align === 'top' ? 0 : Math.max(0, bodyRows - window.length)
    let out = HOME
    for (let index = 0; index < bodyRows; index += 1) {
      const line = index < lead ? '' : (window[index - lead] ?? '')
      if (side) {
        const cell = padTo(line, bodyColumns)
        const sideText = clipTo(side.body[index] ?? '', side.width - 1)
        out += cell + '\u2502' + padTo(sideText, side.width - 1) + RESET + CLEAR_LINE + '\r\n'
      } else {
        out += line + RESET + CLEAR_LINE + '\r\n'
      }
    }
    for (const line of layerLines) out += clipTo(line, columns) + RESET + CLEAR_LINE + '\r\n'
    if (!frame.noRule) out += '\x1b[90m' + '\u2500'.repeat(columns) + RESET + CLEAR_LINE + '\r\n'
    const prompt = frame.prompt ?? '❯ '
    const typed = frame.input ?? ''
    const lines2 = String(typed).split('\n')
    out += (frame.composing ? '\x1b[33m' : '')
    lines2.forEach((line, index) => {
      const prefix = index === 0 ? prompt : '  '
      out += clipTo(prefix + line, columns) + RESET + CLEAR_LINE + (index === lines2.length - 1 ? '' : '\r\n')
    })
    out += RESET + CLEAR_LINE + '\r\n'
    out += ESC + '7m' + clipStatus(frame.status ?? '', columns) + RESET + CLEAR_LINE
    // Park the cursor after the last typed line, unless the caller placed it
    // somewhere else (the home screen puts it inside a centred box).
    const lastLine = lines2[lines2.length - 1] ?? ''
    // cursorRow is relative to the caller's lines array; the lead padding added
    // for bottom alignment shifts everything down by that many rows.
    const cursorRow = frame.cursorRow ? frame.cursorRow + lead : (rows - 1 - (lines2.length - 1))
    const cursorColumn = frame.cursorColumn ?? Math.min(columns, visibleWidth((lines2.length > 1 ? '  ' : prompt) + lastLine) + 1)
    out += ESC + Math.max(1, cursorRow) + ';' + Math.max(1, cursorColumn) + 'H' + ESC + '?25h'
    this.stream.write(out)
  }
}

/**
 * One logical line into screen rows. A wrapped message keeps its left margin:
 * without this the second screen row of a message starts at column 0 and the
 * transcript looks shredded.
 */
function wrapLine(line, columns) {
  const indent = leadingIndent(line, columns)
  if (indent === 0) return wrap(line, columns)
  const pieces = wrap(line, columns, indent)
  return pieces.map((piece, index) => (index === 0 ? piece : ' '.repeat(indent) + piece))
}

/**
 * Display cells of the line's left gutter: leading spaces plus the marks this
 * renderer puts there (▎ for a turn, ❯ for the prompt, ▸ for a cursor). Counting
 * only spaces left a wrapped user message starting at column 0, which breaks the
 * vertical rule into dashes.
 */
const GUTTER = new Set(['\u258e', '\u2502', '\u276f', '\u25b8'])
function leadingIndent(text, columns) {
  const plain = String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  let cells = 0
  for (const glyph of plain) {
    if (glyph === ' ') cells += 1
    else if (GUTTER.has(glyph)) cells += charWidth(glyph.codePointAt(0))
    else break
    if (cells >= 6) break
  }
  return Math.min(cells, Math.max(0, columns - 12))
}

function clipStatus(text, columns) {
  if (visibleWidth(text) <= columns) return text
  let out = ''
  let width = 0
  for (const glyph of String(text)) {
    const w = glyph.codePointAt(0) > 0x2e80 ? 2 : 1
    if (width + w > columns - 1) break
    out += glyph
    width += w
  }
  return out + '…'
}