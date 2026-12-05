import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlStripper, stripTerminalControls } from '../src/render/sanitize.mjs'
import { firstLine, clip, formatDuration, toolSummary } from '../src/render/text-utils.mjs'

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

// Every code point the TEXT branch must drop: bidi controls plus the line and
// paragraph separators. ZWJ, VS15/VS16 and combining marks are deliberately
// absent — see the preservation test below.
const BIDI_AND_SEPARATORS = [
  [0x061c, 'U+061C ARABIC LETTER MARK'],
  [0x200e, 'U+200E LEFT-TO-RIGHT MARK'],
  [0x200f, 'U+200F RIGHT-TO-LEFT MARK'],
  [0x2028, 'U+2028 LINE SEPARATOR'],
  [0x2029, 'U+2029 PARAGRAPH SEPARATOR'],
  [0x202a, 'U+202A LEFT-TO-RIGHT EMBEDDING'],
  [0x202b, 'U+202B RIGHT-TO-LEFT EMBEDDING'],
  [0x202c, 'U+202C POP DIRECTIONAL FORMATTING'],
  [0x202d, 'U+202D LEFT-TO-RIGHT OVERRIDE'],
  [0x202e, 'U+202E RIGHT-TO-LEFT OVERRIDE'],
  [0x2066, 'U+2066 LEFT-TO-RIGHT ISOLATE'],
  [0x2067, 'U+2067 RIGHT-TO-LEFT ISOLATE'],
  [0x2068, 'U+2068 FIRST STRONG ISOLATE'],
  [0x2069, 'U+2069 POP DIRECTIONAL ISOLATE'],
]

test('stripTerminalControls handles nullish, empty, and primitive inputs', () => {
  assert.equal(stripTerminalControls(null), '')
  assert.equal(stripTerminalControls(undefined), '')
  assert.equal(stripTerminalControls(''), '')
  assert.equal(stripTerminalControls(42), '42')
})

test('stripTerminalControls strips CSI, OSC, DCS/SOS/PM/APC, and ESC sequences', () => {
  assert.equal(stripTerminalControls('\x1b[31mred\x1b[0m \x1b[2K\x1b[?25hok'), 'red ok')
  assert.equal(stripTerminalControls('\x9b32mgreen\x9b0m'), 'green')
  assert.equal(stripTerminalControls('\x1b]0;window title\x07body'), 'body')
  assert.equal(stripTerminalControls('\x1b]8;;https://example.test\x1b\\link\x1b]8;;\x1b\\'), 'link')
  assert.equal(stripTerminalControls('\x9d0;title\x9cbody'), 'body')
  assert.equal(stripTerminalControls('\x1b]0;aborted\x18next'), 'next')
  assert.equal(stripTerminalControls('\x1b]0;aborted\x1anext'), 'next')
  assert.equal(stripTerminalControls('\x1bPqdata\x1b\\a \x1bXsos\x1b\\b \x1b^pm\x1b\\c \x1b_apc\x1b\\d'), 'a b c d')
  assert.equal(stripTerminalControls('\x90dcs\x9c1 \x98sos\x9c2 \x9epm\x9c3 \x9fapc\x9c4'), '1 2 3 4')
  assert.equal(stripTerminalControls('\x1bc\x1b7\x1b(Bplain'), 'plain')
})

test('stripTerminalControls handles C0, DEL, C1, CR, LF, and TAB according to preserveNewlines', () => {
  const sample = 'a\x00\x07\x08\x0b\x0c\x0e\x1f\x7f\x80\x85\x9cb\r\nc\td'
  assert.equal(stripTerminalControls(sample, { preserveNewlines: false }), 'ab c d')
  assert.equal(stripTerminalControls(sample, { preserveNewlines: true }), 'ab\nc  d')
  assert.equal(stripTerminalControls('a\rb', { preserveNewlines: true }), 'ab')
  assert.equal(stripTerminalControls('\x1b\nok', { preserveNewlines: true }), '\nok')
  assert.equal(stripTerminalControls('\x1b[31\nok', { preserveNewlines: true }), '\nok')
  assert.equal(stripTerminalControls('\x1b\x1b[31mok'), 'ok')
})

test('stripTerminalControls drops every bidi control and line/paragraph separator', () => {
  for (const [code, name] of BIDI_AND_SEPARATORS) {
    const ch = String.fromCharCode(code)
    assert.equal(stripTerminalControls(ch), '', name + ' must be dropped on its own')
    assert.equal(stripTerminalControls('a' + ch + 'b'), 'ab', name + ' must be dropped between printable chars')
    assert.equal(
      stripTerminalControls('a' + ch + 'b', { preserveNewlines: true }),
      'ab',
      name + ' must be dropped with preserveNewlines too',
    )
  }

  // The reported repro: an RTL override wrapping the tail of a destructive command.
  assert.equal(stripTerminalControls('rm -rf ~/ \u202E;echo safe\u202C'), 'rm -rf ~/ ;echo safe')

  // Line/paragraph separators are dropped rather than turned into newlines: the
  // caller decides line breaks, and a payload must not be able to fabricate one.
  assert.equal(stripTerminalControls('one\u2028two\u2029three', { preserveNewlines: true }), 'onetwothree')

  // Dropping happens in the TEXT branch without disturbing the escape state machine.
  assert.equal(stripTerminalControls('\x1b[31ma\u202Eb\x1b[0m'), 'ab')

  // The same sanitizer feeds firstLine/clip, i.e. tool summaries and approval lines.
  assert.equal(firstLine('rm -rf ~/ \u202E;echo safe\u202C\nnext'), 'rm -rf ~/ ;echo safe')
  assert.equal(clip('rm -rf ~/ \u202E;echo safe\u202C', 40), 'rm -rf ~/ ;echo safe')
})

test('createControlStripper drops bidi controls exactly like the one-shot path', () => {
  const text = 'a\u202Eb\u2028c\u2066d\u061ce'
  const oneShot = stripTerminalControls(text, { preserveNewlines: true })
  assert.equal(oneShot, 'abcde')

  const whole = createControlStripper({ preserveNewlines: true })
  assert.equal(whole.push(text) + whole.flush(), oneShot)

  const perUnit = createControlStripper({ preserveNewlines: true })
  let out = ''
  for (let i = 0; i < text.length; i += 1) out += perUnit.push(text[i])
  assert.equal(out + perUnit.flush(), oneShot)

  // Chunks that start or end on a dropped code point keep the surrounding runs intact.
  const split = createControlStripper({ preserveNewlines: true })
  assert.equal(split.push('a\u202E'), 'a')
  assert.equal(split.push('\u202Cb'), 'b')
  assert.equal(split.flush(), '')
})

test('stripTerminalControls preserves CJK, Emoji, surrogate pairs, ZWJ, VS15/VS16, and combining marks', () => {
  const rich = '中文测试 😀🎉 👨‍👩‍👧‍👦 \u2699\uFE0E ❤️ e\u0301'
  assert.equal(stripTerminalControls('\x1b[36m' + rich + '\x1b[0m'), rich)
})

test('stripTerminalControls keeps ZWJ, VS15/VS16, combining marks, and format characters outside the table', () => {
  // Emoji/CJK shaping depends on these: dropping them would break the renderer
  // instead of protecting it. One explicit case each.
  assert.equal(stripTerminalControls('👨\u200D👩\u200D👧\u200D👦'), '👨\u200D👩\u200D👧\u200D👦') // ZWJ U+200D
  assert.equal(stripTerminalControls('\u2699\uFE0E'), '\u2699\uFE0E') // VS15 U+FE0E
  assert.equal(stripTerminalControls('\u2764\uFE0F'), '\u2764\uFE0F') // VS16 U+FE0F
  assert.equal(stripTerminalControls('e\u0301'), 'e\u0301') // combining acute U+0301

  // Only the explicit table is dropped, not the whole Cf category.
  for (const kept of ['\u200B', '\u200C', '\u2060', '\uFEFF']) {
    const label = 'U+' + kept.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
    assert.equal(stripTerminalControls('a' + kept + 'b'), 'a' + kept + 'b', label + ' must be preserved')
  }

  // A dropped control next to preserved marks takes nothing with it.
  assert.equal(stripTerminalControls('👨\u200D👩\u202E\uFE0F'), '👨\u200D👩\uFE0F')
})

test('stripTerminalControls consumes non-ASCII payload inside OSC/DCS up to maxBuffer without leaking', () => {
  // \x1b]0;中文标题😀 is 10 UTF-16 code units; with maxBuffer: 12 it consumes 2 'a's before resetting.
  const unclosedOsc = '\x1b]0;中文标题😀' + 'a'.repeat(16)
  assert.equal(stripTerminalControls(unclosedOsc, { maxBuffer: 12 }), 'a'.repeat(14))
  // \x1bP中文数据 is 6 UTF-16 code units; with maxBuffer: 8 it consumes 2 'z's before resetting.
  const unclosedDcs = '\x1bP中文数据' + 'z'.repeat(10)
  assert.equal(stripTerminalControls(unclosedDcs, { maxBuffer: 8 }), 'z'.repeat(8))
})

test('createControlStripper handles sequences split across chunks and flush()', () => {
  const seq = '前\x1b[31m红\x1b]8;;https://example.test\x1b\\链\x1bPq\x9c后\r\n下'
  const stripper = createControlStripper({ preserveNewlines: true })
  let out = ''
  for (const ch of seq) out += stripper.push(ch)
  assert.equal(stripper.flush(), '')
  assert.equal(out, '前红链后\n下')

  const st = createControlStripper({ preserveNewlines: false })
  assert.equal(st.push(null), '')
  assert.equal(st.push(undefined), '')
  assert.equal(st.push('hi\x1b[3'), 'hi')
  assert.equal(st.flush(), '')
  assert.equal(st.push('there'), 'there')
})

test('createControlStripper resets after maxBuffer on unclosed sequences', () => {
  const stripper = createControlStripper({ maxBuffer: 6 })
  // '\x1b]0;ab' is 6 code units: reaches maxBuffer=6 and resets to TEXT.
  assert.equal(stripper.push('\x1b]0;ab'), '')
  assert.equal(stripper.push('def'), 'def')
  assert.equal(stripper.flush(), '')
})

test('createControlStripper matches one-shot when surrogate pair splits at maxBuffer across OSC, OSC_ESC, and DCS/STRING', () => {
  const cases = [
    ['\x1b]0;abcde\uD83D', '\uDE00REST', 10], // STATE_OSC
    ['\x1b]0;abcd\x1b\uD83D', '\uDE00REST', 10], // STATE_OSC_ESC
    ['\x1bPabcdefg\uD83D', '\uDE00REST', 10], // STATE_STRING (DCS)
    ['\x1bPabcdef\x1b\uD83D', '\uDE00REST', 10], // STATE_STRING_ESC
    ['\x9d\uD83D', '\uDE00REST', 2], // C1 OSC
  ]

  for (const [part1, part2, maxBuffer] of cases) {
    const full = part1 + part2
    const oneShot = stripTerminalControls(full, { maxBuffer })
    assert.equal(oneShot, 'REST')
    assert.equal(LONE_SURROGATE.test(oneShot), false)

    const splitStripper = createControlStripper({ maxBuffer })
    const splitOut = splitStripper.push(part1) + splitStripper.push(part2) + splitStripper.flush()
    assert.equal(splitOut, oneShot)
    assert.equal(LONE_SURROGATE.test(splitOut), false)

    const unitStripper = createControlStripper({ maxBuffer })
    let unitOut = ''
    for (let i = 0; i < full.length; i += 1) {
      unitOut += unitStripper.push(full[i])
    }
    unitOut += unitStripper.flush()
    assert.equal(unitOut, oneShot)
    assert.equal(LONE_SURROGATE.test(unitOut), false)
  }

  // Non-low-surrogate or flush() clears the pending low-surrogate drop flag cleanly.
  const nonLow = createControlStripper({ maxBuffer: 10 })
  assert.equal(nonLow.push('\x1b]0;abcde\uD83D'), '')
  assert.equal(nonLow.push('NEXT'), 'NEXT')
  assert.equal(nonLow.flush(), '')

  const flushed = createControlStripper({ maxBuffer: 10 })
  assert.equal(flushed.push('\x1b]0;abcde\uD83D'), '')
  assert.equal(flushed.flush(), '')
  assert.equal(flushed.push('\uDE00'), '\uDE00')

  // Intact surrogate pair at the end of a chunk does not drop the next chunk's first unit.
  const paired = createControlStripper({ maxBuffer: 10 })
  assert.equal(paired.push('\x1b]0;abcd\uD83D\uDE00'), '')
  assert.equal(paired.push('\uDE00'), '\uDE00')
})

test('createControlStripper and stripTerminalControls accept null or non-object options', () => {
  const st = createControlStripper(null)
  assert.equal(st.push('\x1b[31mok\x1b[0m\n') + st.flush(), 'ok\n')
  assert.equal(stripTerminalControls('\x1b[31mok\x1b[0m\n', null), 'ok ')
})

test('firstLine strips controls while preserving newline splitting', () => {
  assert.equal(firstLine('\x1b[33mfirst\x1b[0m\r\nsecond'), 'first')
  assert.equal(firstLine('\x1b]0;title\x07  one \n two'), 'one')
  assert.equal(firstLine(null), '')
})

test('clip strips controls and preserves surrogate pairs and ZWJ clusters', () => {
  assert.equal(clip('\x1b[31mhello\x1b[0m\nworld', 20), 'hello world')
  assert.equal(clip('abc', 0), '')
  assert.equal(clip('abc', -3), '')
  assert.equal(clip('abc', NaN), '')
  assert.equal(clip('abc', Infinity), 'abc')
  assert.equal(clip('ab', 1), '\u2026')
  assert.equal(clip('a', 1), 'a')

  const emojis = '👨‍👩‍👧‍👦😀👍'
  const clipped = clip(emojis, 2)
  assert.equal(clipped, '👨‍👩‍👧‍👦\u2026')
  assert.equal(LONE_SURROGATE.test(clipped), false)
})

test('formatDuration guards non-finite, boolean, and negative values and rounds 59.95s+ to 1m00s', () => {
  assert.equal(formatDuration(0), '0ms')
  assert.equal(formatDuration(null), '0ms')
  assert.equal(formatDuration(undefined), '0ms')
  assert.equal(formatDuration(true), '0ms')
  assert.equal(formatDuration(false), '0ms')
  assert.equal(formatDuration(NaN), '0ms')
  assert.equal(formatDuration(Infinity), '0ms')
  assert.equal(formatDuration(-50), '0ms')
  assert.equal(formatDuration('bad'), '0ms')
  assert.equal(formatDuration(42), '42ms')
  assert.equal(formatDuration(1200), '1.2s')
  assert.equal(formatDuration(59949), '59.9s')
  assert.equal(formatDuration(59950), '1m00s')
  assert.equal(formatDuration(59999), '1m00s')
  assert.equal(formatDuration(60000), '1m00s')
  assert.equal(formatDuration(184000), '3m04s')
  assert.equal(formatDuration(4320000), '1h12m')
})

test('toolSummary sanitizes name and arguments and falls back past empty-after-strip fields', () => {
  assert.equal(
    toolSummary({ name: '\x1b[31mread\x1b[0m', arguments: JSON.stringify({ path: '\x1b]0;x\x07src/a.mjs\n' }) }),
    'read · src/a.mjs',
  )
  assert.equal(
    toolSummary({ name: '\x1b[31m', arguments: JSON.stringify({ command: '\x1b[2K\r' }) }),
    'tool',
  )
  assert.equal(
    toolSummary({ name: '\x1b[31m', toolName: 'bash', arguments: JSON.stringify({ description: '', command: 'ls -la' }) }),
    'bash · ls -la',
  )
  assert.equal(
    toolSummary({ name: 'read', arguments: JSON.stringify({ description: '\x1b[31m\n', command: '\x1b[2K', path: 'src/a.mjs' }) }),
    'read · src/a.mjs',
  )
  assert.equal(
    toolSummary({ name: 'bash', arguments: '\x1b[32mplain\x1b[0m' }),
    'bash · plain',
  )
})
