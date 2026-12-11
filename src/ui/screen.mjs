// Alternate-screen owner: row-diffed frames, viewport scrolling, resize aware.
//
// Every row is written at an absolute position, so a row whose content did not
// change can be skipped entirely — the previous frame is still on screen. Each
// frame is committed inside DECSET 2026 (synchronized output) when the terminal
// understands it, and silently ignored when it does not.
import process from 'node:process'
import { clipTo, clipWithEllipsis } from './width.mjs'
import { artPackOf } from './art-pack.mjs'
import {
  ESC,
  RESET,
  CLEAR_LINE,
  DEFAULT_SPLIT_RATIO,
  computeVerticalPaneWidths,
  computeHorizontalPaneHeights,
  edgePlan,
  cleanTitleText,
  closeCellEscapes,
  resolvePalette,
  canDrawOuterBorder,
  buildOuterTopLine,
  formatStyledPaneHeader,
  resolveTopBar,
  emitTopBar,
  wrapLine,
  computePaneBounds,
  buildLayoutMetrics,
  formatVerticalPaneRow,
  formatSidePanelRow,
  detectBodyScrollShift,
} from './screen-layout.mjs'
import {
  measureComposer,
  renderComposer,
  computeLayerRows,
} from './screen-composer.mjs'

export {
  MIN_VERTICAL_PANE_WIDTH,
  MIN_HORIZONTAL_PANE_HEIGHT,
  DEFAULT_SPLIT_RATIO,
  SPLIT_RATIO_STEP,
  clampSplitRatio,
  computeVerticalPaneWidths,
  computeHorizontalPaneHeights,
  formatPaneHeaderText,
} from './screen-layout.mjs'

const HOME = ESC + 'H'
const SYNC_ON = ESC + '?2026h'
const SYNC_OFF = ESC + '?2026l'
const CURSOR_TAIL_RE = /\x1b\[\d+;\d+H\x1b\[\?25h$/u

// How many widths the wrap memo keeps side by side, and how many lines one
// generation of one width may hold before it ages out. Both are caches: a miss
// costs one re-wrap, so the fix for a full cache has to be eviction, never a
// wholesale clear.
const MEMO_MAX_WIDTHS = 4
const MEMO_LINES_PER_GENERATION = 32768

// The total the memo may hold, in estimated bytes. Four widths x two
// generations x 32768 lines bounds the entry count at 262144 but says nothing
// about what those entries weigh, and the same 262144 entries run from a few MB
// of short status lines to ~800 MB of wrapped tool output. Bytes are the thing
// that grows, so bytes are what gets a ceiling. 32 MiB is twice the measured
// cost of the widest case this client keeps on purpose - a 3000-event transcript
// live at four widths, ~1.4 KB an entry, 16.9 MB - and a fraction of the old
// worst case, so the cap only ever bites a transcript that was never going to
// fit anyway.
export const MEMO_MAX_BYTES = 32 * 1024 * 1024

// A memo entry near enough to what V8 keeps: a Map slot and the rows array for
// the entry, a small string object plus its array slot per row, and UTF-16's two
// bytes per code unit. Charged once per stored line, from lengths the wrap has
// already produced - accounting never walks the text a second time.
const MEMO_ENTRY_OVERHEAD = 64
const MEMO_ROW_OVERHEAD = 24
const MEMO_CHAR_BYTES = 2
const MEMO_GENERATION_SLOTS = ['hot', 'cold']

/** Estimated bytes one memo entry occupies: the key, its rows, and their slots. */
function memoEntryBytes(raw, rows) {
  let bytes = MEMO_ENTRY_OVERHEAD + MEMO_CHAR_BYTES * raw.length
  for (const row of rows) bytes += MEMO_ROW_OVERHEAD + MEMO_CHAR_BYTES * row.length
  return bytes
}

/**
 * Wrap memo, bucketed by column width and bounded per bucket *and* in total.
 *
 * A single Map reused across widths cannot survive split panes: two panes of
 * different widths alternate every frame, so clearing on a width change emptied
 * the cache - and re-wrapped the whole transcript - twice per frame. Keeping the
 * last few widths side by side makes the alternation free.
 *
 * Each width holds two generations rather than one Map, because eviction has to
 * cost O(1). Dropping the oldest entry one at a time looks fine until the
 * transcript is longer than the cache: a sequential scan then re-inserts what it
 * just evicted, so every line misses on every frame and the churn itself is pure
 * overhead. Ageing a whole generation out is O(1): a transcript that fits in two
 * generations stays fully cached (including the streaming tail), and one that
 * does not falls back to re-wrapping - the same cost the unmemoised path pays -
 * instead of getting slower.
 *
 * Per-bucket bounds were the hole: four widths x two generations x 32768 lines is
 * a bound on entries, not on memory, and the entries are the transcript. The
 * total is therefore capped in estimated bytes (MEMO_MAX_BYTES) and eviction
 * reaches across widths - the stalest generation of any width goes first, so a
 * second pane cannot keep a share the first has already lost, and neither is
 * cleared outright.
 */
export class WrapMemo {
  /**
   * @param maxWidths how many widths stay live
   * @param maxLines lines one generation may hold (0 = no line bound)
   * @param maxBytes estimated bytes the whole memo may hold (0 = no byte bound)
   */
  constructor(maxWidths = MEMO_MAX_WIDTHS, maxLines = MEMO_LINES_PER_GENERATION, maxBytes = MEMO_MAX_BYTES) {
    this.maxWidths = maxWidths
    this.maxLines = maxLines
    this.maxBytes = maxBytes
    // Half the budget per generation, so the two generations of one width add up
    // to the budget exactly: what fits is never aged out, and what does not fit
    // anywhere fails over to re-wrapping instead of evicting its own tail.
    this.maxGenerationBytes = maxBytes > 0 ? Math.max(1, Math.floor(maxBytes / 2)) : 0
    // One line may not claim more than this slice of the budget: caching a single
    // outsized line would evict thousands of useful ones and still re-wrap on the
    // frame that draws it, which is the more expensive of the two mistakes.
    this.maxEntryBytes = maxBytes > 0 ? Math.max(1, Math.floor(maxBytes / 8)) : 0
    this.buckets = new Map()
    // Creation counter: the oldest live generation carries the smallest stamp.
    this.seq = 0
    this.totalBytes = 0
    this.totalEntries = 0
    this.current = null
    this.currentWidth = 0
  }

  /** One generation: wrapped rows plus what they cost, stamped with its birth. */
  newGeneration() {
    this.seq += 1
    return { seq: this.seq, map: new Map(), cost: 0 }
  }

  /** Drop the memo's accounting for a generation; the Map itself is the GC's. */
  retire(gen) {
    if (gen === null) return
    this.totalBytes -= gen.cost
    this.totalEntries -= gen.map.size
    gen.cost = 0
  }

  /** Bucket for `columns`, created or re-promoted as most recently used. */
  bucketFor(columns) {
    if (this.currentWidth === columns && this.current !== null) return this.current
    let bucket = this.buckets.get(columns)
    if (bucket === undefined) {
      bucket = { hot: this.newGeneration(), cold: null }
      this.buckets.set(columns, bucket)
      // Map iteration order is insertion order: the first key is the stalest.
      if (this.buckets.size > this.maxWidths) {
        this.forget(this.buckets.keys().next().value)
      }
    } else {
      // Re-insert so this width stops looking like the stale one.
      this.buckets.delete(columns)
      this.buckets.set(columns, bucket)
    }
    this.current = bucket
    this.currentWidth = columns
    return bucket
  }

  /** Forget one width, its generations and the bytes they were charged. */
  forget(columns) {
    const bucket = this.buckets.get(columns)
    if (bucket === undefined) return
    this.buckets.delete(columns)
    this.retire(bucket.hot)
    this.retire(bucket.cold)
    if (this.current === bucket) {
      this.current = null
      this.currentWidth = 0
    }
  }

  /** Store one line in the hot generation, ageing the previous one out in O(1). */
  store(bucket, raw, rows) {
    const cost = memoEntryBytes(raw, rows)
    if (this.maxEntryBytes > 0 && cost > this.maxEntryBytes) return
    if (bucket.hot.map.has(raw) || (bucket.cold !== null && bucket.cold.map.has(raw))) return
    const hot = bucket.hot
    if ((this.maxLines > 0 && hot.map.size >= this.maxLines)
      || (this.maxGenerationBytes > 0 && hot.cost + cost > this.maxGenerationBytes)) {
      this.age(bucket)
    }
    const gen = bucket.hot
    gen.map.set(raw, rows)
    gen.cost += cost
    this.totalBytes += cost
    this.totalEntries += 1
    if (this.maxBytes > 0 && this.totalBytes > this.maxBytes) this.trim(gen)
  }

  /** Age the hot generation into cold and start a fresh hot; O(1), never a clear. */
  age(bucket) {
    this.retire(bucket.cold)
    bucket.cold = bucket.hot
    bucket.hot = this.newGeneration()
  }

  /**
   * Evict whole generations until the total fits again, stalest first, whichever
   * width holds them. `live` - the generation the frame in flight is writing - is
   * never a candidate: evicting it would throw away the lines just wrapped and the
   * next frame would pay for them again.
   *
   * The scan covers at most maxWidths buckets of two generations each, so it stays
   * a constant per eviction and never walks the transcript.
   */
  trim(live) {
    while (this.totalBytes > this.maxBytes) {
      let bucket = null
      let slot = null
      let stalest = null
      for (const candidate of this.buckets.values()) {
        for (const key of MEMO_GENERATION_SLOTS) {
          const gen = candidate[key]
          if (gen === null || gen === live || gen.cost === 0) continue
          if (stalest === null || gen.seq < stalest.seq) {
            stalest = gen
            bucket = candidate
            slot = key
          }
        }
      }
      // Nothing left to evict: the one generation being written is what is over
      // budget, and the alternative to keeping it is re-wrapping every frame.
      if (stalest === null) return
      bucket[slot] = slot === 'hot' ? this.newGeneration() : null
      this.retire(stalest)
    }
  }

  /** Entries held for the most recently used width. */
  get size() {
    if (this.current === null) return 0
    return this.current.hot.map.size + (this.current.cold === null ? 0 : this.current.cold.map.size)
  }

  get(raw) {
    if (this.current === null) return undefined
    const hit = this.current.hot.map.get(raw)
    return hit !== undefined ? hit : (this.current.cold === null ? undefined : this.current.cold.map.get(raw))
  }

  has(raw) {
    if (this.current === null) return false
    return this.current.hot.map.has(raw) || (this.current.cold !== null && this.current.cold.map.has(raw))
  }

  set(raw, rows) {
    this.store(this.bucketFor(this.currentWidth), raw, rows)
    return this
  }

  /** Forget every width; the next frame re-wraps what it draws. */
  clear() {
    this.buckets.clear()
    this.totalBytes = 0
    this.totalEntries = 0
    this.current = null
    this.currentWidth = 0
  }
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
    this.memo = new WrapMemo()
    // Row cache: index 0 is the outer top border, 1..rows are body/composer rows.
    this.rowCache = []
    this.rowGeometry = ''
    this.prevBodyMeta = null
  }

  /** Forget the last frame so the next draw repaints every row. */
  invalidate() {
    this.rowCache = []
    this.rowGeometry = ''
    this.prevBodyMeta = null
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
      this.stream.write(SYNC_ON + HOME + out.slice(0, tail.index) + SYNC_OFF + tail[0])
      return
    }
    this.stream.write(SYNC_ON + HOME + out + SYNC_OFF)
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
      this.prevBodyMeta = null
    }
    let out = ''
    let rowNum = 1
    if (borderOn) {
      const topLine = buildOuterTopLine(columns, frame, pal, sgrReset)
      if (this.rowCache[0] !== topLine) {
        this.rowCache[0] = topLine
        out += ESC + '1;1H' + CLEAR_LINE + topLine + '\r\n'
      }
      rowNum = 2
    }
    const buildRowMeta = (r, content, closeSrc = content, opts = {}) => {
      const close = closeCellEscapes(closeSrc, sgrReset)
      const framed = borderOn && !opts.raw
      const gutter = framed ? (opts.gutter || '\u2502') : ''
      const leftCap = framed ? (opts.leftGutter || '\u2502') : ''
      const left = framed ? borderCol + leftCap + sgrReset : ''
      const right = framed
        ? ESC + r + ';' + columns + 'H' + borderCol + gutter + sgrReset
        : ''
      const key = left + content + close + right + gutter + leftCap + (opts.noNewline ? '\u0000' : '') + (opts.raw ? '\u0001' : '')
      return { key, close, left, right }
    }
    const rowKey = (content, closeSrc = content, opts = {}) =>
      buildRowMeta(0, content, closeSrc, opts).key
    /**
     * One row, skipped when it is byte-identical to what the last frame left on
     * screen. Absolute positioning is what makes the skip safe: a skipped row is
     * never reached by a relative cursor move.
     */
    const emitRow = (r, content, closeSrc = content, opts = {}) => {
      // Never write past the last row: in the alternate screen a newline on the
      // bottom line scrolls the whole frame up and leaves the top row missing and
      // the bottom rows overlapping. A layout that overshoots is a bug, but it
      // must not corrupt the screen on the way out.
      if (r > rows) return ''
      const { key, close, left, right } = buildRowMeta(r, content, closeSrc, opts)
      if (this.rowCache[r] === key) return ''
      this.rowCache[r] = key
      // Erase BEFORE the content, never after: a row that fills every column
      // leaves the cursor in DECAWM's pending-wrap state, so a trailing ESC[K
      // eats the row's last cell (the frame's corner glyph). Clearing first also
      // removes whatever a previous, longer frame left behind.
      return ESC + r + ';1H' + CLEAR_LINE + left + content + close + right
        + (opts.noNewline ? '' : '\r\n')
    }
    return { columns, rows, innerCols, innerRows, colOffset, rowOffset, borderOn, sgrReset, box, out, rowNum, emitRow, rowKey }
  }

  _prepareFrame(frame) {
    const pal = resolvePalette(frame, this.palette)
    const ctx = this._beginBox(frame, pal)
    const topBarLines = resolveTopBar(frame, ctx.innerRows)
    emitTopBar(ctx, topBarLines)
    const contentRows = Math.max(1, ctx.innerRows - topBarLines.length)
    const composer = measureComposer(frame, ctx.innerCols, contentRows)
    const layerInput = frame.layerEntries ?? frame.layerLines
    const layerLines = this.layerRows(layerInput, ctx.innerCols, contentRows, composer.chromeRows, composer.inputExtra)
    const bodyRows = Math.max(1, contentRows - composer.chromeRows - layerLines.length - composer.inputExtra)
    return { pal, ctx, topBarLines, composer, layerLines, bodyRows }
  }

  _finishFrame(out, rowNum, ctx, frame, pal, composer, layerLines, lead = 0) {
    const { innerCols, innerRows, box, emitRow } = ctx
    let acc = out
    let r = rowNum
    for (const line of layerLines) {
      const clipped = clipTo(line, innerCols)
      acc += emitRow(r, clipped, clipped)
      r += 1
    }
    acc += renderComposer(frame, innerCols, innerRows, pal, composer, lead, r, box, emitRow)
    this.writeFrame(acc)
  }

  /**
   * Attempt a hardware DECSTBM scroll-region shift when consecutive frames differ
   * only by a vertical scroll of the transcript body, updating `this.rowCache`.
   */
  _tryScrollRegion(nextBodyKeys, blankKey, topRow, bottomRow, bodyRows, fullRepaint) {
    const prevMeta = this.prevBodyMeta
    if (
      !prevMeta
      || prevMeta.topRow !== topRow
      || prevMeta.bottomRow !== bottomRow
      || prevMeta.keys.length !== bodyRows
      || fullRepaint
    ) {
      return ''
    }
    const shift = detectBodyScrollShift(nextBodyKeys, prevMeta.keys, blankKey, bodyRows)
    if (!shift) return ''
    const { dir, count } = shift
    if (dir === 'up') {
      for (let r = topRow; r <= bottomRow - count; r += 1) {
        this.rowCache[r] = this.rowCache[r + count]
      }
      for (let r = bottomRow - count + 1; r <= bottomRow; r += 1) {
        this.rowCache[r] = undefined
      }
      return ESC + topRow + ';' + bottomRow + 'r'
        + ESC + bottomRow + ';1H'
        + ESC + count + 'S'
        + ESC + 'r'
    }
    for (let r = bottomRow; r >= topRow + count; r -= 1) {
      this.rowCache[r] = this.rowCache[r - count]
    }
    for (let r = topRow; r < topRow + count; r += 1) {
      this.rowCache[r] = undefined
    }
    return ESC + topRow + ';' + bottomRow + 'r'
      + ESC + topRow + ';1H'
      + ESC + count + 'T'
      + ESC + 'r'
  }

  enter() {
    if (this.entered) return
    this.entered = true
    this.invalidate()
    // SGR mouse reporting so the wheel can scroll the viewport.
    // `>1u` asks for the kitty keyboard protocol's "disambiguate" level: Shift+Enter
    // becomes its own sequence instead of the same CR as Enter. Terminals that do
    // not implement it ignore the push, so no probe is needed.
    // `?1004h` enables DECSET 1004 focus reporting (`\x1b[I` / `\x1b[O`).
    this.stream.write(ESC + '?1049h' + ESC + '?25l' + ESC + '2J' + ESC + '?1000h' + ESC + '?1006h' + ESC + '?2004h' + ESC + '?1004h' + ESC + '>1u')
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
    this.stream.write(RESET + ESC + 'r' + ESC + '?1004l' + ESC + '?2004l' + ESC + '?1000l' + ESC + '?1006l' + ESC + '<u' + ESC + '?25h' + ESC + '?1049l' + '\x1b]2;\x07')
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
   * Screen rows for one logical line, memoised per width when cacheable.
   * Transient lines (such as streaming deltas) bypass the memo so they do not
   * evict stable history.
   */
  rowsOf(line, columns, { cacheable = true } = {}) {
    const isObj = line !== null && typeof line === 'object'
    const raw = isObj ? String(line.text ?? '') : String(line ?? '')
    const allowCache = cacheable && (!isObj || line.cacheable !== false)
    if (!allowCache) return wrapLine(raw, columns)

    const memo = this.memo
    // The frame that just drew used one width for every line; only a real
    // width change pays for the bucket lookup.
    const bucket = memo.currentWidth === columns && memo.current !== null
      ? memo.current
      : memo.bucketFor(columns)
    const hot = bucket.hot.map.get(raw)
    if (hot !== undefined) return hot
    if (bucket.cold !== null) {
      const cold = bucket.cold.map.get(raw)
      if (cold !== undefined) return cold
    }
    const rows = wrapLine(raw, columns)
    memo.store(bucket, raw, rows)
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
    return computeLayerRows(rawOrEntries, columns, rows, chromeRows, inputExtra)
  }

  /**
   * Several panes side by side, each with its own transcript.
   * @param frame panes: [{ lines, footer, title, sessionId, scroll }], plus input/prompt
   */
  drawPanes(frame = {}) {
    const panes = frame.panes ?? []
    if (panes.length <= 1) {
      const only = panes[0] ?? { lines: [] }
      this.scrollFromBottom = only.scroll ?? 0
      return this.draw(only.lines, {
        ...frame,
        footer: frame.footer ?? only.footer,
        turnLines: only.turnLines,
      })
    }
    if (frame.orientation === 'horizontal') return this.drawStacked(panes, frame)

    this.prevBodyMeta = null
    const { pal, ctx, topBarLines, composer, layerLines, bodyRows } = this._prepareFrame(frame)
    const { innerCols, colOffset, sgrReset, emitRow } = ctx
    let { out, rowNum } = ctx

    const count = panes.length
    const splitRatio = Number.isFinite(frame.splitRatio) ? frame.splitRatio : DEFAULT_SPLIT_RATIO
    const widths = computeVerticalPaneWidths(innerCols, count, splitRatio)
    const cellWidth = widths[0] ?? Math.max(1, Math.floor((innerCols - (count - 1) * 3) / count))
    const paneBounds = computePaneBounds(widths, colOffset)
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
    this.layoutMetrics = buildLayoutMetrics(ctx, topBarLines.length, bodyRows, {
      orientation: 'vertical',
      paneCount: count,
      cellWidth,
      paneBounds,
      splitRatio,
      stackedBounds: null,
    })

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
        headerLine += formatStyledPaneHeader(pane, focused, maxHeaderW, pack, pal, sgrReset, isLastPane ? 0 : paneW)
        colPos += paneW
      })
      out += emitRow(rowNum, headerLine, '')
      rowNum += 1
    }

    // The gutter follows the focused pane: with several transcripts side by side,
    // "where am I" only has one answer.
    const edge = edgePlan(paneWindows[focusIndex])
    for (let row = 0; row < paneBodyRows; row += 1) {
      const rowOut = formatVerticalPaneRow(columns2d, row, widths, cellWidth, colOffset, sgrReset, divider)
      const lastCell = columns2d[columns2d.length - 1]?.[row] ?? ''
      const gutter = edge?.get(row)
      out += emitRow(rowNum, rowOut, lastCell, gutter ? { gutter } : undefined)
      rowNum += 1
    }

    this._finishFrame(out, rowNum, ctx, frame, pal, composer, layerLines, 0)
  }

  /** Panes stacked top to bottom, separated by a rule. */
  drawStacked(panes, frame = {}) {
    this.prevBodyMeta = null
    const { pal, ctx, topBarLines, composer, layerLines, bodyRows } = this._prepareFrame(frame)
    const { innerCols, sgrReset, emitRow } = ctx
    let { out, rowNum } = ctx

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
          const padWidth = pack === 'engineering' ? innerCols : 0
          out += emitRow(rowNum, formatStyledPaneHeader(pane, focused, innerCols, pack, pal, sgrReset, padWidth), '')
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
    this.layoutMetrics = buildLayoutMetrics(ctx, topBarLines.length, bodyRows, {
      orientation: 'horizontal',
      paneCount: count,
      cellWidth: innerCols,
      paneBounds: stackedBounds,
      splitRatio,
      stackedBounds,
    })

    this._finishFrame(out, rowNum, ctx, frame, pal, composer, layerLines, 0)
  }

  /**
   * @param lines logical transcript lines (may contain ANSI colour)
   * @param frame { input, cursor, prompt, footer, topBarLines, ruleLabel, ruleRight, composing, toast, palette, theme, capability }
   */
  draw(lines, frame = {}) {
    const { pal, ctx, topBarLines, composer, layerLines, bodyRows } = this._prepareFrame(frame)
    const { rows, innerCols, colOffset, borderOn, sgrReset, emitRow, rowKey } = ctx
    let { out, rowNum } = ctx

    const side = frame.side ?? null
    const rawSideWidth = side ? Math.floor(Number(side.width) || 0) : 0
    const sideCols = side && innerCols > 12
      ? Math.min(rawSideWidth, Math.max(0, innerCols - 5))
      : 0
    const showSide = Boolean(side) && sideCols >= 3 && (innerCols - sideCols - 1) >= 4
    const bodyColumns = showSide ? (innerCols - sideCols - 1) : innerCols
    const bodyInner = showSide ? Math.max(1, bodyColumns - 1) : innerCols
    const wrapWidth = showSide ? bodyInner : (borderOn ? Math.max(1, innerCols) : innerCols)
    const win = this.visibleWindow(
      lines ?? [],
      wrapWidth,
      bodyRows,
      this.scrollFromBottom,
      { cacheablePerLine: frame.cacheablePerLine, transientTail: frame.transientTail ?? 0, turnLines: frame.turnLines },
    )
    this.paneMetrics = [{ total: win.total, bodyRows: win.bodyRows }]
    this.paneTotals = [win.total]
    this.layoutMetrics = buildLayoutMetrics(ctx, topBarLines.length, bodyRows, {
      orientation: 'single',
      paneCount: 1,
      cellWidth: bodyColumns,
      paneBounds: [{ index: 0, startCol: 1 + colOffset, endCol: colOffset + bodyColumns, width: bodyColumns }],
      stackedBounds: null,
    })

    const lead = frame.align === 'top' ? 0 : Math.max(0, bodyRows - win.rows.length)
    const borderStyle = pal.border || pal.dim || ''
    const edge = borderOn ? edgePlan(win) : null
    const topRow = rowNum
    const bottomRow = rowNum + bodyRows - 1
    const eligibleForNext = !showSide && !borderOn && bodyRows >= 3 && !frame?.modalDim && bottomRow <= rows
    let nextBodyKeys = null

    if (!showSide && !borderOn) {
      const bodyLines = new Array(bodyRows)
      nextBodyKeys = new Array(bodyRows)
      const blankKey = rowKey('', '')
      for (let index = 0; index < bodyRows; index += 1) {
        const line = index < lead ? '' : (win.rows[index - lead] ?? '')
        bodyLines[index] = line
        nextBodyKeys[index] = rowKey(line, line)
      }

      if (eligibleForNext) {
        out += this._tryScrollRegion(nextBodyKeys, blankKey, topRow, bottomRow, bodyRows, frame?.fullRepaint)
      }

      for (let index = 0; index < bodyRows; index += 1) {
        const line = bodyLines[index]
        out += emitRow(rowNum, line, line)
        rowNum += 1
      }
    } else {
      for (let index = 0; index < bodyRows; index += 1) {
        const line = index < lead ? '' : (win.rows[index - lead] ?? '')
        if (showSide) {
          const sideInner = Math.max(1, sideCols - 2)
          const sideText = clipTo(side.body?.[index] ?? '', sideInner)
          const rowContent = formatSidePanelRow(line, bodyInner, bodyColumns, colOffset, borderStyle, sgrReset, sideText)
          out += emitRow(rowNum, rowContent, sideText)
        } else {
          const safeLine = borderOn ? clipTo(line, innerCols) : line
          const gutter = edge?.get(index)
          out += emitRow(rowNum, safeLine, safeLine, gutter ? { gutter } : undefined)
        }
        rowNum += 1
      }
    }
    this.prevBodyMeta = eligibleForNext ? { topRow, bottomRow, keys: nextBodyKeys } : null
    this._finishFrame(out, rowNum, ctx, frame, pal, composer, layerLines, lead)
  }
}
