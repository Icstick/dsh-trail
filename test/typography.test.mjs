import test from 'node:test'
import assert from 'node:assert/strict'
import { wrap, visibleWidth } from '../src/ui/width.mjs'
import {
  createControlStripper as uiCreateControlStripper,
  stripTerminalControls as uiStripTerminalControls,
} from '../src/ui/sanitize.mjs'
import {
  createControlStripper as renderCreateControlStripper,
  stripTerminalControls as renderStripTerminalControls,
} from '../src/render/sanitize.mjs'
import { COMPACT_COLUMNS, SHORT_ROWS, isCompact, isShortRows } from '../src/ui/responsive.mjs'

const NO_START = new Set([...'，。、；：？！…—·’”》」』】）〕〉〗｝］.,;:?!)]}'])
const NO_END = new Set([...'‘“《「『【（〔〈〖｛［([{'])

test('CJK kinsoku avoids starting lines with closing punctuation', () => {
  const lines = wrap('这是测试，下一句', 8)
  assert.equal(lines.join(''), '这是测试，下一句')
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 8)
    assert.equal(NO_START.has(line[0]), false, 'line started with forbidden char: ' + JSON.stringify(line))
  }

  const period = wrap('测试。下一句', 4)
  assert.equal(period.join(''), '测试。下一句')
  for (const line of period) {
    assert.ok(visibleWidth(line) <= 4)
    assert.equal(NO_START.has(line[0]), false, 'line started with forbidden char: ' + JSON.stringify(line))
  }
})

test('CJK kinsoku avoids ending lines with opening brackets or quotes', () => {
  const lines = wrap('查看（参数）说明', 6)
  assert.equal(lines.join(''), '查看（参数）说明')
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 6)
    assert.equal(NO_END.has(line[line.length - 1]), false, 'line ended with forbidden char: ' + JSON.stringify(line))
    assert.equal(NO_START.has(line[0]), false, 'line started with forbidden char: ' + JSON.stringify(line))
  }

  const quoted = wrap('打开《手册》看', 6)
  assert.equal(quoted.join(''), '打开《手册》看')
  for (const line of quoted) {
    assert.equal(NO_END.has(line[line.length - 1]), false, 'line ended with forbidden char: ' + JSON.stringify(line))
  }
})

test('CJK kinsoku after leading list markers or spaces pushes locally instead of orphaning the marker', () => {
  assert.deepEqual(wrap('1. 一二三四五六七八，九', 19), ['1. 一二三四五六七', '八，九'])
  assert.deepEqual(wrap('  • 这是一条测试，内容。', 17), ['  • 这是一条测', '试，内容。'])
  assert.deepEqual(wrap('Hi 你好世界，今天', 12), ['Hi 你好世', '界，今天'])
  assert.deepEqual(wrap('1. 一（二）', 7), ['1. 一', '（二）'])
  // ASCII word integrity before CJK punctuation still breaks at whitespace
  assert.deepEqual(wrap('foo bar，baz', 7), ['foo ', 'bar，', 'baz'])
  assert.deepEqual(wrap('foo bar，baz', 8), ['foo ', 'bar，baz'])
})

test('soft wrap prefers whitespace and path/operator delimiters over mid-word splits', () => {
  const eq = wrap("completionsKind==='session'", 18)
  assert.equal(eq.join(''), "completionsKind==='session'")
  assert.equal(eq[0], "completionsKind===")

  const path = wrap('origin/main/feature', 12)
  assert.equal(path.join(''), 'origin/main/feature')
  assert.equal(path[0], 'origin/main/')

  const dotted = wrap('foo.barBazQux', 8)
  assert.equal(dotted.join(''), 'foo.barBazQux')
  assert.equal(dotted[0], 'foo.')

  const spaced = wrap('hello world again', 9)
  assert.equal(spaced.join(''), 'hello world again')
  assert.equal(spaced[0], 'hello ')
})

test('wrap anti-infinite-loop guards hold under extreme punctuation and narrow widths', () => {
  const allPunct = '，，，，，'
  const punctLines = wrap(allPunct, 2)
  assert.equal(punctLines.join(''), allPunct)
  for (const line of punctLines) assert.ok(visibleWidth(line) <= 2)

  const oneCol = wrap('你好，世界', 1)
  assert.equal(oneCol.join(''), '你好，世界')
  assert.ok(oneCol.length >= 5)

  const overIndented = wrap('abcdef', 4, 10)
  assert.equal(overIndented.join(''), 'abcdef')
  assert.equal(overIndented[0], 'abcd')
  assert.deepEqual(overIndented.slice(1), ['e', 'f'])
})

test('src/ui/sanitize.mjs re-exports canonical src/render/sanitize.mjs without duplication', () => {
  assert.equal(uiCreateControlStripper, renderCreateControlStripper)
  assert.equal(uiStripTerminalControls, renderStripTerminalControls)

  const dirty = '\x1b[31mred\x1b[0m\x1b]0;title\x07\x90dcs\x9c\x00\x07ok\r\nnext'
  assert.equal(uiStripTerminalControls(dirty, { preserveNewlines: true }), 'redok\nnext')
  assert.equal(uiStripTerminalControls(dirty, { preserveNewlines: false }), 'redok next')

  const stripper = uiCreateControlStripper({ preserveNewlines: true, maxBuffer: 6 })
  assert.equal(stripper.push('a\x1b]0;'), 'a')
  assert.equal(stripper.push('xyz'), 'z')
  assert.equal(stripper.flush(), '')
})

test('responsive compact and short-row helpers enforce exact boundaries', () => {
  assert.equal(COMPACT_COLUMNS, 44)
  assert.equal(SHORT_ROWS, 14)

  assert.equal(isCompact(43), true)
  assert.equal(isCompact(44), false)
  assert.equal(isCompact(0), true)
  assert.equal(isCompact(undefined), true)
  assert.equal(isCompact(-1), true)

  assert.equal(isShortRows(13), true)
  assert.equal(isShortRows(14), false)
  assert.equal(isShortRows(0), true)
  assert.equal(isShortRows(undefined), true)
  assert.equal(isShortRows(-1), true)
})
