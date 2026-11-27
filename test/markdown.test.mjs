import test from 'node:test'
import assert from 'node:assert/strict'
import { markdownLines } from '../src/ui/markdown.mjs'

const kinds = lines => lines.map(l => l.kind)

test('plain paragraphs stay text', () => {
  const out = markdownLines('hello\nworld')
  assert.deepEqual(out.map(l => l.line), ['hello', 'world'])
  assert.deepEqual(kinds(out), ['text', 'text'])
})

test('headings drop their hashes and are marked', () => {
  const out = markdownLines('## Title')
  assert.equal(out[0].line, 'Title')
  assert.equal(out[0].kind, 'heading')
})

test('bullets become a centred dot and keep their indent', () => {
  const out = markdownLines('- one\n  - two')
  assert.equal(out[0].line, '\u2022 one')
  assert.equal(out[1].line, '  \u2022 two')
  assert.deepEqual(kinds(out), ['list', 'list'])
})

test('ordered items keep their numbers', () => {
  const out = markdownLines('1. first\n2) second')
  assert.equal(out[0].line, '1. first')
  assert.equal(out[1].line, '2) second')
  assert.deepEqual(kinds(out), ['list', 'list'])
})

test('a fence opens a code block with its language', () => {
  const out = markdownLines('\u0060\u0060\u0060js\nconst a = 1\n\u0060\u0060\u0060')
  assert.equal(out[0].line, '\u2500\u2500 js \u2500\u2500')
  assert.equal(out[0].kind, 'code')
  assert.equal(out[1].line, 'const a = 1')
  assert.equal(out[1].kind, 'code')
  assert.equal(out[2].line, '\u2500\u2500 js \u2500\u2500')
})

test('inside a fence, markdown syntax is not interpreted', () => {
  const out = markdownLines('\u0060\u0060\u0060\n# not a heading\n- not a bullet\n\u0060\u0060\u0060')
  assert.equal(out[1].kind, 'code')
  assert.equal(out[1].line, '# not a heading')
  assert.equal(out[2].line, '- not a bullet')
})

test('an unlabelled fence still renders a marker', () => {
  const out = markdownLines('\u0060\u0060\u0060\nx\n\u0060\u0060\u0060')
  assert.equal(out[0].line, '\u2500\u2500 code \u2500\u2500')
})

test('empty input yields no lines', () => {
  assert.deepEqual(markdownLines(''), [{ line: '', kind: 'text' }])
  assert.deepEqual(markdownLines(null), [{ line: '', kind: 'text' }])
})
