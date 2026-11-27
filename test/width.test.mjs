import test from 'node:test'
import assert from 'node:assert/strict'
import { charWidth, stripAnsi, visibleWidth, wrap, clipTo } from '../src/ui/width.mjs'

test('ascii is one cell', () => {
  assert.equal(charWidth('a'.codePointAt(0)), 1)
  assert.equal(visibleWidth('hello'), 5)
})

test('CJK is two cells', () => {
  assert.equal(charWidth('你'.codePointAt(0)), 2)
  assert.equal(visibleWidth('你好'), 4)
  assert.equal(visibleWidth('你好ab'), 6)
})

test('emoji is two cells', () => {
  assert.equal(visibleWidth('\u{1f600}'), 2)
})

test('combining marks and zero-width chars take no cell', () => {
  assert.equal(charWidth(0x0301), 0)
  assert.equal(charWidth(0x200b), 0)
  assert.equal(visibleWidth('e\u0301'), 1)
})

test('ANSI escapes are stripped before measuring', () => {
  assert.equal(stripAnsi('\x1b[31mred\x1b[0m'), 'red')
  assert.equal(visibleWidth('\x1b[31mred\x1b[0m'), 3)
  assert.equal(visibleWidth('\x1b[1;32m你好\x1b[0m'), 4)
})

test('wrap splits at the column boundary without breaking a wide glyph', () => {
  assert.deepEqual(wrap('abcdef', 3), ['abc', 'def'])
  // two CJK per line at width 4
  assert.deepEqual(wrap('你好世界', 4), ['你好', '世界'])
  // a wide glyph that would straddle the boundary moves to the next line
  assert.deepEqual(wrap('abc你', 4), ['abc', '你'])
})

test('wrap keeps escape sequences attached to the text that follows', () => {
  const lines = wrap('\x1b[31mred\x1b[0m', 2)
  assert.equal(lines.length, 2)
  assert.ok(lines[0].startsWith('\x1b[31m'))
})

test('wrap on empty text yields one empty line', () => {
  assert.deepEqual(wrap('', 10), [''])
  assert.deepEqual(wrap('x', 0), [''])
})

test('clipTo never splits a wide glyph', () => {
  assert.equal(clipTo('abcdef', 3), 'abc')
  // '你' is two cells; at width 1 it cannot fit
  assert.equal(clipTo('你好', 1), '')
  assert.equal(clipTo('你好', 3), '你')
  assert.equal(clipTo('ab你好', 3), 'ab')
})

test('clipTo returns the whole string when it fits', () => {
  assert.equal(clipTo('hello', 10), 'hello')
})
