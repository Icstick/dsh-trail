// The screen writes ANSI; these tests feed it a fake stream and read the output
// back. Nothing here needs a terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  Screen,
  WrapMemo,
  MEMO_MAX_BYTES,
  clampSplitRatio,
  computeVerticalPaneWidths,
  computeHorizontalPaneHeights,
  formatPaneHeaderText,
} from '../src/ui/screen.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { SPIN_FRAMES } from '../src/ui/spin.mjs'
import { VirtualScreen } from './e2e/harness/tui-runner.mjs'

const fakeStream = (columns, rows) => {
  const chunks = []
  return {
    columns,
    rows,
    chunks,
    write(text) { chunks.push(text); return true },
    get text() { return chunks.join('') },
    clear() { chunks.length = 0 },
  }
}

const screenOf = (columns = 80, rows = 24) => {
  const stream = fakeStream(columns, rows)
  return { screen: new Screen(stream), stream }
}

test('size falls back to 80x24 when the stream reports nothing', () => {
  const { screen } = screenOf(0, 0)
  assert.deepEqual(screen.size(), { columns: 80, rows: 24 })
})

test('size never goes below 20 columns or 6 rows', () => {
  const { screen } = screenOf(5, 2)
  assert.deepEqual(screen.size(), { columns: 20, rows: 6 })
})

test('scroll clamps to the range the content allows', () => {
  const { screen } = screenOf()
  screen.scroll(100, 50, 10)   // content 50, body 10 -> max 40
  assert.equal(screen.scrollFromBottom, 40)
  screen.scroll(-100, 50, 10)
  assert.equal(screen.scrollFromBottom, 0)
})

test('scroll on content shorter than the body never moves', () => {
  const { screen } = screenOf()
  screen.scroll(10, 5, 10)
  assert.equal(screen.scrollFromBottom, 0)
})

test('follow resets to the bottom', () => {
  const { screen } = screenOf()
  screen.scroll(20, 100, 10)
  assert.ok(screen.scrollFromBottom > 0)
  screen.follow()
  assert.equal(screen.scrollFromBottom, 0)
})

test('visibleRows returns at most bodyRows lines, anchored at the bottom', () => {
  const { screen } = screenOf()
  const lines = Array.from({ length: 100 }, (_, i) => 'line' + i)
  const visible = screen.visibleRows(lines, 40, 10, 0)
  assert.equal(visible.length, 10)
  assert.equal(visible[9], 'line99', 'the newest line is at the bottom')
})

test('visibleRows with scroll set moves the window up', () => {
  const { screen } = screenOf()
  const lines = Array.from({ length: 100 }, (_, i) => 'line' + i)
  const visible = screen.visibleRows(lines, 40, 10, 5)
  assert.equal(visible[9], 'line94', 'five lines above the newest')
})

test('visibleRows records the totals the caller reads back', () => {
  const { screen } = screenOf()
  screen.visibleRows(['a', 'b', 'c'], 40, 10, 0)
  assert.equal(screen.lastTotal, 3)
  assert.equal(screen.lastBody, 10)
})

test('visibleRows wraps long lines before counting them', () => {
  const { screen } = screenOf()
  const visible = screen.visibleRows(['x'.repeat(100)], 20, 10, 0)
  assert.equal(visible.length, 5, '100 characters at 20 columns is 5 rows')
})

test('single-pane draw writes a cursor position and shows the cursor', () => {
  const { screen, stream } = screenOf(40, 10)
  screen.draw(['hello'], { input: 'abc', status: 'S' })
  assert.ok(stream.text.includes('\u001b[?25h'), 'cursor is shown at the end')
  assert.match(stream.text, /\u001b\[\d+;\d+H/, 'cursor is positioned')
})

test('the outer frame keeps the last cell of its top and bottom border', () => {
  const { screen, stream } = screenOf(40, 10)
  screen.draw(['hello'], { input: '', status: 'S', outerBorder: true })
  // Erase-then-write: a trailing ESC[K after a row that fills every column lands
  // on DECAWM's pending-wrap cell and eats the corner glyph.
  const rows = stream.text.split('\r\n')
  const topRow = rows.find(row => stripAnsi(row).includes('\u256d'))
  const bottomRow = rows.find(row => stripAnsi(row).includes('\u2570'))
  assert.ok(topRow.includes('\u001b[K'), 'the top row is cleared as part of drawing it')
  assert.ok(topRow.indexOf('\u001b[K') < topRow.indexOf('\u256d'), 'the clear comes before the border')
  assert.equal(stripAnsi(topRow).endsWith('\u256e'), true, 'the top-right corner is the last cell of its row')
  assert.equal(stripAnsi(bottomRow).endsWith('\u256f'), true, 'the bottom-right corner survives to the end')
})

test('single-pane draw keeps every row within the terminal width', () => {
  const { screen, stream } = screenOf(20, 10)
  screen.draw(['x'.repeat(200)], { input: 'y'.repeat(50), status: 'z'.repeat(80) })
  for (const line of stripAnsi(stream.text).split('\r\n')) {
    assert.ok(visibleWidth(line) <= 20, 'row wider than the terminal: ' + JSON.stringify(line))
  }
})

test('two panes draw a separator and ignore legacy status while rendering explicit footer', () => {
  const { screen, stream } = screenOf(60, 10)
  screen.drawPanes({
    panes: [{ lines: ['left'], status: 'L' }, { lines: ['right'], status: 'R' }],
    input: '', status: 'LEGACY_BOTTOM',
  })
  assert.ok(stream.text.includes('\u2502'), 'vertical separator between panes')
  assert.equal(stream.text.includes('LEGACY_BOTTOM'), false, 'legacy frame.status is ignored')

  const withFooter = screenOf(60, 10)
  withFooter.screen.drawPanes({
    panes: [{ lines: ['left'] }, { lines: ['right'] }],
    input: '', footer: 'FOOTER_TEXT',
  })
  assert.ok(withFooter.stream.text.includes('FOOTER_TEXT'), 'explicit frame.footer renders on bottom row')
})

test('an empty pane list still draws something', () => {
  const { screen, stream } = screenOf(40, 10)
  assert.doesNotThrow(() => screen.drawPanes({ panes: [] }))
  assert.ok(stream.text.length > 0)
})

test('a zero-height body still draws without throwing', () => {
  const { screen } = screenOf(20, 6)
  assert.doesNotThrow(() => screen.draw([], { input: '', status: '' }))
})
test('a side panel is spliced beside the visible rows, not the line list', () => {
  const { screen, stream } = screenOf(60, 10)
  const lines = Array.from({ length: 100 }, (_, i) => 'row' + i)
  const side = { width: 20, body: ['HEAD', 'ctx 25%'] }
  screen.draw(lines, { input: '', status: '', side })
  const rows = stripAnsi(stream.text).split('\r\n')
  // The panel starts at the top of the viewport, not at line 0 of the transcript.
  assert.ok(rows[0].includes('HEAD'), JSON.stringify(rows[0]))
  assert.ok(rows[0].includes('\u2502'), 'a rule separates body and panel')
  // The panel is pinned to the top of the viewport while the body shows the tail.
  const bodyRows = 10 - 2
  const firstVisible = rows[0].match(/row(\d+)/)
  assert.ok(firstVisible, 'a transcript row is visible: ' + JSON.stringify(rows[0]))
  assert.equal(Number(firstVisible[1]), 100 - bodyRows, 'the window is anchored at the bottom')
})

test('without a side panel no rule is drawn', () => {
  const { screen, stream } = screenOf(60, 10)
  screen.draw(['a', 'b'], { input: '', status: '' })
  assert.equal(stripAnsi(stream.text).includes('\u2502'), false)
})

test('a side panel leaves the body narrower, so rows are wrapped earlier', () => {
  const { screen, stream } = screenOf(60, 10)
  const long = 'x'.repeat(120)
  screen.draw([long], { input: '', status: '', side: { width: 20, body: [] } })
  for (const row of stripAnsi(stream.text).split('\r\n')) {
    assert.ok(visibleWidth(row) <= 60, 'row too wide: ' + visibleWidth(row))
  }
})
test('wrapped rows are memoised per width and stay correct', () => {
  const { screen } = screenOf()
  const long = 'x'.repeat(50)
  const at20 = screen.rowsOf(long, 20)
  assert.deepEqual(at20, ['x'.repeat(20), 'x'.repeat(20), 'x'.repeat(10)])
  assert.strictEqual(screen.rowsOf(long, 20), at20, 'the same width reuses what it already wrapped')

  const at10 = screen.rowsOf(long, 10)
  assert.deepEqual(at10, Array.from({ length: 5 }, () => 'x'.repeat(10)), 'a narrower width wraps into more rows')
  assert.notStrictEqual(at10, at20)

  // Coming back to the first width must be a hit: a width the other pane just
  // used may not cost a re-wrap when the split flips back.
  assert.strictEqual(screen.rowsOf(long, 20), at20, 'the earlier width is still cached')
  assert.strictEqual(screen.rowsOf(long, 10), at10, 'and so is the one that replaced it')
})

test('two panes alternating widths re-wrap nothing (6000 lines, 20 swaps)', () => {
  const { screen: alternating } = screenOf()
  const lines = Array.from({ length: 6000 }, (_, i) => 'line ' + i + ' ' + 'x'.repeat(60))
  const frames = 40 // 20 swaps out and back

  // Start warm: this measures a redraw of a history already on screen, not the
  // one-off fill every first frame pays.
  alternating.visibleWindow(lines, 99, 30, 0)
  alternating.visibleWindow(lines, 100, 30, 0)

  const alternatingStart = performance.now()
  for (let i = 0; i < frames; i += 1) {
    alternating.visibleWindow(lines, i % 2 === 0 ? 99 : 100, 30, 0)
  }
  const alternatingMs = performance.now() - alternatingStart

  // The yardstick is the uncached path, not the single-width path. Comparing against
  // single width assumed both cost the same; one darwin-x64 runner measured 5.18x and
  // another run of the same test 15.0x, because two buckets over a 12 MB table are
  // genuinely dearer than one over 6 MB on a slow CPU — the ratio said nothing about
  // whether the cache worked. Clearing the memo every frame IS the failure this guards
  // against, so measure that on the same machine and require the cached path to win by
  // a wide margin. When the cache is broken this comparison degenerates to 1:1.
  const { screen: flushed } = screenOf()
  flushed.visibleWindow(lines, 99, 30, 0)
  flushed.visibleWindow(lines, 100, 30, 0)
  const flushedStart = performance.now()
  for (let i = 0; i < frames; i += 1) {
    flushed.memo.clear()
    flushed.visibleWindow(lines, i % 2 === 0 ? 99 : 100, 30, 0)
  }
  const flushedMs = performance.now() - flushedStart
  assert.ok(
    alternatingMs * 5 <= flushedMs,
    'cached alternation took ' + alternatingMs.toFixed(2) + 'ms, under 5x faster than the uncached '
      + flushedMs.toFixed(2) + 'ms',
  )
  // The budget must not be what buys that speed: both widths are still cached,
  // and the two of them stay inside the memo's own ceiling.
  assert.deepEqual(alternating.visibleWindow(lines, 99, 30, 0).rows, lines.slice(-30))
  assert.equal(
    alternating.memo.totalEntries,
    2 * lines.length,
    'both widths are still cached after the alternation, got ' + alternating.memo.totalEntries + ' entries',
  )
  assert.equal(
    alternating.memo.maxBytes,
    MEMO_MAX_BYTES,
    'a Screen built without options is not budgeted',
  )
  assert.ok(
    alternating.memo.totalBytes <= alternating.memo.maxBytes,
    'the memo is over its budget: ' + alternating.memo.totalBytes + ' > ' + alternating.memo.maxBytes,
  )
})

test('a transcript past the old 20k cap keeps its memo (20002 lines, three warm frames)', () => {
  const { screen } = screenOf()
  const lines = Array.from({ length: 20002 }, (_, i) => 'line ' + i)
  // The fill frame is allowed to be slow; the frames after it must not re-wrap
  // the whole history because the line count crossed a round number.
  const timed = () => {
    const start = performance.now()
    screen.visibleWindow(lines, 100, 30, 0)
    return performance.now() - start
  }
  const cold = timed() // one full re-wrap of this exact fixture, on this machine
  const timings = []
  for (let i = 0; i < 3; i += 1) timings.push(timed())
  const worst = Math.max(...timings)
  const best = Math.min(...timings)
  // Judged against the fixture's own re-wrap instead of a fixed millisecond
  // budget. A memo hit is one map lookup per line, a miss is a full re-wrap, so
  // the two differ by an order of magnitude on any machine; the old `worst <= 5`
  // measured at 85-95% of its limit here, which let CI hardware decide the
  // verdict instead of the memo. The 32ms floor keeps the ratio honest on a box
  // where wrapping is far cheaper than it is here.
  const rewrapMs = Math.max(cold, 32)
  assert.ok(
    best * 8 <= rewrapMs,
    'warm frames took ' + timings.map(ms => ms.toFixed(2)).join(' / ') +
      'ms against a single re-wrap of the same fixture at ' + cold.toFixed(2) + 'ms',
  )
  // Backstop for a frame that is slow for its own reasons; it widens with this
  // machine's own re-wrap so a slower box is not failed for being slower.
  assert.ok(
    worst <= Math.max(20, rewrapMs / 8),
    'warm frames took ' + timings.map(ms => ms.toFixed(2)).join(' / ') + 'ms, over the backstop',
  )
  assert.deepEqual(screen.visibleWindow(lines, 100, 30, 0).rows, lines.slice(-30))
})

test('a changed line gets its own rows, not the cached ones', () => {
  const { screen } = screenOf()
  const short = screen.visibleRows(['hello'], 20, 10, 0)
  screen.visibleRows(['hello, and now a considerably longer line'], 20, 10, 0)
  assert.deepEqual(screen.visibleRows(['hello'], 20, 10, 0), short)
})

test('visibleRows supports array iteration AND destructuring { rows, total, bodyRows }', () => {
  const { screen } = screenOf()
  const lines = Array.from({ length: 12 }, (_, i) => 'line' + i)
  const res = screen.visibleRows(lines, 40, 5, 0)
  assert.equal(Array.isArray(res), true)
  assert.equal(res.total, 12)
  assert.equal(res.bodyRows, 5)
  assert.equal(res.rows, res)
  assert.deepEqual([...res], ['line7', 'line8', 'line9', 'line10', 'line11'])
  const win = screen.visibleWindow(lines, 40, 5, 2)
  assert.equal(win.total, 12)
  assert.equal(win.bodyRows, 5)
  assert.deepEqual(win.rows, ['line5', 'line6', 'line7', 'line8', 'line9'])
})

test('rowsOf and visibleWindow bypass memo for transient/streaming lines', () => {
  const { screen } = screenOf()
  screen.rowsOf('stable line', 40, { cacheable: true })
  assert.equal(screen.memo.size, 1)
  screen.rowsOf('streaming delta 1', 40, { cacheable: false })
  screen.rowsOf({ text: 'streaming obj', cacheable: false }, 40)
  assert.equal(screen.memo.size, 1, 'non-cacheable lines do not pollute memo')

  screen.visibleRows(['a', 'b', 'tail-1', 'tail-2'], 40, 10, 0, { transientTail: 1 })
  assert.equal(screen.memo.has('tail-1'), true)
  assert.equal(screen.memo.has('tail-2'), false)
})

test('ageing a generation does not lose the lines it aged out', () => {
  const { screen } = screenOf()
  // Two lines per generation and no byte budget: the swap is what is under test.
  screen.memo = new WrapMemo(4, 2, 0)
  const alpha = screen.rowsOf('alpha', 40)
  const beta = screen.rowsOf('beta', 40)
  assert.strictEqual(screen.rowsOf('alpha', 40), alpha, 'same width, same line: one wrap')

  // A third line fills the hot generation, so alpha and beta age into cold.
  const gamma = screen.rowsOf('gamma', 40)
  assert.strictEqual(screen.rowsOf('alpha', 40), alpha, 'the aged-out generation is still a hit')
  assert.strictEqual(screen.rowsOf('beta', 40), beta)
  assert.strictEqual(screen.rowsOf('gamma', 40), gamma)

  // Two more lines age gamma's generation out in turn and retire alpha's.
  screen.rowsOf('delta', 40)
  screen.rowsOf('epsilon', 40)
  assert.strictEqual(screen.rowsOf('gamma', 40), gamma, 'the generation that was hot last swap survives this one')
  const rewrapped = screen.rowsOf('alpha', 40)
  assert.notStrictEqual(rewrapped, alpha, 'two swaps back the line is no longer cached')
  assert.deepEqual(rewrapped, alpha, 'and re-wrapping it still gives the same rows')
})

test('a flood far past the memo budget is capped to it and keeps the newest lines', () => {
  const budget = 512 * 1024
  const { screen } = screenOf()
  // No line bound: the byte budget is the only ceiling under test.
  screen.memo = new WrapMemo(4, 0, budget)
  const line = i => 'line ' + i + ' ' + 'x'.repeat(240)
  const flood = Array.from({ length: 4000 }, (_, i) => line(i))
  // ~1.1 KB per entry is ~4.5 MB against a 512 KB budget: far too much to keep.
  screen.visibleWindow(flood, 99, 30, 0)

  assert.ok(
    screen.memo.totalBytes <= budget,
    'the memo holds ' + screen.memo.totalBytes + ' bytes against a budget of ' + budget,
  )
  assert.ok(
    screen.memo.totalEntries < flood.length / 4,
    'the memo kept ' + screen.memo.totalEntries + ' of ' + flood.length + ' lines',
  )
  // What was used last is what survived: the newest line is served from the memo
  // instead of being re-wrapped, which is the whole point of a cache under
  // pressure - the budget may not turn into a clear.
  const tail = flood[flood.length - 1]
  const tailRows = screen.memo.get(tail)
  assert.notEqual(tailRows, undefined, 'the newest line was evicted')
  assert.strictEqual(screen.rowsOf(tail, 99), tailRows, 'the newest line is served from the memo')
  // And it is the stale end that paid for it.
  assert.equal(screen.memo.get(flood[0]), undefined, 'the oldest line is still cached')
})

test('one budget covers every width: a second pane evicts the first instead of getting its own', () => {
  const budget = 64 * 1024
  const { screen } = screenOf()
  screen.memo = new WrapMemo(4, 0, budget)
  const line = (tag, i) => tag + ' ' + i + ' ' + 'x'.repeat(240)
  const left = Array.from({ length: 200 }, (_, i) => line('left', i))
  screen.visibleWindow(left, 99, 30, 0)
  const leftTail = screen.memo.get(left[left.length - 1])
  assert.notEqual(leftTail, undefined, 'the left pane is not cached to begin with')
  assert.ok(screen.memo.totalBytes <= budget, 'one width stays inside the budget')

  const right = Array.from({ length: 200 }, (_, i) => line('right', i))
  screen.visibleWindow(right, 100, 30, 0)
  assert.ok(
    screen.memo.totalBytes <= budget,
    'two widths share one budget, got ' + screen.memo.totalBytes + ' bytes',
  )
  assert.equal(screen.memo.buckets.size, 2, 'both widths stay live')
  const rightTail = screen.memo.get(right[right.length - 1])
  assert.notEqual(rightTail, undefined, 'the newest pane was not cached')
  // The left pane was the stalest, so the shared budget took its lines: a width
  // does not get a private share just because it has its own bucket.
  assert.notStrictEqual(
    screen.rowsOf(left[left.length - 1], 99),
    leftTail,
    'the stale pane kept a private share of the budget',
  )
})

test('drawPanes tracks independent paneMetrics, sets lastTotal/lastBody to focused pane, and pads │ on both sides', () => {
  const { screen, stream } = screenOf(60, 12)
  const pane0Lines = Array.from({ length: 40 }, (_, i) => 'left-' + i + '-' + 'x'.repeat(25))
  const pane1Lines = ['right-only']
  screen.drawPanes({
    panes: [
      { sessionId: 'session-aaaa1111', title: 'Alpha', lines: pane0Lines, scroll: 0 },
      { sessionId: 'session-bbbb2222', title: 'Beta', lines: pane1Lines, scroll: 0 },
    ],
    focusIndex: 0,
    input: 'line1\nline2',
    cursor: 3,
    status: 'BOTTOM',
  })
  assert.equal(screen.paneMetrics.length, 2)
  assert.ok(screen.paneMetrics[0].total > 40)
  assert.equal(screen.paneMetrics[1].total, 1)
  assert.equal(screen.lastTotal, screen.paneMetrics[0].total, 'focused pane 0 metrics win over last pane')
  assert.equal(screen.lastBody, screen.paneMetrics[0].bodyRows)

  const plainRows = stripAnsi(stream.text).split('\r\n')
  assert.ok(plainRows[0].includes('aaaa1111'), 'split header bar shows short session id')
  assert.ok(plainRows[0].includes('[焦点]'), 'focused pane shows focus badge')
  assert.ok(plainRows[0].includes(' \u2502 '), 'header divider has 1-col padding on both sides')
  for (const row of plainRows) {
    assert.ok(visibleWidth(row) <= 60, 'split row exceeds width: ' + JSON.stringify(row))
  }
  assert.ok(plainRows.some(r => r.includes('line1')) && plainRows.some(r => r.includes('line2')), 'multiline input rendered in split view')
})

test('sidepanel divider has 1-col padding on both sides and exact width', () => {
  const { screen, stream } = screenOf(60, 10)
  screen.draw(['a'.repeat(50)], {
    input: '',
    status: 'S',
    side: { width: 20, body: ['HEAD'] },
  })
  const plainRows = stripAnsi(stream.text).split('\r\n')
  const headRow = plainRows.find(r => r.includes('HEAD'))
  assert.ok(headRow.includes(' \u2502 '), 'sidepanel divider has space on both sides: ' + JSON.stringify(headRow))
  for (const row of plainRows) assert.ok(visibleWidth(row) <= 60)
})

test('leadingIndent preserves continuous ▎ rails and hanging indentation for lists/trees', () => {
  const { screen } = screenOf()
  const userRows = screen.visibleRows(['\u258e \u276f 你好世界，这是一段需要折行的用户输入内容测试'], 20, 10, 0)
  assert.ok(userRows.length >= 2)
  assert.ok(stripAnsi(userRows[1]).startsWith('\u258e '), 'wrapped user line keeps ▎ rail: ' + JSON.stringify(userRows))

  const listRows = screen.visibleRows(['  \u2022 first item that wraps onto next line cleanly'], 20, 10, 0)
  assert.ok(listRows.length >= 2)
  assert.ok(listRows[1].startsWith('    '), 'bullet continuation indents 4 cols: ' + JSON.stringify(listRows))
})

test('layerRows preserves high-priority bottom layers first and compresses upper layers', () => {
  const { screen } = screenOf()
  const out = screen.layerRows([
    { id: 'trajectory', priority: 10, lines: ['t1', 't2', 't3', 't4', 't5'] },
    { id: 'pending', priority: 30, lines: ['p1', 'p2'] },
    { id: 'completion', priority: 40, lines: ['c1', 'c2'] },
  ], 60, 12, 3, 0) // cap = 12 - 3 - 2 = 7 -> completion(2) + sep(1) + pending(2) + sep(1) = 6, trajectory gets 1
  const joined = out.join('\n')
  assert.ok(joined.includes('c1') && joined.includes('c2'))
  assert.ok(joined.includes('p1') && joined.includes('p2'))
  assert.ok(joined.includes('\u2026 \u8fd8\u6709'))

  // Flat fallback keeps bottom-most rows
  const flat = screen.layerRows(['top1', 'top2', 'top3', 'bot1', 'bot2'], 40, 9, 3, 0) // cap = 4
  assert.equal(flat.length, 4)
  assert.equal(flat[3], 'bot2')
  assert.ok(flat[0].includes('\u2026 \u8fd8\u6709'))
})

test('setTitle and exit emit sanitized OSC 2 and reset title', () => {
  const { screen, stream } = screenOf()
  screen.enter()
  screen.setTitle('hello\x1b[31m\x07world\r\ntitle')
  assert.ok(stream.text.includes('\x1b]2;helloworld title\x07'))
  stream.clear()
  screen.exit()
  assert.ok(stream.text.includes('\x1b]2;\x07'))
})

test('capability none emits zero SGR color sequences and screen.mjs has zero hardcoded legacy SGR', () => {
  const { screen, stream } = screenOf(40, 10)
  const theme = createTheme('midnight', { capability: 'none' })
  const palette = paletteOf(theme, 'none')
  screen.draw(['plain line'], { input: 'abc', status: 'STATUS', composing: true, palette, capability: 'none' })
  assert.equal(/\x1b\[[0-9;]*m/.test(stream.text), false, 'no SGR escapes under capability=none')

  const srcPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'screen.mjs')
  const src = readFileSync(srcPath, 'utf8')
  assert.equal(/\\x1b\[7m|\\x1b\[33m|\\x1b\[90m|ESC \+ '7m'/.test(src), false)
})

test('drawStacked records independent paneMetrics and supports multiline composer', () => {
  const { screen, stream } = screenOf(50, 14)
  screen.drawPanes({
    orientation: 'horizontal',
    panes: [
      { lines: Array.from({ length: 20 }, (_, i) => 'top-' + i), scroll: 0 },
      { lines: ['bot-0', 'bot-1'], scroll: 0 },
    ],
    focusIndex: 0,
    input: 'first\nsecond',
    cursor: 2,
    status: 'STACKED',
  })
  assert.equal(screen.paneMetrics.length, 2)
  assert.equal(screen.paneMetrics[0].total, 20)
  assert.equal(screen.paneMetrics[1].total, 2)
  assert.equal(screen.lastTotal, 20)
  assert.equal(screen.lastBody, screen.paneMetrics[0].bodyRows)
  const plainRows = stripAnsi(stream.text).split('\r\n')
  assert.ok(plainRows.some(r => r.includes('first')) && plainRows.some(r => r.includes('second')))
  for (const row of plainRows) assert.ok(visibleWidth(row) <= 50)
})

test('narrow sidepanel never overflows columns and closes unclosed SGR/OSC8 before │ divider', () => {
  for (const sideW of [10, 18, 24]) {
    const { screen, stream } = screenOf(20, 10)
    screen.draw(['hello world'], {
      input: '',
      status: 'S',
      side: { width: sideW, body: ['side1 中文超长内容测试'] },
    })
    const plainRows = stripAnsi(stream.text).split('\r\n')
    for (const row of plainRows) {
      assert.ok(visibleWidth(row) <= 20, `columns=20, sideW=${sideW}, vw=${visibleWidth(row)}: ${JSON.stringify(row)}`)
    }
  }

  // SGR bleed check in draw() with sidepanel
  {
    const { screen, stream } = screenOf(40, 8)
    screen.draw(['\x1b[44munclosed-bg'], {
      input: '',
      status: 'S',
      side: { width: 14, body: ['panel'] },
      palette: { reset: '<RST>', border: '<B>' },
    })
    const bodyRow = stream.text.replace(/^\x1b\[H/, '').split('\r\n')[0]
    assert.ok(bodyRow.includes('<RST><B>\u2502<RST>'), 'reset precedes border in draw() sidepanel: ' + JSON.stringify(bodyRow))
  }

  // SGR bleed check in drawPanes()
  {
    const { screen, stream } = screenOf(40, 8)
    screen.drawPanes({
      panes: [{ lines: ['\x1b[44munclosed-p0'] }, { lines: ['ok'] }],
      input: '',
      status: 'S',
      palette: { reset: '<RST>', border: '<B>' },
    })
    const paneRows = stream.text.replace(/^\x1b\[H/, '').split('\r\n')
    const dataRow = paneRows[1]
    assert.ok(dataRow.includes('<RST><B> \u2502 <RST>'), 'reset precedes divider in drawPanes(): ' + JSON.stringify(dataRow))
  }
})

test('very short terminal (rows = 6) with toast, layers, and multiline input never exceeds rows', () => {
  for (const mode of ['draw', 'drawPanes', 'drawStacked']) {
    const { screen, stream } = screenOf(40, 6)
    const frame = {
      toast: 'saved',
      layerLines: ['layer1', 'layer2'],
      input: 'a\nb\nc',
      status: 's',
    }
    if (mode === 'draw') {
      screen.draw(['m'], frame)
    } else if (mode === 'drawPanes') {
      screen.drawPanes({ ...frame, panes: [{ lines: ['m1'] }, { lines: ['m2'] }] })
    } else {
      screen.drawPanes({ ...frame, orientation: 'horizontal', panes: [{ lines: ['m1'] }, { lines: ['m2'] }] })
    }
    const emitted = stream.text.replace(/^\x1b\[H/, '').split('\r\n')
    assert.ok(emitted.length <= 6, `${mode} emitted ${emitted.length} lines on 6-row terminal`)
    for (const row of emitted) {
      assert.ok(visibleWidth(stripAnsi(row)) <= 40)
    }
  }
})

test('Screen.draw locks row/column cursors around │, avoids trailing sidepanel padding, and keeps placeholder ANSI-clean', () => {
  const { screen, stream } = screenOf(60, 10)
  screen.draw(['  \u2699\uFE0E  run_code \u00b7 test'], {
    input: '',
    placeholder: '输入 @ 引用文件或目录',
    status: 'S',
    side: { width: 20, body: ['上下文', '  tokens 1 / 10'] },
    palette: { reset: '<RST>', border: '<B>', dim: '<DIM>' },
  })
  // Frames arrive wrapped in DECSET 2026 (synchronized output) wrapping HOME.
  const rows = stream.text.replace(/^(?:\x1b\[\?2026h)?\x1b\[H/, '').split('\r\n')
  const bodyColumns = 60 - 20 - 1
  assert.ok(rows[0].startsWith('\x1b[1;1H\x1b[K'), 'row 1 is cleared, then drawn from CUP(1,1)')
  assert.ok(rows[0].includes('\x1b[' + (bodyColumns + 1) + 'G<RST><B>\u2502<RST> 上下文<RST>'), rows[0])
  assert.ok(stream.text.includes('<DIM>输入 @ 引用文件或目录<RST>'))

  // Under capability=none, placeholder emits zero SGR codes
  const none = screenOf(60, 8)
  const theme = createTheme('midnight', { capability: 'none' })
  const palette = paletteOf(theme, 'none')
  none.screen.draw(['hello'], { input: '', placeholder: '提示文本', status: 'S', palette, capability: 'none' })
  assert.equal(/\x1b\[[0-9;]*m/.test(none.stream.text), false)
})

test('vertical split right-most pane wraps at cellWidth-1 without dropping text and preserves [焦点] + badges', () => {
  const { screen, stream } = screenOf(43, 10)
  // cellWidth = floor((43 - 3) / 2) = 20 -> right-most wraps at 19
  const rightLine = 'A'.repeat(19) + 'Z'
  screen.drawPanes({
    panes: [
      { sessionId: 'session-1111aaaa', title: '一个超级无敌长的标题测试', running: true, hasPending: true, lines: ['left'] },
      { sessionId: 'session-2222bbbb', title: '右窗格标题', lines: [rightLine] },
    ],
    focusIndex: 0,
    input: '',
    status: 'S',
  })
  const plainRows = stripAnsi(stream.text).split('\r\n')
  assert.ok(plainRows[0].includes('[焦点] ! \u27f3'), 'header keeps [焦点] + ! + ⟳: ' + plainRows[0])
  // 'Z' must wrap onto the next row instead of being clipped off
  assert.ok(plainRows.some(r => r.endsWith('Z')), 'right-most wrapped char preserved: ' + JSON.stringify(plainRows))
  for (const row of plainRows) assert.ok(visibleWidth(row) <= 43)
})

test('drawStacked renders per-pane headers with [焦点] when panes carry metadata', () => {
  const { screen, stream } = screenOf(60, 14)
  screen.drawPanes({
    orientation: 'horizontal',
    panes: [
      { sessionId: 'session-top111', title: '上面会话', lines: ['top-msg'], running: true },
      { sessionId: 'session-bot222', title: '下面会话', lines: ['bot-msg'] },
    ],
    focusIndex: 1,
    input: '',
    status: 'STACK',
  })
  const plainRows = stripAnsi(stream.text).split('\r\n')
  assert.ok(plainRows.some(r => r.includes('top111') && r.includes('上面会话') && r.includes('\u27f3')))
  assert.ok(plainRows.some(r => r.includes('bot222') && r.includes('下面会话') && r.includes('[焦点]')))
  assert.ok(plainRows.some(r => r === '\u2500'.repeat(60)))
})

test('outerBorder draws full-viewport rounded frame across draw, drawPanes, drawStacked, degrades on small screens, and obeys capability=none', () => {
  const fullPal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  for (const mode of ['draw', 'drawPanes', 'drawStacked']) {
    const { screen, stream } = screenOf(60, 16)
    const baseFrame = {
      outerBorder: true,
      outerTitle: 'dsh-trail',
      outerBadge: '测试',
      input: 'abc',
      cursor: 1,
      status: 'STATUS',
      palette: fullPal,
    }
    if (mode === 'draw') screen.draw(['hello'], baseFrame)
    else if (mode === 'drawPanes') screen.drawPanes({ ...baseFrame, panes: [{ lines: ['L'] }, { lines: ['R'] }] })
    else screen.drawPanes({ ...baseFrame, orientation: 'horizontal', panes: [{ lines: ['T'] }, { lines: ['B'] }] })

    const plainRows = stripAnsi(stream.text.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '')).split('\r\n')
    assert.equal(plainRows.length, 16, `${mode} outerBorder fills 16 rows`)
    assert.ok(plainRows[0].startsWith('\u256d\u2500 dsh-trail') && plainRows[0].endsWith('\u2500\u256e'))
    assert.ok(plainRows[15].startsWith('\u2570') && plainRows[15].endsWith('\u256f'))
    for (const r of plainRows) {
      assert.ok(visibleWidth(r) <= 60, `${mode} row width overflow: ${JSON.stringify(r)}`)
    }
    const cursorMatch = /\x1b\[(\d+);(\d+)H\x1b\[\?25h$/u.exec(stream.text)
    assert.ok(cursorMatch)
    // Cursor shifted inside border (+1 row, +1 col): row 15 (no bottom status row, bottomBorder=16), col = 5 ('❯ ' + 'a' + 1 + 1 border)
    assert.equal(Number(cursorMatch[1]), 15)
    assert.equal(Number(cursorMatch[2]), 5)
  }

  // With explicit footer, cursor moves up 1 row to row 14
  {
    const { screen, stream } = screenOf(60, 16)
    screen.draw(['hello'], { outerBorder: true, input: 'abc', cursor: 1, footer: 'FOOTER', palette: fullPal })
    const cursorMatch = /\x1b\[(\d+);(\d+)H\x1b\[\?25h$/u.exec(stream.text)
    assert.equal(Number(cursorMatch[1]), 14)
    assert.equal(Number(cursorMatch[2]), 5)
  }

  // Degrades gracefully on narrow <30 or short <8 terminals
  {
    const { screen, stream } = screenOf(25, 10)
    screen.draw(['hi'], { outerBorder: true, input: '', status: 'S' })
    const plain = stripAnsi(stream.text)
    assert.equal(plain.includes('\u256d'), false)
  }

  // capability=none emits zero SGR with outerBorder=true
  {
    const { screen, stream } = screenOf(50, 12)
    const theme = createTheme('midnight', { capability: 'none' })
    const palette = paletteOf(theme, 'none')
    screen.draw(['hi'], { outerBorder: true, outerTitle: 'dsh-trail', input: '', status: 'S', palette, capability: 'none' })
    assert.equal(/\x1b\[[0-9;]*m/.test(stream.text), false)
  }
})

test('splitRatio helpers clamp to min bounds and Screen.drawPanes/drawStacked record accurate paneBounds', () => {
  assert.deepEqual(computeVerticalPaneWidths(103, 2, 0.7), [70, 30])
  // Clamp to MIN_VERTICAL_PANE_WIDTH (20)
  assert.deepEqual(computeVerticalPaneWidths(103, 2, 0.05), [20, 80])
  assert.deepEqual(computeVerticalPaneWidths(103, 2, 0.95), [80, 20])
  // Small terminal fallback (< 40 avail) keeps equal/bounded non-overflowing split
  assert.deepEqual(computeVerticalPaneWidths(38, 2, 0.9), [18, 17])
  assert.deepEqual(computeVerticalPaneWidths(37, 2, 0.9), [17, 17])

  assert.deepEqual(computeHorizontalPaneHeights(21, 2, 0.75), [15, 5])
  assert.deepEqual(computeHorizontalPaneHeights(21, 2, 0.05), [4, 16])
  assert.equal(clampSplitRatio(0.95, 100, 20), 0.8)

  const { screen, stream } = screenOf(103, 20)
  screen.drawPanes({
    panes: [
      { sessionId: 's0', title: 'Left', lines: ['L'] },
      { sessionId: 's1', title: 'Right', lines: ['R'] },
    ],
    splitRatio: 0.7,
    input: '',
    status: 'S',
  })
  assert.equal(screen.layoutMetrics.paneBounds.length, 2)
  assert.equal(screen.layoutMetrics.paneBounds[0].startCol, 1)
  assert.equal(screen.layoutMetrics.paneBounds[0].endCol, 70)
  assert.equal(screen.layoutMetrics.paneBounds[1].startCol, 74)
  assert.equal(screen.layoutMetrics.paneBounds[1].endCol, 103)
  for (const row of stripAnsi(stream.text).split('\r\n')) {
    assert.ok(visibleWidth(row) <= 103)
  }
})
test('every frame is committed inside DECSET 2026 and the cursor move stays outside it', () => {
  const { screen, stream } = screenOf(60, 10)
  screen.draw(['hello'], { input: 'x', status: 'S' })
  assert.ok(stream.text.startsWith('\u001b[?2026h\u001b[H'), 'frame starts with sync-on + HOME')
  assert.match(stream.text, /\u001b\[\?2026l\u001b\[\d+;\d+H\u001b\[\?25h$/u, 'sync-off precedes the cursor move')
})

test('an unchanged frame paints no cells, only the cursor', () => {
  const { screen, stream } = screenOf(80, 24)
  const lines = Array.from({ length: 80 }, (_, i) => 'row ' + i + ' ' + 'x'.repeat(20))
  screen.draw(lines, { input: 'hello', status: 'S' })
  const full = stream.text.length
  assert.ok(full > 1000, 'first frame is a full paint: ' + full)
  stream.clear()
  screen.draw(lines, { input: 'hello', status: 'S' })
  assert.ok(stream.text.length < 64, 'second frame is only the cursor tail: ' + stream.text.length)
})

test('a one-line change repaints one row instead of the screen', () => {
  const { screen, stream } = screenOf(80, 24)
  const lines = Array.from({ length: 80 }, (_, i) => 'row ' + i + ' ' + 'x'.repeat(20))
  screen.draw(lines, { input: 'hello', status: 'S' })
  const full = stream.text.length
  const changed = lines.slice()
  changed[changed.length - 1] = 'row 79 changed'
  stream.clear()
  screen.draw(changed, { input: 'hello', status: 'S' })
  assert.ok(stream.text.includes('row 79 changed'), 'the changed row is repainted')
  assert.equal(stream.text.includes('row 78 '), false, 'unchanged rows are skipped')
  assert.ok(stream.text.length < full / 4, 'diff frame is far smaller: ' + stream.text.length + ' vs ' + full)
})

test('a resize invalidates the row cache and repaints every row', () => {
  const { screen, stream } = screenOf(60, 10)
  const lines = ['hello', 'world']
  screen.draw(lines, { input: 'a', status: 'S' })
  stream.clear()
  stream.columns = 70
  screen.draw(lines, { input: 'a', status: 'S' })
  const painted = (stream.text.match(/\u001b\[\d+;1H/gu) || []).length
  assert.equal(painted, 10, 'every row is painted after a width change')
})
test('turn progress is reported to the terminal with OSC 9;4 and only on change', () => {
  const { screen, stream } = screenOf(80, 24)
  screen.setProgress(3)
  assert.equal(stream.text, '\u001b]9;4;3\u0007', 'indeterminate spinner while running')
  stream.clear()
  screen.setProgress(3)
  assert.equal(stream.text, '', 'the same state is not re-sent every frame')
  screen.setProgress(0)
  assert.equal(stream.text, '\u001b]9;4;0\u0007', 'cleared when the turn ends')
  stream.clear()
  screen.setProgress(1, 42)
  assert.equal(stream.text, '\u001b]9;4;1;42\u0007', 'a percentage rides along when known')
})

test('leaving the alternate screen clears a spinner that was still running', () => {
  const { screen, stream } = screenOf(80, 24)
  screen.attention = null
  screen.enter()
  stream.clear()
  screen.setProgress(3)
  stream.clear()
  screen.exit()
  assert.ok(stream.text.includes('\u001b]9;4;0\u0007'), 'exit clears the progress indicator')
})
test('entering pushes the kitty keyboard protocol and leaving pops it', () => {
  const { screen, stream } = screenOf(80, 24)
  screen.enter()
  assert.ok(stream.text.includes('\u001b[>1u'), 'push on enter: ' + JSON.stringify(stream.text.slice(0, 80)))
  stream.clear()
  screen.exit()
  assert.ok(stream.text.includes('\u001b[<u'), 'pop on exit')
})

test('topBarLines decouple from outerBorder, offset layoutMetrics.bodyStartRow, and clamp on short terminals', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  for (const outerBorder of [false, true]) {
    for (const mode of ['draw', 'drawPanes', 'drawStacked']) {
      const { screen, stream } = screenOf(70, 14)
      const frame = {
        outerBorder,
        outerTitle: 'dsh-trail',
        outerBadge: 'static-badge',
        topBarLines: ['TOP-ROW-1', 'TOP-ROW-2'],
        ruleLabel: '运行中 · 1.0s',
        ruleLabelRole: 'warning',
        ruleRight: '^B 分屏',
        input: 'line1\nline2',
        cursor: 2, // row 0 of multiline input
        palette: pal,
      }
      if (mode === 'draw') screen.draw(['body-msg'], frame)
      else if (mode === 'drawPanes') screen.drawPanes({ ...frame, panes: [{ sessionId: 's1', title: 'P1', lines: ['L'] }, { sessionId: 's2', title: 'P2', lines: ['R'] }] })
      else screen.drawPanes({ ...frame, orientation: 'horizontal', panes: [{ sessionId: 's1', title: 'P1', lines: ['T'] }, { sessionId: 's2', title: 'P2', lines: ['B'] }] })

      const rowOff = outerBorder ? 1 : 0
      assert.equal(screen.layoutMetrics.topBarRows, 2)
      assert.equal(screen.layoutMetrics.bodyStartRow, rowOff + 3)

      const plainRows = stripAnsi(stream.text.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '')).split('\r\n')
      assert.equal(plainRows.length, 14, `${mode} outer=${outerBorder} fills 14 rows`)
      assert.ok(plainRows[rowOff].includes('TOP-ROW-1'))
      assert.ok(plainRows[rowOff + 1].includes('TOP-ROW-2'))
      assert.ok(stream.text.includes('运行中 · 1.0s'))
      assert.ok(stream.text.includes('^B 分屏'))

      const cursorMatch = /\x1b\[(\d+);(\d+)H\x1b\[\?25h$/u.exec(stream.text)
      // Multiline input (2 lines): firstInputRow = rowOff + innerRows - 0 - 1 = (14 - rowOff*2) + rowOff - 1 = 13 - rowOff
      assert.equal(Number(cursorMatch[1]), outerBorder ? 12 : 13)
    }
  }

  // Short 6-row terminal with 2 topBarLines + toast + multiline input never overflows 6 rows
  const short = screenOf(40, 6)
  short.screen.draw(['msg'], {
    topBarLines: ['T1', 'T2'],
    toast: 'saved',
    input: 'a\nb',
  })
  const shortRows = short.stream.text.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '').split('\r\n')
  assert.ok(shortRows.length <= 6)
})

test('formatPaneHeaderText renders #shortSid, [焦点], running spinner, and right-aligned 空闲 · <elapsed>', () => {
  const running = formatPaneHeaderText({ sessionId: 'session-alpha1111', title: '主任务', running: true, spin: 0 }, true, 40)
  assert.ok(running.includes('#alpha111 · 主任务 [焦点]'))
  assert.ok(running.endsWith(SPIN_FRAMES[0]))
  assert.equal(visibleWidth(running), 40)

  const idle = formatPaneHeaderText({ sessionId: 'session-beta2222', title: '副任务', running: false, elapsedMs: 3100 }, false, 40)
  assert.ok(idle.includes('#beta2222 · 副任务'))
  assert.ok(idle.endsWith('空闲 · 3.1s'))
  assert.equal(visibleWidth(idle), 40)

  // Narrow header clips title gracefully while keeping focus and status
  const tight = formatPaneHeaderText({ sessionId: 'session-12345678', title: '非常长的中文窗格名称', running: false, elapsedMs: 1200 }, true, 22)
  assert.ok(visibleWidth(tight) <= 22)
  assert.ok(tight.includes('[焦点]'))
})

test('renderComposer preserves pre-styled SGR in ruleLabel and caps width with outerBorder', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const { screen, stream } = screenOf(50, 10)
  screen.draw(['msg'], {
    outerBorder: true,
    ruleLabel: `\x1b[33m${SPIN_FRAMES[0]} 运行中\x1b[0m`,
    ruleRight: '⇧⏎ 换行 · ^B 分屏',
    input: '',
    palette: pal,
  })
  assert.ok(stream.text.includes(`\x1b[33m${SPIN_FRAMES[0]} 运行中`))
  const plainRows = stripAnsi(stream.text.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '')).split('\r\n')
  for (const r of plainRows) {
    assert.ok(visibleWidth(r) <= 50)
  }
})

test('hardware scroll region (DECSTBM + CSI S): 200x60 append-1-line scroll <= 500B with VirtualScreen parity against fullRepaint', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const { screen, stream } = screenOf(200, 60)
  const { screen: refScreen, stream: refStream } = screenOf(200, 60)
  const vs = new VirtualScreen(200, 60)
  const refVs = new VirtualScreen(200, 60)

  const initialLines = Array.from({ length: 120 }, (_, i) => `\x1b[38;2;180;210;240m[${String(i).padStart(3, '0')}]\x1b[0m transcript line ${i} — payload`)
  const frameOpts = {
    topBarLines: ['dsh-trail · session #a1b2c3d4', 'model: deepseek-chat · 200x60'],
    input: 'draft input',
    cursor: 5,
    footer: 'READY',
    palette: pal,
  }

  screen.draw(initialLines, frameOpts)
  vs.feed(stream.text)
  stream.clear()

  const appendedLines = [...initialLines, '\x1b[38;2;120;240;160m[120]\x1b[0m newly appended streaming line']
  screen.draw(appendedLines, frameOpts)
  const deltaBytes = Buffer.byteLength(stream.text, 'utf8')
  assert.ok(deltaBytes <= 500, `expected single-line scroll output <= 500 bytes, got ${deltaBytes}`)
  assert.match(stream.text, /\x1b\[\d+;\d+r\x1b\[\d+;1H\x1b\[1S\x1b\[r/, 'emits DECSTBM + CSI 1 S + DECSTBM reset')
  vs.feed(stream.text)

  refScreen.draw(appendedLines, { ...frameOpts, fullRepaint: true })
  refVs.feed(refStream.text)

  const vsSnap = vs.snapshot()
  const refSnap = refVs.snapshot()
  assert.deepEqual(vsSnap.rows, refSnap.rows)
  assert.deepEqual(vsSnap.plainRows, refSnap.plainRows)
  assert.deepEqual(vsSnap.cursor, refSnap.cursor)
  assert.deepEqual(vs.grid, refVs.grid)
})

test('hardware scroll region supports scroll-down (CSI T) and multi-line shift (d=3) with VirtualScreen parity', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const { screen, stream } = screenOf(100, 24)
  const { screen: refScreen, stream: refStream } = screenOf(100, 24)
  const vs = new VirtualScreen(100, 24)
  const refVs = new VirtualScreen(100, 24)

  const lines = Array.from({ length: 80 }, (_, i) => `row-${String(i).padStart(2, '0')} content`)
  const frameOpts = { input: '', footer: 'F', palette: pal }

  screen.draw(lines, frameOpts)
  vs.feed(stream.text)
  stream.clear()

  // Multi-line scroll up (append 3 lines => d=3)
  const plusThree = [...lines, 'row-80 content', 'row-81 content', 'row-82 content']
  screen.draw(plusThree, frameOpts)
  assert.match(stream.text, /\x1b\[1;\d+r\x1b\[\d+;1H\x1b\[3S\x1b\[r/, 'emits CSI 3 S for d=3')
  vs.feed(stream.text)
  stream.clear()

  refScreen.draw(plusThree, { ...frameOpts, fullRepaint: true })
  refVs.feed(refStream.text)
  refStream.clear()
  assert.deepEqual(vs.grid, refVs.grid)

  // Scroll up in history (viewport shifts down => CSI 3 T)
  screen.scroll(3, screen.lastTotal, screen.lastBody)
  screen.draw(plusThree, frameOpts)
  assert.match(stream.text, /\x1b\[1;\d+r\x1b\[1;1H\x1b\[3T\x1b\[r/, 'emits CSI 3 T when scrolling viewport up')
  vs.feed(stream.text)

  refScreen.scrollFromBottom = screen.scrollFromBottom
  refScreen.draw(plusThree, { ...frameOpts, fullRepaint: true })
  refVs.feed(refStream.text)
  assert.deepEqual(vs.grid, refVs.grid)
  assert.deepEqual(vs.snapshot().cursor, refVs.snapshot().cursor)
})

test('hardware scroll region falls back cleanly on sidePanel, outerBorder, drawPanes, drawStacked, fullRepaint, modalDim, and resets on exit()', () => {
  const lines1 = Array.from({ length: 40 }, (_, i) => 'L' + i)
  const lines2 = [...lines1, 'L40']

  // 1. side panel disables DECSTBM
  {
    const { screen, stream } = screenOf(80, 20)
    const side = { width: 20, body: ['SIDE'] }
    screen.draw(lines1, { input: '', side })
    stream.clear()
    screen.draw(lines2, { input: '', side })
    assert.equal(/\x1b\[\d*;\d*r/.test(stream.text), false, 'no DECSTBM with side panel')
    assert.equal(screen.prevBodyMeta, null)
  }

  // 2. outerBorder disables DECSTBM
  {
    const { screen, stream } = screenOf(80, 20)
    screen.draw(lines1, { input: '', outerBorder: true })
    stream.clear()
    screen.draw(lines2, { input: '', outerBorder: true })
    assert.equal(/\x1b\[\d*;\d*r/.test(stream.text), false, 'no DECSTBM with outerBorder')
    assert.equal(screen.prevBodyMeta, null)
  }

  // 3. drawPanes (vertical and horizontal/drawStacked) disable DECSTBM and clear prevBodyMeta
  {
    const { screen, stream } = screenOf(80, 20)
    screen.draw(lines1, { input: '' })
    assert.ok(screen.prevBodyMeta !== null)
    stream.clear()
    screen.drawPanes({ panes: [{ lines: lines1 }, { lines: lines2 }], input: '' })
    assert.equal(/\x1b\[\d*;\d*r/.test(stream.text), false, 'no DECSTBM in drawPanes')
    assert.equal(screen.prevBodyMeta, null)

    screen.draw(lines1, { input: '' })
    stream.clear()
    screen.drawPanes({ orientation: 'horizontal', panes: [{ lines: lines1 }, { lines: lines2 }], input: '' })
    assert.equal(/\x1b\[\d*;\d*r/.test(stream.text), false, 'no DECSTBM in drawStacked')
    assert.equal(screen.prevBodyMeta, null)
  }

  // 4. fullRepaint and modalDim skip DECSTBM
  {
    const { screen, stream } = screenOf(80, 20)
    screen.draw(lines1, { input: '' })
    stream.clear()
    screen.draw(lines2, { input: '', fullRepaint: true })
    assert.equal(/\x1b\[\d*;\d*r/.test(stream.text), false, 'no DECSTBM on fullRepaint')

    const lines3 = [...lines2, 'L41']
    stream.clear()
    screen.draw(lines3, { input: '', modalDim: true })
    assert.equal(/\x1b\[\d*;\d*r/.test(stream.text), false, 'no DECSTBM on modalDim')
  }

  // 5. exit() emits \x1b[r before leaving alt-screen
  {
    const { screen, stream } = screenOf(80, 20)
    screen.enter()
    stream.clear()
    screen.exit()
    assert.ok(stream.text.includes('\x1b[r'), 'exit resets scroll region with \\x1b[r')
    assert.ok(stream.text.indexOf('\x1b[r') < stream.text.indexOf('\x1b[?1049l'), '\\x1b[r precedes ?1049l')
  }
})
