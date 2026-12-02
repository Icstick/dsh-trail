// Fenced diffs: colour by marker, and emphasise the part of a removed/added pair
// that actually changed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { isDiffLanguage, changedSpan, renderDiffBlock } from '../src/ui/diff.mjs'
import { stripAnsi } from '../src/ui/width.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createTheme } from '../src/ui/theme.mjs'

const palette = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')

test('diff languages are recognised, code is not', () => {
  assert.equal(isDiffLanguage('diff'), true)
  assert.equal(isDiffLanguage('PATCH'), true)
  assert.equal(isDiffLanguage('js'), false)
  assert.equal(isDiffLanguage(undefined), false)
})

test('changedSpan finds the shared head and tail', () => {
  assert.deepEqual(changedSpan('border: 69;71;90', 'border: 88;91;112'), {
    startA: 8, endA: 16, startB: 8, endB: 17,
  })
  assert.deepEqual(changedSpan('same', 'same'), { startA: 4, endA: 4, startB: 4, endB: 4 })
})

test('the block keeps every byte of the input', () => {
  const lines = ['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-old', '+new', ' context']
  const rendered = renderDiffBlock(lines, { palette, codeBlockPrefix: false })
  assert.equal(rendered.length, lines.length)
  rendered.forEach((entry, i) => assert.equal(stripAnsi(entry.line), lines[i]))
})

test('removals paint with the error role, additions with success, hunks dimmed', () => {
  const [removed, added, hunk] = renderDiffBlock(['-a', '+b', '@@ -1 +1 @@'], { palette })
  assert.ok(removed.line.includes(palette.error), 'removal uses the error colour')
  assert.ok(added.line.includes(palette.success), 'addition uses the success colour')
  assert.ok(hunk.line.includes(palette.systemMuted), 'hunk header is muted')
})

test('a paired edit emphasises only the changed middle', () => {
  const [removed, added] = renderDiffBlock([
    '-  border: 69;71;90',
    '+  border: 88;91;112',
  ], { palette })
  const bold = palette.bold
  assert.ok(removed.line.includes(bold + palette.error + '69;71;90'), JSON.stringify(removed.line))
  assert.ok(added.line.includes(bold + palette.success + '88;91;112'), JSON.stringify(added.line))
  // The unchanged prefix is not bolded.
  const beforeBold = removed.line.slice(0, removed.line.indexOf(bold + palette.error))
  assert.ok(beforeBold.includes('border: '), 'the shared prefix stays plain')
})

test('a marker inside hunk headers is not treated as an addition', () => {
  const [plusHeader] = renderDiffBlock(['+++ b/file.txt'], { palette })
  assert.equal(plusHeader.meta.lang, 'diff')
  assert.equal(stripAnsi(plusHeader.line).endsWith('+++ b/file.txt'), true)
  assert.equal(plusHeader.line.includes(palette.success), false, 'file headers are meta, not additions')
})

test('changedSpan never splits UTF-16 surrogate pairs when emojis share a high or low surrogate', () => {
  // 🚀 (\uD83D\uDE80) vs 🔥 (\uD83D\uDD25) share high surrogate \uD83D
  const spanHigh = changedSpan(' 🚀 launch', ' 🔥 launch')
  assert.equal(spanHigh.startA, 1)
  assert.equal(spanHigh.endA, 3)
  assert.equal(spanHigh.endB, 3)

  // \uD83D\uDC00 vs \uD83E\uDC00 share low surrogate \uDC00
  const spanLow = changedSpan('\uD83D\uDC00', '\uD83E\uDC00')
  assert.deepEqual(spanLow, { startA: 0, endA: 2, startB: 0, endB: 2 })

  const [removed, added] = renderDiffBlock(['- 🚀 launch', '+ 🔥 launch'], { palette, codeBlockPrefix: false })
  assert.equal(stripAnsi(removed.line), '- 🚀 launch')
  assert.equal(stripAnsi(added.line), '+ 🔥 launch')
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(removed.line), false)
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(added.line), false)
})
