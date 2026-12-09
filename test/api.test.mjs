import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import * as api from '../src/api.mjs'
import { openStream } from '../src/connect/stream.mjs'
import { parseArgs, formatUsage, KNOWN_COMMANDS } from '../src/cli/args.mjs'
import { createPromptHistory } from '../src/ui/prompt-history.mjs'
import { abortableSleep } from '../src/connect/sleep.mjs'
import { cleanInline, normPath } from '../src/render/text-utils.mjs'

test('src/api.mjs exposes clean headless client and all 30 public module surfaces', async () => {
  const expectedExports = [
    'createClient',
    'loadConfig',
    'parseConfigText',
    'validateConfig',
    'resolveHost',
    'saveUserPreferences',
    'probeHost',
    'sampleConfig',
    'createConnectionManager',
    'createRpc',
    'openStream',
    'followSession',
    'abortableSleep',
    'createSessionState',
    'createPending',
    'formatSessionMarkdown',
    'serve',
    'readCache',
    'cacheDigest',
    'digestLine',
    'withReplay',
    'readReplayFrames',
    'inspectServeStatus',
    'stopServeProcess',
    'openSession',
    'createTheme',
    'createKeymap',
    'createDetails',
    'createPromptHistory',
    'runDoctor',
  ]
  assert.equal(Object.keys(api).length, expectedExports.length)
  for (const sym of expectedExports) {
    assert.equal(typeof api[sym], 'function', 'missing export: ' + sym)
  }

  let closed = false
  let inited = false
  const rpcCalls = []
  // No cache in this mock, so the live stream and the replay stream are the same
  // generator. Both names have to exist: replay:false is a requirement now, and
  // a connection that cannot serve it errors instead of silently replaying.
  const followFrames = async function* ({ signal }) {
    yield {
      type: 'snapshot',
      header: { id: 's1', cwd: 'D:/proj' },
      projections: { values: { title: 'API 导出测试' } },
      cursor: 1,
      hasMore: false,
      records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
    }
    if (signal?.aborted) return
  }
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    authority: '127.0.0.1:3080',
    cookie: 'c=1',
    async init() { inited = true },
    async checkStatus() { return { status: 'connected', base: this.base } },
    async rpc(method, args) {
      rpcCalls.push({ method, args })
      if (method === 'session/list') {
        return {
          items: [
            { sessionId: 's1', origin: 'user' },
            { sessionId: 'sub1', origin: 'subagent' },
          ],
        }
      }
      if (method === 'session/create') return { sessionId: 's-new' }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    followSession: followFrames,
    replayFollow: followFrames,
    close() { closed = true },
  }

  const client = api.createClient({ connectionManager: mockConn })
  const st = await client.connect()
  assert.equal(inited, true)
  assert.equal(st.status, 'connected')

  const sessions = await client.listSessions()
  assert.deepEqual(sessions.map(s => s.sessionId), ['s1'])
  const allSessions = await client.listSessions({ includeSubagents: true })
  assert.equal(allSessions.length, 2)

  const created = await client.createSession({ cwd: 'D:/ws' })
  assert.equal(created.sessionId, 's-new')

  await client.sendPrompt('s1', 'hello world', { mode: 'steer' })
  const promptCall = rpcCalls.find(c => c.method === 'session/prompt')
  assert.equal(promptCall.args.request.mode, 'steer')
  assert.equal(promptCall.args.request.content[0].text, 'hello world')

  const md = await client.exportMarkdown('s1')
  assert.match(md, /# API 导出测试/)
  assert.match(md, /## 用户/)

  client.close()
  assert.equal(closed, true)
})

test('cli/args.mjs parses flags, positional commands, -- separator, and formats usage', () => {
  const parsed = parseArgs(['send', 's1', 'hi', '--steer', '--out=out.md', '--', '--literal'])
  assert.deepEqual(parsed.positional, ['send', 's1', 'hi', '--literal'])
  assert.equal(parsed.hasFlag('--steer'), true)
  assert.equal(parsed.flag('--out'), 'out.md')
  assert.ok(KNOWN_COMMANDS.has('export') && KNOWN_COMMANDS.has('send'))

  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
  assert.throws(() => parseArgs(['--json=1']), /布尔参数/)
  assert.throws(() => parseArgs(['--host']), /缺少值/)

  const lines = formatUsage('0.2.0', 'http://127.0.0.1:3080\x1b[31m')
  assert.ok(lines.some(l => l.includes('dsh-trail 0.2.0')))
  assert.ok(lines.some(l => l.includes('当前 Host：http://127.0.0.1:3080') && !l.includes('\x1b[')))
})

test('createPromptHistory deduplicates consecutive items, preserves draft, and respects max limit', () => {
  const hist = createPromptHistory({ max: 2 })
  assert.equal(hist.prev('draft'), null)
  hist.record('   ')
  hist.record('first')
  hist.record('first')
  hist.record('second')
  hist.record('third')
  assert.deepEqual(hist.entries(), ['second', 'third'])

  assert.equal(hist.prev('my draft'), 'third')
  assert.equal(hist.prev('third'), 'second')
  assert.equal(hist.prev('second'), null)
  assert.equal(hist.next(), 'third')
  assert.equal(hist.next(), 'my draft')
  assert.equal(hist.next(), null)
})

test('abortableSleep resolves immediately on aborted signal and wakes early on abort()', async () => {
  const preAborted = new AbortController()
  preAborted.abort()
  await abortableSleep(5000, preAborted.signal)

  const ac = new AbortController()
  const t0 = Date.now()
  setTimeout(() => ac.abort(), 15)
  await abortableSleep(5000, ac.signal)
  assert.ok(Date.now() - t0 < 1000)

  await abortableSleep(5)
})

test('text-utils cleanInline and normPath normalize control sequences and paths', () => {
  assert.equal(cleanInline('  hi\x1b[31m\r\n  world  '), 'hi world')
  assert.equal(cleanInline('', 'fallback'), 'fallback')
  assert.equal(normPath('D:\\Work\\Proj///'), 'd:\\work\\proj')
})

const waitForAbort = signal => (
  signal?.aborted
    ? Promise.resolve()
    : new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
)

test('createClient close() calls cleanup(), aborts active streams/RPCs, and guards post-close calls', async () => {
  let cleaned = 0
  let streamAborted = false
  let rpcSignalRef = null
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    authority: '127.0.0.1:3080',
    cookie: 'c=1',
    async init() {},
    async checkStatus() { return { state: 'connected', base: this.base } },
    rpc(method, args, signal) {
      rpcSignalRef = signal
      return new Promise(() => {})
    },
    async *followSession({ signal }) {
      signal.addEventListener('abort', () => { streamAborted = true }, { once: true })
      yield { type: 'snapshot', cursor: 1, records: [] }
      await waitForAbort(signal)
    },
    cleanup() { cleaned += 1 },
  }

  const client = api.createClient({ connectionManager: mockConn })
  const pendingRpc = client.rpc('session/list', {})
  const iter = client.watchSession('s1')
  const first = await iter.next()
  assert.equal(first.value.kind, 'snapshot')

  const closePromise = client.close()
  assert.equal(cleaned, 1)
  assert.equal(streamAborted, true)
  assert.equal(rpcSignalRef?.aborted, true)
  await closePromise
  await client.close()
  assert.equal(cleaned, 1)

  await assert.rejects(pendingRpc, err => err.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(client.rpc('session/list'), err => err.code === 'ERR_CLIENT_CLOSED')
  assert.throws(() => client.watchSession('s1'), err => err.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(client.listPending('s1'), err => err.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(client.promptAndWait('s1', 'hi'), err => err.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(client.exportMarkdown('s1'), err => err.code === 'ERR_CLIENT_CLOSED')
})

test('createClient rpc() validates method, forwards signal, and honors pre-aborted signals', async () => {
  const seen = []
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { state: 'connected' } },
    async rpc(method, args, signal) {
      seen.push({ method, args, signal })
      return { ok: true, aborted: signal.aborted }
    },
    async *followSession() {},
  }
  const client = api.createClient({ connectionManager: mockConn })
  await assert.rejects(client.rpc(''), TypeError)

  const ac = new AbortController()
  const res = await client.cancelSession('s1', { signal: ac.signal })
  assert.equal(res.ok, true)
  assert.equal(seen[0].method, 'session/cancel')
  assert.equal(seen[0].signal.aborted, false)

  const pre = new AbortController()
  pre.abort('stop')
  await assert.rejects(client.rpc('session/list', {}, pre.signal), err => err.name === 'AbortError' && err.code === 'ABORT_ERR')
  await client.close()
})

test('createClient watchSession() normalizes frames, deduplicates seq, filters throughSeq, and aborts on early break/.return()', async () => {
  const followCalls = []
  let abortedOnBreak = false
  let abortedOnReturn = false

  const mockConn = {
    base: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    async init() {},
    async checkStatus() { return { state: 'connected' } },
    async rpc() { return {} },
    async *followSession(opts) {
      followCalls.push(opts)
      if (opts.sessionId === 's-break') {
        opts.signal.addEventListener('abort', () => { abortedOnBreak = true }, { once: true })
        yield {
          type: 'snapshot',
          cursor: 5,
          hasMore: false,
          header: { id: 's-break' },
          projections: { values: { title: 'Watch' } },
          records: [{ event: { seq: 5, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
        }
        yield { type: 'event', seq: 5, event: { seq: 5, type: 'user/message', data: {} } } // dup seq 5
        yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', turn: 1, step: 1, chunk: { type: 'text-delta', text: 'hel' } } }
        yield { type: 'event', seq: 6, event: { seq: 6, type: 'assistant/message', data: { content: [{ type: 'text', text: 'hello' }] } } }
        yield { type: 'custom-frame', foo: 'bar' }
        await waitForAbort(opts.signal)
        return
      }
      opts.signal.addEventListener('abort', () => { abortedOnReturn = true }, { once: true })
      yield { type: 'snapshot', cursor: 10, records: [] }
      await waitForAbort(opts.signal)
    },
  }

  const client = api.createClient({ connectionManager: mockConn })
  assert.throws(() => client.watchSession(''), TypeError)
  assert.throws(() => client.watchSession('s1', { maxMessages: -1 }), RangeError)
  assert.throws(() => client.watchSession('s1', { throughSeq: -2 }), RangeError)

  const collected = []
  for await (const ev of client.watchSession('s-break', { throughSeq: 4, maxMessages: 50, assistantStream: true })) {
    collected.push(ev)
    if (ev.kind === 'unknown') break
  }
  assert.equal(abortedOnBreak, true)
  assert.equal(followCalls[0].throughSeq, 4)
  assert.equal(followCalls[0].assistantStream, true)
  assert.deepEqual(collected.map(c => c.kind), ['snapshot', 'assistant-stream', 'event', 'unknown'])
  assert.equal(collected[1].textDelta, 'hel')
  assert.equal(collected[2].seq, 6)

  // Calling .return() while awaiting a quiet stream aborts immediately
  const iter = client.watchSession('s-quiet', { includeSnapshot: false })
  const nextPromise = iter.next()
  await new Promise(r => setTimeout(r, 15))
  const ret = await iter.return()
  assert.equal(ret.done, true)
  assert.equal(abortedOnReturn, true)
  const settledNext = await nextPromise
  assert.equal(settledNext.done, true)
  await client.close()
})

test('createClient listPending() and respondPending() merge streams/state, validate inputs, and dispatch $events/result', async () => {
  const rpcCalls = []
  const streamCalls = []
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    authority: '127.0.0.1:3080',
    cookie: 'dsh=1',
    async init() {},
    async checkStatus() { return { state: 'connected' } },
    async rpc(method, args) {
      rpcCalls.push({ method, args })
      if (method === 'session/state') {
        return {
          cursor: 3,
          pendingInput: [
            {
              eventId: 'q-state-1',
              event: 'user-questions/request',
              request: { questions: [{ id: 'q1', question: 'Pick one', options: [{ label: 'A' }] }] },
            },
          ],
        }
      }
      if (method === '$events/result') return { accepted: true }
      return {}
    },
    async *openStream(opts) {
      streamCalls.push(opts)
      yield { type: 'ready', clientId: 'client-42' }
      yield {
        type: 'waterfall',
        eventId: 'apr-1',
        agentId: 's1',
        event: 'approval/tool',
        request: { toolName: 'bash', callId: 'c1', displayReason: { zh: '执行命令' } },
      }
      yield {
        type: 'waterfall',
        eventId: 'apr-other',
        agentId: 's-other',
        event: 'approval/tool',
        request: { toolName: 'bash' },
      }
    },
    async *followSession() {},
  }

  const client = api.createClient({ connectionManager: mockConn })
  const list = await client.listPending('s1', { settleMs: 10 })
  assert.equal(streamCalls.length, 1)
  assert.equal(streamCalls[0].base, 'http://127.0.0.1:3080')
  assert.equal(streamCalls[0].cookie, 'dsh=1')
  assert.equal(streamCalls[0].authority, '127.0.0.1:3080')
  assert.equal(streamCalls[0].endpoint, '$events')

  assert.equal(list.length, 2)
  assert.equal(list[0].requestId, 'apr-1')
  assert.equal(list[0].kind, 'approval')
  assert.equal(list[0].toolName, 'bash')
  assert.equal(list[1].requestId, 'q-state-1')
  assert.equal(list[1].kind, 'question')

  // Validation errors
  await assert.rejects(client.respondPending('', 'apr-1', 'allowed-once'), TypeError)
  await assert.rejects(client.respondPending('s1', '', 'allowed-once'), TypeError)
  await assert.rejects(client.respondPending('s1', 'apr-1', 'invalid-str'), err => err.code === 'ERR_INVALID_RESPONSE')
  await assert.rejects(client.respondPending('s1', 'apr-1', { answers: [{ id: 'q1', selected: ['A'] }] }), err => err.code === 'ERR_INVALID_RESPONSE')
  await assert.rejects(client.respondPending('s1', 'apr-other', 'allowed-once'), err => err.code === 'ERR_SESSION_MISMATCH')

  // Approval dispatch
  const aprRes = await client.respondPending('s1', 'apr-1', 'allowed-once')
  assert.equal(aprRes.ok, true)
  assert.equal(aprRes.clientId, 'client-42')
  assert.deepEqual(rpcCalls.at(-1), {
    method: '$events/result',
    args: { clientId: 'client-42', eventId: 'apr-1', outcome: { kind: 'result', value: 'allowed-once' } },
  })

  // Question dispatch
  const qRes = await client.respondPending('s1', 'q-state-1', { answers: [{ id: 'q1', selected: ['A'] }] })
  assert.equal(qRes.ok, true)
  assert.deepEqual(rpcCalls.at(-1), {
    method: '$events/result',
    args: { clientId: 'client-42', eventId: 'q-state-1', outcome: { kind: 'result', value: { answers: [{ id: 'q1', selected: ['A'] }] } } },
  })

  // Graceful fallback when openStream is absent
  const noStreamClient = api.createClient({
    connectionManager: {
      base: 'http://127.0.0.1:3080',
      async init() {},
      async checkStatus() { return { state: 'connected' } },
      async rpc(method) {
        if (method === 'session/state') {
          return { pendingInput: [{ id: 'apr-2', kind: 'approval', toolName: 'edit' }] }
        }
        return { ok: true }
      },
      async *followSession() {},
    },
  })
  const fallbackList = await noStreamClient.listPending('s1')
  assert.equal(fallbackList.length, 1)
  assert.equal(fallbackList[0].requestId, 'apr-2')
  await assert.rejects(noStreamClient.respondPending('s1', 'apr-2', 'rejected'), err => err.code === 'ERR_NO_EVENTS_CLIENT')
  const withExplicitClientId = await noStreamClient.respondPending('s1', 'apr-2', { kind: 'next' }, { clientId: 'cid-9' })
  assert.equal(withExplicitClientId.outcome.kind, 'next')

  await client.close()
  await noStreamClient.close()
})

test('createClient promptAndWait() handles completion, error, timeout, AbortSignal, and pending behaviors', async () => {
  // 1. Happy path + snapshot-before-prompt + assistant-stream + stats
  let scenario = 'happy'
  let cancelCount = 0
  const eventPushers = []
  const waterfallPushers = []
  const pushWaterfall = frame => {
    for (const push of waterfallPushers) push(frame)
  }

  const makeMockConn = () => ({
    base: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    async init() {},
    async checkStatus() { return { state: 'connected' } },
    async rpc(method, args) {
      if (method === 'session/state') {
        if (scenario === 'wasRunning') return { cursor: 10, running: true, turn: 1, pendingInput: [] }
        return { cursor: 5, running: false, pendingInput: [] }
      }
      if (method === 'session/cancel') {
        cancelCount += 1
        return { cancelled: true }
      }
      if (method === '$events/result') return { ok: true }
      if (method === 'session/prompt') {
        if (scenario === 'pendingReturn' || scenario === 'pendingReject' || scenario === 'pendingCallback') {
          setTimeout(() => {
            pushWaterfall({
              type: 'waterfall',
              eventId: `ev-${scenario}`,
              agentId: 's1',
              event: 'approval/tool',
              request: { toolName: 'write' },
            })
          }, 5)
        }
        if (scenario === 'delayedSnapshot') {
          setTimeout(() => {
            for (const push of eventPushers) {
              push({ type: 'snapshot', cursor: 5, records: [] })
              push({ type: 'event', seq: 6, event: { seq: 6, type: 'assistant/message', data: { content: [{ type: 'text', text: 'late snapshot ok' }] } } })
              push({ type: 'event', seq: 7, event: { seq: 7, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } })
            }
          }, 10)
        }
        return { accepted: true }
      }
      return {}
    },
    async *openStream({ signal }) {
      yield { type: 'ready', clientId: 'c-1' }
      const queue = []
      let wake = null
      waterfallPushers.push(frame => { queue.push(frame); if (wake) { const w = wake; wake = null; w() } })
      while (!signal.aborted) {
        if (queue.length > 0) {
          yield queue.shift()
          continue
        }
        await new Promise(resolve => {
          wake = resolve
          signal.addEventListener('abort', resolve, { once: true })
        })
      }
    },
    async *followSession({ signal }) {
      if (scenario === 'delayedSnapshot') {
        const queue = []
        let wake = null
        eventPushers.push(frame => { queue.push(frame); if (wake) { const w = wake; wake = null; w() } })
        while (!signal.aborted) {
          if (queue.length > 0) {
            yield queue.shift()
            continue
          }
          await new Promise(resolve => {
            wake = resolve
            signal.addEventListener('abort', resolve, { once: true })
          })
        }
        return
      }

      yield {
        type: 'snapshot',
        cursor: 5,
        records: [
          { event: { seq: 5, type: 'turn/end', data: { turn: 0, reason: { kind: 'completed' } } } },
        ],
      }

      if (scenario === 'timeout' || scenario === 'abort') {
        await waitForAbort(signal)
        return
      }

      await new Promise(r => setTimeout(r, 15))
      if (signal.aborted) return
      if (scenario === 'happy') {
        yield { type: 'event', seq: 6, event: { seq: 6, type: 'turn/start', data: { turn: 2 } } }
        yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', turn: 2, step: 1, chunk: { type: 'text-delta', text: 'stream ' } } }
        yield { type: 'event', seq: 7, event: { seq: 7, type: 'tool/call', data: { name: 'read_file' } } }
        yield {
          type: 'event',
          seq: 8,
          event: {
            seq: 8,
            type: 'assistant/message',
            data: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'text', text: 'final answer' }] },
          },
        }
        yield { type: 'event', seq: 9, event: { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } }
      } else if (scenario === 'error') {
        yield { type: 'event', seq: 6, event: { seq: 6, type: 'turn/end', data: { turn: 3, reason: { kind: 'error', error: { message: 'model error', code: 'E_MODEL' } } } } }
      } else if (scenario === 'wasRunning') {
        // Prior turn 1 finishes first, should NOT prematurely settle turn 2
        yield { type: 'event', seq: 11, event: { seq: 11, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }
        yield { type: 'event', seq: 12, event: { seq: 12, type: 'turn/start', data: { turn: 2 } } }
        yield { type: 'event', seq: 13, event: { seq: 13, type: 'assistant/message', data: { content: [{ type: 'text', text: 'second turn' }] } } }
        yield { type: 'event', seq: 14, event: { seq: 14, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } }
      } else if (scenario === 'pendingCallback') {
        await new Promise(r => setTimeout(r, 30))
        yield { type: 'event', seq: 6, event: { seq: 6, type: 'assistant/message', data: { content: [{ type: 'text', text: 'after approval' }] } } }
        yield { type: 'event', seq: 7, event: { seq: 7, type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } } }
      } else {
        await waitForAbort(signal)
      }
    },
  })

  const client = api.createClient({ connectionManager: makeMockConn() })
  const resHappy = await client.promptAndWait('s1', 'hi')
  assert.equal(resHappy.status, 'completed')
  assert.equal(resHappy.text, 'final answer')
  assert.equal(resHappy.reasoning, 'thinking')
  assert.equal(resHappy.turn, 2)
  assert.equal(resHappy.seq, 9)
  assert.equal(resHappy.stats.toolCalls, 1)
  assert.equal(resHappy.stats.deltas, 1)

  scenario = 'error'
  const resErr = await client.promptAndWait('s1', 'fail me')
  assert.equal(resErr.status, 'error')
  assert.equal(resErr.error, 'model error')

  scenario = 'wasRunning'
  const resQueue = await client.promptAndWait('s1', 'queued prompt')
  assert.equal(resQueue.status, 'completed')
  assert.equal(resQueue.text, 'second turn')
  assert.equal(resQueue.turn, 2)

  scenario = 'timeout'
  const resTimeout = await client.promptAndWait('s1', 'slow', { timeoutMs: 30, cancelOnTimeout: true })
  assert.equal(resTimeout.status, 'timed_out')
  assert.equal(cancelCount, 1)

  scenario = 'abort'
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 25)
  const resAbort = await client.promptAndWait('s1', 'cancel me', { signal: ac.signal, cancelOnAbort: true })
  assert.equal(resAbort.status, 'cancelled')
  assert.equal(cancelCount, 2)

  scenario = 'pendingReturn'
  const resPendReturn = await client.promptAndWait('s1', 'needs approval', { pendingBehavior: 'return' })
  assert.equal(resPendReturn.status, 'pending')
  assert.equal(resPendReturn.pending.requestId, 'ev-pendingReturn')

  scenario = 'pendingReject'
  await assert.rejects(
    client.promptAndWait('s1', 'needs approval', { pendingBehavior: 'reject' }),
    err => err.code === 'ERR_PENDING_INPUT',
  )

  scenario = 'pendingCallback'
  let cbItem = null
  const resPendCb = await client.promptAndWait('s1', 'approve via cb', {
    onPending: async item => {
      cbItem = item
      return 'allowed-once'
    },
  })
  assert.equal(cbItem.requestId, 'ev-pendingCallback')
  assert.equal(resPendCb.status, 'completed')
  assert.equal(resPendCb.text, 'after approval')

  scenario = 'delayedSnapshot'
  const resDelayed = await client.promptAndWait('s1', 'wait fallback', { snapshotFallbackMs: 25 })
  assert.equal(resDelayed.status, 'completed')
  assert.equal(resDelayed.text, 'late snapshot ok')

  await client.close()
})

test('promptAndWait() settles a pre-aborted signal with a complete zeroed stats object and sends nothing', async () => {
  const rpcCalls = []
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) { rpcCalls.push(method); return {} },
    async *followSession() {
      throw new Error('a pre-aborted prompt must not open a stream')
    },
  }
  const client = api.createClient({ connectionManager: mockConn })
  const ac = new AbortController()
  ac.abort('already aborted')

  const res = await client.promptAndWait('s1', 'never sent', { signal: ac.signal, cancelOnAbort: true })

  assert.equal(res.status, 'cancelled')
  assert.equal(res.sessionId, 's1')
  assert.equal(typeof res.requestId, 'string')
  assert.ok(res.requestId.length > 0)
  assert.equal(res.text, '')
  assert.equal(res.reasoning, '')
  assert.equal(res.turn, null)
  assert.equal(res.seq, null)
  // A cancelled call still returns the shape its callers destructure: all four
  // counters present and zero, durationMs measured from the call itself.
  assert.deepEqual(Object.keys(res.stats).sort(), ['deltas', 'durationMs', 'events', 'steps', 'toolCalls'])
  assert.deepEqual(
    { events: res.stats.events, toolCalls: res.stats.toolCalls, steps: res.stats.steps, deltas: res.stats.deltas },
    { events: 0, toolCalls: 0, steps: 0, deltas: 0 },
  )
  assert.equal(typeof res.stats.durationMs, 'number')
  // An already-aborted signal returns before any work starts, so the stat has to
  // stay near zero. `>= 0` alone is true by construction (statsOf clamps it).
  assert.ok(res.stats.durationMs < 1000, 'a pre-aborted prompt must not spend time on stats')
  assert.deepEqual(rpcCalls, [], 'nothing may reach the host')
  await client.close()
})

test('createClient exportMarkdown() supports exportedAt/signal and rejects with ERR_NO_SNAPSHOT if no snapshot', async () => {
  let mode = 'no-snapshot'
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { state: 'connected' } },
    async rpc() { return {} },
    async *followSession() {
      if (mode === 'no-snapshot') {
        yield { type: 'event', seq: 1, event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'partial' }] } } }
        return
      }
      yield {
        type: 'snapshot',
        header: { id: 's1', title: 'Exported' },
        cursor: 1,
        records: [
          { event: { seq: 1, type: 'tool/call', data: { name: 'bash', arguments: { cmd: 'ls' } } } },
        ],
      }
    },
  }
  const client = api.createClient({ connectionManager: mockConn })
  await assert.rejects(client.exportMarkdown('s1'), err => err.code === 'ERR_NO_SNAPSHOT')

  mode = 'ok'
  const md = await client.exportMarkdown('s1', {
    includeTools: true,
    exportedAt: new Date('2026-05-01T12:00:00Z'),
  })
  assert.match(md, /# Exported/)
  assert.match(md, /2026-05-01T12:00:00\.000Z/)
  assert.match(md, /工具调用 `bash`/)

  const pre = new AbortController()
  pre.abort()
  await assert.rejects(client.exportMarkdown('s1', { signal: pre.signal }), err => err.name === 'AbortError')
  await client.close()
})

test('promptAndWait() queued-turn isolation prevents prior turn text/stats leak and false settlement with or without preState.turn', async () => {
  for (const includePreTurn of [true, false]) {
    const mockConn = {
      base: 'http://127.0.0.1:3080',
      async init() {},
      async checkStatus() { return { status: 'connected' } },
      async rpc(method) {
        if (method === 'session/state') {
          return includePreTurn
            ? { cursor: 2, running: true, turn: 1, pendingInput: [] }
            : { cursor: 2, running: true, pendingInput: [] }
        }
        if (method === 'session/prompt') return { accepted: true }
        return {}
      },
      async *followSession() {
        yield { type: 'snapshot', cursor: 2, records: [] }
        await new Promise(r => setTimeout(r, 10))
        // Prior turn continues emitting stream deltas, tool calls, reasoning, text, and turn/end
        yield { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a0', turn: 1, step: 1 } }
        yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a0', turn: 1, step: 1, chunk: { type: 'text-delta', text: 'PRIOR_DELTA ' } } }
        yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a0', turn: 1, step: 1, chunk: { type: 'reasoning-delta', text: 'PRIOR_REASON ' } } }
        yield { type: 'event', seq: 3, event: { seq: 3, type: 'tool/call', data: { turn: 1, name: 'bash' } } }
        yield {
          type: 'event',
          seq: 4,
          event: {
            seq: 4,
            type: 'assistant/message',
            data: { turn: 1, content: [{ type: 'reasoning', text: 'PRIOR_REASONING' }, { type: 'text', text: 'PRIOR_TURN_TEXT' }] },
          },
        }
        yield { type: 'event', seq: 5, event: { seq: 5, type: 'user/message', data: { requestId: 'other-user-req', role: 'user', content: [{ type: 'text', text: 'other' }] } } }
        yield { type: 'event', seq: 6, event: { seq: 6, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }

        // Queued Turn 2 starts and completes
        yield { type: 'event', seq: 7, event: { seq: 7, type: 'turn/start', data: { turn: 2 } } }
        yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', turn: 2, step: 1, chunk: { type: 'text-delta', text: 'QUEUED_DELTA' } } }
        yield {
          type: 'event',
          seq: 8,
          event: {
            seq: 8,
            type: 'assistant/message',
            data: { turn: 2, content: [{ type: 'reasoning', text: 'QUEUED_REASONING' }, { type: 'text', text: 'QUEUED_TURN_TEXT' }] },
          },
        }
        yield { type: 'event', seq: 9, event: { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } }
      },
    }

    const client = api.createClient({ connectionManager: mockConn })
    const res = await client.promptAndWait('s1', 'queued msg', { mode: 'queue', requestId: 'req-q-1' })
    assert.equal(res.status, 'completed')
    assert.equal(res.text, 'QUEUED_TURN_TEXT')
    assert.equal(res.reasoning, 'QUEUED_REASONING')
    assert.equal(res.turn, 2)
    assert.equal(res.seq, 9)
    assert.equal(res.stats.toolCalls, 0)
    assert.equal(res.stats.deltas, 1)
    assert.equal(res.stats.steps, 1)
    assert.equal(res.stats.events, 3)
    await client.close()
  }
})

test('promptAndWait() delayed snapshot with preCursor == null skips historical records but processes post-prompt turn', async () => {
  for (const stateBehavior of ['noCursor', 'stateFails']) {
    let pushFrame = null
    const mockConn = {
      base: 'http://127.0.0.1:3080',
      async init() {},
      async checkStatus() { return { status: 'connected' } },
      async rpc(method) {
        if (method === 'session/state') {
          if (stateBehavior === 'stateFails') throw new Error('transient state error')
          return { running: false, pendingInput: [] }
        }
        if (method === 'session/prompt') {
          setTimeout(() => {
            // Delayed snapshot arrives AFTER snapshotFallbackMs with historical turn 1 records
            pushFrame({
              type: 'snapshot',
              cursor: 5,
              records: [
                { event: { seq: 4, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: 'OLD_TEXT' }] } } },
                { event: { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } },
              ],
            })
            // Live events for turn 2 arrive afterward
            pushFrame({
              type: 'event',
              seq: 6,
              event: { seq: 6, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'NEW_TEXT' }] } },
            })
            pushFrame({
              type: 'event',
              seq: 7,
              event: { seq: 7, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
            })
          }, 35)
          return { accepted: true }
        }
        return {}
      },
      async *followSession({ signal }) {
        const queue = []
        let wake = null
        pushFrame = frame => { queue.push(frame); if (wake) { const w = wake; wake = null; w() } }
        while (!signal.aborted) {
          if (queue.length > 0) {
            yield queue.shift()
            continue
          }
          await new Promise(resolve => {
            wake = resolve
            signal.addEventListener('abort', resolve, { once: true })
          })
        }
      },
    }

    const client = api.createClient({ connectionManager: mockConn })
    const res = await client.promptAndWait('s1', 'hi', { snapshotFallbackMs: 15 })
    assert.equal(res.status, 'completed')
    assert.equal(res.text, 'NEW_TEXT')
    assert.equal(res.turn, 2)
    assert.equal(res.seq, 7)
    await client.close()
  }

  // Also verify delayed snapshot with preCursor == null that genuinely captures our own requestId turn settles cleanly
  const mockCaptured = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { running: false }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    async *followSession({ signal }) {
      await new Promise(r => setTimeout(r, 30))
      if (signal.aborted) return
      yield {
        type: 'snapshot',
        cursor: 8,
        records: [
          { event: { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } },
          { event: { seq: 6, type: 'user/message', data: { requestId: 'req-captured', role: 'user', content: [{ type: 'text', text: 'hi' }] } } },
          { event: { seq: 7, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'CAPTURED_TEXT' }] } } },
          { event: { seq: 8, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } },
        ],
      }
    },
  }
  const client2 = api.createClient({ connectionManager: mockCaptured })
  const res2 = await client2.promptAndWait('s1', 'hi', { requestId: 'req-captured', snapshotFallbackMs: 10 })
  assert.equal(res2.status, 'completed')
  assert.equal(res2.text, 'CAPTURED_TEXT')
  assert.equal(res2.turn, 2)
  await client2.close()
})

test('listPending() prunes stale source:state items when session/state clears pendingInput', async () => {
  let stateItems = [
    { eventId: 'p-stale', event: 'approval/request', toolName: 'bash' },
  ]
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { cursor: 1, pendingInput: stateItems }
      return {}
    },
    async *openStream() {
      yield { type: 'ready', clientId: 'cid-prune' }
      yield {
        type: 'waterfall',
        eventId: 'p-events-live',
        agentId: 's1',
        event: 'approval/tool',
        request: { toolName: 'edit' },
      }
    },
    async *followSession() {},
  }

  const client = api.createClient({ connectionManager: mockConn })
  const first = await client.listPending('s1', { settleMs: 10 })
  assert.deepEqual(first.map(x => x.requestId).sort(), ['p-events-live', 'p-stale'])

  // Host resolves p-stale externally without sending $events cancel
  stateItems = []
  const second = await client.listPending('s1', { settleMs: 10 })
  assert.deepEqual(second.map(x => x.requestId), ['p-events-live'])

  // If includeState is false, cached state item wouldn't have been re-added; once pruned, stays gone
  const onlyStateClient = api.createClient({
    connectionManager: {
      base: 'http://127.0.0.1:3080',
      async init() {},
      async checkStatus() { return { status: 'connected' } },
      async rpc(method) {
        if (method === 'session/state') return { pendingInput: stateItems }
        return {}
      },
      async *followSession() {},
    },
  })
  stateItems = [{ eventId: 'p-only-state', event: 'approval/request', toolName: 'bash' }]
  assert.equal((await onlyStateClient.listPending('s1')).length, 1)
  stateItems = []
  assert.deepEqual(await onlyStateClient.listPending('s1'), [])

  await client.close()
  await onlyStateClient.close()
})

test('promptAndWait() immediate stream EOF rejects with ERR_STREAM_ENDED without waiting snapshotFallbackMs or calling session/prompt', async () => {
  let promptCalls = 0
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { cursor: 1, running: false }
      if (method === 'session/prompt') {
        promptCalls += 1
        return { accepted: true }
      }
      return {}
    },
    async *followSession() {},
  }

  const client = api.createClient({ connectionManager: mockConn })
  const t0 = Date.now()
  await assert.rejects(
    client.promptAndWait('s1', 'hello', { snapshotFallbackMs: 500 }),
    err => err.code === 'ERR_STREAM_ENDED',
  )
  const elapsed = Date.now() - t0
  assert.equal(promptCalls, 0)
  assert.ok(elapsed < 200, `expected immediate rejection, took ${elapsed}ms`)
  await client.close()
})

test('concurrent client.close() calls await the same async teardown completion', async () => {
  let closeCalls = 0
  let resolveTeardown
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc() { return {} },
    async *followSession() {},
    close() {
      closeCalls += 1
      return new Promise(resolve => { resolveTeardown = resolve })
    },
  }

  const client = api.createClient({ connectionManager: mockConn })
  let firstDone = false
  let secondDone = false
  const p1 = client.close().then(() => { firstDone = true })
  const p2 = client.close().then(() => { secondDone = true })
  await new Promise(r => setTimeout(r, 15))
  assert.equal(closeCalls, 1)
  assert.equal(firstDone, false)
  assert.equal(secondDone, false)

  resolveTeardown()
  await Promise.all([p1, p2])
  assert.equal(firstDone, true)
  assert.equal(secondDone, true)
})

test('promptAndWait() matches 2nd+ entry in agent/inbox/spliced.data.inserted[] for queued turns and delayed snapshots, while preserving single-ID exclusion and same-turn turn/start guard', async () => {
  // 1. Queued mode without preState.turn: single other-ID splice is ignored, multi-entry batch splice with own requestId at 2nd position succeeds
  const queueConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { cursor: 2, running: true, pendingInput: [] }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    async *followSession() {
      yield { type: 'snapshot', cursor: 2, records: [] }
      await new Promise(r => setTimeout(r, 10))
      // Unrelated single-entry splice & Turn 1 text/end must be ignored
      yield { type: 'event', seq: 3, event: { seq: 3, type: 'agent/inbox/spliced', data: { inserted: [{ requestId: 'other-only' }] } } }
      yield { type: 'event', seq: 4, event: { seq: 4, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: 'PRIOR_TURN' }] } } }
      yield { type: 'event', seq: 5, event: { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }
      // Batch splice with our requestId at index 1 (no separate turn/start emitted)
      yield {
        type: 'event',
        seq: 6,
        event: {
          seq: 6,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ requestId: 'other-req-1' }, { requestId: 'req-second-in-batch' }] },
        },
      }
      yield { type: 'event', seq: 7, event: { seq: 7, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'BATCH_SPLICED_OK' }] } } }
      yield { type: 'event', seq: 8, event: { seq: 8, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } }
    },
  }
  const clientQ = api.createClient({ connectionManager: queueConn })
  const resQ = await clientQ.promptAndWait('s1', 'go', { mode: 'queue', requestId: 'req-second-in-batch' })
  assert.equal(resQ.status, 'completed')
  assert.equal(resQ.text, 'BATCH_SPLICED_OK')
  assert.equal(resQ.turn, 2)
  assert.equal(resQ.seq, 8)
  await clientQ.close()

  // 2. Queued mode with preState.turn: re-emitted turn/start with same preTurn does not prematurely flip turn tracking
  const sameTurnConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { cursor: 2, running: true, turn: 1, pendingInput: [] }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    async *followSession() {
      yield { type: 'snapshot', cursor: 2, records: [] }
      await new Promise(r => setTimeout(r, 10))
      yield { type: 'event', seq: 3, event: { seq: 3, type: 'turn/start', data: { turn: 1 } } }
      yield { type: 'event', seq: 4, event: { seq: 4, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: 'STILL_TURN_1' }] } } }
      yield { type: 'event', seq: 5, event: { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }
      yield { type: 'event', seq: 6, event: { seq: 6, type: 'turn/start', data: { turn: 2 } } }
      yield { type: 'event', seq: 7, event: { seq: 7, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'TURN_2_OK' }] } } }
      yield { type: 'event', seq: 8, event: { seq: 8, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } }
    },
  }
  const clientSameTurn = api.createClient({ connectionManager: sameTurnConn })
  const resSameTurn = await clientSameTurn.promptAndWait('s1', 'go', { mode: 'queue', requestId: 'req-same-turn' })
  assert.equal(resSameTurn.status, 'completed')
  assert.equal(resSameTurn.text, 'TURN_2_OK')
  assert.equal(resSameTurn.turn, 2)
  await clientSameTurn.close()

  // 3. Delayed snapshot with preCursor == null capturing multi-entry batch splice at 2nd position
  const snapConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { running: false }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    async *followSession({ signal }) {
      await new Promise(r => setTimeout(r, 25))
      if (signal.aborted) return
      yield {
        type: 'snapshot',
        cursor: 8,
        records: [
          { event: { seq: 4, type: 'agent/inbox/spliced', data: { inserted: [{ requestId: 'historical-other' }] } } },
          { event: { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } },
          {
            event: {
              seq: 6,
              type: 'agent/inbox/spliced',
              data: { inserted: [{ requestId: 'other-req' }, { requestId: 'req-snap-2nd' }] },
            },
          },
          { event: { seq: 7, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'SNAP_2ND_OK' }] } } },
          { event: { seq: 8, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } },
        ],
      }
    },
  }
  const clientSnap = api.createClient({ connectionManager: snapConn })
  const resSnap = await clientSnap.promptAndWait('s1', 'hi', { requestId: 'req-snap-2nd', snapshotFallbackMs: 10 })
  assert.equal(resSnap.status, 'completed')
  assert.equal(resSnap.text, 'SNAP_2ND_OK')
  assert.equal(resSnap.turn, 2)
  assert.equal(resSnap.seq, 8)
  await clientSnap.close()
})

test('standalone top-level-await listPending and promptAndWait settle cleanly without exit 13, and client.close() clears active timers', () => {
  const apiUrl = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'api.mjs')).href
  const runTla = code => spawnSync(
    process.execPath,
    ['--input-type=module', '-e', code],
    {
      env: { ...process.env, API_MODULE_URL: apiUrl },
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )

  const listPendingScript = `
    import assert from 'node:assert/strict'
    const { createClient } = await import(process.env.API_MODULE_URL)
    const client = createClient({
      connectionManager: {
        base: 'http://127.0.0.1:3080',
        async init() {},
        async checkStatus() { return { state: 'connected' } },
        async rpc(method) {
          if (method === 'session/state') return { cursor: 1, pendingInput: [] }
          return {}
        },
        async *openStream({ signal }) {
          yield { type: 'ready', clientId: 'cid-tla' }
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        },
        async *followSession() {},
      },
    })
    const items = await client.listPending('s1', { settleMs: 25 })
    assert.deepEqual(items, [])
    await client.close()
    process.stdout.write('TLA_LIST_PENDING_OK\\n')
  `
  const listRes = runTla(listPendingScript)
  assert.equal(listRes.status, 0, `listPending TLA failed (status=${listRes.status}): ${listRes.stderr}`)
  assert.equal(listRes.stderr, '')
  assert.equal(listRes.stdout.trim(), 'TLA_LIST_PENDING_OK')

  const promptTimeoutScript = `
    import assert from 'node:assert/strict'
    const { createClient } = await import(process.env.API_MODULE_URL)
    const client = createClient({
      connectionManager: {
        base: 'http://127.0.0.1:3080',
        async init() {},
        async checkStatus() { return { state: 'connected' } },
        async rpc(method) {
          if (method === 'session/state') return { cursor: 1, running: false, pendingInput: [] }
          if (method === 'session/prompt') return { accepted: true }
          return {}
        },
        async *followSession({ signal }) {
          yield { type: 'snapshot', cursor: 1, records: [] }
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        },
      },
    })
    const res = await client.promptAndWait('s1', 'hi', { timeoutMs: 25 })
    assert.equal(res.status, 'timed_out')
    await client.close()
    process.stdout.write('TLA_PROMPT_TIMEOUT_OK\\n')
  `
  const timeoutRes = runTla(promptTimeoutScript)
  assert.equal(timeoutRes.status, 0, `promptAndWait TLA failed (status=${timeoutRes.status}): ${timeoutRes.stderr}`)
  assert.equal(timeoutRes.stderr, '')
  assert.equal(timeoutRes.stdout.trim(), 'TLA_PROMPT_TIMEOUT_OK')

  const closeClearsTimersScript = `
    import assert from 'node:assert/strict'
    const { createClient } = await import(process.env.API_MODULE_URL)
    const client = createClient({
      connectionManager: {
        base: 'http://127.0.0.1:3080',
        async init() {},
        async checkStatus() { return { state: 'connected' } },
        async rpc(method) {
          if (method === 'session/state') return { cursor: 1, running: false, pendingInput: [] }
          if (method === 'session/prompt') return { accepted: true }
          return {}
        },
        async *openStream({ signal }) {
          yield { type: 'ready', clientId: 'cid-close' }
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        },
        async *followSession({ signal }) {
          yield { type: 'snapshot', cursor: 1, records: [] }
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        },
      },
    })
    const pendingList = client.listPending('s1', { settleMs: 60000 })
    const pendingPrompt = client.promptAndWait('s1', 'hi', { timeoutMs: 60000 })
    setTimeout(() => { void client.close() }, 20)
    await Promise.all([
      assert.rejects(pendingList, err => err.code === 'ERR_CLIENT_CLOSED'),
      assert.rejects(pendingPrompt, err => err.code === 'ERR_CLIENT_CLOSED'),
    ])
    process.stdout.write('TLA_CLOSE_CLEARS_TIMERS_OK\\n')
  `
  const t0 = Date.now()
  const closeRes = runTla(closeClearsTimersScript)
  const elapsed = Date.now() - t0
  assert.equal(closeRes.status, 0, `close() timer cleanup failed (status=${closeRes.status}): ${closeRes.stderr}`)
  assert.equal(closeRes.stderr, '')
  assert.equal(closeRes.stdout.trim(), 'TLA_CLOSE_CLEARS_TIMERS_OK')
  assert.ok(elapsed < 5000, `expected immediate exit after client.close(), took ${elapsed}ms`)
})

test('Tier5 Finding 1: assistantStream: false sends true to followSession and filters assistant-stream in followSession, watchSession, and promptAndWait', async () => {
  const followOpts = []
  let mode = 'watch'
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { cursor: 1, running: false, pendingInput: [] }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    async *followSession(opts) {
      followOpts.push(opts)
      // Strict check: host-side contract requires assistantStream: true on wire/followSession call
      if (opts.assistantStream !== true) {
        const err = new Error('stream session/follow: gateway/input-invalid')
        err.code = 'gateway/input-invalid'
        throw err
      }
      yield { type: 'snapshot', cursor: 1, records: [] }
      await new Promise(r => setTimeout(r, 10))
      yield { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', turn: 1, step: 1 } }
      yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', turn: 1, step: 1, chunk: { type: 'text-delta', text: 'LEAKED_DELTA' } } }
      yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', turn: 1, step: 1, chunk: { type: 'reasoning-delta', text: 'LEAKED_REASON' } } }
      if (mode === 'prompt') {
        yield { type: 'event', seq: 2, event: { seq: 2, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: 'COMMITTED_OK' }] } } }
        yield { type: 'event', seq: 3, event: { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }
      } else {
        yield { type: 'event', seq: 2, event: { seq: 2, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }
      }
    },
  }

  const client = api.createClient({ connectionManager: mockConn })

  // 1. client.followSession(..., { assistantStream: false })
  const rawFrames = []
  for await (const frame of client.followSession('s1', { assistantStream: false })) {
    rawFrames.push(frame)
  }
  assert.equal(followOpts[0].assistantStream, true)
  assert.deepEqual(rawFrames.map(f => f.type), ['snapshot', 'event'])

  // 2. client.watchSession(..., { assistantStream: false })
  const watched = []
  for await (const ev of client.watchSession('s1', { assistantStream: false })) {
    watched.push(ev)
  }
  assert.equal(followOpts[1].assistantStream, true)
  assert.deepEqual(watched.map(e => e.kind), ['snapshot', 'event'])

  // 3. client.promptAndWait(..., { assistantStream: false }) — also bypass follow() filter via direct replayFollow returning raw deltas
  mode = 'prompt'
  const res = await client.promptAndWait('s1', 'hello', { assistantStream: false })
  assert.equal(followOpts[2].assistantStream, true)
  assert.equal(res.status, 'completed')
  assert.equal(res.text, 'COMMITTED_OK')
  assert.equal(res.reasoning, '')
  assert.equal(res.stats.deltas, 0)
  assert.equal(res.stats.steps, 0)

  // 4. Verify promptAndWait line-1169 defense-in-depth directly when stream still emits assistant-stream frames
  let directPromptCalls = 0
  const directClient = api.createClient({
    connectionManager: {
      base: 'http://127.0.0.1:3080',
      async init() {},
      async checkStatus() { return { status: 'connected' } },
      async rpc(method) {
        if (method === 'session/state') return { cursor: 1, running: false, pendingInput: [] }
        if (method === 'session/prompt') { directPromptCalls += 1; return { accepted: true } }
        return {}
      },
      async *followSession() {
        yield { type: 'snapshot', cursor: 1, records: [] }
        await new Promise(r => setTimeout(r, 10))
        yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', turn: 1, step: 1, chunk: { type: 'text-delta', text: 'LEAKED_DELTA' } } }
        yield { type: 'event', seq: 2, event: { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }
      },
    },
  })
  const directRes = await directClient.promptAndWait('s1', 'hello', { assistantStream: false })
  assert.equal(directPromptCalls, 1)
  assert.equal(directRes.text, '')
  assert.equal(directRes.stats.deltas, 0)

  await client.close()
  await directClient.close()
})

test('Tier5 Finding 2: startEventsLoop clean-close resets eventsClientId so respondPending reconnects with fresh clientId', async () => {
  let openCount = 0
  const resultCalls = []
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method, args) {
      if (method === 'session/state') return { cursor: 1, pendingInput: [] }
      if (method === '$events/result') {
        resultCalls.push(args)
        return { accepted: true }
      }
      return {}
    },
    async *openStream({ signal }) {
      openCount += 1
      if (openCount === 1) {
        yield { type: 'ready', clientId: 'cid-1' }
        yield {
          type: 'waterfall',
          eventId: 'ev-1',
          agentId: 's1',
          event: 'approval/tool',
          request: { toolName: 'bash' },
        }
        return // Clean EOF!
      }
      yield { type: 'ready', clientId: 'cid-2' }
      await waitForAbort(signal)
    },
    async *followSession() {},
  }

  const client = api.createClient({ connectionManager: mockConn })
  const pending = await client.listPending('s1', { settleMs: 10 })
  assert.equal(pending.length, 1)
  assert.equal(pending[0].requestId, 'ev-1')
  assert.equal(openCount, 1)

  // Give clean-close finally microtasks a tick to finish
  await new Promise(r => setTimeout(r, 15))

  const resp = await client.respondPending('s1', 'ev-1', 'allowed-once')
  assert.equal(openCount, 2, 'must re-open $events after clean close')
  assert.equal(resp.clientId, 'cid-2')
  assert.deepEqual(resultCalls, [
    { clientId: 'cid-2', eventId: 'ev-1', outcome: { kind: 'result', value: 'allowed-once' } },
  ])
  await client.close()
})

test('P1-12c: a reconnected $events stream drops the requests of the connection that died', async t => {
  // Real sockets, and the first connection is killed without a close frame: an
  // unexpected drop rather than the clean EOF Tier5 Finding 2 covers. A request
  // that arrived on the dead connection must not be offered again after the
  // reconnect -- the Host routes $events/result by the clientId it arrived on.
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise(resolve => wss.once('listening', resolve))
  const { port } = wss.address()
  let connections = 0
  wss.on('connection', ws => {
    const index = (connections += 1)
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw))
      if (msg.type !== 'open') return
      if (index === 1) {
        ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: { type: 'ready', clientId: 'cid-dead' } }))
        ws.send(JSON.stringify({
          type: 'item',
          streamId: msg.streamId,
          value: {
            type: 'waterfall',
            eventId: 'ev-dead',
            agentId: 's1',
            event: 'approval/tool',
            request: { toolName: 'bash' },
          },
        }))
        setTimeout(() => { try { ws.terminate() } catch {} }, 20)
        return
      }
      ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: { type: 'ready', clientId: 'cid-alive' } }))
    })
  })
  t.after(async () => {
    for (const client of wss.clients) client.terminate()
    await new Promise(resolve => wss.close(resolve))
  })

  const mockConn = {
    base: `http://127.0.0.1:${port}`,
    cookie: 'c=1',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { cursor: 1, pendingInput: [] }
      return {}
    },
    openStream,
    async *followSession() {},
  }
  const client = api.createClient({ connectionManager: mockConn })
  t.after(() => client.close())
  const first = await client.listPending('s1', { settleMs: 60 })
  assert.deepEqual(first.map(item => item.requestId), ['ev-dead'])

  const second = await client.listPending('s1', { settleMs: 60 })
  assert.equal(connections, 2, 'the second listPending() must reconnect $events')
  assert.deepEqual(second.map(item => item.requestId), [], 'the dead connection\'s request must not survive the reconnect')
  await client.close()
})

test('Tier5 Finding 4: promptAndWait queued-turn isolation ignores background agent/inbox/spliced and user/message without requestId', async () => {
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return { cursor: 2, running: true, turn: 1, pendingInput: [] }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    async *followSession() {
      yield { type: 'snapshot', cursor: 2, records: [] }
      await new Promise(r => setTimeout(r, 10))
      // Background events with NO requestId during Turn 1 must NOT flip sawTurnActivityAfterPrompt
      yield {
        type: 'event',
        seq: 3,
        event: {
          seq: 3,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ text: '[work-state] background notice' }] },
        },
      }
      yield {
        type: 'event',
        seq: 4,
        event: {
          seq: 4,
          type: 'user/message',
          data: { role: 'user', content: [{ type: 'text', text: '[work-state] unattributed' }] },
        },
      }
      yield {
        type: 'event',
        seq: 5,
        event: {
          seq: 5,
          type: 'assistant/message',
          data: { turn: 1, content: [{ type: 'text', text: 'WRONG_PRIOR_TURN' }] },
        },
      }
      yield {
        type: 'event',
        seq: 6,
        event: { seq: 6, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      }

      // Queued Turn 2 starts and completes
      yield {
        type: 'event',
        seq: 7,
        event: { seq: 7, type: 'agent/inbox/spliced', data: { inserted: [{ requestId: 'req-q-isolated' }] } },
      }
      yield {
        type: 'event',
        seq: 8,
        event: { seq: 8, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'EXPECTED_QUEUED_TURN' }] } },
      }
      yield {
        type: 'event',
        seq: 9,
        event: { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
      }
    },
  }

  const client = api.createClient({ connectionManager: mockConn })
  const res = await client.promptAndWait('s1', 'queued prompt', {
    mode: 'queue',
    requestId: 'req-q-isolated',
  })
  assert.equal(res.status, 'completed')
  assert.equal(res.text, 'EXPECTED_QUEUED_TURN')
  assert.equal(res.turn, 2)
  assert.equal(res.seq, 9)
  await client.close()
})

test('Tier5 R2 Finding 1: promptAndWait queued-turn isolation skips earlier unrelated queued turns (with/without preState.queue and multi-turn)', async () => {
  for (const withQueueField of [true, false]) {
    const mockConn = {
      base: 'http://127.0.0.1:3080',
      async init() {},
      async checkStatus() { return { status: 'connected' } },
      async rpc(method) {
        if (method === 'session/state') {
          return withQueueField
            ? { cursor: 2, running: true, turn: 1, queue: [{ id: 'q1' }], pendingInput: [] }
            : { cursor: 2, running: true, turn: 1, pendingInput: [] }
        }
        if (method === 'session/prompt') return { accepted: true }
        return {}
      },
      async *followSession() {
        yield { type: 'snapshot', cursor: 2, records: [] }
        await new Promise(r => setTimeout(r, 10))

        // Turn 1 (already running) finishes
        yield { type: 'event', seq: 3, event: { seq: 3, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: 'PRIOR_TURN_1' }] } } }
        yield { type: 'event', seq: 4, event: { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }

        // Turn 2 (unrelated earlier queued request) starts, streams, calls tool, and completes
        yield { type: 'event', seq: 5, event: { seq: 5, type: 'turn/start', data: { turn: 2 } } }
        yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a2', turn: 2, step: 1, chunk: { type: 'text-delta', text: 'WRONG_DELTA_2 ' } } }
        yield { type: 'event', seq: 6, event: { seq: 6, type: 'user/message', data: { requestId: 'other-user-req', role: 'user', content: [{ type: 'text', text: 'other user' }] } } }
        yield { type: 'event', seq: 7, event: { seq: 7, type: 'tool/call', data: { turn: 2, name: 'bash' } } }
        yield {
          type: 'event',
          seq: 8,
          event: {
            seq: 8,
            type: 'assistant/message',
            data: { turn: 2, content: [{ type: 'reasoning', text: 'WRONG_REASON_2' }, { type: 'text', text: 'WRONG_OTHER_QUEUED_TURN_2' }] },
          },
        }
        yield { type: 'event', seq: 9, event: { seq: 9, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } }

        // Turn 3 (our request) starts and completes
        yield { type: 'event', seq: 10, event: { seq: 10, type: 'turn/start', data: { turn: 3 } } }
        yield { type: 'event', seq: 101, event: { seq: 101, type: 'user/message', data: { requestId: 'our-req-3', role: 'user', content: [{ type: 'text', text: 'ours' }] } } }
        yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a3', turn: 3, step: 1, chunk: { type: 'text-delta', text: 'OUR_DELTA_3' } } }
        yield {
          type: 'event',
          seq: 11,
          event: {
            seq: 11,
            type: 'assistant/message',
            data: { turn: 3, content: [{ type: 'reasoning', text: 'OUR_REASON_3' }, { type: 'text', text: 'EXPECTED_OUR_TURN_3' }] },
          },
        }
        yield { type: 'event', seq: 12, event: { seq: 12, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } } }
      },
    }

    const client = api.createClient({ connectionManager: mockConn })
    const res = await client.promptAndWait('s1', 'ours', { mode: 'queue', requestId: 'our-req-3' })
    assert.equal(res.status, 'completed')
    assert.equal(res.turn, 3)
    assert.equal(res.text, 'EXPECTED_OUR_TURN_3')
    assert.equal(res.reasoning, 'OUR_REASON_3')
    assert.equal(res.seq, 12)
    assert.equal(res.stats.toolCalls, 0)
    assert.equal(res.stats.steps, 1)
    assert.equal(res.stats.deltas, 1)
    assert.equal(res.stats.events, 4)
    await client.close()
  }

  // Also test 2 unrelated queued turns before ours, with user/message emitted before turn/start without turn number
  const multiQueueConn = {
    base: 'http://127.0.0.1:3080',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') {
        return { cursor: 2, running: true, turn: 1, queue: [{ id: 'q1' }], pendingInput: [] }
      }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    async *followSession() {
      yield { type: 'snapshot', cursor: 2, records: [] }
      await new Promise(r => setTimeout(r, 10))
      yield { type: 'event', seq: 3, event: { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } }

      // Queued Turn 2 (user/message before turn/start, no turn field)
      yield { type: 'event', seq: 4, event: { seq: 4, type: 'user/message', data: { requestId: 'other-req-1', role: 'user', content: [{ type: 'text', text: 'q1' }] } } }
      yield { type: 'event', seq: 5, event: { seq: 5, type: 'turn/start', data: { turn: 2 } } }
      yield { type: 'event', seq: 6, event: { seq: 6, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'WRONG_2' }] } } }
      yield { type: 'event', seq: 7, event: { seq: 7, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } } }

      // Queued Turn 3 (additional concurrent request arriving between state & prompt)
      yield { type: 'event', seq: 8, event: { seq: 8, type: 'user/message', data: { requestId: 'other-req-2', role: 'user', content: [{ type: 'text', text: 'q2' }] } } }
      yield { type: 'event', seq: 9, event: { seq: 9, type: 'turn/start', data: { turn: 3 } } }
      yield { type: 'event', seq: 10, event: { seq: 10, type: 'assistant/message', data: { turn: 3, content: [{ type: 'text', text: 'WRONG_3' }] } } }
      yield { type: 'event', seq: 11, event: { seq: 11, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } } }

      // Our Turn 4
      yield { type: 'event', seq: 12, event: { seq: 12, type: 'turn/start', data: { turn: 4 } } }
      yield { type: 'event', seq: 13, event: { seq: 13, type: 'user/message', data: { requestId: 'our-req-4', role: 'user', content: [{ type: 'text', text: 'ours' }] } } }
      yield { type: 'event', seq: 14, event: { seq: 14, type: 'assistant/message', data: { turn: 4, content: [{ type: 'text', text: 'EXPECTED_OUR_TURN_4' }] } } }
      yield { type: 'event', seq: 15, event: { seq: 15, type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } } }
    },
  }

  const clientMulti = api.createClient({ connectionManager: multiQueueConn })
  const resMulti = await clientMulti.promptAndWait('s1', 'ours', { mode: 'queue', requestId: 'our-req-4' })
  assert.equal(resMulti.status, 'completed')
  assert.equal(resMulti.turn, 4)
  assert.equal(resMulti.text, 'EXPECTED_OUR_TURN_4')
  assert.equal(resMulti.seq, 15)
  assert.equal(resMulti.stats.events, 4)
  assert.equal(resMulti.stats.steps, 1)
  await clientMulti.close()
})

test('client.connect({ signal }) and client.connect(signal) propagate abort end-to-end and race client.close()', async () => {
  // 1. Object form client.connect({ signal })
  const receivedSignals = []
  const slowInitConn = {
    base: 'http://127.0.0.1:3080',
    async init(opts) {
      receivedSignals.push({ stage: 'init', signal: opts?.signal })
      await new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })
    },
    async checkStatus() { return { status: 'connected' } },
  }
  const client1 = api.createClient({ connectionManager: slowInitConn })
  const ctrl1 = new AbortController()
  setTimeout(() => ctrl1.abort(), 15)
  await assert.rejects(() => client1.connect({ signal: ctrl1.signal }), err => err.name === 'AbortError')
  assert.equal(receivedSignals.length, 1)
  assert.equal(receivedSignals[0].signal?.aborted, true)
  await client1.close()

  // 2. Direct AbortSignal form client.connect(signal) aborted during checkStatus()
  const slowStatusConn = {
    base: 'http://127.0.0.1:3080',
    async init(opts) { receivedSignals.push({ stage: 'init2', signal: opts?.signal }) },
    async checkStatus(opts) {
      receivedSignals.push({ stage: 'status', signal: opts?.signal })
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })
    },
  }
  const client2 = api.createClient({ connectionManager: slowStatusConn })
  const ctrl2 = new AbortController()
  setTimeout(() => ctrl2.abort(), 15)
  await assert.rejects(() => client2.connect(ctrl2.signal), err => err.name === 'AbortError')
  assert.equal(receivedSignals.at(-1).stage, 'status')
  assert.equal(receivedSignals.at(-1).signal?.aborted, true)
  await client2.close()

  // 3. client.close() mid-connect rejects with ERR_CLIENT_CLOSED and status() throws synchronously after close
  const client3 = api.createClient({
    connectionManager: {
      base: 'http://127.0.0.1:3080',
      async init() { await new Promise(() => {}) },
      async checkStatus() { return { status: 'connected' } },
    },
  })
  const connectPromise = client3.connect()
  setTimeout(() => client3.close(), 15)
  await assert.rejects(() => connectPromise, err => err.code === 'ERR_CLIENT_CLOSED')
  assert.throws(() => client3.status(), err => err.code === 'ERR_CLIENT_CLOSED')
})
