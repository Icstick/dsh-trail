import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlStripper, stripTerminalControls } from '../src/render/sanitize.mjs'
import { firstLine, clip, formatDuration, toolSummary } from '../src/render/text-utils.mjs'

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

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

test('stripTerminalControls preserves CJK, Emoji, surrogate pairs, ZWJ, VS15/VS16, and combining marks', () => {
  const rich = '中文测试 😀🎉 👨‍👩‍👧‍👦 \u2699\uFE0E ❤️ e\u0301'
  assert.equal(stripTerminalControls('\x1b[36m' + rich + '\x1b[0m'), rich)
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
