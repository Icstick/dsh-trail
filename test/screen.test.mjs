// The screen writes ANSI; these tests feed it a fake stream and read the output
// back. Nothing here needs a terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { Screen } from '../src/ui/screen.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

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
  const rows = stream.text.replace(/^\x1b\[H/, '').split('\r\n')
  const bodyColumns = 60 - 20 - 1
  assert.ok(rows[0].startsWith('\x1b[1;1H'), 'row 1 starts with explicit CUP(1,1)')
  assert.ok(rows[0].includes('\x1b[' + (bodyColumns + 1) + 'G<RST><B>\u2502<RST> 上下文<RST>\x1b[K'), rows[0])
  assert.ok(stream.text.includes('<DIM>输入 @ 引用文件或目录<RST>'))

  // Under capability=none, placeholder emits zero SGR codes
  const none = screenOf(60, 8)
  const theme = createTheme('midnight', { capability: 'none' })
  const palette = paletteOf(theme, 'none')
  none.screen.draw(['hello'], { input: '', placeholder: '提示文本', status: 'S', palette, capability: 'none' })
  assert.equal(/\x1b\[[0-9;]*m/.test(none.stream.text), false)
})
