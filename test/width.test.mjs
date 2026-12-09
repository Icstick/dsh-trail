import test from 'node:test'
import assert from 'node:assert/strict'
import {
  charWidth,
  segmentGraphemes,
  graphemeWidth,
  tokenizeAnsi,
  stripAnsi,
  visibleWidth,
  wrap,
  clipTo,
  clipWithEllipsis,
  clipFlat,
  clipTailTo,
  padTo,
  highlightAnsi,
} from '../src/ui/width.mjs'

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

test('wrap on empty text or non-positive/NaN columns yields one empty line', () => {
  assert.deepEqual(wrap('', 10), [''])
  assert.deepEqual(wrap('x', 0), [''])
  assert.deepEqual(wrap('abcdef', -1), [''])
  assert.deepEqual(wrap('abcdef', NaN), [''])
  assert.deepEqual(wrap('abcdef', undefined), [''])
  assert.deepEqual(wrap('abcdef', 4, NaN), ['abcd', 'ef'])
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

test('grapheme clusters measure ZWJ, VS15/VS16, skin tone, flags, extended EAW, and tabs', () => {
  assert.deepEqual(segmentGraphemes('a👨‍👩‍👧‍👦e\u0301👋🏽🇨🇳'), ['a', '👨‍👩‍👧‍👦', 'e\u0301', '👋🏽', '🇨🇳'])
  assert.deepEqual(segmentGraphemes(null), [])
  assert.equal(visibleWidth('👨‍👩‍👧‍👦'), 2)
  assert.equal(visibleWidth('👋🏽'), 2)
  assert.equal(visibleWidth('☝🏽'), 2)
  assert.equal(visibleWidth('🇨🇳'), 2)
  assert.equal(visibleWidth('⚠️'), 2)
  assert.equal(visibleWidth('2️⃣'), 2)
  assert.equal(visibleWidth('⚙︎'), 1)
  assert.equal(visibleWidth('⚙️'), 2)
  assert.equal(visibleWidth('✅⭐🚀'), 6)
  assert.equal(visibleWidth('한글カタカナ'), 12)
  assert.equal(graphemeWidth('\t', 0), 8)
  assert.equal(graphemeWidth('\t', 3), 5)
  assert.equal(visibleWidth('a\tb'), 9)
  assert.equal(visibleWidth('\x00\x07\x1f\x7f'), 0)
})

test('tokenizeAnsi and stripAnsi handle CSI @-~ and OSC 8 hyperlinks', () => {
  const link = '\x1b]8;;https://example.test\x07click\x1b]8;;\x07'
  assert.equal(stripAnsi(link), 'click')
  assert.equal(visibleWidth(link), 5)
  assert.equal(stripAnsi('\x1b[3~del\x1b[200~paste\x1b[201~'), 'delpaste')

  const tokens = tokenizeAnsi('\x1b[31mhi\x1b[0m' + link)
  assert.equal(tokens[0].isSgr, true)
  assert.equal(tokens[0].isReset, false)
  assert.equal(tokens[2].isReset, true)
  assert.equal(tokens[3].isOsc8, true)
  assert.equal(tokens[3].osc8Uri, 'https://example.test')
  assert.equal(tokens[5].isOsc8, true)
  assert.equal(tokens[5].osc8Uri, '')

  const osc0Tokens = tokenizeAnsi('\x1b]0;title\x07hi')
  assert.equal(osc0Tokens[0].type, 'ansi')
  assert.equal(osc0Tokens[0].raw, '\x1b]0;title\x07')
  assert.equal(osc0Tokens[0].isSgr, false)
  assert.equal(osc0Tokens[0].isOsc8, false)
  assert.equal(osc0Tokens[0].osc8Uri, undefined)
  assert.equal(clipTo('\x1b]0;title\x07hello', 3), '\x1b]0;title\x07hel')
  assert.deepEqual(wrap('\x1b]0;title\x07hello', 5), ['\x1b]0;title\x07hello'])
  assert.deepEqual(wrap('\x1b]0;title\x07hello', 3), ['\x1b]0;title\x07hel', 'lo'])
})

test('wrap resets SGR on 0m, 00m, [m, and 0;31m and closes/reopens OSC 8 across lines', () => {
  const afterReset = wrap('\x1b[31mab\x1b[0mcd', 2)
  assert.deepEqual(afterReset, ['\x1b[31mab\x1b[0m', 'cd'])

  const afterShortReset = wrap('\x1b[31mab\x1b[mcd', 2)
  assert.deepEqual(afterShortReset, ['\x1b[31mab\x1b[m', 'cd'])

  const after00Reset = wrap('\x1b[31mab\x1b[00mcd', 2)
  assert.deepEqual(after00Reset, ['\x1b[31mab\x1b[00m', 'cd'])

  const rgbZero = wrap('\x1b[38;2;0;0;0mabcd\x1b[0m', 2)
  assert.equal(rgbZero.length, 2)
  assert.ok(rgbZero[1].startsWith('\x1b[38;2;0;0;0m'))

  const linked = wrap('\x1b]8;;https://example.test\x07abcd\x1b]8;;\x07', 2)
  assert.equal(linked.length, 2)
  assert.ok(linked[0].endsWith('\x1b]8;;\x07'))
  assert.ok(linked[1].startsWith('\x1b]8;;https://example.test\x07'))
  assert.equal(stripAnsi(linked.join('')), 'abcd')
})

test('clipTo preserves and closes open SGR and OSC 8 sequences and supports ellipsis', () => {
  assert.equal(clipTo('\x1b[31mhello world\x1b[0m', 5), '\x1b[31mhello\x1b[0m')
  assert.equal(clipTo('\x1b[31mhello world\x1b[0m', 5, { ellipsis: '…' }), '\x1b[31mhell…\x1b[0m')
  assert.equal(clipTo('\x1b]8;;https://example.test\x07abcdef\x1b]8;;\x07', 3), '\x1b]8;;https://example.test\x07abc\x1b]8;;\x07')
  assert.equal(clipTo('\x1b[31m\x1b[0mabcdef', 3), '\x1b[31m\x1b[0mabc')
  assert.equal(clipTo('👨‍👩‍👧‍👦你好', 3), '👨‍👩‍👧‍👦')
  assert.equal(clipTo('abcdef', 1, { ellipsis: '...' }), 'a')
})

test('clipWithEllipsis, clipFlat, clipTailTo, and padTo handle CJK and ANSI', () => {
  assert.equal(clipWithEllipsis('你好世界', 5), '你好…')
  assert.equal(clipFlat('\x1b]0;evil\x07  你好\r\n\t世界  ', 5), '你好…')
  assert.equal(clipFlat(null, 10), '')

  assert.equal(clipTailTo('abcdef', 4), '…def')
  assert.equal(clipTailTo('你好世界', 5), '…世界')
  assert.equal(clipTailTo('hello', 10), 'hello')
  assert.equal(clipTailTo('abcdef', 0), '')
  assert.equal(clipTailTo('abcdef', 2, '...'), '..')

  assert.equal(padTo('hi', 5), 'hi   ')
  assert.equal(padTo('hi', 5, 'right'), '   hi')
  assert.equal(padTo('hi', 5, 'center'), ' hi  ')
  assert.equal(visibleWidth(padTo('\x1b[32m你\x1b[0m', 5, 'right')), 5)
  assert.equal(padTo('你好世界', 4), '你好')
  assert.equal(padTo('hi', 0), '')
})

test('highlightAnsi preserves SGR background/foreground, OSC 8 links, visibleWidth, and NO_COLOR safety', () => {
  const styled = '\x1b[48;2;10;20;30m\x1b[32mconst\x1b[0m\x1b[48;2;10;20;30m route = "路由"\x1b[0m'
  const hl = highlightAnsi(styled, 'ROUTE', { highlight: '\x1b[43;30m', reset: '\x1b[0m' })
  assert.equal(stripAnsi(hl), stripAnsi(styled))
  assert.equal(visibleWidth(hl), visibleWidth(styled))
  assert.ok(hl.includes('\x1b[43;30mroute\x1b[0m\x1b[48;2;10;20;30m'), 'restores background after match: ' + JSON.stringify(hl))

  const cjk = highlightAnsi('  已定位到路由关键词', '路由', { highlight: '\x1b[7m', reset: '\x1b[0m' })
  assert.ok(cjk.includes('\x1b[7m路由\x1b[0m'))
  assert.equal(visibleWidth(cjk), visibleWidth('  已定位到路由关键词'))

  const linked = '\x1b]8;;https://example.com\x07open docs\x1b]8;;\x07'
  const hlLink = highlightAnsi(linked, 'docs', { highlight: '\x1b[7m', reset: '\x1b[0m' })
  assert.ok(hlLink.includes('\x1b]8;;https://example.com\x07open \x1b[7mdocs\x1b[0m\x1b]8;;\x07'))

  // Regex metacharacters and NO_COLOR (empty highlight)
  const meta = highlightAnsi('foo.bar[0]', '.bar[0]', { highlight: '\x1b[7m', reset: '\x1b[0m' })
  assert.ok(meta.includes('\x1b[7m.bar[0]\x1b[0m'))
  assert.equal(highlightAnsi('plain text', 'plain', { highlight: '', reset: '' }), 'plain text')
})

test('clipTailTo preserves SGR and OSC 8 styles, handles CJK/ZWJ, and enforces maxCols', () => {
  // Short strings (plain and styled) are returned unchanged
  const shortStyled = '\x1b[31mhi\x1b[0m'
  assert.equal(clipTailTo(shortStyled, 5), shortStyled)

  // Single SGR color (closed and unclosed)
  assert.equal(clipTailTo('\x1b[31mabcdef\x1b[0m', 4), '…\x1b[31mdef\x1b[0m')
  assert.equal(clipTailTo('\x1b[31mabcdef', 4), '…\x1b[31mdef\x1b[0m')

  // Nested / cumulative SGR and resets before or inside retained tail
  assert.equal(clipTailTo('\x1b[1m\x1b[31mabcdef\x1b[0m', 4), '…\x1b[1m\x1b[31mdef\x1b[0m')
  assert.equal(clipTailTo('\x1b[31mab\x1b[0mcdef', 4), '…def')
  assert.equal(clipTailTo('\x1b[31mabc\x1b[32mde\x1b[0m', 4), '…\x1b[31mc\x1b[32mde\x1b[0m')
  assert.equal(clipTailTo('abc\x1b[32mdef\x1b[0m', 4), '…\x1b[32mdef\x1b[0m')

  // OSC 8 hyperlinks (closed and unclosed) and combined OSC 8 + SGR
  const linked = '\x1b]8;;https://example.test\x07abcdef\x1b]8;;\x07'
  assert.equal(clipTailTo(linked, 4), '…\x1b]8;;https://example.test\x07def\x1b]8;;\x07')
  const unclosedLink = '\x1b]8;;https://example.test\x07\x1b[36mabcdef'
  assert.equal(
    clipTailTo(unclosedLink, 4),
    '…\x1b]8;;https://example.test\x07\x1b[36mdef\x1b]8;;\x07\x1b[0m',
  )
  assert.equal(
    clipTailTo('\x1b]8;;https://example.test\x07ab\x1b]8;;\x07cdef', 4),
    '…def',
  )

  // CJK and ZWJ graphemes under ANSI styling never split mid-grapheme
  const cjkStyled = '\x1b[36m你好世界\x1b[0m'
  const cjkOut4 = clipTailTo(cjkStyled, 4)
  assert.equal(cjkOut4, '…\x1b[36m界\x1b[0m')
  assert.ok(visibleWidth(cjkOut4) <= 4)

  const zwjStyled = '\x1b[35mxy👨‍👩‍👧‍👦b\x1b[0m'
  assert.equal(clipTailTo(zwjStyled, 4), '…\x1b[35m👨‍👩‍👧‍👦b\x1b[0m')
  const zwjOut3 = clipTailTo(zwjStyled, 3)
  assert.equal(zwjOut3, '…\x1b[35mb\x1b[0m')
  assert.ok(visibleWidth(zwjOut3) <= 3)

  // Zero and narrow maxCols
  assert.equal(clipTailTo('\x1b[31m你好\x1b[0m', 0), '')
  assert.equal(clipTailTo('\x1b[31m你好\x1b[0m', -3), '')
  assert.equal(clipTailTo('\x1b[31m你好\x1b[0m', 1), '…')
  assert.equal(clipTailTo('\x1b[31m你好\x1b[0m', 2), '…')
  assert.equal(clipTailTo('\x1b[31m你好\x1b[0m', 1, ''), '')
  assert.equal(clipTailTo('\x1b[31m你好\x1b[0m', 2, ''), '\x1b[31m好\x1b[0m')
})

test('highlightAnsi never splits VS15/VS16/combining/ZWJ sequences and caches query regexes', () => {
  const opts = { highlight: '\x1b[7m', reset: '\x1b[0m' }

  // Searching for bare U+2699 inside U+2699 U+FE0E keeps the variation selector attached
  const gearLine = '\x1b[33m\u2699\uFE0E\x1b[0m read_file · src/a.mjs'
  const hlGear = highlightAnsi(gearLine, '\u2699', opts)
  assert.equal(stripAnsi(hlGear), stripAnsi(gearLine))
  assert.equal(visibleWidth(hlGear), visibleWidth(gearLine))
  assert.equal(/\u2699(?!\uFE0E)/.test(hlGear), false, 'VS15 must stay attached to U+2699: ' + JSON.stringify(hlGear))
  assert.ok(hlGear.includes('\x1b[7m\u2699\uFE0E\x1b[0m'))

  // Plain-text VS15 symbols (U+2699, U+2696, U+2726, U+2716) and VS16 heart
  for (const sym of ['\u2699\uFE0E', '\u2696\uFE0E', '\u2726\uFE0E', '\u2716\uFE0E', '\u2764\uFE0F']) {
    const base = sym[0]
    const hl = highlightAnsi(`pre ${sym} post`, base, opts)
    assert.equal(stripAnsi(hl), `pre ${sym} post`)
    assert.equal(visibleWidth(hl), visibleWidth(`pre ${sym} post`))
    assert.ok(hl.includes(`\x1b[7m${sym}\x1b[0m`), 'whole selector sequence highlighted: ' + JSON.stringify(hl))
  }

  // Combining mark and ZWJ emoji are not split mid-grapheme
  const accent = highlightAnsi('cafe\u0301', 'e', opts)
  assert.equal(accent, 'caf\x1b[7me\u0301\x1b[0m')
  const zwj = highlightAnsi('hi 👨‍👩‍👧‍👦 bye', '👨', opts)
  assert.equal(zwj, 'hi \x1b[7m👨‍👩‍👧‍👦\x1b[0m bye')

  // Repeated calls with same query & explicit RegExp query work identically
  assert.equal(highlightAnsi('alpha beta', 'BETA', opts), 'alpha \x1b[7mbeta\x1b[0m')
  assert.equal(highlightAnsi('Beta gamma', 'BETA', opts), '\x1b[7mBeta\x1b[0m gamma')
  assert.equal(highlightAnsi('foo 123 bar', /\d+/, opts), 'foo \x1b[7m123\x1b[0m bar')
})

test('visibleWidth ASCII fast path, charWidth CJK branches, wrap array purity, and SGR state convergence', () => {
  // Printable ASCII fast path vs ANSI-wrapped ASCII vs control/non-ASCII slow path
  assert.equal(visibleWidth('hello world! ~09'), 16)
  assert.equal(visibleWidth('\x1b[38;2;1;2;3mhello\x1b[0m'), 5)
  assert.equal(visibleWidth('a\tb\n'), 9)
  assert.equal(charWidth(0x4e00), 2)
  assert.equal(charWidth(0x9fff), 2)
  assert.equal(charWidth(0xac00), 2)
  assert.equal(charWidth(0xd7a3), 2)
  assert.equal(charWidth(0xd7b0), 0)
  assert.equal(charWidth(0xfe0e), 0)
  assert.equal(charWidth(0x0301), 0)
  assert.equal(charWidth(0x00e9), 1)

  // wrap() never attaches non-index properties onto arrays
  const wrapped = wrap('\x1b[31mhello world\x1b[0m', 5)
  assert.equal(Object.hasOwn(wrapped, '_pendingTokens'), false)
  assert.deepEqual(Object.keys(wrapped), wrapped.map((_, idx) => String(idx)))

  // Converging SGR state: 100 foreground overrides without \x1b[0m do not accumulate
  const manyFg = Array.from({ length: 100 }, (_, i) => `\x1b[38;5;${(i % 200) + 16}m${String.fromCharCode(65 + (i % 26))}`).join('') + '\x1b[0m'
  const lines = wrap(manyFg, 10)
  assert.equal(lines.length, 10)
  assert.ok(lines[1].startsWith('\x1b[38;5;25m'), 'only latest active fg carried over: ' + JSON.stringify(lines[1]))
  assert.ok(lines[9].startsWith('\x1b[38;5;105m'), 'line 9 carries only 1 active fg: ' + JSON.stringify(lines[9]))
  assert.equal((lines[9].match(/\x1b\[38;5;/g) || []).length, 11)

  const tailed = clipTailTo(manyFg, 6)
  assert.ok(tailed.startsWith('…\x1b[38;5;111m'), 'clipTailTo carries only latest fg: ' + JSON.stringify(tailed))
})
