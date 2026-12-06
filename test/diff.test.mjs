// Fenced diffs: colour by marker, and emphasise the part of a removed/added pair
// that actually changed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isDiffLanguage,
  changedSpan,
  renderDiffBlock,
  isEditToolName,
  extractEditStats,
  extractEditDiffSummary,
  renderInlineEditDiff,
} from '../src/ui/diff.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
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

test('isEditToolName and extractEditStats support edit, multi-edit, write, and patch payloads', () => {
  assert.equal(isEditToolName('edit_file'), true)
  assert.equal(isEditToolName('replace_file_content'), true)
  assert.equal(isEditToolName('mcp__fs__write_file'), true)
  assert.equal(isEditToolName('read_file'), false)
  assert.equal(isEditToolName('bash'), false)

  const single = extractEditStats('edit_file', JSON.stringify({
    path: 'src/a.mjs',
    old_string: 'shared\nconst x = 1\ntail',
    new_string: 'shared\nconst x = 2\nconst y = 3\ntail',
  }))
  assert.equal(single.isEdit, true)
  assert.equal(single.removed, 1)
  assert.equal(single.added, 2)
  assert.equal(single.delLine, 'const x = 1')
  assert.equal(single.addLine, 'const x = 2')

  const multi = extractEditDiffSummary({
    name: 'multi_replace_file_content',
    arguments: {
      edits: [
        { oldText: 'a', newText: 'b' },
        { oldText: 'c\nd', newText: 'e' },
      ],
    },
  })
  assert.equal(multi.removed, 3)
  assert.equal(multi.added, 2)

  const writeStats = extractEditStats('write_file', { path: 'x.txt', content: 'line1\nline2\nline3' })
  assert.equal(writeStats.removed, 0)
  assert.equal(writeStats.added, 3)

  const patchStats = extractEditStats('apply_patch', { patch: '--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+new' })
  assert.equal(patchStats.removed, 1)
  assert.equal(patchStats.added, 1)
  assert.equal(extractEditDiffSummary({ name: 'read_file', arguments: { path: 'a.js' } }), null)
})

test('renderInlineEditDiff gates on width > 80, formats red/green preview safely, and sanitizes controls/surrogates', () => {
  const summary = extractEditDiffSummary({
    name: 'edit_file',
    arguments: {
      old_string: 'const handleKey = (key) => key',
      new_string: 'const key = normalizeKey(rawKey)',
    },
  })

  // Narrow / 80-col / split panes auto-hide inline diff
  assert.deepEqual(renderInlineEditDiff(summary, { width: 80, palette }), [])
  assert.deepEqual(renderInlineEditDiff(summary, { width: 50, palette }), [])
  assert.deepEqual(renderInlineEditDiff(summary, { width: 0, palette }), [])

  // Wide screen shows compact red/green preview with palette colors
  const wide = renderInlineEditDiff(summary, { width: 120, palette })
  assert.equal(wide.length, 1)
  assert.ok(wide[0].includes(palette.error), 'removed side uses error color')
  assert.ok(wide[0].includes(palette.success), 'added side uses success color')
  assert.ok(stripAnsi(wide[0]).includes('- const handleKey'))
  assert.ok(stripAnsi(wide[0]).includes('+ const key = normalizeKey'))
  assert.ok(visibleWidth(wide[0]) <= 120)

  // The Style 2 process-tree rail is pre-painted by the caller: its SGR survives.
  const rail = '\u001b[38;5;240m\u2502\u001b[0m  '
  const railed = renderInlineEditDiff(summary, { width: 120, palette, indent: rail })
  assert.equal(railed[0].startsWith(rail), true, 'indent SGR colour is preserved')
  assert.ok(visibleWidth(railed[0]) <= 120)

  // Every other control sequence inside the indent is still stripped.
  const hostileIndent = '\u001b]2;evil\u0007\u001b[36m\u2502\u001b[0m  '
  const hostile = renderInlineEditDiff(summary, { width: 120, palette, indent: hostileIndent })
  assert.equal(hostile[0].startsWith('\u001b[36m\u2502\u001b[0m  '), true)
  assert.equal(hostile[0].includes('\u0007'), false)
  assert.equal(hostile[0].includes('\u001b]2;'), false)
  assert.ok(visibleWidth(hostile[0]) <= 120)

  // Plain palette emits zero ANSI escapes
  const plain = renderInlineEditDiff(summary, { width: 100, palette: null })
  assert.equal(plain.length, 1)
  assert.equal(plain[0].includes('\x1b['), false)

  // Multi-line truncation + terminal control stripping + CJK/surrogate safety
  const dirty = extractEditStats('edit', {
    old_string: '🚀\x1b]2;evil\x07旧1\n旧2\n旧3',
    new_string: '🔥新1\n新2\n新3',
  })
  const multi = renderInlineEditDiff(dirty, { width: 90, palette, maxLines: 4 })
  assert.equal(multi.length, 5) // 4 lines + "… +2 more"
  for (const row of multi) {
    assert.ok(visibleWidth(row) <= 90)
    assert.equal(stripAnsi(row).includes('\x1b'), false)
    assert.equal(stripAnsi(row).includes('\x07'), false)
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(row), false)
  }
})

test('unified diff counts deleted and added lines starting with --- or +++ inside @@ hunks', () => {
  const hrDelete = extractEditDiffSummary({
    name: 'Edit',
    input: {
      path: 'README.md',
      diff: '--- a/README.md\n+++ b/README.md\n@@ -1,2 +1,2 @@\n----\n+***\n ok\n',
    },
  })
  assert.ok(hrDelete)
  assert.equal(hrDelete.removed, 1)
  assert.equal(hrDelete.added, 1)
  assert.equal(hrDelete.delLine, '---')

  const plusAdd = extractEditDiffSummary({
    name: 'Edit',
    input: {
      path: 'README.md',
      diff: '--- a/README.md\n+++ b/README.md\n@@ -1,2 +1,2 @@\n-old\n++++\n ok\n',
    },
  })
  assert.ok(plusAdd)
  assert.equal(plusAdd.removed, 1)
  assert.equal(plusAdd.added, 1)
  assert.equal(plusAdd.addLine, '+++')

  const flagEdit = extractEditDiffSummary({
    name: 'Edit',
    input: {
      path: 'cli.sh',
      diff: '--- a/cli.sh\n+++ b/cli.sh\n@@ -1,1 +1,1 @@\n--- old-flag\n+++ new-flag\n',
    },
  })
  assert.ok(flagEdit)
  assert.equal(flagEdit.removed, 1)
  assert.equal(flagEdit.added, 1)
})

test('parseUnifiedDiffPairs handles stripped blank context line inside hunk before next file header and Index: boundaries', () => {
  const multiDiff = [
    '--- a/one.txt',
    '+++ b/one.txt',
    '@@ -1,3 +1,3 @@',
    ' line1',
    '',
    '-old',
    '+new',
    '--- a/two.txt',
    '+++ b/two.txt',
    '@@ -1,1 +1,1 @@',
    '-foo',
    '+bar',
  ].join('\n')
  const stats = extractEditStats('apply_patch', { patch: multiDiff })
  assert.equal(stats.removed, 2)
  assert.equal(stats.added, 2)

  const indexDiff = [
    'Index: one.txt',
    '--- one.txt',
    '+++ one.txt',
    '@@ -1,2 +1,2 @@',
    '-alpha',
    'Index: two.txt',
    '--- two.txt',
    '+++ two.txt',
    '@@ -1,1 +1,1 @@',
    '+beta',
  ].join('\n')
  const indexStats = extractEditStats('apply_patch', { patch: indexDiff })
  assert.equal(indexStats.removed, 1)
  assert.equal(indexStats.added, 1)
})

test('parseUnifiedDiffPairs does not leak truncated or miscounted counted hunk into next file ---/+++ headers followed by @@', () => {
  const truncatedMultiFile = [
    '--- a/one.txt',
    '+++ b/one.txt',
    '@@ -1,3 +1,3 @@',
    '-a',
    '+b',
    '--- a/two.txt',
    '+++ b/two.txt',
    '@@ -1,1 +1,1 @@',
    '-c',
    '+d',
  ].join('\n')
  const stats = extractEditStats('edit', { diff: truncatedMultiFile })
  assert.equal(stats.removed, 2, `Expected 2 removed, got ${stats.removed}: ${JSON.stringify(stats.pairs)}`)
  assert.equal(stats.added, 2, `Expected 2 added, got ${stats.added}: ${JSON.stringify(stats.pairs)}`)

  const markdownInCountedMultiFile = [
    '--- a/doc.md',
    '+++ b/doc.md',
    '@@ -1,3 +1,3 @@',
    '----',
    '++++',
    '--- a/next.md',
    '+++ b/next.md',
    '@@ -1,1 +1,1 @@',
    '-old',
    '+new',
  ].join('\n')
  const mdStats = extractEditStats('edit', { diff: markdownInCountedMultiFile })
  assert.equal(mdStats.removed, 2)
  assert.equal(mdStats.added, 2)
})
