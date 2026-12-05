// promptAndWait's option handling and request matching, tested without a turn.
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizePromptOptions, matchEventRequestId } from '../src/session/prompt.mjs'

const fixed = { randomUUID: () => 'r-fixed' }

test('options come back filled in with the documented defaults', () => {
  const out = normalizePromptOptions({}, fixed)
  assert.equal(out.mode, 'queue')
  assert.equal(out.requestId, 'r-fixed')
  assert.equal(out.timeoutMs, null)
  assert.equal(out.maxMessages, 200)
  assert.equal(out.assistantStream, true)
  assert.equal(out.snapshotFallbackMs, 150)
  assert.equal(out.cancelOnTimeout, false)
  assert.equal(out.cancelOnAbort, false)
  assert.equal(out.pendingBehavior, 'return', 'no onPending means return the pending item')
})

test('an onPending function implies pendingBehavior=callback', () => {
  const onPending = () => {}
  assert.equal(normalizePromptOptions({ onPending }, fixed).pendingBehavior, 'callback')
})

test('an explicit pendingBehavior wins over the implication', () => {
  const onPending = () => {}
  assert.equal(normalizePromptOptions({ onPending, pendingBehavior: 'return' }, fixed).pendingBehavior, 'return')
})

test('a bad mode is rejected with the message callers already match on', () => {
  assert.throws(() => normalizePromptOptions({ mode: 'now' }, fixed), {
    name: 'TypeError',
    message: 'promptAndWait mode must be "queue" or "steer"',
  })
})

test('requestId must be a non-empty string', () => {
  for (const requestId of ['', '   ', null]) {
    assert.throws(() => normalizePromptOptions({ requestId }, fixed), {
      name: 'TypeError',
      message: 'promptAndWait requestId must be a non-empty string',
    })
  }
})

test('timeoutMs must be null, a positive finite number, or Infinity', () => {
  for (const timeoutMs of [0, -1, Number.NaN, 'soon']) {
    assert.throws(() => normalizePromptOptions({ timeoutMs }, fixed), {
      name: 'RangeError',
      message: 'promptAndWait timeoutMs must be a positive finite number or null',
    })
  }
  assert.equal(normalizePromptOptions({ timeoutMs: Infinity }, fixed).timeoutMs, Infinity)
  assert.equal(normalizePromptOptions({ timeoutMs: 1500 }, fixed).timeoutMs, 1500)
})

test('pendingBehavior must be one of three, and callback needs a function', () => {
  assert.throws(() => normalizePromptOptions({ pendingBehavior: 'ignore' }, fixed), {
    message: 'promptAndWait pendingBehavior must be "reject", "return", or "callback"',
  })
  assert.throws(() => normalizePromptOptions({ pendingBehavior: 'callback' }, fixed), {
    message: 'promptAndWait pendingBehavior="callback" requires an onPending function',
  })
  assert.equal(normalizePromptOptions({ pendingBehavior: 'reject' }, fixed).pendingBehavior, 'reject')
})

test('a requestId is recognisable in each of the three shapes', () => {
  assert.equal(matchEventRequestId({ data: { requestId: 'r1' } }, 'r1'), 'match')
  assert.equal(matchEventRequestId({ requestId: 'r1' }, 'r1'), 'match')
  assert.equal(matchEventRequestId({ data: { inserted: [{ requestId: 'x' }, { requestId: 'r1' }] } }, 'r1'), 'match')
  assert.equal(matchEventRequestId({ data: { inserted: [{ requestId: 42 }] } }, 42), 'match', 'numbers compare as strings')
})

test('someone else request is "other", no request at all is "none"', () => {
  assert.equal(matchEventRequestId({ data: { requestId: 'other' } }, 'r1'), 'other')
  assert.equal(matchEventRequestId({ data: { inserted: [{ requestId: 'other' }] } }, 'r1'), 'other')
  assert.equal(matchEventRequestId({ data: {} }, 'r1'), 'none')
  assert.equal(matchEventRequestId({ data: { requestId: '' } }, 'r1'), 'none', 'an empty id is not a request id')
  assert.equal(matchEventRequestId(null, 'r1'), 'none')
  assert.equal(matchEventRequestId('nope', 'r1'), 'none')
})
