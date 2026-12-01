// A pane that loses its stream has to get it back. The loop is driven with a
// fake follow and a fake clock, so the backoff cannot slow the suite down.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createPane } from '../src/ui/pane.mjs'

const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve)) }

const snapshot = () => ({
  type: 'snapshot',
  header: { id: 'session-x' },
  cursor: 2,
  hasMore: false,
  records: [{ event: { type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
})

test('a dropped stream reconnects and resumes from the last seq', async () => {
  const calls = []
  let attempt = 0
  const follow = async function* (options) {
    calls.push(options)
    attempt += 1
    if (attempt === 1) {
      // One page arrives, then the connection dies mid-stream.
      yield snapshot()
      throw new Error('ECONNRESET')
    }
    // The Host replays from throughSeq: the same page comes back once more, so
    // this also proves the seq dedupe survives a reconnect.
    yield snapshot()
    // Behave like a live stream: stay open until the pane is stopped.
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({
    sessionId: 'session-x', follow,
    rpc: async () => ({ queue: [] }),
    wait: async () => {},
    onUpdate: () => {},
  })
  pane.start()
  await flush()
  assert.equal(calls.length, 2, 'one failed attempt, one retry')
  assert.equal(calls[0].throughSeq, null, 'the first attempt starts at the top')
  assert.equal(calls[1].throughSeq, 2, 'the retry resumes after the last seq it had')
  assert.equal(pane.state.events.length, 1)
  assert.equal(pane.extra.connected, true)
  assert.equal(pane.extra.note, '', 'the reconnect note clears once the snapshot lands')
  pane.stop()
  await flush()
})

test('stopping a pane ends the pool instead of reconnecting forever', async () => {
  let attempts = 0
  const follow = async function* (options) {
    attempts += 1
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({ sessionId: 's', follow, rpc: async () => ({}), wait: async () => {} })
  pane.start()
  await flush()
  pane.stop()
  await flush()
  assert.equal(attempts, 1, 'no new attempt after stop')
})

test('retarget drops the old stream and starts a new one', async () => {
  const seen = []
  const follow = async function* (options) {
    seen.push(options.sessionId)
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({ sessionId: 'first', follow, rpc: async () => ({}), wait: async () => {} })
  pane.start()
  await flush()
  const before = pane.state
  pane.retarget('second')
  await flush()
  assert.deepEqual(seen, ['first', 'second'])
  assert.equal(pane.sessionId, 'second')
  assert.notEqual(pane.state, before, 'a retargeted pane carries a fresh state, not the old numbers')
  assert.equal(pane.state.events.length, 0)
  pane.stop()
  await flush()
})

test('loadOlder adjusts scroll by measured wrapped rows instead of raw event count', async () => {
  const pane = createPane({
    sessionId: 's-page',
    follow: async function* () {},
    rpc: async () => ({
      records: [
        { event: { seq: 1, type: 'assistant/message' } },
        { event: { seq: 2, type: 'assistant/message' } },
      ],
      hasMore: false,
    }),
  })
  pane.ingest({
    type: 'snapshot',
    header: { id: 's-page' },
    cursor: 3,
    hasMore: true,
    records: [{ event: { seq: 3, type: 'user/message' } }],
  })
  pane.scroll = 4
  await pane.loadOlder({ measureAddedRows: ({ added }) => added * 5 })
  assert.equal(pane.scroll, 14)

  // Default fallback still uses added count when measureAddedRows is omitted
  pane.state.setHasMore(true)
  await pane.loadOlder()
  assert.equal(pane.scroll, 14, 'duplicate seqs add 0 rows')
})

test('ingest trims head only when scroll === 0, invokes onTrim, and trims on return to scroll 0', () => {
  const trimmedBatches = []
  const pane = createPane({
    sessionId: 's-trim',
    follow: async function* () {},
    rpc: async () => ({}),
    maxEvents: 3,
    onTrim: seqs => trimmedBatches.push(seqs),
  })
  pane.ingest({
    type: 'snapshot',
    header: { id: 's-trim' },
    cursor: 3,
    hasMore: false,
    records: [1, 2, 3].map(seq => ({ event: { seq, type: 'user/message' } })),
  })
  assert.equal(trimmedBatches.length, 0)

  // Scrolled up: pause trimming
  pane.scroll = 5
  pane.ingest({ type: 'event', event: { seq: 4, type: 'user/message' } })
  pane.ingest({ type: 'event', event: { seq: 5, type: 'user/message' } })
  assert.equal(pane.state.events.length, 5)
  assert.equal(trimmedBatches.length, 0)

  // Returning to bottom (scroll = 0) triggers immediate trim and sets hasMore=true
  pane.scroll = 0
  assert.equal(pane.state.events.length, 3)
  assert.deepEqual(trimmedBatches, [[1, 2]])
  assert.equal(pane.state.hasMore, true)

  // Subsequent ingest at scroll === 0 trims immediately
  pane.ingest({ type: 'event', event: { seq: 6, type: 'user/message' } })
  assert.equal(pane.state.events.length, 3)
  assert.deepEqual(trimmedBatches, [[1, 2], [3]])
})

test('default sleep aborts immediately on stop() without waiting for backoff timer', async () => {
  let attempts = 0
  const pane = createPane({
    sessionId: 's-abort',
    follow: async function* () {
      attempts += 1
      throw new Error('ECONNRESET')
    },
    rpc: async () => ({}),
  })
  pane.start()
  await flush()
  assert.equal(attempts, 1)
  const t0 = Date.now()
  pane.stop()
  await flush()
  assert.ok(Date.now() - t0 < 150)
  assert.equal(attempts, 1)
})

test('loadOlder error note sanitizes control chars and clips safely with clipFlat without splitting emoji', async () => {
  const emojiError = '连接错误\x1b]2;evil\x07\n' + '👨\u200d👩\u200d👧'.repeat(20)
  const pane = createPane({
    sessionId: 's-err',
    follow: async function* () {},
    rpc: async () => { throw new Error(emojiError) },
  })
  pane.state.setHasMore(true)
  await pane.loadOlder()
  assert.equal(pane.extra.note.includes('\x1b'), false)
  assert.equal(pane.extra.note.includes('\n'), false)
  assert.ok(pane.extra.note.startsWith('载入失败：连接错误'))
  // Ensure no broken lone high/low UTF-16 surrogates
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(pane.extra.note), false)
})

test('createPane tracks turn/stream timing with clock-skew guard and resets on retarget', () => {
  let tick = 10_000
  const pane = createPane({
    sessionId: 's-timing',
    follow: async function* () {},
    rpc: async () => ({ queue: [] }),
    now: () => tick,
  })

  // Epoch-1970 event.time=1000 must NOT override local turnStartedAt=10_000
  pane.ingest({ type: 'event', event: { seq: 1, type: 'turn/start', time: 1000 } })
  assert.equal(pane.extra.running, true)
  assert.equal(pane.extra.turnStartedAt, 10_000)

  tick = 11_000
  pane.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1' } })
  tick = 12_000
  pane.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'A'.repeat(100) } } })
  assert.equal(pane.extra.streamStartedAt, 11_000)
  assert.equal(pane.extra.streamUpdatedAt, 12_000)
  assert.equal(pane.extra.streamChars, 100)

  tick = 13_000
  pane.ingest({ type: 'assistant-stream', frame: { type: 'end', attemptId: 'a1' } })
  pane.ingest({ type: 'event', event: { seq: 2, type: 'turn/end', time: 3500 } })
  assert.equal(pane.extra.running, false)
  assert.equal(pane.extra.turnStartedAt, null)
  assert.equal(pane.extra.lastTurnDurationMs, 2500)
  assert.equal(pane.extra.lastStreamRateCps, 100)

  pane.retarget('s-next')
  assert.equal(pane.extra.lastTurnDurationMs, null)
  assert.equal(pane.extra.lastStreamRateCps, null)
  assert.equal(pane.extra.streamChars, 0)
  pane.stop()
})