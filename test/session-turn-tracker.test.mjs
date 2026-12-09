// Pure synchronous tests for TurnTracker and its absorbed turn helpers.
// Exercises every turn-ownership, queued-turn isolation, accumulation,
// and terminal-verdict path by feeding frames directly — zero sockets, zero timers.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createTurnTracker,
  normalizePromptOptions,
  matchEventRequestId,
  appendParagraph,
  assistantFragmentsOf,
  turnVerdictOf,
} from '../src/session/turn-tracker.mjs'

const fixed = { randomUUID: () => 'r-fixed' }
const assistantMsg = (seq, turn, ...blocks) => ({
  type: 'event',
  seq,
  event: { seq, type: 'assistant/message', data: { ...(turn != null ? { turn } : {}), message: { content: blocks } } },
})
const evFrame = (seq, type, data = {}) => ({
  type: 'event',
  seq,
  event: { seq, type, data },
})
const deltaFrame = (turn, kind, text) => ({
  type: 'assistant-stream',
  frame: { type: 'chunk', attemptId: 'a1', ...(turn != null ? { turn } : {}), step: 1, chunk: { type: kind, text } },
})

// ---------------------------------------------------------------------------
// Absorbed prompt option normalization & requestId matching
// ---------------------------------------------------------------------------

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

test('an onPending function implies pendingBehavior=callback, unless explicit', () => {
  const onPending = () => {}
  assert.equal(normalizePromptOptions({ onPending }, fixed).pendingBehavior, 'callback')
  assert.equal(normalizePromptOptions({ onPending, pendingBehavior: 'return' }, fixed).pendingBehavior, 'return')
})

test('invalid options throw expected TypeError / RangeError messages', () => {
  assert.throws(() => normalizePromptOptions({ mode: 'now' }, fixed), {
    name: 'TypeError',
    message: 'promptAndWait mode must be "queue" or "steer"',
  })
  for (const requestId of ['', '   ', null]) {
    assert.throws(() => normalizePromptOptions({ requestId }, fixed), {
      name: 'TypeError',
      message: 'promptAndWait requestId must be a non-empty string',
    })
  }
  for (const timeoutMs of [0, -1, Number.NaN, 'soon']) {
    assert.throws(() => normalizePromptOptions({ timeoutMs }, fixed), {
      name: 'RangeError',
      message: 'promptAndWait timeoutMs must be a positive finite number or null',
    })
  }
  assert.equal(normalizePromptOptions({ timeoutMs: Infinity }, fixed).timeoutMs, Infinity)
  assert.equal(normalizePromptOptions({ timeoutMs: 1500 }, fixed).timeoutMs, 1500)
  assert.throws(() => normalizePromptOptions({ pendingBehavior: 'ignore' }, fixed), {
    message: 'promptAndWait pendingBehavior must be "reject", "return", or "callback"',
  })
  assert.throws(() => normalizePromptOptions({ pendingBehavior: 'callback' }, fixed), {
    message: 'promptAndWait pendingBehavior="callback" requires an onPending function',
  })
  assert.equal(normalizePromptOptions({ pendingBehavior: 'reject' }, fixed).pendingBehavior, 'reject')
})

test('matchEventRequestId distinguishes match, other, and none across shapes', () => {
  assert.equal(matchEventRequestId({ data: { requestId: 'r1' } }, 'r1'), 'match')
  assert.equal(matchEventRequestId({ requestId: 'r1' }, 'r1'), 'match')
  assert.equal(matchEventRequestId({ data: { inserted: [{ requestId: 'x' }, { requestId: 'r1' }] } }, 'r1'), 'match')
  assert.equal(matchEventRequestId({ data: { inserted: [{ requestId: 42 }] } }, 42), 'match')

  assert.equal(matchEventRequestId({ data: { requestId: 'other' } }, 'r1'), 'other')
  assert.equal(matchEventRequestId({ data: { inserted: [{ requestId: 'other' }] } }, 'r1'), 'other')
  assert.equal(matchEventRequestId({ data: {} }, 'r1'), 'none')
  assert.equal(matchEventRequestId({ data: { requestId: '' } }, 'r1'), 'none')
  assert.equal(matchEventRequestId(null, 'r1'), 'none')
  assert.equal(matchEventRequestId('nope', 'r1'), 'none')
})

// ---------------------------------------------------------------------------
// Absorbed turn-events decoding
// ---------------------------------------------------------------------------

test('appendParagraph joins non-empty paragraphs with a blank line', () => {
  assert.equal(appendParagraph('', 'a'), 'a')
  assert.equal(appendParagraph('a', 'b'), 'a\n\nb')
  assert.equal(appendParagraph('a\n\nb', 'c'), 'a\n\nb\n\nc')
})

test('assistantFragmentsOf extracts prose text and reasoning separately', () => {
  const event = {
    type: 'assistant/message',
    data: {
      message: {
        content: [
          { type: 'reasoning', text: '先想' },
          { type: 'text', text: '第一段' },
          { type: 'tool-call', id: 'x' },
          { type: 'text', text: '' },
          { type: 'text', text: '第二段' },
          { type: 'reasoning', text: '再想' },
        ],
      },
    },
  }
  assert.deepEqual(assistantFragmentsOf(event), {
    text: '第一段\n第二段',
    reasoning: '先想\n再想',
  })
  assert.deepEqual(assistantFragmentsOf({ type: 'assistant/message', data: { message: { content: [{ type: 'tool-call' }] } } }), {
    text: '',
    reasoning: '',
  })
  assert.deepEqual(assistantFragmentsOf({}), { text: '', reasoning: '' })
  assert.equal(assistantFragmentsOf({ type: 'assistant/message', data: { content: [{ type: 'text', text: 'hi' }] } }).text, 'hi')
})

test('turnVerdictOf decodes completed, cancelled, error, and non-terminal events', () => {
  assert.deepEqual(turnVerdictOf({ type: 'turn/end' }), { status: 'completed' })
  assert.deepEqual(turnVerdictOf({ type: 'turn/completed', data: { reason: 'done' } }), { status: 'completed' })
  assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: { kind: 'ok' } } }), { status: 'completed' })

  for (const kind of ['cancelled', 'canceled', 'aborted', 'interrupted']) {
    assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: { kind } } }), { status: 'cancelled' })
    assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: kind } }), { status: 'cancelled' })
  }
  assert.deepEqual(turnVerdictOf({ type: 'turn/cancelled' }), { status: 'cancelled' })
  assert.deepEqual(turnVerdictOf({ type: 'turn/canceled' }), { status: 'cancelled' })

  assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: { kind: 'error', error: 'boom' } } }), { status: 'error', error: 'boom' })
  assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: { kind: 'error' }, error: { message: 'nested' } } }), { status: 'error', error: 'nested' })
  assert.deepEqual(turnVerdictOf({ type: 'turn/end', data: { reason: { kind: 'error' } } }), { status: 'error', error: 'turn failed' })
  assert.deepEqual(turnVerdictOf({ type: 'agent/error', data: { message: 'agent said no' } }), { status: 'error', error: 'agent said no' })
  assert.deepEqual(turnVerdictOf({ type: 'assistant/error' }), { status: 'error', error: 'turn error' })

  assert.equal(turnVerdictOf({ type: 'assistant/message' }), null)
  assert.equal(turnVerdictOf({ type: 'turn/start' }), null)
  assert.equal(turnVerdictOf({}), null)
  assert.equal(turnVerdictOf(null), null)
})

// ---------------------------------------------------------------------------
// TurnTracker state machine: accumulation, counters, and overrides
// ---------------------------------------------------------------------------

test('TurnTracker accumulates paragraphs, tool calls, steps, deltas, and stats copy', () => {
  let nowMs = 1000
  const tracker = createTurnTracker({
    sessionId: 's1',
    requestId: 'req-1',
    preCursor: 10,
    now: () => nowMs,
  })
  assert.equal(tracker.verdict(), null)
  assert.equal(tracker.hasSnapshot(), false)

  const snap = tracker.feed({ type: 'snapshot', cursor: 10, records: [] })
  assert.equal(snap.snapshot, true)
  assert.equal(snap.verdict, null)
  assert.equal(tracker.hasSnapshot(), true)

  // Events before notePromptSent() are ignored
  tracker.feed(assistantMsg(11, 2, { type: 'text', text: 'IGNORED_PRE_PROMPT' }))
  tracker.feed(evFrame(12, 'turn/end', { turn: 2 }))
  assert.equal(tracker.verdict(), null)

  tracker.notePromptSent()
  tracker.feed(evFrame(13, 'turn/start', { turn: 3 }))
  tracker.feed({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', turn: 3, step: 1 } })
  tracker.feed(deltaFrame(3, 'text-delta', 'streamed '))
  tracker.feed(deltaFrame(3, 'reasoning-delta', 'streamed-reason'))
  tracker.feed(evFrame(14, 'tool/call', { turn: 3, name: 'read_file' }))
  tracker.feed(evFrame(15, 'tool/ptc-dispatch', { turn: 3, name: 'sub' }))
  tracker.feed(assistantMsg(16, 3, { type: 'text', text: 'first' }))
  tracker.feed(assistantMsg(17, 3, { type: 'reasoning', text: 'thinking' }))
  tracker.feed(assistantMsg(18, 3, { type: 'tool-call', id: 'x' }, { type: 'text', text: 'second' }))
  // Duplicate seq is ignored
  tracker.feed(assistantMsg(18, 3, { type: 'text', text: 'duplicate' }))

  nowMs = 1250
  const end = tracker.feed(evFrame(19, 'turn/end', { turn: 3, reason: { kind: 'completed' } }))
  assert.deepEqual(end.verdict, { status: 'completed' })
  assert.deepEqual(tracker.verdict(), { status: 'completed' })

  const res = tracker.result()
  assert.deepEqual(res, {
    sessionId: 's1',
    requestId: 'req-1',
    status: 'completed',
    text: 'first\n\nsecond',
    reasoning: 'thinking',
    turn: 3,
    seq: 19,
    stats: {
      events: 7,
      toolCalls: 2,
      steps: 2,
      deltas: 2,
      durationMs: 250,
    },
  })

  // Mutating returned stats copy does not mutate tracker internals
  res.stats.events = 999
  assert.equal(tracker.result().stats.events, 7)

  // Subsequent frames after verdict are ignored
  tracker.feed(assistantMsg(20, 3, { type: 'text', text: 'after-end' }))
  assert.equal(tracker.result().seq, 19)
})

test('TurnTracker falls back to stream deltas when no assistant/message arrives, and supports statusOverride', () => {
  let nowMs = 500
  const tracker = createTurnTracker({
    sessionId: 's-stream',
    requestId: 'req-stream',
    preCursor: 1,
    now: () => nowMs,
  })
  tracker.notePromptSent()
  tracker.feed(evFrame(2, 'turn/started', { turn: 1 }))
  tracker.feed(deltaFrame(1, 'text-delta', 'partial '))
  tracker.feed(deltaFrame(1, 'text-delta', 'text'))
  tracker.feed(deltaFrame(1, 'reasoning-delta', 'partial-reason'))

  nowMs = 620
  const pendingRes = tracker.result('pending', { pending: { requestId: 'apr-1' } })
  assert.equal(pendingRes.status, 'pending')
  assert.deepEqual(pendingRes.pending, { requestId: 'apr-1' })
  assert.equal(pendingRes.text, 'partial text')
  assert.equal(pendingRes.reasoning, 'partial-reason')
  assert.equal(pendingRes.stats.durationMs, 120)

  const timedOut = tracker.result('timed_out')
  assert.equal(timedOut.status, 'timed_out')
  assert.equal(timedOut.text, 'partial text')
})

test('TurnTracker honors assistantStream: false when assistant-stream frames are fed', () => {
  const tracker = createTurnTracker({
    sessionId: 's1',
    requestId: 'req-no-stream',
    preCursor: 1,
    assistantStream: false,
  })
  tracker.notePromptSent()
  tracker.feed(deltaFrame(1, 'text-delta', 'LEAKED_DELTA'))
  tracker.feed(evFrame(2, 'turn/end', { turn: 1 }))
  const res = tracker.result()
  assert.equal(res.text, '')
  assert.equal(res.stats.deltas, 0)
})

// ---------------------------------------------------------------------------
// TurnTracker ownership: preCursor floor vs missing-cursor strict ownership
// ---------------------------------------------------------------------------

test('TurnTracker drops lagging snapshot events at or below preCursor', () => {
  const tracker = createTurnTracker({
    sessionId: 's1',
    requestId: 'req-floor',
    preCursor: 102,
  })
  // Pre-prompt snapshot with lagging cursor 100
  tracker.feed({ type: 'snapshot', cursor: 100, records: [] })
  tracker.notePromptSent()

  // Old turn events at 101, 102 arrive after promptSent -> dropped by preCursor=102
  tracker.feed(assistantMsg(101, 7, { type: 'text', text: 'STALE' }))
  tracker.feed(evFrame(102, 'turn/end', { turn: 7 }))
  assert.equal(tracker.verdict(), null)

  // Fresh turn events above 102 -> accepted
  tracker.feed(assistantMsg(103, 8, { type: 'text', text: 'FRESH' }))
  tracker.feed(evFrame(104, 'turn/end', { turn: 8 }))
  assert.equal(tracker.verdict()?.status, 'completed')
  assert.equal(tracker.result().text, 'FRESH')
  assert.equal(tracker.result().turn, 8)
  assert.equal(tracker.result().seq, 104)
})

test('TurnTracker with preCursor == null rejects lagging turn history and settles on newer turn or requestId match', () => {
  const tracker = createTurnTracker({
    sessionId: 's1',
    requestId: 'req-strict',
    preState: null,
  })
  // Lagging snapshot before prompt sets foreignTurnFloor=7 via its records
  tracker.feed({
    type: 'snapshot',
    cursor: 100,
    records: [
      { event: { seq: 101, type: 'assistant/message', data: { turn: 7, content: [{ type: 'text', text: 'HIST' }] } } },
    ],
  })
  tracker.notePromptSent()

  // Turn 7 deltas and turn/end arrive -> dropped!
  tracker.feed(deltaFrame(7, 'text-delta', 'STALE_DELTA'))
  tracker.feed(evFrame(102, 'turn/end', { turn: 7 }))
  assert.equal(tracker.verdict(), null)

  // Turn 8 arrives (> foreignTurnFloor 7) -> claimed and settled
  tracker.feed(assistantMsg(103, 8, { type: 'text', text: 'OWN_ANSWER' }))
  tracker.feed(evFrame(104, 'turn/end', { turn: 8 }))
  assert.equal(tracker.verdict()?.status, 'completed')
  assert.equal(tracker.result().text, 'OWN_ANSWER')
  assert.equal(tracker.result().turn, 8)
})

test('TurnTracker claims the very first turn of a brand-new session when preCursor and preTurn are null', () => {
  const tracker = createTurnTracker({
    sessionId: 's-fresh',
    requestId: 'req-fresh',
    preState: {},
  })
  tracker.notePromptSent()
  tracker.feed(evFrame(1, 'turn/start', { turn: 1 }))
  tracker.feed(assistantMsg(2, 1, { type: 'text', text: 'FIRST_TURN' }))
  tracker.feed(evFrame(3, 'turn/end', { turn: 1 }))
  assert.equal(tracker.verdict()?.status, 'completed')
  assert.equal(tracker.result().text, 'FIRST_TURN')
  assert.equal(tracker.result().turn, 1)
})

test('TurnTracker processes delayed post-prompt snapshot matching requestId in batch inserted[]', () => {
  const tracker = createTurnTracker({
    sessionId: 's1',
    requestId: 'req-snap-2nd',
    preState: { running: false },
  })
  tracker.notePromptSent()
  const out = tracker.feed({
    type: 'snapshot',
    cursor: 8,
    records: [
      { event: { seq: 4, type: 'agent/inbox/spliced', data: { inserted: [{ requestId: 'historical-other' }] } } },
      { event: { seq: 5, type: 'turn/end', data: { turn: 1 } } },
      { event: { seq: 6, type: 'agent/inbox/spliced', data: { inserted: [{ requestId: 'other' }, { requestId: 'req-snap-2nd' }] } } },
      { event: { seq: 7, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'SNAP_OK' }] } } },
      { event: { seq: 8, type: 'turn/end', data: { turn: 2 } } },
    ],
  })
  assert.equal(out.snapshot, true)
  assert.deepEqual(out.verdict, { status: 'completed' })
  assert.equal(tracker.result().text, 'SNAP_OK')
  assert.equal(tracker.result().turn, 2)
  assert.equal(tracker.result().seq, 8)
})

// ---------------------------------------------------------------------------
// TurnTracker queued-turn isolation (wasRunning && mode === 'queue')
// ---------------------------------------------------------------------------

test('TurnTracker queued-turn isolation skips prior turn, unattributed background notices, and earlier queued turns', () => {
  const tracker = createTurnTracker({
    sessionId: 's1',
    requestId: 'our-req-4',
    mode: 'queue',
    preState: { cursor: 2, running: true, turn: 1, queue: [{ id: 'q1' }] },
  })
  tracker.feed({ type: 'snapshot', cursor: 2, records: [] })
  tracker.notePromptSent()

  // Background unattributed events and prior Turn 1
  tracker.feed(evFrame(3, 'agent/inbox/spliced', { inserted: [{ text: 'bg notice' }] }))
  tracker.feed(evFrame(4, 'user/message', { role: 'user', content: [{ type: 'text', text: 'bg' }] }))
  tracker.feed(deltaFrame(1, 'text-delta', 'PRIOR_DELTA'))
  tracker.feed(assistantMsg(5, 1, { type: 'text', text: 'PRIOR_TURN_1' }))
  tracker.feed(evFrame(6, 'turn/end', { turn: 1 }))

  // Unrelated queued Turn 2 (user/message before turn/start)
  tracker.feed(evFrame(7, 'user/message', { requestId: 'other-req-1' }))
  tracker.feed(evFrame(8, 'turn/start', { turn: 2 }))
  tracker.feed(deltaFrame(2, 'text-delta', 'WRONG_DELTA_2'))
  tracker.feed(assistantMsg(9, 2, { type: 'text', text: 'WRONG_2' }))
  tracker.feed(evFrame(10, 'turn/end', { turn: 2 }))

  // Second concurrent unrelated queued Turn 3
  tracker.feed(evFrame(11, 'user/message', { requestId: 'other-req-2' }))
  tracker.feed(evFrame(12, 'turn/start', { turn: 3 }))
  tracker.feed(assistantMsg(13, 3, { type: 'text', text: 'WRONG_3' }))
  tracker.feed(evFrame(14, 'turn/end', { turn: 3 }))
  assert.equal(tracker.verdict(), null)

  // Our Turn 4
  tracker.feed(evFrame(15, 'turn/start', { turn: 4 }))
  tracker.feed(evFrame(16, 'user/message', { requestId: 'our-req-4' }))
  tracker.feed(deltaFrame(4, 'text-delta', 'OUR_DELTA'))
  tracker.feed(assistantMsg(17, 4, { type: 'text', text: 'EXPECTED_TURN_4' }))
  tracker.feed(evFrame(18, 'turn/end', { turn: 4 }))

  const res = tracker.result()
  assert.equal(res.status, 'completed')
  assert.equal(res.turn, 4)
  assert.equal(res.seq, 18)
  assert.equal(res.text, 'EXPECTED_TURN_4')
  assert.equal(res.stats.deltas, 1)
  assert.equal(res.stats.steps, 1)
  assert.equal(res.stats.events, 4)
})

test('TurnTracker resets accumulation if an unflagged turn is later revealed as another request', () => {
  const tracker = createTurnTracker({
    sessionId: 's1',
    requestId: 'our-req',
    mode: 'queue',
    preCursor: 2,
    wasRunning: true,
    preTurn: 1,
  })
  tracker.notePromptSent()

  // Turn 1 ends
  tracker.feed(evFrame(3, 'turn/end', { turn: 1 }))
  // Turn 2 starts without requestId, prematurely looks like ours, accumulates text...
  tracker.feed(evFrame(4, 'turn/start', { turn: 2 }))
  tracker.feed(assistantMsg(5, 2, { type: 'text', text: 'FALSE_START' }))
  // ...then reveals requestId='someone-else' -> must exclude turn 2 and reset!
  tracker.feed(evFrame(6, 'user/message', { requestId: 'someone-else', turn: 2 }))
  tracker.feed(evFrame(7, 'turn/end', { turn: 2 }))
  assert.equal(tracker.verdict(), null)
  assert.equal(tracker.result().text, '')

  // Turn 3 is actually ours
  tracker.feed(evFrame(8, 'turn/start', { turn: 3 }))
  tracker.feed(evFrame(9, 'user/message', { requestId: 'our-req' }))
  tracker.feed(assistantMsg(10, 3, { type: 'text', text: 'REAL_OURS' }))
  tracker.feed(evFrame(11, 'turn/end', { turn: 3 }))
  assert.equal(tracker.verdict()?.status, 'completed')
  assert.equal(tracker.result().text, 'REAL_OURS')
  assert.equal(tracker.result().turn, 3)
})

test('TurnTracker decodes turn errors into verdict and result.error', () => {
  const tracker = createTurnTracker({
    sessionId: 's1',
    requestId: 'req-err',
    preCursor: 1,
  })
  tracker.notePromptSent()
  tracker.feed(evFrame(2, 'turn/error', { turn: 1, error: { message: 'rate limited' } }))
  assert.deepEqual(tracker.verdict(), { status: 'error', error: 'rate limited' })
  const res = tracker.result()
  assert.equal(res.status, 'error')
  assert.equal(res.error, 'rate limited')
})
