// The terminal side of `theme = "auto"`: a query, a short wait, and a guarantee
// that nothing the user typed during that wait is swallowed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  parseBackgroundReply,
  detectTerminalBackground,
  srgbLuminance,
  BACKGROUND_QUERY,
} from '../src/ui/terminal-query.mjs'

const fakeTty = () => {
  const writes = []
  const input = new EventEmitter()
  input.isTTY = true
  input.setRawMode = () => {}
  const stream = { isTTY: true, write: text => { writes.push(text); return true } }
  return { input, stream, writes }
}

test('a light reply and a dark reply are told apart by luminance', () => {
  assert.equal(parseBackgroundReply('\x1b]11;rgb:ffff/ffff/ffff\x07').kind, 'light')
  assert.equal(parseBackgroundReply('\x1b]11;rgb:0000/0000/0000\x07').kind, 'dark')
  assert.equal(parseBackgroundReply('\x1b]11;rgb:1111/1111/1b1b\x07').kind, 'dark')
  assert.equal(parseBackgroundReply('\x1b]11;rgba:ffff/ffff/ffff/ffff\x07').kind, 'light')
  assert.equal(parseBackgroundReply('nothing here'), null)
})

test('luminance runs 0..1 across the ramp', () => {
  assert.equal(srgbLuminance(0, 0, 0), 0)
  assert.ok(Math.abs(srgbLuminance(1, 1, 1) - 1) < 1e-9)
})

test('a reply resolves the query and leaves unrelated bytes alone', async () => {
  const { input, stream, writes } = fakeTty()
  const pending = detectTerminalBackground(input, stream, { timeoutMs: 500 })
  assert.equal(writes[0], BACKGROUND_QUERY, 'query is written first')
  // The user typed "ab" before the terminal answered, in the same chunk.
  input.emit('data', 'ab\x1b]11;rgb:ffff/ffff/ffff\x07')
  const result = await pending
  assert.equal(result.kind, 'light')
  assert.equal(result.leftover, 'ab', 'keystrokes are handed back, not dropped')
})

test('a reply split across chunks still parses', async () => {
  const { input, stream } = fakeTty()
  const pending = detectTerminalBackground(input, stream, { timeoutMs: 500 })
  input.emit('data', '\x1b]11;rgb:00')
  input.emit('data', '00/0000/0000\x07')
  assert.deepEqual(await pending, { kind: 'dark', leftover: '' })
})

test('silence times out without losing what was typed', async () => {
  const { input, stream } = fakeTty()
  const pending = detectTerminalBackground(input, stream, { timeoutMs: 10 })
  input.emit('data', 'x')
  const result = await pending
  assert.equal(result.kind, null, 'no answer means no opinion')
  assert.equal(result.leftover, 'x')
})

test('a non-tty never asks anything', async () => {
  const { stream, writes } = fakeTty()
  const result = await detectTerminalBackground({ isTTY: false }, stream, { timeoutMs: 10 })
  assert.deepEqual(result, { kind: null, leftover: '' })
  assert.equal(writes.length, 0)
})

test('ST-terminated replies (ESC \\ and 0x9c) parse and stray OSC fragments are stripped on timeout', async () => {
  assert.equal(parseBackgroundReply('\x1b]11;rgb:ffff/ffff/ffff\x1b\\').kind, 'light')
  assert.equal(parseBackgroundReply('\x1b]11;rgb:1010/1010/1010\x9c').kind, 'dark')

  const { input, stream } = fakeTty()
  const pending = detectTerminalBackground(input, stream, { timeoutMs: 15 })
  // User typed "hi" while a truncated/unrecognized OSC reply lingered until timeout.
  input.emit('data', 'hi\x1b]11;rgb:ffff/ff')
  const result = await pending
  assert.equal(result.kind, null)
  assert.equal(result.leftover, 'hi', 'incomplete OSC reply must not leak into typed text')
})
