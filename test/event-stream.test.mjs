// Unit tests for the encapsulated $events stream controller (`src/event-stream.mjs`).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEventStream, normalizePendingItem } from '../src/event-stream.mjs'

const flush = async () => {
  for (let i = 0; i < 10; i += 1) {
    await new Promise(resolve => setImmediate(resolve))
  }
}

test('createEventStream encapsulates internal pending Map and listeners Set', () => {
  const events = createEventStream({ conn: {} })
  assert.equal('pending' in events, false, 'pending Map must not be exposed directly')
  assert.equal('listeners' in events, false, 'listeners Set must not be exposed directly')
  assert.equal(typeof events.listPending, 'function')
  assert.equal(typeof events.getPending, 'function')
  assert.equal(typeof events.deletePending, 'function')
  assert.equal(typeof events.syncStatePending, 'function')
  assert.equal(typeof events.clearPendingFor, 'function')
  assert.equal(typeof events.subscribe, 'function')
  assert.equal(typeof events.ensure, 'function')
  assert.equal(typeof events.start, 'function')
  assert.equal(typeof events.stop, 'function')
})

test('normalizePendingItem normalizes approval and question requests and rejects unknown kinds', () => {
  const approval = normalizePendingItem({
    eventId: 'apr-1',
    agentId: 's1',
    event: 'approval/tool',
    request: { toolName: 'bash', callId: 'c1', displayReason: { zh: '执行命令' } },
  }, 'events')
  assert.deepEqual(approval, {
    requestId: 'apr-1',
    eventId: 'apr-1',
    sessionId: 's1',
    kind: 'approval',
    event: 'approval/tool',
    toolName: 'bash',
    callId: 'c1',
    reason: '执行命令',
    request: { toolName: 'bash', callId: 'c1', displayReason: { zh: '执行命令' } },
    source: 'events',
  })

  const question = normalizePendingItem({
    id: 'q-1',
    sessionId: 's2',
    kind: 'question',
    questions: [{ id: 'q1', question: 'Pick?', options: [] }],
  }, 'state')
  assert.equal(question.requestId, 'q-1')
  assert.equal(question.kind, 'question')
  assert.equal(question.source, 'state')

  assert.equal(normalizePendingItem({ eventId: 'x', agentId: 's1', event: 'plan/review', request: {} }, 'events'), null)
  assert.equal(normalizePendingItem(null, 'events'), null)
})

test('does not auto-reconnect when there are no active subscribers', async t => {
  let opens = 0
  const waits = []
  const events = createEventStream({
    conn: {
      base: 'http://127.0.0.1:3080',
      async *openStream() {
        opens += 1
        yield { type: 'ready', clientId: 'cid-1' }
        yield { type: 'waterfall', eventId: 'ev-1', agentId: 's1', event: 'approval/tool', request: { toolName: 'bash' } }
        // EOF with no subscribers
      },
    },
    wait: ms => {
      waits.push(ms)
      return Promise.resolve()
    },
  })
  t.after(() => events.stop())

  const ensured = await events.ensure({ settleMs: 20 })
  await flush()

  assert.equal(ensured.clientId, 'cid-1')
  assert.equal(opens, 1, 'must not open a second connection without subscribers')
  assert.deepEqual(waits, [], 'must not enter backoff wait without subscribers')
  assert.equal(events.isActive(), false)
  // One-shot collected item remains readable until next ready frame
  assert.deepEqual(events.listPending('s1').map(i => i.requestId), ['ev-1'])
})

test('active subscriber clears stale clientId requests immediately on disconnect and reconnects with exponential backoff', async t => {
  let attempt = 0
  const waits = []
  let releaseWait = null
  const received = []
  const cancelled = []

  const events = createEventStream({
    conn: {
      base: 'http://127.0.0.1:3080',
      async *openStream({ signal }) {
        attempt += 1
        if (attempt === 1) {
          yield { type: 'ready', clientId: 'cid-old' }
          yield {
            type: 'waterfall',
            eventId: 'ev-old',
            agentId: 's1',
            event: 'approval/tool',
            request: { toolName: 'bash' },
          }
          return // drop connection 1
        }
        if (attempt <= 3) {
          throw new Error('ECONNRESET')
        }
        yield { type: 'ready', clientId: 'cid-new' }
        yield {
          type: 'waterfall',
          eventId: 'ev-new',
          agentId: 's1',
          event: 'approval/tool',
          request: { toolName: 'read_file' },
        }
        yield { type: 'cancel', eventId: 'ev-new' }
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      },
    },
    wait: (ms, signal) => {
      waits.push(ms)
      return new Promise(resolve => {
        releaseWait = resolve
        signal?.addEventListener('abort', resolve, { once: true })
      })
    },
  })
  t.after(() => events.stop())

  // Seed a state-sourced item to verify disconnect cleanup only removes events-sourced items for dead clientId
  events.syncStatePending('s1', [
    normalizePendingItem({ id: 'q-state', sessionId: 's1', kind: 'question', questions: [] }, 'state'),
  ])

  const unsubscribe = events.subscribe({
    sessionId: 's1',
    onWaterfall: item => received.push(item.requestId),
    onCancel: id => cancelled.push(id),
  })

  await flush()
  // Attempt 1 dropped -> ev-old tied to cid-old must be cleared immediately on disconnect!
  assert.deepEqual(received, ['ev-old'])
  assert.deepEqual(events.listPending('s1').map(i => i.requestId), ['q-state'])
  assert.equal(events.clientId(), null)
  assert.deepEqual(waits, [250])

  releaseWait(); await flush()
  assert.deepEqual(waits, [250, 500])

  releaseWait(); await flush()
  assert.deepEqual(waits, [250, 500, 1000])

  releaseWait(); await flush()
  assert.equal(events.clientId(), 'cid-new')
  assert.deepEqual(received, ['ev-old', 'ev-new'])
  assert.deepEqual(cancelled, ['ev-new'])
  assert.deepEqual(events.listPending('s1').map(i => i.requestId), ['q-state'])

  unsubscribe()
})

test('unsubscribe during backoff sleep wakes sleep and exits reconnect loop immediately', async t => {
  let attempts = 0
  const events = createEventStream({
    conn: {
      base: 'http://127.0.0.1:3080',
      async *openStream() {
        attempts += 1
        throw new Error('drop')
      },
    },
  })
  t.after(() => events.stop())

  const unsubscribe = events.subscribe({
    sessionId: 's1',
    onWaterfall: () => {},
  })
  await flush()
  assert.equal(attempts, 1)
  assert.equal(events.isActive(), true)

  const t0 = Date.now()
  unsubscribe()
  await flush()
  assert.ok(Date.now() - t0 < 150)
  assert.equal(events.isActive(), false)
  assert.equal(attempts, 1)
})

test('clearPendingFor(clientId) clears only items for that clientId and preserves state items', async t => {
  const events = createEventStream({
    conn: {
      base: 'http://127.0.0.1:3080',
      async *openStream() {
        yield { type: 'ready', clientId: 'cid-a' }
        yield { type: 'waterfall', eventId: 'ev-a', agentId: 's1', event: 'approval/tool', request: { toolName: 'bash' } }
      },
    },
  })
  t.after(() => events.stop())

  events.syncStatePending('s1', [
    normalizePendingItem({ id: 'state-1', sessionId: 's1', kind: 'question', questions: [] }, 'state'),
  ])
  await events.ensure({ settleMs: 10 })

  assert.deepEqual(events.listPending('s1').map(i => i.requestId), ['state-1', 'ev-a'])
  assert.equal(events.clearPendingFor('cid-other'), 0)
  assert.equal(events.clearPendingFor('cid-a'), 1)
  assert.deepEqual(events.listPending('s1').map(i => i.requestId), ['state-1'])
})

test('closeSignal aborts active ensure() and clears pending timers immediately', async () => {
  const ac = new AbortController()
  const events = createEventStream({
    conn: {
      base: 'http://127.0.0.1:3080',
      async *openStream({ signal }) {
        yield { type: 'ready', clientId: 'cid-close' }
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      },
    },
    closeSignal: ac.signal,
  })

  const pendingEnsure = events.ensure({ settleMs: 60_000 })
  setTimeout(() => ac.abort(), 15)
  await assert.rejects(pendingEnsure, err => err.code === 'ERR_CLIENT_CLOSED')
  assert.equal(events.isActive(), false)
})
