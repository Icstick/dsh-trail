// The screen writes ANSI; these tests feed it a fake stream and read the output
// back. Nothing here needs a terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Screen } from '../src/ui/screen.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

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

test('single-pane draw keeps every row within the terminal width', () => {
  const { screen, stream } = screenOf(20, 10)
  screen.draw(['x'.repeat(200)], { input: 'y'.repeat(50), status: 'z'.repeat(80) })
  for (const line of stripAnsi(stream.text).split('\r\n')) {
    assert.ok(visibleWidth(line) <= 20, 'row wider than the terminal: ' + JSON.stringify(line))
  }
})

test('two panes draw a separator and a status row', () => {
  const { screen, stream } = screenOf(60, 10)
  screen.drawPanes({
    panes: [{ lines: ['left'], status: 'L' }, { lines: ['right'], status: 'R' }],
    input: '', status: 'BOTTOM',
  })
  assert.ok(stream.text.includes('\u2502'), 'vertical separator between panes')
  assert.ok(stream.text.includes('BOTTOM'), 'the assembled status wins over the per-pane one')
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
  const bodyRows = 10 - 3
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
  const wide = screen.visibleRows([long], 20, 10, 0)
  const again = screen.visibleRows([long], 20, 10, 0)
  assert.deepEqual(again, wide)
  assert.equal(screen.memo.size, 1, 'one entry for one line at one width')
  const narrow = screen.visibleRows([long], 10, 10, 0)
  assert.ok(narrow.length > wide.length, 'a narrower width wraps into more rows')
  assert.equal(screen.memo.size, 1, 'the memo follows the width instead of accumulating')
})

test('a changed line gets its own rows, not the cached ones', () => {
  const { screen } = screenOf()
  const short = screen.visibleRows(['hello'], 20, 10, 0)
  screen.visibleRows(['hello, and now a considerably longer line'], 20, 10, 0)
  assert.deepEqual(screen.visibleRows(['hello'], 20, 10, 0), short)
})
