import test from 'node:test'
import assert from 'node:assert/strict'
import { markdownLines, renderAssistantMarkdown } from '../src/ui/markdown.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const kinds = lines => lines.map(l => l.kind)

test('plain paragraphs stay text', () => {
  const out = markdownLines('hello\nworld')
  assert.deepEqual(out.map(l => l.line), ['hello', 'world'])
  assert.deepEqual(kinds(out), ['text', 'text'])
})

test('headings drop their hashes and record meta.level', () => {
  const out = markdownLines('# H1\n## Title\n### Sub')
  assert.equal(out[0].line, 'H1')
  assert.equal(out[0].kind, 'heading')
  assert.equal(out[0].meta.level, 1)
  assert.equal(out[1].line, 'Title')
  assert.equal(out[1].meta.level, 2)
  assert.equal(out[2].meta.level, 3)
})

test('artPack heading prefixes restore the heading colour after their reset', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor', artPack: 'engineering' }), 'truecolor')
  const [h1] = markdownLines('# Title', { palette: pal })
  assert.equal(h1.line, pal.heading + '\u25a0 ' + pal.reset + pal.heading + 'Title')
})

test('bullets use nested glyphs (• -> ◦ -> ▪) and keep indent', () => {
  const out = markdownLines('- one\n  - two\n    - three')
  assert.equal(out[0].line, '\u2022 one')
  assert.equal(out[1].line, '  \u25e6 two')
  assert.equal(out[2].line, '    \u25aa three')
  assert.deepEqual(kinds(out), ['list', 'list', 'list'])
})

test('ordered items keep their numbers', () => {
  const out = markdownLines('1. first\n2) second')
  assert.equal(out[0].line, '1. first')
  assert.equal(out[1].line, '2) second')
  assert.deepEqual(kinds(out), ['list', 'list'])
})

test('code blocks open with language header, use left gutter, and emit NO closing marker or right/bottom border', () => {
  const out = markdownLines('\u0060\u0060\u0060js\nconst a = 1\n\u0060\u0060\u0060')
  assert.equal(out.length, 2)
  assert.equal(out[0].line, '\u2500\u2500 js \u2500\u2500')
  assert.equal(out[0].kind, 'code')
  assert.equal(out[0].meta.codeHeader, true)
  assert.equal(out[1].line, '\u258e const a = 1')
  assert.equal(out[1].kind, 'code')
  assert.equal(out[1].meta.codeHeader, false)
  assert.equal(out.some(entry => entry.line.includes('\u2502') || entry.line.includes('\u2570\u2500')), false)
})

test('codeBlockPrefix=false emits zero left decorative prefix for pure drag-copy', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const out = markdownLines('```js\nconst a = 1\n```', { palette: pal, codeBlockPrefix: false })
  assert.equal(out.length, 2)
  assert.equal(stripAnsi(out[1].line), 'const a = 1')
  assert.equal(out[1].line.includes('\u258e'), false)
  assert.equal(out[1].line.includes('\u2502'), false)
})

test('tilde fences and 4-backtick nested fences do not prematurely close', () => {
  const md = '````markdown\n```js\nconst x = 1\n```\n````'
  const out = markdownLines(md)
  assert.equal(out[0].line, '\u2500\u2500 markdown \u2500\u2500')
  assert.equal(out[1].line, '\u258e ```js')
  assert.equal(out[2].line, '\u258e const x = 1')
  assert.equal(out[3].line, '\u258e ```')
  assert.equal(out.length, 4)

  const tilde = markdownLines('~~~\necho hi\n~~~')
  assert.equal(tilde.length, 2)
  assert.equal(tilde[1].line, '\u258e echo hi')
})

test('inside a fence, markdown syntax is not interpreted', () => {
  const out = markdownLines('\u0060\u0060\u0060\n# not a heading\n- not a bullet\n\u0060\u0060\u0060')
  assert.equal(out[1].kind, 'code')
  assert.equal(out[1].line, '\u258e # not a heading')
  assert.equal(out[2].line, '\u258e - not a bullet')
})

test('an unlabelled fence still renders a marker', () => {
  const out = markdownLines('\u0060\u0060\u0060\nx\n\u0060\u0060\u0060')
  assert.equal(out[0].line, '\u2500\u2500 code \u2500\u2500')
})

test('blockquotes and horizontal rules render cleanly and bound hr width', () => {
  const out = markdownLines('> outer\n>> inner\n---', { width: 30 })
  assert.equal(out[0].kind, 'quote')
  assert.equal(out[0].meta.depth, 1)
  assert.equal(out[0].line, '\u258e outer')
  assert.equal(out[1].kind, 'quote')
  assert.equal(out[1].meta.depth, 2)
  assert.equal(out[1].line, '\u258e \u258e inner')
  assert.equal(out[2].kind, 'hr')
  assert.equal(visibleWidth(out[2].line), 26)
})

test('CJK-aligned tables align columns by visibleWidth and respect width budget', () => {
  const md = '| 名称 | 状态 | 数值 |\n| :--- | :---: | ---: |\n| 核心模块 | ok | 42 |\n| 中文超长说明文本示例 | done | 100 |'
  const out = markdownLines(md, { width: 42 })
  assert.ok(out.every(entry => entry.kind === 'table'))
  const widths = out.map(entry => visibleWidth(entry.line))
  assert.ok(widths.every(w => w === widths[0]), 'all table rows share identical visual width')
  assert.ok(widths[0] <= 42, 'table fits width budget: ' + widths[0])
})

test('streaming single pipe row without separator stays text until separator arrives', () => {
  const partial = renderAssistantMarkdown('| col1 | col2 |', { streaming: true })
  assert.equal(partial.length, 1)
  assert.equal(partial[0].kind, 'text')
})

test('inline formatting supports code, bold, italic, bold+italic, strike, and suppresses SGR in NO_COLOR', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const out = markdownLines('`x` **b** *i* ***bi*** ~~s~~ *unclosed', { palette: pal })
  assert.ok(out[0].line.includes('\x1b[1mb\x1b[22m'))
  assert.ok(out[0].line.includes('\x1b[3mi\x1b[23m'))
  assert.ok(out[0].line.includes('\x1b[1;3mbi\x1b[22;23m'))
  assert.ok(out[0].line.includes('\x1b[9ms\x1b[29m'))
  assert.ok(stripAnsi(out[0].line).includes('*unclosed'))

  const noColor = paletteOf(createTheme('midnight', { env: { NO_COLOR: '1' }, stream: { isTTY: true } }))
  const plain = markdownLines('`x` **b** *i* ~~s~~', { palette: noColor })
  assert.equal(stripAnsi(plain[0].line), plain[0].line)
})

test('OSC 8 links allow http/https only, reject unsafe schemes, and degrade when osc8=false', () => {
  const safe = markdownLines('[docs](https://example.com/a?x=1)')[0].line
  assert.ok(safe.includes('\x1b]8;;https://example.com/a?x=1\x07'))
  assert.ok(safe.includes('\x1b]8;;\x07'))

  const unsafe = markdownLines('[bad](javascript:alert(1)) [file](file:///etc/passwd)')[0].line
  assert.equal(unsafe.includes('\x1b]8;'), false)
  assert.ok(unsafe.includes('[bad](javascript:alert(1))'))

  const degraded = markdownLines('[docs](https://example.com)', { osc8: false })[0].line
  assert.equal(degraded, 'docs (https://example.com)')
})

test('markdownLines strips injected terminal controls at entry', () => {
  const out = markdownLines('hi\x1b]2;evil\x07\x1b[2Jthere\r!')
  assert.equal(out[0].line, 'hithere!')
})

test('empty input yields a single empty text line with meta', () => {
  assert.deepEqual(markdownLines(''), [{ line: '', kind: 'text', meta: {} }])
  assert.deepEqual(markdownLines(null), [{ line: '', kind: 'text', meta: {} }])
})

test('themed blockquotes close SGR with reset and apply quoteText even when quoteBar is empty', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const out = markdownLines('> hello quote\n>> nested `code`', { palette: pal })
  assert.equal(out.length, 2)
  assert.ok(out[0].line.endsWith(pal.reset), 'single quote missing reset: ' + JSON.stringify(out[0].line))
  assert.ok(out[1].line.endsWith(pal.reset), 'nested quote missing reset: ' + JSON.stringify(out[1].line))

  const noBarPal = { ...pal, quoteBar: '' }
  const noBarOut = markdownLines('> lead `code`', { palette: noBarPal })[0].line
  assert.ok(noBarOut.startsWith('\u258e ' + noBarPal.quoteText + 'lead '))
  assert.ok(noBarOut.endsWith(noBarPal.reset))
})

test('fenced code block preserves codeSurface after highlighted tokens under truecolor palette', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const out = markdownLines('```js\nconst a = 1\n```', { palette: pal })
  assert.equal(out.length, 2)
  const line = out[1].line
  assert.equal(stripAnsi(line), '\u258e const a = 1')
  const idx = line.indexOf('const' + pal.reset)
  assert.ok(idx !== -1)
  const afterReset = line.slice(idx + ('const' + pal.reset).length)
  assert.ok(afterReset.startsWith(pal.codeSurface), 'codeSurface lost after token: ' + JSON.stringify(afterReset))
  assert.ok(line.endsWith(pal.reset))
})

test('tight 5-column tables never exceed width budget', () => {
  const md = '| AA | BB | CC | DD | EE |\n|---|---|---|---|---|\n| 11 | 22 | 33 | 44 | 55 |'
  for (const w of [24, 21, 20, 14]) {
    const out = markdownLines(md, { width: w })
    assert.ok(out.length >= 2)
    for (const row of out) {
      assert.equal(row.kind, 'table')
      assert.ok(visibleWidth(row.line) <= w, `width=${w} exceeded by ${visibleWidth(row.line)}: ${row.line}`)
    }
  }
})

test('inline bold/italic/strike stay active across links and inline code, CommonMark backtick info & balanced parens work', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const boldLink = markdownLines('**prefix [link](https://example.com) suffix**', { palette: pal })[0].line
  const afterOsc8End = boldLink.slice(boldLink.lastIndexOf('\x1b]8;;\x07'))
  assert.ok(boldLink.includes('\x1b[1mprefix '))
  assert.ok(boldLink.includes('\x1b[1m') && afterOsc8End.includes(' suffix\x1b[22m'))
  // Verify bold is re-applied before ' suffix' after the link's reset
  const beforeSuffix = boldLink.slice(0, boldLink.indexOf(' suffix'))
  assert.ok(beforeSuffix.lastIndexOf('\x1b[1m') > beforeSuffix.lastIndexOf(pal.reset), JSON.stringify(boldLink))

  const boldCode = markdownLines('**pre `x` suf**', { palette: pal })[0].line
  const beforeSuf = boldCode.slice(0, boldCode.indexOf(' suf'))
  assert.ok(beforeSuf.lastIndexOf('\x1b[1m') > beforeSuf.lastIndexOf(pal.reset), JSON.stringify(boldCode))

  // Backtick inside backtick fence info string is plain text per CommonMark
  const badFence = markdownLines('```js `bad`\nnot code')
  assert.equal(badFence.every(item => item.kind === 'text'), true)

  // Balanced parentheses in URL
  const wiki = markdownLines('[wiki](https://en.wikipedia.org/wiki/Foo_(bar))')[0].line
  assert.ok(wiki.includes('\x1b]8;;https://en.wikipedia.org/wiki/Foo_(bar)\x07'))
})

test('markdownLines codeBlockNumbers numbers headers and respects shared codeBlockCounter', () => {
  const md = '```js\nconst a = 1\n```\ntext\n~~~py\nprint(2)\n~~~'
  const out = markdownLines(md, { codeBlockNumbers: true })
  assert.equal(out[0].line, '\u2500\u2500 js \u00b7 #1 \u2500\u2500')
  assert.equal(out[0].meta.blockIndex, 1)
  assert.equal(out[3].line, '\u2500\u2500 py \u00b7 #2 \u2500\u2500')
  assert.equal(out[3].meta.blockIndex, 2)

  const counter = { value: 0 }
  const b1 = markdownLines('```ts\nlet x = 1\n```', { codeBlockNumbers: true, codeBlockCounter: counter })
  const b2 = markdownLines('```sh\necho hi\n```', { codeBlockNumbers: true, codeBlockCounter: counter })
  assert.equal(b1[0].line, '\u2500\u2500 ts \u00b7 #1 \u2500\u2500')
  assert.equal(b2[0].line, '\u2500\u2500 sh \u00b7 #2 \u2500\u2500')
  assert.equal(counter.value, 2)
})
test('a fenced diff renders through the diff block, not the code highlighter', () => {
  const palette = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const text = ['```diff', '--- a/x', '@@ -1 +1 @@', '-  border: 69;71;90', '+  border: 88;91;112', '```'].join('\n')
  const out = markdownLines(text, { palette, syntaxHighlight: true })
  const body = out.filter(entry => !entry.meta?.codeHeader)
  assert.equal(body.length, 4)
  assert.equal(body[0].meta.lang, 'diff')
  assert.ok(body[2].line.includes(palette.error), 'removal is painted with the error role')
  assert.ok(body[3].line.includes(palette.success), 'addition is painted with the success role')
  // the gutter is still there, and the text underneath is untouched
  assert.equal(stripAnsi(body[2].line).endsWith('-  border: 69;71;90'), true)
})

test('a diff fence that is still streaming shows what arrived so far', () => {
  const palette = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const out = markdownLines('```diff\n-old\n+new', { palette, streaming: true })
  const body = out.filter(entry => !entry.meta?.codeHeader)
  assert.equal(body.length, 2, 'an unterminated fence still renders its lines')
  assert.ok(body[1].line.includes(palette.success))
})

test('chromatic palettes enrich inline emphasis, inline code surface, and list markers while leaving stripAnsi intact', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const md = [
    '`code` **bold** *ital* ***both***',
    '- top',
    '  - nested',
    '1. first',
    '  2) second',
  ].join('\n')
  const out = markdownLines(md, { palette: pal })
  assert.deepEqual(out.map(entry => stripAnsi(entry.line)), [
    'code bold ital both',
    '\u2022 top',
    '  \u25e6 nested',
    '1. first',
    '  2) second',
  ])

  const headingFg = '\x1b[38;2;103;232;249m'
  assert.ok(out[0].line.includes(pal.codeSurface + pal.inlineCode + 'code' + pal.reset))
  assert.ok(out[0].line.includes(headingFg + '\x1b[1mbold\x1b[22m' + pal.reset))
  assert.ok(out[0].line.includes(pal.quoteText + '\x1b[3mital\x1b[23m' + pal.reset))
  assert.ok(out[0].line.includes(headingFg + '\x1b[1;3mboth\x1b[22;23m' + pal.reset))

  assert.ok(out[1].line.startsWith(pal.accent + '\u2022' + pal.reset + pal.assistantText + ' '))
  assert.ok(out[2].line.startsWith('  ' + pal.info + '\u25e6' + pal.reset + pal.assistantText + ' '))
  assert.ok(out[3].line.startsWith(pal.accent + '1.' + pal.reset + pal.assistantText + ' '))
  assert.ok(out[4].line.startsWith('  ' + pal.info + '2)' + pal.reset + pal.assistantText + ' '))
})

test('mono, null, and NO_COLOR palettes leave prose enrichment untouched', () => {
  const md = '`code` **bold** *ital* ***both***\n- item\n1. step'
  const monoPal = paletteOf(createTheme('mono', { capability: 'truecolor' }), 'truecolor')
  const monoOut = markdownLines(md, { palette: monoPal })
  for (const entry of monoOut) {
    assert.doesNotMatch(entry.line, /\x1b\[[0-9;]*(?:3[0-7]|9[0-7]|38;[25];)[0-9;]*m/)
  }
  assert.equal(monoOut[1].line, '\u2022 item')
  assert.equal(monoOut[2].line, '1. step')

  const nullOut = markdownLines(md)
  assert.equal(nullOut[0].line, '`code` \x1b[1mbold\x1b[22m \x1b[3mital\x1b[23m \x1b[1;3mboth\x1b[22;23m')
  assert.equal(nullOut[1].line, '\u2022 item')
  assert.equal(nullOut[2].line, '1. step')

  const noColor = paletteOf(createTheme('midnight', { env: { NO_COLOR: '1' }, stream: { isTTY: true } }))
  const plainOut = markdownLines(md, { palette: noColor })
  assert.deepEqual(plainOut.map(e => e.line), ['`code` bold ital both', '\u2022 item', '1. step'])
})
