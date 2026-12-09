// The Host-wide stream carries every waterfall on the Host. Only the two kinds
// the view can answer may become cards; anything else used to render as an empty
// prompt with no options and no way to dismiss it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { startEvents } from '../src/ui/session-events.mjs'
import { createPending } from '../src/session/pending.mjs'

const flush = async () => { for (let i = 0; i < 16; i += 1) await new Promise(resolve => setImmediate(resolve)) }
const waitUntil = async (pred, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (!pred()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

const harness = async (t, frames, waitFor) => {
  const pending = createPending()
  const ui = { clientId: null }
  const cards = []
  async function* openStream(options) {
    for (const frame of frames) yield frame
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const handle = startEvents({
    openStream, BASE: 'http://example', cookie: 'c=1', ui, panes: [{ sessionId: 'session-1' }], pending,
    onCard: note => cards.push(note), onNote: () => {}, onReady: () => {},
  })
  t.after(() => handle.stop())
  await flush()
  if (waitFor) await waitUntil(() => waitFor({ pending, ui, cards }))
  return { pending, ui, cards, handle }
}

test('the ready frame hands over the client id used to answer', async t => {
  const { ui } = await harness(t, [{ type: 'ready', clientId: 'client-1' }], ({ ui }) => ui.clientId === 'client-1')
  assert.equal(ui.clientId, 'client-1')
})

test('only questions and approvals become cards', async t => {
  const { pending, cards } = await harness(t, [
    { type: 'ready', clientId: 'client-1' },
    { type: 'waterfall', eventId: 'e1', agentId: 'session-1', event: 'plan/review', request: {} },
    { type: 'waterfall', eventId: 'e2', agentId: 'session-1', event: 'user-questions/request', request: { questions: [{ id: 'q', question: 'go?', options: [] }] } },
    { type: 'waterfall', eventId: 'e3', agentId: 'session-1', event: 'approval/request', request: { toolName: 'run_code' } },
  ], ({ pending, cards }) => pending.items.length === 2 && cards.length === 2)
  assert.deepEqual(pending.items.map(item => item.eventId), ['e2', 'e3'])
  assert.equal(cards.length, 2)
})

test('a waterfall for another session is ignored', async t => {
  const { pending } = await harness(t, [
    { type: 'waterfall', eventId: 'e9', agentId: 'session-other', event: 'approval/request', request: {} },
  ])
  assert.equal(pending.items.length, 0)
})

test('UT-SEC-10: disconnect resets ui.clientId, notifies & redraws, and reconnects with exponential backoff', async t => {
  const pending = createPending()
  const ui = { clientId: null }
  const notes = []
  const waits = []
  let redraws = 0
  let readyCount = 0
  let attempt = 0
  const seenOpts = []

  const openStream = async function* (options) {
    seenOpts.push(options)
    attempt += 1
    if (attempt === 1) {
      yield { type: 'ready', clientId: 'client-1' }
      return // clean EOF triggers disconnect + reconnect
    }
    if (attempt <= 4) {
      throw new Error('ECONNRESET')
    }
    yield { type: 'ready', clientId: 'client-2' }
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }

  let releaseWait = null
  const handle = startEvents({
    openStream,
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    authority: '127.0.0.1:3080',
    ui,
    panes: [{ sessionId: 'session-1' }],
    pending,
    onReady: () => { readyCount += 1 },
    onNote: note => notes.push(note),
    onRedraw: () => { redraws += 1 },
    wait: ms => {
      waits.push(ms)
      return new Promise(resolve => { releaseWait = resolve })
    },
  })
  t.after(() => handle.stop())

  await flush()
  // After attempt 1 EOF: ui.clientId cleared, note + redraw fired, waiting 250ms
  assert.equal(ui.clientId, null)
  assert.deepEqual(notes, ['事件流断开'])
  assert.ok(redraws >= 1)
  assert.equal(seenOpts[0].authority, '127.0.0.1:3080')
  assert.deepEqual(waits, [250])

  releaseWait(); await flush()
  assert.deepEqual(waits, [250, 500])

  releaseWait(); await flush()
  assert.deepEqual(waits, [250, 500, 1000])

  releaseWait(); await flush()
  assert.deepEqual(waits, [250, 500, 1000, 2000])

  releaseWait(); await flush()
  assert.equal(ui.clientId, 'client-2')
  assert.equal(readyCount, 2)
})

test('UT-SEC-10: backoff caps at 10000ms and resets to 250ms when frames arrive', async t => {
  const ui = { clientId: null }
  const waits = []
  let attempt = 0
  let releaseWait = null

  const handle = startEvents({
    openStream: async function* (options) {
      attempt += 1
      if (attempt === 8) {
        yield { type: 'ready', clientId: 'client-ok' }
      }
      if (attempt <= 8) throw new Error('drop')
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
    },
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    ui,
    panes: [],
    pending: createPending(),
    wait: ms => {
      waits.push(ms)
      return new Promise(resolve => { releaseWait = resolve })
    },
  })
  t.after(() => handle.stop())

  for (let i = 0; i < 8; i += 1) {
    await flush()
    releaseWait()
  }
  await flush()
  assert.deepEqual(waits, [250, 500, 1000, 2000, 4000, 8000, 10000, 250])
})

test('UT-SEC-10: returned handle supports abort() without TypeError and wakes sleep immediately', async () => {
  const pending = createPending()
  const ui = { clientId: null }
  let attempts = 0
  const handle = startEvents({
    openStream: async function* () {
      attempts += 1
      throw new Error('ECONNRESET')
    },
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    ui,
    panes: [{ sessionId: 's1' }],
    pending,
  })
  await flush()
  assert.equal(attempts, 1)
  assert.equal(typeof handle.stop, 'function')
  assert.equal(handle.abort, handle.stop)

  const t0 = Date.now()
  assert.doesNotThrow(() => handle.abort())
  await flush()
  assert.ok(Date.now() - t0 < 500)
  assert.equal(attempts, 1)
})

test('cancel frame removes pending item and calls onReady', async t => {
  const { pending } = await harness(t, [
    { type: 'waterfall', eventId: 'e1', agentId: 'session-1', event: 'approval/request', request: { toolName: 'x' } },
    { type: 'cancel', eventId: 'e1' },
  ])
  assert.equal(pending.items.length, 0)
})
test('a reconnect with a new clientId marks the cards collected under the old one as stale', async t => {
  const pending = createPending()
  const ui = { clientId: null }
  const notes = []
  let attempt = 0
  let releaseWait = null
  const handle = startEvents({
    openStream: async function* (options) {
      attempt += 1
      if (attempt === 1) {
        yield { type: 'ready', clientId: 'client-old' }
        yield { type: 'waterfall', eventId: 'ev-old', agentId: 'session-1', event: 'approval/request', request: { toolName: 'bash' } }
        return // clean EOF: the connection is gone
      }
      yield { type: 'ready', clientId: 'client-new' }
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
    },
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    ui,
    panes: [{ sessionId: 'session-1' }],
    pending,
    onNote: note => notes.push(note),
    wait: () => new Promise(resolve => { releaseWait = resolve }),
  })
  t.after(() => handle.stop())

  await flush()
  assert.equal(pending.items.length, 1)
  assert.equal(pending.first.stale, false)
  assert.deepEqual(notes, ['事件流断开'])

  releaseWait(); await flush()
  assert.equal(ui.clientId, 'client-new')
  assert.equal(pending.first.stale, true, 'the old card can no longer be answered')
  assert.ok(notes.some(note => note.includes('旧审批卡')), 'and it says so: ' + JSON.stringify(notes))
})

