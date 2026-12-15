import test from 'node:test'
import assert from 'node:assert/strict'
import { createMonitorStore, MAX_MONITOR_WATCHERS } from '../src/ui/monitor-store.mjs'
import { createPending } from '../src/session/pending.mjs'

const flush = async (rounds = 16) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

test('task preview shows only the latest completed turn and expires after a minute', async t => {
  let now = 100000
  const events = [
    { type: 'turn/start', time: now - 500 },
    { type: 'assistant/message', data: { content: [{ type: 'text', text: 'Done\nwith tests' }] } },
    { type: 'turn/end', time: now },
  ]
  const store = createMonitorStore({
    rpc: async () => ({ items: [{ sessionId: 's', title: 'Worker', updatedAt: now }] }),
    panes: [{ sessionId: 's', state: { events }, extra: { running: false } }],
    now: () => now,
  })
  t.after(() => store.stop())
  await store.refreshNow()
  assert.equal(store.getRows()[0].node.resultPreview, 'Done with tests')
  events.push({ type: 'turn/start', time: now }, { type: 'turn/end', time: now })
  assert.equal(store.getRows()[0].node.resultPreview, '')
  now += 61000
  assert.equal(store.getRows()[0].node.status, 'idle')
  events.push({ type: 'turn/end', time: now, data: { reason: { kind: 'error', error: { message: 'missing key' } } } })
  assert.equal(store.getRows()[0].node.status, 'error')
  assert.equal(store.getRows()[0].node.lastError, 'missing key')
  events.push({ type: 'turn/end', time: now, data: { reason: { kind: 'cancelled' } } })
  assert.equal(store.getRows()[0].node.status, 'idle')
})

test('createMonitorStore enforces MAX_MONITOR_WATCHERS = 8, skips open panes, and never calls replayFollow', async t => {
  assert.equal(MAX_MONITOR_WATCHERS, 8)
  const openedWatchers = []
  const abortedWatchers = []
  const now = 1_000_000

  const sessions = Array.from({ length: 12 }, (_, i) => ({
    sessionId: `s-${i}`,
    title: `Session ${i}`,
    running: true,
    updatedAt: now - i * 1000,
  }))
  // s-0 is watched in an open pane -> must NOT open a duplicate live mux stream
  const openPane = {
    sessionId: 's-0',
    extra: { running: true, turnStartedAt: now - 500, lastTurnDurationMs: null },
    state: {
      projections: { contextPressure: { projectedTokens: 30_000, contextWindow: 100_000 } },
      events: [
        { seq: 1, type: 'turn/start', time: now - 500 },
        { seq: 2, type: 'tool/call', time: now - 200, data: { callId: 'c1', name: 'edit_file' } },
      ],
      streaming: new Map(),
    },
  }

  const pending = createPending()
  pending.add({
    type: 'waterfall',
    eventId: 'ev-11',
    agentId: 's-11',
    event: 'approval/request',
    request: { toolName: 'bash' },
  })

  const store = createMonitorStore({
    rpc: async method => {
      assert.equal(method, 'session/list')
      return { items: sessions }
    },
    panes: [openPane],
    pending,
    getPinnedIds: () => ['s-10'],
    followLiveSession: ({ sessionId, maxMessages, assistantStream, signal }) => {
      assert.equal(maxMessages, 30)
      assert.equal(assistantStream, false, 'live summary stream must disable assistantStream')
      openedWatchers.push(sessionId)
      return {
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'snapshot',
            projections: { contextPressure: { projectedTokens: 50_000, contextWindow: 100_000 } },
            records: [
              { event: { type: 'turn/start', time: now - 1000 } },
              { event: { type: 'tool/call', time: now - 800, data: { callId: 'tc1', name: 'read_file' } } },
            ],
          }
          await new Promise(resolve => signal.addEventListener('abort', () => {
            abortedWatchers.push(sessionId)
            resolve()
          }, { once: true }))
        },
      }
    },
    wait: async () => {},
    now: () => now,
  })
  t.after(() => store.stop())

  store.setActive(true)
  await store.start()
  await flush()

  assert.equal(store.watcherCount, 8)
  assert.equal(openedWatchers.length, 8)
  assert.equal(openedWatchers.includes('s-0'), false, 'open pane must not duplicate follow stream')
  assert.equal(openedWatchers.includes('s-11'), true, 'pending session prioritized into top 8')
  assert.equal(openedWatchers.includes('s-10'), true, 'pinned running session prioritized into top 8')

  const rows = store.getRows('')
  const openNode = rows.find(r => r.node.id === 's-0').node
  assert.equal(openNode.isWatched, true)
  assert.equal(openNode.currentTool, 'edit_file')
  assert.equal(openNode.contextPercent, 30)

  const liveNode = rows.find(r => r.node.id === 's-11').node
  assert.equal(liveNode.currentTool, 'read_file')
  assert.equal(liveNode.contextPercent, 50)

  // Deactivating store aborts non-pinned watchers while retaining pinned watcher
  store.setActive(false)
  await flush()
  assert.equal(store.watcherCount, 1)
  assert.equal(abortedWatchers.includes('s-11'), true)

  // Stopping store aborts everything
  store.stop()
  await flush()
  assert.equal(store.watcherCount, 0)
  assert.equal(abortedWatchers.includes('s-10'), true)
})

test('createMonitorStore fires onTurnEvent only on live event frames (never initial snapshot) and retains tiny summaries', async t => {
  const turnEvents = []
  let pushFrame = null
  const streamReady = new Promise(resolve => { pushFrame = resolve })
  const queue = []
  let notifyNext = null

  const store = createMonitorStore({
    rpc: async () => ({
      items: [{ sessionId: 'bg-1', title: 'Worker 1', running: true, updatedAt: 1000 }],
    }),
    openStream: opts => {
      assert.equal(opts.endpoint, 'session/follow')
      assert.equal(opts.args.request.maxMessages, 30)
      return {
        async *[Symbol.asyncIterator]() {
          // assistant-stream frames are suppressed when assistantStream: false
          yield { type: 'assistant-stream', inner: { type: 'chunk', chunk: { type: 'text-delta', text: 'noise' } } }
          // Initial snapshot contains historical turn/end & turn/error -> MUST NOT trigger onTurnEvent
          yield {
            type: 'snapshot',
            projections: { title: 'Worker 1' },
            records: [
              { event: { type: 'turn/start', time: 100 } },
              { event: { type: 'turn/end', time: 200 } },
              { event: { type: 'turn/start', time: 300 } },
              { event: { type: 'turn/error', time: 400, data: { message: 'old error' } } },
            ],
          }
          pushFrame()
          while (!opts.signal.aborted) {
            if (queue.length > 0) {
              yield queue.shift()
              continue
            }
            await new Promise(resolve => {
              notifyNext = resolve
              opts.signal.addEventListener('abort', resolve, { once: true })
            })
          }
        },
      }
    },
    onTurnEvent: ev => turnEvents.push(ev),
    wait: async () => {},
    now: () => 50_000,
  })
  t.after(() => store.stop())

  store.setActive(true)
  await store.start()
  await streamReady
  await flush()

  assert.equal(turnEvents.length, 0, 'snapshot replay must not trigger onTurnEvent')

  // Push live turn/start -> tool/call -> turn/end
  queue.push({ type: 'event', event: { type: 'turn/start', time: 10_000 } })
  queue.push({ type: 'event', event: { type: 'tool/call', time: 11_000, data: { callId: 'c1', name: 'bash' } } })
  queue.push({ type: 'event', event: { type: 'tool/result', time: 12_000, data: { callId: 'c1' } } })
  queue.push({ type: 'event', event: { type: 'turn/end', time: 25_000 } })
  notifyNext?.()
  await flush()

  assert.equal(turnEvents.length, 1)
  assert.deepEqual(turnEvents[0], {
    sessionId: 'bg-1',
    sessionTitle: 'Worker 1',
    durationMs: 15_000,
    isError: false,
    errorMessage: '',
  })

  // Push live agent/error
  queue.push({ type: 'event', event: { type: 'agent/error', time: 30_000, data: { message: 'fatal crash' } } })
  notifyNext?.()
  await flush()

  assert.equal(turnEvents.length, 2)
  assert.equal(turnEvents[1].isError, true)
  assert.equal(turnEvents[1].errorMessage, 'fatal crash')

  // getParallelSummary excludes specified session and respects cap
  const summary = store.getParallelSummary({ excludeSessionId: 'other', limit: 4 })
  assert.equal(summary.length, 1)
  assert.equal(summary[0].status, 'error')
  assert.equal(summary[0].lastError, 'fatal crash')
  assert.equal('events' in summary[0], false, 'summary must not retain transcript events')
  queue.push({ type: 'event', event: { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'missing key' } } } } })
  notifyNext?.()
  await flush()
  assert.equal(turnEvents[2].isError, true)
  assert.equal(turnEvents[2].errorMessage, 'missing key')
})

test('createMonitorStore supports refcounted setActive(bool, holderId), periodic pollTimer, and refreshNow RPC error handling', async t => {
  let rpcCount = 0
  let failRpc = false
  const store = createMonitorStore({
    rpc: async () => {
      rpcCount += 1
      if (failRpc) throw new Error('rpc down')
      return { items: [{ sessionId: 's-poll', title: 'Polled', running: false, updatedAt: Date.now() }] }
    },
    pollIntervalMs: 100,
    wait: async () => {},
  })
  t.after(() => store.stop())

  // Refcounted holders keep active=true until last holder releases
  assert.equal(store.setActive(true, 'panel-a'), true)
  assert.equal(store.setActive(true, 'panel-b'), true)
  assert.equal(store.active, true)
  assert.equal(store.setActive(false, 'panel-a'), true, 'remains active while panel-b still holds it')
  assert.equal(store.active, true)
  assert.equal(store.setActive(false, 'panel-b'), false)
  assert.equal(store.active, false)

  // Re-activate and start -> periodic pollTimer refreshes multiple times
  store.setActive(true, 'panel-a')
  await store.start()
  await new Promise(resolve => setTimeout(resolve, 260))
  assert.ok(rpcCount >= 2, `expected >= 2 polls, got ${rpcCount}`)
  assert.equal(store.error, '')

  // RPC error sets store.error and clears loading without rejecting
  failRpc = true
  await store.refreshNow()
  assert.equal(store.loading, false)
  assert.match(store.error, /rpc down/)

  // Recovery clears store.error
  failRpc = false
  await store.refreshNow()
  assert.equal(store.error, '')

  // Stop cancels pollTimer cleanly
  const countAtStop = rpcCount
  store.stop()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(rpcCount, countAtStop)
})
