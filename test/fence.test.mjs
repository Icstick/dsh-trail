import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFenceOpen, isFenceClose } from '../src/render/fence.mjs'

const BT = String.fromCharCode(96)
const TL = '~'

test('parseFenceOpen reads the marker, its length, and the language token', () => {
  assert.deepEqual(parseFenceOpen(BT.repeat(3) + 'js'), { char: BT, len: 3, lang: 'js' })
  assert.deepEqual(parseFenceOpen(BT.repeat(4) + '  python extra'), { char: BT, len: 4, lang: 'python' })
  assert.deepEqual(parseFenceOpen(TL.repeat(3)), { char: TL, len: 3, lang: '' })
  assert.deepEqual(parseFenceOpen('   ' + BT.repeat(3) + 'sh'), { char: BT, len: 3, lang: 'sh' })
})

test('parseFenceOpen refuses a backtick fence whose info string has a backtick', () => {
  // CommonMark: the info string of a backtick fence may not contain a backtick.
  // The renderer and the copier have to agree on what is a fence at all.
  assert.equal(parseFenceOpen(BT.repeat(3) + ' foo' + BT), null)
})

test('parseFenceOpen ignores ordinary prose', () => {
  assert.equal(parseFenceOpen('plain text'), null)
  assert.equal(parseFenceOpen(''), null)
  assert.equal(parseFenceOpen(null), null)
  assert.equal(parseFenceOpen(BT.repeat(2) + 'not a fence'), null)
})

test('isFenceClose needs the same marker at least as long, and nothing else', () => {
  assert.equal(isFenceClose(BT.repeat(3), BT, 3), true)
  assert.equal(isFenceClose(BT.repeat(5), BT, 3), true)
  assert.equal(isFenceClose('  ' + BT.repeat(3) + '  ', BT, 3), true)
  assert.equal(isFenceClose(BT.repeat(2), BT, 3), false)
  assert.equal(isFenceClose(BT.repeat(3) + ' trailing', BT, 3), false)
  assert.equal(isFenceClose(TL.repeat(3), BT, 3), false)
})

test('isFenceClose is stateless across different fence lengths', () => {
  // The close regex is cached per (char, len); a stale cache entry would let one
  // call answer for another.
  assert.equal(isFenceClose(BT.repeat(4), BT, 3), true)
  assert.equal(isFenceClose(BT.repeat(3), BT, 4), false)
  assert.equal(isFenceClose(BT.repeat(4), BT, 4), true)
})