// The transcript opens its rows with symbols that also have an emoji form. Without
// U+FE0E a terminal may draw them two cells wide and the rest of the row shifts
// left by one; this file keeps the selector in place.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'
import { S } from '../src/render/symbols.mjs'
import { charWidth, visibleWidth } from '../src/ui/width.mjs'
import { renderEvent } from '../src/render/text.mjs'
import { MASCOT_POSES } from '../src/ui/ascii-sprites.mjs'
import { completionFor } from '../src/ui/commands.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SELECTOR = '\uFE0E'
const RISKY = ['\u2699', '\u2696', '\u2726', '\u2716', '\u2611', '\u2665']

test('every emoji-capable symbol asks for the text form', () => {
  for (const [name, value] of Object.entries(S)) {
    assert.ok(value.endsWith(SELECTOR), name + ' should end with U+FE0E')
  }
})

test('the selector costs no cell, so widths are unchanged', () => {
  assert.equal(charWidth(0xFE0E), 0)
  assert.equal(visibleWidth(S.tool + ' x'), 3, 'two cells of gutter, one for the symbol')
})

test('a rendered tool line carries the selector', () => {
  const lines = renderEvent({ type: 'tool/call', data: { name: 'read', arguments: '{"path":"src/main.mjs"}' } })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes(S.tool), lines[0])
  assert.ok(!lines[0].includes('\u2699 '), 'no bare gear followed by a space')
})

// Guards the next symbol somebody adds: a bare emoji-form glyph in a source
// string is exactly the mistake that shifted a row in the first place.
test('no source line opens a symbol without the selector', () => {
  const offenders = []
  const check = path => {
    const text = readFileSync(path, 'utf8')
    text.split('\n').forEach((line, index) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return
      // Both spellings count: a literal glyph and the \uXXXX form parse to the same cell.
      const decoded = line.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      for (const glyph of RISKY) {
        let at = decoded.indexOf(glyph)
        while (at !== -1) {
          if (decoded[at + 1] !== SELECTOR) offenders.push(relative(ROOT, path) + ':' + (index + 1) + ' ' + glyph)
          at = decoded.indexOf(glyph, at + 1)
        }
      }
    })
  }
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.mjs')) check(path)
    }
  }
  walk(join(ROOT, 'src'))
  assert.deepEqual(offenders, [])
})

test('ballot box with check and black heart carry U+FE0E and stay 1 cell wide', () => {
  assert.equal(visibleWidth('\u2611\uFE0E '), 2)
  assert.equal(visibleWidth('\u2665\uFE0E'), 1)
  assert.ok(MASCOT_POSES.duo.caption.includes('\u2665\uFE0E'))
  const duoItem = completionFor('/mascot ').find(item => item.text === 'duo')
  assert.ok(duoItem && duoItem.description.includes('\u2665\uFE0E'))
})
