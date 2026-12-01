// OSC 52 is a sequence, not an API: the only thing this side can guarantee is
// the bytes it writes and when it refuses.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  osc52,
  copyText,
  copySystemClipboard,
  copyWithFallback,
  MAX_OSC52_BYTES,
} from '../src/ui/clipboard.mjs'

test('the sequence wraps base64 of the UTF-8 text', () => {
  assert.equal(osc52('hi'), '\u001b]52;c;' + Buffer.from('hi').toString('base64') + '\u0007')
  assert.equal(osc52('你好'), '\u001b]52;c;' + Buffer.from('你好', 'utf8').toString('base64') + '\u0007')
})

test('copying writes exactly one sequence and reports the byte count', () => {
  const written = []
  const result = copyText('abc', { write: chunk => written.push(chunk) })
  assert.deepEqual(result, { ok: true, bytes: 3 })
  assert.equal(written.length, 1)
  assert.equal(written[0], osc52('abc'))
})

test('empty text is refused instead of clobbering the clipboard with nothing', () => {
  const written = []
  assert.deepEqual(copyText('   ', { write: chunk => written.push(chunk) }), { ok: false, reason: 'empty' })
  assert.equal(written.length, 0)
})

test('text past the terminal limit is refused with its size', () => {
  const written = []
  const huge = 'x'.repeat(MAX_OSC52_BYTES + 1)
  const result = copyText(huge, { write: chunk => written.push(chunk) })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'too-long')
  assert.equal(result.bytes, MAX_OSC52_BYTES + 1)
  assert.equal(written.length, 0)
})

test('nullish, null-prototype, and throwing-toString inputs never throw', () => {
  assert.equal(osc52(null), '\u001b]52;c;\u0007')
  const nullProto = Object.create(null)
  assert.equal(osc52(nullProto), '\u001b]52;c;\u0007')
  const bad = { toString() { throw new Error('boom') } }
  assert.equal(osc52(bad), '\u001b]52;c;\u0007')

  const written = []
  assert.deepEqual(copyText(null, { write: chunk => written.push(chunk) }), { ok: false, reason: 'empty' })
  assert.deepEqual(copyText(nullProto, { write: chunk => written.push(chunk) }), { ok: false, reason: 'empty' })
  assert.deepEqual(copyText(bad, { write: chunk => written.push(chunk) }), { ok: false, reason: 'empty' })
  assert.equal(written.length, 0)
})

test('invalid options and limit edge cases are handled safely', () => {
  const written = []
  assert.deepEqual(copyText('   ', null), { ok: false, reason: 'empty' })
  assert.deepEqual(copyText('hi', { write: chunk => written.push(chunk), limit: NaN }), { ok: true, bytes: 2 })
  assert.equal(written.length, 1)

  const emptyWrites = []
  assert.deepEqual(copyText('a', { write: chunk => emptyWrites.push(chunk), limit: -5 }), { ok: false, reason: 'too-long', bytes: 1 })
  assert.deepEqual(copyText('你好', { write: chunk => emptyWrites.push(chunk), limit: 5 }), { ok: false, reason: 'too-long', bytes: 6 })
  assert.deepEqual(copyText('👨‍👩‍👧‍👦', { write: chunk => emptyWrites.push(chunk), limit: 10 }), { ok: false, reason: 'too-long', bytes: 25 })
  assert.equal(emptyWrites.length, 0)
})

test('write failures and non-function write return write-failed without throwing', () => {
  assert.deepEqual(copyText('ok', { write: 'not-a-fn' }), { ok: false, reason: 'write-failed' })
  assert.deepEqual(copyText('ok', { write: () => { throw new Error('EPIPE') } }), { ok: false, reason: 'write-failed' })
})

test('control sequences and C0/C1 are stripped while preserving tabs and newlines verbatim', () => {
  const written = []
  const sample = '\x1b[31mconst x = 1\x1b[0m\n\treturn x\x00\x07\x9b2K\x1b]0;title\x07'
  const result = copyText(sample, { write: chunk => written.push(chunk) })
  assert.deepEqual(result, { ok: true, bytes: Buffer.byteLength('const x = 1\n\treturn x', 'utf8') })
  assert.equal(written[0], osc52('const x = 1\n\treturn x'))

  const onlyControls = '\x1b[31m\x1b[0m\x00\x07\x1b]0;x\x07'
  assert.deepEqual(copyText(onlyControls, { write: () => {} }), { ok: false, reason: 'empty' })
})

test('unterminated OSC/DCS over 4096 chars recovers without swallowing trailing text', () => {
  const written = []
  const payload = 'before\x1b]0;' + 'a'.repeat(4100) + '\x1b[31m\nafter\x1b[0m'
  const result = copyText(payload, { write: chunk => written.push(chunk) })
  assert.equal(result.ok, true)
  const decoded = Buffer.from(written[0].slice(7, -1), 'base64').toString('utf8')
  assert.ok(decoded.startsWith('before'))
  assert.ok(decoded.endsWith('\nafter'))
  assert.equal(decoded.includes('\x1b'), false)
})

test('copySystemClipboard dispatches platform-specific commands cleanly with control sanitization', () => {
  const calls = []
  const winRes = copySystemClipboard('你好\x1b[31m世界\x1b[0m', {
    platform: 'win32',
    exec: (cmd, args, input) => {
      calls.push({ cmd, args, input })
      return { status: 0 }
    },
  })
  assert.deepEqual(winRes, {
    ok: true,
    bytes: Buffer.byteLength('你好世界', 'utf8'),
    channel: 'system',
    tool: 'powershell.exe',
  })
  assert.equal(calls[0].input, '你好世界')
  assert.ok(calls[0].args.some(a => a.includes('UTF8') && a.includes('Set-Clipboard')))

  const macCalls = []
  const macRes = copySystemClipboard('hello', {
    platform: 'darwin',
    exec: (cmd, args, input) => {
      macCalls.push({ cmd, args, input })
      return { status: 0 }
    },
  })
  assert.equal(macRes.ok, true)
  assert.equal(macRes.tool, 'pbcopy')

  const waylandCalls = []
  const wlRes = copySystemClipboard('wl', {
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec: (cmd) => {
      waylandCalls.push(cmd)
      return { status: 0 }
    },
  })
  assert.equal(wlRes.tool, 'wl-copy')
  assert.deepEqual(waylandCalls, ['wl-copy'])

  const x11Calls = []
  const x11Res = copySystemClipboard('x11', {
    platform: 'linux',
    env: {},
    exec: (cmd) => {
      x11Calls.push(cmd)
      return cmd === 'xsel' ? { status: 0 } : { status: 1 }
    },
  })
  assert.equal(x11Res.tool, 'xsel')
  assert.deepEqual(x11Calls, ['xclip', 'xsel'])
})

test('copyWithFallback uses OSC52 first and falls back to system clipboard on oversize, write failure, or non-OSC52 terminal', () => {
  const oscOk = copyWithFallback('abc', {
    write: () => {},
    exec: () => { throw new Error('should not call system clipboard') },
  })
  assert.deepEqual(oscOk, { ok: true, bytes: 3, channel: 'osc52' })

  const huge = 'x'.repeat(MAX_OSC52_BYTES + 10)
  const overRes = copyWithFallback(huge, {
    write: () => {},
    platform: 'darwin',
    exec: () => ({ status: 0 }),
  })
  assert.deepEqual(overRes, {
    ok: true,
    bytes: huge.length,
    channel: 'system',
    tool: 'pbcopy',
  })

  const failWriteRes = copyWithFallback('fallback', {
    write: () => { throw new Error('EPIPE') },
    platform: 'darwin',
    exec: () => ({ status: 0 }),
  })
  assert.deepEqual(failWriteRes, {
    ok: true,
    bytes: 8,
    channel: 'system',
    tool: 'pbcopy',
  })

  const noOscRes = copyWithFallback('sys-only', {
    osc52Available: false,
    write: () => { throw new Error('must not write OSC52') },
    platform: 'darwin',
    exec: () => ({ status: 0 }),
  })
  assert.equal(noOscRes.channel, 'system')

  const doubleFail = copyWithFallback(huge, {
    write: () => {},
    platform: 'linux',
    env: {},
    exec: () => ({ status: 1 }),
  })
  assert.deepEqual(doubleFail, {
    ok: false,
    reason: 'too-long',
    bytes: huge.length,
    channel: 'none',
  })
})
