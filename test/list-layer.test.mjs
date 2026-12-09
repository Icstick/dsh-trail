// The panel layer: a cursor, a few keys, and nothing about the Host.
import test from 'node:test'
import assert from 'node:assert/strict'
import { openList, closeList, listLines, move, handleListKey, createListLayer } from '../src/ui/list-layer.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

const state = () => ({ list: null })
const withRows = (rows, extra = {}) => {
  const ui = state()
  openList(ui, { title: '测试', rows, ...extra })
  return ui
}

test('opening a panel puts the cursor on the first row inside a rounded card', () => {
  const ui = withRows([{ label: 'a' }, { label: 'b' }])
  assert.equal(ui.list.index, 0)
  const lines = listLines(ui)
  assert.ok(lines[0].trimStart().startsWith('\u256d\u2500 测试'))
  assert.ok(lines[lines.length - 1].trimStart().startsWith('\u2570'))
  assert.ok(lines.some(l => l.includes('\u25b8 a')))
  assert.ok(lines.some(l => l.includes('   b')))
  for (const line of lines) assert.ok(visibleWidth(line) <= 80)
})

test('down moves the cursor and wraps at the end', () => {
  const ui = withRows([{ label: 'a' }, { label: 'b' }])
  assert.equal(handleListKey(ui, '\u001b[B'), true)
  assert.equal(ui.list.index, 1)
  handleListKey(ui, '\u001b[B')
  assert.equal(ui.list.index, 0, 'wraps around')
  handleListKey(ui, 'j')
  handleListKey(ui, 'k')
  assert.equal(ui.list.index, 0)
})

test('escape closes the panel', () => {
  const ui = withRows([{ label: 'a' }])
  assert.equal(handleListKey(ui, '\u001b'), true)
  assert.equal(ui.list, null)
  assert.equal(handleListKey(ui, '\u001b'), false, 'nothing left to close')
})

test('enter runs the row and reports that it was used', () => {
  let picked = ''
  const ui = withRows([
    { label: 'a', onEnter: () => { picked = 'a' } },
    { label: 'b', onEnter: () => { picked = 'b' } },
  ])
  handleListKey(ui, '\u001b[B')
  assert.equal(handleListKey(ui, '\r'), true)
  assert.equal(picked, 'b')
})

test('a row without onEnter lets enter fall through', () => {
  const ui = withRows([{ label: 'a' }])
  assert.equal(handleListKey(ui, '\r'), false)
})

test('a letter on the row runs that row\'s verb, not another row\'s', () => {
  const seen = []
  const ui = withRows([
    { label: 'a', keystrokes: { d: () => seen.push('a') } },
    { label: 'b', keystrokes: { d: () => seen.push('b') } },
  ])
  handleListKey(ui, '\u001b[B')
  assert.equal(handleListKey(ui, 'd'), true)
  assert.deepEqual(seen, ['b'])
})

test('an unclaimed letter goes to the panel handler, then falls through', () => {
  const seen = []
  const ui = withRows([{ label: 'a' }], { onKey: (key) => { seen.push(key); return key === 'x' } })
  assert.equal(handleListKey(ui, 'x'), true)
  assert.equal(handleListKey(ui, 'q'), false)
  assert.deepEqual(seen, ['x', 'q'])
})

test('the layer reports itself closed when there is no panel', () => {
  const ui = state()
  assert.deepEqual(listLines(ui), [])
  assert.equal(handleListKey(ui, '\u001b[A'), false)
  const layer = createListLayer(ui)
  assert.deepEqual(layer.lines(), [])
  assert.equal(layer.handleKey('\u001b[B'), false)
})

test('closing clears the panel so the composer gets its keys back', () => {
  const ui = withRows([{ label: 'a' }])
  closeList(ui)
  assert.equal(ui.list, null)
  assert.equal(handleListKey(ui, 'd'), false)
})

test('sliding viewport keeps item 16 visible with up/down indicators and progress badge', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ label: `第 ${i + 1} 项` }))
  const ui = withRows(rows, { hint: 'PgUp/PgDn' })
  // Prime viewport height to 10 visible items
  listLines(ui, { maxVisibleRows: 10, width: 60 })
  for (let i = 0; i < 15; i += 1) handleListKey(ui, '\u001b[B')
  assert.equal(ui.list.index, 15)
  const lines = listLines(ui, { maxVisibleRows: 10, width: 60 })
  const plain = lines.map(stripAnsi).join('\n')
  assert.ok(plain.includes('16/40'), 'badge shows 16/40: ' + plain)
  assert.ok(plain.includes('\u25b8 第 16 项'), 'selected row is visible: ' + plain)
  assert.ok(plain.includes('\u25b2'), 'above indicator shown')
  assert.ok(plain.includes('\u25bc'), 'below indicator shown')
  for (const line of lines) assert.ok(visibleWidth(line) <= 60)
})

test('PgUp, PgDn, Home, End, SS3 Home/End, and exported move() navigate accurately', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ label: `item-${i + 1}` }))
  const ui = withRows(rows, { pageSize: 8 })
  listLines(ui, { maxVisibleRows: 8 })

  assert.equal(handleListKey(ui, '\u001b[6~'), true) // PgDn
  assert.equal(ui.list.index, 8)
  assert.equal(handleListKey(ui, '\u001b[5~'), true) // PgUp
  assert.equal(ui.list.index, 0)
  assert.equal(handleListKey(ui, '\u001bOF'), true) // SS3 End
  assert.equal(ui.list.index, 29)
  assert.equal(handleListKey(ui, '\u001bOH'), true) // SS3 Home
  assert.equal(ui.list.index, 0)

  move(ui.list, 12)
  assert.equal(ui.list.index, 12)
  assert.ok(ui.list.scrollOffset > 0)
})

test('listLines strips control characters from row labels and applies palette selection highlight', () => {
  const theme = createTheme('midnight', { capability: 'ansi256' })
  const palette = paletteOf(theme, 'ansi256')
  const ui = withRows([
    { label: '\x1b[31m安全\x1b]0;bad\x07行\r\n' },
    { label: '普通行' },
  ])
  const lines = listLines(ui, { width: 50, palette })
  const joined = lines.join('\n')
  assert.equal(/\x1b\]0;/.test(joined), false)
  assert.equal(/\x1b\[31m/.test(joined), false)
  assert.ok(stripAnsi(joined).includes('\u25b8 安全行'))
  if (palette.selectionBg) assert.ok(joined.includes(palette.selectionBg))
  for (const line of lines) assert.ok(visibleWidth(line) <= 50)
})

test('listLines respects tight maxRows=4 and narrow width=12 without overflow, and guards missing rows', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ label: `超长列表项-${i + 1}-abcdefghijklmnopqrstuvwxyz` }))
  const ui = withRows(rows, { hint: 'PgUp/PgDn' })
  ui.list.index = 12

  const tight = listLines(ui, { maxRows: 4, width: 40 })
  assert.ok(tight.length <= 4, `maxRows=4 produced ${tight.length} rows`)
  for (const line of tight) assert.ok(visibleWidth(line) <= 40)

  const narrow = listLines(ui, { maxRows: 8, width: 12 })
  assert.ok(narrow.length <= 8, `width=12, maxRows=8 produced ${narrow.length} rows`)
  for (const line of narrow) assert.ok(visibleWidth(line) <= 12, `width=12 overflow: ${visibleWidth(line)}`)

  const brokenUi = { list: { title: 'broken', index: 0 } }
  assert.doesNotThrow(() => listLines(brokenUi, { maxRows: 6, width: 30 }))
  assert.equal(handleListKey(brokenUi, '\u001b[5~'), true)
  assert.equal(handleListKey(brokenUi, '\u001b[6~'), true)
  assert.equal(handleListKey(brokenUi, '\u001b[H'), true)
  assert.equal(handleListKey(brokenUi, '\u001b[F'), true)
  assert.equal(handleListKey(brokenUi, '\r'), false)
  assert.equal(handleListKey(brokenUi, '\u001b'), true)
  assert.equal(brokenUi.list, null)
})

test('filterable list-layer enters live filter on /, highlights via paintMatch, protects j/k/keystrokes, and exits via Esc before closing', () => {
  const theme = createTheme('midnight', { capability: 'ansi256' })
  const palette = paletteOf(theme, 'ansi256')
  const noColor = paletteOf(createTheme('midnight', { capability: 'none' }), 'none')
  const fired = []
  const ui = withRows([
    { label: 'deepseek-chat · DeepSeek Chat', keystrokes: { g: () => fired.push('g0') }, onEnter: () => fired.push('enter0') },
    { label: 'deepseek-reasoner · R1 👨‍👩‍👧', keystrokes: { g: () => fired.push('g1') }, onEnter: () => fired.push('enter1') },
    { label: 'gpt-5 · OpenAI', onEnter: () => fired.push('enter2') },
  ], { hint: 'Enter 确认 · g 全局', filterable: true })

  // Initially not filtering; '/' activates filter mode
  assert.equal(ui.list.filterable, true)
  assert.equal(ui.list.filtering, false)
  assert.equal(handleListKey(ui, '/'), true)
  assert.equal(ui.list.filtering, true)

  // Typing 'j'/'k'/'g' while filtering goes into filter string rather than moving or invoking keystrokes
  handleListKey(ui, 'r')
  handleListKey(ui, 'e')
  handleListKey(ui, 'a')
  handleListKey(ui, 's')
  handleListKey(ui, 'o')
  assert.equal(ui.list.filter, 'reaso')
  assert.equal(ui.list.rows.length, 1)
  assert.deepEqual(fired, [])

  // paintMatch highlights matched substring without changing visibleWidth or stripAnsi
  const lines = listLines(ui, { width: 60, palette })
  const plain = lines.map(stripAnsi).join('\n')
  assert.ok(plain.includes('/ reaso'), plain)
  assert.ok(plain.includes('deepseek-reasoner'), plain)
  const hitRow = lines.find(l => stripAnsi(l).includes('deepseek-reasoner'))
  assert.ok(hitRow.includes(palette.accent), 'match painted with accent SGR')
  for (const line of lines) assert.ok(visibleWidth(line) <= 60)

  // NO_COLOR emits zero ANSI even with active filter
  const ncLines = listLines(ui, { width: 60, palette: noColor })
  for (const line of ncLines) assert.equal(stripAnsi(line), line)

  // Enter executes selected filtered row
  assert.equal(handleListKey(ui, '\r'), true)
  assert.deepEqual(fired, ['enter1'])

  // Ctrl+C falls through so global cancel is never held hostage
  assert.equal(handleListKey(ui, '\u0003'), false)

  // Backspace edits filter; 'jk' types into filter and shows empty-match state
  handleListKey(ui, '\u007f')
  assert.equal(ui.list.filter, 'reas')
  handleListKey(ui, 'j')
  handleListKey(ui, 'k')
  assert.equal(ui.list.rows.length, 0)
  const emptyLines = listLines(ui, { width: 50, maxRows: 4, palette })
  assert.ok(emptyLines.length <= 4, `maxRows=4 exceeded: ${emptyLines.length}`)
  assert.ok(emptyLines.map(stripAnsi).join('\n').includes('无匹配项'))
  assert.equal(handleListKey(ui, '\r'), true)

  // First Esc exits filter and restores all rows; second Esc closes list
  assert.equal(handleListKey(ui, '\u001b'), true)
  assert.ok(ui.list, 'first Esc exits filter without closing layer')
  assert.equal(ui.list.filtering, false)
  assert.equal(ui.list.filter, '')
  assert.equal(ui.list.rows.length, 3)

  // Now 'j' and 'g' work normally again
  assert.equal(handleListKey(ui, 'j'), true)
  assert.equal(ui.list.index, 1)
  assert.equal(handleListKey(ui, 'g'), true)
  assert.deepEqual(fired, ['enter1', 'g1'])

  // Second Esc closes list
  assert.equal(handleListKey(ui, '\u001b'), true)
  assert.equal(ui.list, null)
})
