// OSC 52 is a sequence, not an API: the only thing this side can guarantee is
// the bytes it writes and when it refuses.
import test from 'node:test'
import assert from 'node:assert/strict'
import { osc52, copyText, MAX_OSC52_BYTES } from '../src/ui/clipboard.mjs'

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
