import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_MAX_EVENTS,
  DEFAULT_MAX_STREAMING,
  DEFAULT_MAX_STREAM_CHARS,
  createSessionState,
} from '../src/session/store.mjs'
import { createPane } from '../src/ui/pane.mjs'

const snapshot = (seqs, extra = {}) => ({
  type: 'snapshot',
  header: { id: 'session-1' },
  projections: { values: { title: 'T' } },
  cursor: 100,
  hasMore: false,
  records: seqs.map(seq => ({ event: { seq, type: 'user/message', data: {} } })),
  ...extra,
})

test('a snapshot fills header, projections and events', () => {
  const state = createSessionState()
  const out = state.ingest(snapshot([1, 2, 3]))
  assert.equal(out.kind, 'snapshot')
  assert.equal(out.added, 3)
  assert.equal(state.events.length, 3)
  assert.equal(state.header.id, 'session-1')
  assert.equal(state.projections.title, 'T')
  assert.equal(state.cursor, 100)
  assert.equal(state.openCursor, 100)
})

test('events with a duplicate seq are dropped', () => {
  const state = createSessionState()
  state.ingest(snapshot([1, 2]))
  const out = state.ingest({ type: 'event', event: { seq: 2, type: 'x' } })
  assert.equal(out.kind, 'duplicate')
  assert.equal(state.events.length, 2)
})

test('a new event is appended', () => {
  const state = createSessionState()
  state.ingest(snapshot([1]))
  const out = state.ingest({ type: 'event', event: { seq: 2, type: 'x' } })
  assert.equal(out.kind, 'event')
  assert.equal(state.events.length, 2)
  assert.equal(state.events[1].seq, 2)
})

test('prepend puts older pages in front and dedupes', () => {
  const state = createSessionState()
  state.ingest(snapshot([5, 6]))
  const added = state.prepend([{ seq: 3 }, { seq: 4 }, { seq: 5 }])
  assert.equal(added, 2)
  assert.deepEqual(state.events.map(e => e.seq), [3, 4, 5, 6])
})

test('setHasMore is reflected by the getter', () => {
  const state = createSessionState()
  assert.equal(state.hasMore, false)
  state.setHasMore(true)
  assert.equal(state.hasMore, true)
  state.setHasMore(1)
  assert.equal(state.hasMore, true)
  state.setHasMore(0)
  assert.equal(state.hasMore, false)
})

test('assistant text deltas accumulate per attempt', () => {
  const state = createSessionState()
  const frame = (inner) => ({ type: 'assistant-stream', frame: inner })
  state.ingest(frame({ type: 'start', attemptId: 'a1', turn: 1, step: 1 }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'he' } }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'llo' } }))
  const entry = state.streaming.get('a1')
  assert.equal(entry.text, 'hello')
})

test('reasoning deltas accumulate separately from text', () => {
  const state = createSessionState()
  const frame = (inner) => ({ type: 'assistant-stream', frame: inner })
  state.ingest(frame({ type: 'start', attemptId: 'a1' }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'T' } }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: 'R' } }))
  const entry = state.streaming.get('a1')
  assert.equal(entry.text, 'T')
  assert.equal(entry.reasoning, 'R')
})

test('a new start resets the accumulated text', () => {
  const state = createSessionState()
  const frame = (inner) => ({ type: 'assistant-stream', frame: inner })
  state.ingest(frame({ type: 'start', attemptId: 'a1' }))
  state.ingest(frame({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'old' } }))
  state.ingest(frame({ type: 'start', attemptId: 'a1' }))
  assert.equal(state.streaming.get('a1').text, '')
})
test('finished attempts are dropped instead of accumulating', () => {
  const state = createSessionState()
  for (let index = 0; index < 40; index += 1) {
    state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a' + index } })
    state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a' + index, chunk: { type: 'text-delta', text: 'x' } } })
    state.ingest({ type: 'assistant-stream', frame: { type: 'end', attemptId: 'a' + index } })
  }
  assert.ok(state.streaming.size <= 21, 'kept ' + state.streaming.size)
})

test('UT-SEC-12: unclosed streaming orphans are bounded, LRU-refreshed, done-evicted first, cleared on snapshot, and char-capped', () => {
  assert.equal(DEFAULT_MAX_STREAMING, 20)
  assert.equal(DEFAULT_MAX_STREAM_CHARS, 512 * 1024)

  const state = createSessionState({ maxStreamChars: 16 })
  // 50+ unclosed attempts (never receive end)
  for (let i = 0; i < 55; i += 1) {
    state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'u' + i } })
    state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'u' + i, chunk: { type: 'text-delta', text: 'hi' } } })
  }
  assert.equal(state.streaming.size, 20)
  assert.equal(state.streaming.has('u0'), false)
  assert.equal(state.streaming.has('u34'), false)
  assert.equal(state.streaming.has('u35'), true)
  assert.equal(state.streaming.has('u54'), true)

  // Refresh u35 so u36 becomes oldest, then add u55 -> u36 is evicted, u35 stays
  state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'u35', chunk: { type: 'text-delta', text: '!' } } })
  state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'u55' } })
  assert.equal(state.streaming.size, 20)
  assert.equal(state.streaming.has('u35'), true)
  assert.equal(state.streaming.has('u36'), false)

  // Finished entries (done === true) are evicted before unclosed entries
  state.ingest({ type: 'assistant-stream', frame: { type: 'end', attemptId: 'u50' } })
  state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'u56' } })
  assert.equal(state.streaming.size, 20)
  assert.equal(state.streaming.has('u50'), false)
  assert.equal(state.streaming.has('u37'), true)

  // Single-entry text and reasoning are bounded by maxStreamChars
  state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'u56', chunk: { type: 'text-delta', text: '1234567890' } } })
  state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'u56', chunk: { type: 'text-delta', text: 'abcdefghij' } } })
  state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'u56', chunk: { type: 'reasoning-delta', text: 'RRRRRRRRRRRRRRRRRRRR' } } })
  assert.equal(state.streaming.get('u56').text, '1234567890abcdef')
  assert.equal(state.streaming.get('u56').reasoning.length, 16)

  // New snapshot clears orphaned streaming entries
  state.ingest(snapshot([1, 2]))
  assert.equal(state.streaming.size, 0)
})

test('UT-SEC-12: prepend handles 100,000+ records without RangeError', () => {
  const state = createSessionState()
  state.ingest(snapshot([200001]))
  const older = []
  for (let seq = 1; seq <= 100_000; seq += 1) {
    older.push({ seq, type: 'user/message', data: {} })
  }
  const added = state.prepend(older)
  assert.equal(added, 100_000)
  assert.equal(state.events.length, 100_001)
  assert.equal(state.events[0].seq, 1)
  assert.equal(state.events[100_000].seq, 200001)
})

test('UT-SEC-12: trimIfNeeded 4-state transitions, seen cleanup, hasMore=true, and createPane loadOlder re-insertion', async () => {
  assert.equal(DEFAULT_MAX_EVENTS, 3000)
  const state = createSessionState()
  state.ingest(snapshot([1, 2], { cursor: 2, hasMore: false }))

  // State 1: <= maxEvents at scroll=0 -> no trim
  assert.deepEqual(state.trimIfNeeded({ scroll: 0 }), [])
  assert.equal(state.hasMore, false)

  for (let seq = 3; seq <= 3050; seq += 1) {
    state.ingest({ type: 'event', event: { seq, type: 'user/message', data: {} } })
  }
  assert.equal(state.events.length, 3050)

  // State 2: > maxEvents while scrolled up (scroll > 0) -> no trim
  assert.deepEqual(state.trimIfNeeded({ scroll: 5 }), [])
  assert.equal(state.events.length, 3050)
  assert.equal(state.hasMore, false)

  // State 3: > maxEvents at scroll=0 -> head trimmed, seen cleaned, hasMore=true
  const trimmed = state.trimIfNeeded({ scroll: 0 })
  assert.equal(trimmed.length, 50)
  assert.equal(trimmed[0], 1)
  assert.equal(trimmed[49], 50)
  assert.equal(state.events.length, 3000)
  assert.equal(state.events[0].seq, 51)
  assert.equal(state.events[2999].seq, 3050)
  assert.equal(state.hasMore, true)

  // State 4: pane.loadOlder() seamlessly fetches and re-prepends trimmed head events
  const pageCalls = []
  const pane = createPane({
    sessionId: 'session-1',
    follow: async function* () {},
    rpc: async (method, args) => {
      if (method === 'session/state') return { queue: [] }
      if (method === 'session/projections') return {}
      pageCalls.push({ method, args })
      const records = []
      for (let seq = 1; seq <= 50; seq += 1) {
        records.push({ event: { seq, type: 'user/message', data: {} } })
      }
      return { records, hasMore: false }
    },
  })
  pane.ingest(snapshot([1, 2], { cursor: 2, hasMore: false }))
  for (let seq = 3; seq <= 3050; seq += 1) {
    pane.ingest({ type: 'event', event: { seq, type: 'user/message', data: {} } })
  }
  pane.scroll = 0
  pane.state.trimIfNeeded({ scroll: pane.scroll })
  assert.equal(pane.state.hasMore, true)
  assert.equal(pane.state.events[0].seq, 51)

  await pane.loadOlder()
  assert.equal(pageCalls.length, 1)
  assert.equal(pageCalls[0].method, 'session/page')
  assert.equal(pageCalls[0].args.request.beforeSeq, 51)
  assert.equal(pane.state.events.length, 3050)
  assert.equal(pane.state.events[0].seq, 1)
  assert.equal(pane.state.hasMore, false)
})

test('ingest supports optional canTrim and advances cursor on live events', () => {
  const state = createSessionState({ maxEvents: 3 })
  const snapOut = state.ingest(snapshot([1, 2, 3, 4], { cursor: 4, hasMore: false }), { canTrim: true })
  assert.deepEqual(snapOut.trimmed, [1])
  assert.equal(state.events.length, 3)
  assert.equal(state.hasMore, true)

  const evOut = state.ingest({ type: 'event', event: { seq: 10, type: 'x' } }, { canTrim: true })
  assert.deepEqual(evOut.trimmed, [2])
  assert.equal(state.cursor, 10)
  assert.equal(state.openCursor, 4)

  // Out-of-order lower seq does not regress cursor; frame.seq fallback works
  state.ingest({ type: 'event', event: { seq: 7, type: 'x' } })
  assert.equal(state.cursor, 10)
  state.ingest({ type: 'event', seq: 12, event: { type: 'x' } })
  assert.equal(state.cursor, 12)
})

test('malformed ingest and prepend inputs do not throw', () => {
  const state = createSessionState()
  assert.equal(state.ingest(null).kind, 'unknown')
  assert.equal(state.ingest(undefined).kind, 'unknown')
  assert.equal(state.ingest('bad').kind, 'unknown')
  assert.equal(state.ingest([]).kind, 'unknown')
  assert.equal(state.ingest({ type: 'snapshot', cursor: 'nan', records: 'bad' }).added, 0)
  assert.equal(state.cursor, -1)
  assert.equal(state.ingest({ type: 'snapshot', records: [null, 'x', { event: null }] }).added, 0)
  assert.equal(state.ingest({ type: 'event', event: 'bad' }).kind, 'duplicate')
  assert.equal(state.ingest({ type: 'assistant-stream', frame: 'bad' }).kind, 'assistant-stream')
  assert.equal(state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', chunk: 'bad' } }).kind, 'assistant-stream')
  assert.equal(state.prepend(null), 0)
  assert.equal(state.prepend(123), 0)
  assert.equal(state.prepend([null, 'x', []]), 0)
  assert.equal(state.events.length, 0)
})

test('trimmedMaxSeq blocks live event re-append after head eviction while keeping prepend intact and resetting on snapshot', () => {
  const state = createSessionState({ maxEvents: 4 })
  state.ingest(snapshot([0, 1, 2], { cursor: 2, hasMore: false }), { canTrim: true })
  for (const seq of [3, 4, 5, 6]) {
    state.ingest({ type: 'event', event: { seq, type: 'user/message', data: {} } }, { canTrim: true })
  }
  // Events [0, 1, 2] were trimmed; events is [3, 4, 5, 6], trimmedMaxSeq is 2.
  assert.deepEqual(state.events.map(e => e.seq), [3, 4, 5, 6])
  assert.equal(state.hasMore, true)

  // Live event frames at or below trimmedMaxSeq (including 0 and frame.seq fallback) are dropped as duplicates.
  assert.equal(state.ingest({ type: 'event', event: { seq: 0, type: 'user/message', data: {} } }, { canTrim: true }).kind, 'duplicate')
  assert.equal(state.ingest({ type: 'event', event: { seq: 2, type: 'user/message', data: {} } }, { canTrim: true }).kind, 'duplicate')
  assert.equal(state.ingest({ type: 'event', seq: 1, event: { type: 'user/message', data: {} } }, { canTrim: true }).kind, 'duplicate')
  assert.deepEqual(state.events.map(e => e.seq), [3, 4, 5, 6])

  // prepend (used by loadOlder) is unaffected by trimmedMaxSeq and re-inserts [0, 1, 2] cleanly.
  const prepended = state.prepend([
    { seq: 0, type: 'user/message', data: {} },
    { seq: 1, type: 'user/message', data: {} },
    { seq: 2, type: 'user/message', data: {} },
  ])
  assert.equal(prepended, 3)
  assert.deepEqual(state.events.map(e => e.seq), [0, 1, 2, 3, 4, 5, 6])

  // A new snapshot resets trimmedMaxSeq so events in the new session window are not blocked.
  const freshState = createSessionState({ maxEvents: 3 })
  freshState.ingest(snapshot([10, 11, 12, 13, 14], { cursor: 14 }), { canTrim: true })
  assert.deepEqual(freshState.events.map(e => e.seq), [12, 13, 14])
  assert.equal(freshState.ingest({ type: 'event', event: { seq: 11, type: 'x' } }).kind, 'duplicate')

  freshState.ingest(snapshot([1, 2], { cursor: 2, hasMore: false }))
  const afterReset = freshState.ingest({ type: 'event', event: { seq: 5, type: 'x' } })
  assert.equal(afterReset.kind, 'event')
  assert.equal(freshState.events.at(-1).seq, 5)
})

test('createSessionState tracks startedAt, updatedAt, endedAt, and streamChars on assistant-stream with injected clock', () => {
  let tick = 1000
  const state = createSessionState({ now: () => tick })
  state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'att-1', turn: 1, step: 1 } })
  let entry = state.streaming.get('att-1')
  assert.equal(entry.startedAt, 1000)
  assert.equal(entry.updatedAt, 1000)
  assert.equal(entry.endedAt, null)
  assert.equal(entry.streamChars, 0)

  tick = 1500
  state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', text: 'hello' } } })
  tick = 2000
  state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'reasoning-delta', text: 'think' } } })
  entry = state.streaming.get('att-1')
  assert.equal(entry.startedAt, 1000)
  assert.equal(entry.updatedAt, 2000)
  assert.equal(entry.streamChars, 10)

  tick = 2500
  state.ingest({ type: 'assistant-stream', frame: { type: 'end', attemptId: 'att-1' } })
  entry = state.streaming.get('att-1')
  assert.equal(entry.done, true)
  assert.equal(entry.endedAt, 2500)
  assert.equal(entry.updatedAt, 2500)
  assert.equal(entry.streamChars, 10)
})

test('regression F6-1: assistant-stream start guards epoch-1970 startedAt against wall-clock skew while honoring plausible timestamps', () => {
  const realClock = 1_700_000_001_000
  const skewed = createSessionState({ now: () => realClock })
  skewed.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', startedAt: 1000 } })
  assert.equal(skewed.streaming.get('a1').startedAt, realClock)

  // Plausible wall-clock startedAt within 24h is preserved
  skewed.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a2', startedAt: realClock - 500 } })
  assert.equal(skewed.streaming.get('a2').startedAt, realClock - 500)

  // Small deterministic test clocks within 24h preserve startedAt
  const small = createSessionState({ now: () => 2000 })
  small.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a3', startedAt: 1000 } })
  assert.equal(small.streaming.get('a3').startedAt, 1000)
})

test('mergeProjections unwraps values, ignores pure session/state objects, and shallow-merges patches', () => {
  const state = createSessionState()
  assert.equal(state.mergeProjections(null), false)
  assert.equal(state.mergeProjections('bad'), false)
  assert.equal(state.mergeProjections(['bad']), false)
  assert.equal(state.mergeProjections({ queue: [] }), false)
  assert.equal(state.projections, null)

  assert.equal(state.mergeProjections({ values: { title: 'Wrapped', modelSelection: { lastUsed: { model: 'm1' } } } }), true)
  assert.equal(state.projections.title, 'Wrapped')
  assert.equal(state.projections.modelSelection.lastUsed.model, 'm1')

  assert.equal(state.mergeProjections({ queue: ['a'], title: 'Updated' }), true)
  assert.equal(state.projections.title, 'Updated')
  assert.equal(state.projections.modelSelection.lastUsed.model, 'm1')
})

test('live event ingest updates projections for title, model, contextWindow, todos, goal, and permissions', () => {
  const state = createSessionState()
  state.ingest({
    type: 'snapshot',
    header: { id: 's1' },
    projections: { values: { title: 'Init', modelSelection: { next: { model: 'next-m' } } } },
    cursor: 1,
    hasMore: false,
    records: [],
  })

  // request/context does not fabricate contextPressure when absent
  state.ingest({ type: 'event', event: { seq: 2, type: 'request/context', data: { contextWindow: 128000 } } })
  assert.equal(state.projections.contextPressure, undefined)

  // Once contextPressure exists, request/context updates contextWindow
  state.mergeProjections({ contextPressure: { projectedTokens: 4000, contextWindow: 64000 } })
  state.ingest({ type: 'event', event: { seq: 3, type: 'request/context', data: { contextWindow: 200000 } } })
  assert.deepEqual(state.projections.contextPressure, { projectedTokens: 4000, contextWindow: 200000 })

  // session/title ignores blank strings and applies valid titles
  state.ingest({ type: 'event', event: { seq: 4, type: 'session/title', data: { title: '   ' } } })
  assert.equal(state.projections.title, 'Init')
  state.ingest({ type: 'event', event: { seq: 5, type: 'session/title', data: { title: 'Live Title' } } })
  assert.equal(state.projections.title, 'Live Title')

  // request/header updates modelSelection.lastUsed while keeping next
  state.ingest({
    type: 'event',
    event: {
      seq: 6,
      type: 'request/header',
      data: { header: { config: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' } } },
    },
  })
  assert.equal(state.projections.modelSelection.next.model, 'next-m')
  assert.deepEqual(state.projections.modelSelection.lastUsed, {
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  })

  // todo/write, goal/change, permission/preset
  const todos = [{ id: 't1', content: 'Implement fix', status: 'in_progress' }]
  state.ingest({ type: 'event', event: { seq: 7, type: 'todo/write', data: { todos } } })
  assert.deepEqual(state.projections.todos, todos)

  state.ingest({ type: 'event', event: { seq: 8, type: 'goal/change', data: { operation: 'set', goal: { objective: 'Ship v2' } } } })
  assert.deepEqual(state.projections.goal, { objective: 'Ship v2' })
  state.ingest({ type: 'event', event: { seq: 9, type: 'goal/change', data: { operation: 'clear' } } })
  assert.equal(state.projections.goal, null)

  state.ingest({ type: 'event', event: { seq: 10, type: 'permission/preset', data: { preset: 'auto-edit' } } })
  assert.deepEqual(state.projections.permissions, { currentValue: 'auto-edit' })

  // Duplicate event must not mutate projections
  state.ingest({ type: 'event', event: { seq: 5, type: 'session/title', data: { title: 'Stale Replay' } } })
  assert.equal(state.projections.title, 'Live Title')
})

test('live event ingest auto-closes matching open streaming entries on assistant/message, step/end, and turn completion', () => {
  let tick = 1000
  const state = createSessionState({ now: () => tick })
  state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a-t1-s1', turn: 1, step: 1 } })
  state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a-t1-s2', turn: 1, step: 2 } })
  state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a-t2-s1', turn: 2, step: 1 } })

  tick = 2000
  state.ingest({ type: 'event', event: { seq: 1, type: 'assistant/message', data: { turn: 1, step: 1 } } })
  assert.equal(state.streaming.get('a-t1-s1').done, true)
  assert.equal(state.streaming.get('a-t1-s1').endedAt, 2000)
  assert.equal(state.streaming.get('a-t1-s2').done, false)
  assert.equal(state.streaming.get('a-t2-s1').done, false)

  tick = 3000
  state.ingest({ type: 'event', event: { seq: 2, type: 'step/end', data: { turn: 1, step: 2 } } })
  assert.equal(state.streaming.get('a-t1-s2').done, true)
  assert.equal(state.streaming.get('a-t1-s2').endedAt, 3000)
  assert.equal(state.streaming.get('a-t2-s1').done, false)

  tick = 4000
  state.ingest({ type: 'event', event: { seq: 3, type: 'turn/end', data: {} } })
  assert.equal(state.streaming.get('a-t2-s1').done, true)
  assert.equal(state.streaming.get('a-t2-s1').endedAt, 4000)
})
