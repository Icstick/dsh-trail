// Tier 2 E2E Tests: Headless SDK High-Level API (F1) & Package Exports / Types (F2).
// Opaque-box boundary, error, and corner-case coverage using node:* built-ins,
// ./harness/loopback-host.mjs, and the public 'dsh-trail' package entrypoint only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createClient,
  parseConfigText,
  validateConfig,
  sampleConfig,
} from 'dsh-trail'
import { createLoopbackHost } from './harness/loopback-host.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..')

function makeTempDir(t, prefix = 'dsh-e2e-t2-sdk-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeCookieFile(dir, cookie, filename = 'cookie.txt') {
  const file = path.join(dir, filename)
  fs.writeFileSync(file, `${cookie}\n`, { encoding: 'utf8', mode: 0o600 })
  return file
}

async function setupHostAndClient(t, hostOptions = {}, clientOptions = {}) {
  const tmpDir = makeTempDir(t)
  const host = await createLoopbackHost(hostOptions)
  t.after(async () => {
    await host.close()
  })
  const cookieFile = writeCookieFile(tmpDir, host.cookie)
  const client = createClient({
    base: host.url,
    cookieFile,
    ...clientOptions,
  })
  t.after(async () => {
    await client.close()
  })
  const status = await client.connect()
  assert.equal(status.status, 'connected')
  return { tmpDir, host, client, cookieFile }
}

async function waitUntil(predicate, { timeoutMs = 1500, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  assert.ok(predicate(), `timed out waiting for ${label}`)
}

async function getUnusedPort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  await new Promise(resolve => server.close(resolve))
  return port
}

// ============================================================================
// F1: Headless SDK High-Level API Boundaries & Errors (7 tests)
// ============================================================================

test('F1.1: promptAndWait() rejects invalid arguments and handles pre-aborted & mid-flight AbortSignal', async t => {
  const { host, client } = await setupHostAndClient(t)
  host.seedSession({ sessionId: 's-f1-1', title: 'F1.1' })

  // Argument validation errors
  await assert.rejects(() => client.promptAndWait('', 'hello'), TypeError)
  await assert.rejects(() => client.promptAndWait('   ', 'hello'), TypeError)
  await assert.rejects(() => client.promptAndWait(null, 'hello'), TypeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', ''), TypeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', '   '), TypeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', 'hello', { mode: 'invalid' }), TypeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', 'hello', { requestId: '' }), TypeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', 'hello', { timeoutMs: 0 }), RangeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', 'hello', { timeoutMs: -5 }), RangeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', 'hello', { timeoutMs: Number.NaN }), RangeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', 'hello', { pendingBehavior: 'ignore' }), TypeError)
  await assert.rejects(() => client.promptAndWait('s-f1-1', 'hello', { pendingBehavior: 'callback' }), TypeError)

  // Pre-aborted AbortSignal short-circuits without sending session/prompt
  const preAc = new AbortController()
  preAc.abort('already aborted')
  const preRes = await client.promptAndWait('s-f1-1', 'never sent', { signal: preAc.signal })
  assert.equal(preRes.status, 'cancelled')
  assert.equal(preRes.text, '')
  assert.equal(preRes.reasoning, '')
  assert.equal(preRes.turn, null)
  assert.equal(preRes.seq, null)
  assert.equal(host.getRequests().filter(r => r.rpcMethod === 'session/prompt').length, 0)

  // Mid-flight AbortSignal with cancelOnAbort: true
  host.setBehavior({ turnDelayMs: 600 })
  const midAc = new AbortController()
  const runPromise = client.promptAndWait('s-f1-1', 'slow prompt', {
    signal: midAc.signal,
    cancelOnAbort: true,
  })

  await waitUntil(
    () => host.getRequests().some(r => r.rpcMethod === 'session/prompt'),
    { label: 'session/prompt received by host' },
  )
  midAc.abort('stop-turn')

  const midRes = await runPromise
  assert.equal(midRes.status, 'cancelled')
  assert.equal(midRes.sessionId, 's-f1-1')
  await waitUntil(
    () => host.getRequests().some(r => r.rpcMethod === 'session/cancel'),
    { label: 'session/cancel sent on cancelOnAbort' },
  )
})

test('F1.2: promptAndWait() honors timeoutMs expiration with cancelOnTimeout false vs true', async t => {
  const { host, client } = await setupHostAndClient(t)
  host.seedSession({ sessionId: 's-f1-2', title: 'F1.2' })
  host.setBehavior({ autoRespond: false })

  const startedNoCancel = Date.now()
  const resNoCancel = await client.promptAndWait('s-f1-2', 'hang without cancel', {
    timeoutMs: 40,
    cancelOnTimeout: false,
  })
  assert.equal(resNoCancel.status, 'timed_out')
  assert.ok(Date.now() - startedNoCancel < 1000)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(host.getRequests().filter(r => r.rpcMethod === 'session/cancel').length, 0)

  const startedWithCancel = Date.now()
  const resWithCancel = await client.promptAndWait('s-f1-2', 'hang with cancel', {
    timeoutMs: 40,
    cancelOnTimeout: true,
  })
  assert.equal(resWithCancel.status, 'timed_out')
  assert.ok(Date.now() - startedWithCancel < 1000)
  assert.ok(resWithCancel.stats.durationMs < 1000, 'a 40ms timeout must not report a longer turn')
  await waitUntil(
    () => host.getRequests().some(r => r.rpcMethod === 'session/cancel'),
    { label: 'session/cancel sent on cancelOnTimeout' },
  )
})

test('F1.3: promptAndWait() handles pendingBehavior reject, return, and callback error/auto-respond paths', async t => {
  const { host, client } = await setupHostAndClient(t)
  host.seedSession({ sessionId: 's-f1-3-rej', title: 'Reject' })
  host.seedSession({ sessionId: 's-f1-3-ret', title: 'Return' })
  host.seedSession({ sessionId: 's-f1-3-err', title: 'CallbackError' })
  host.seedSession({ sessionId: 's-f1-3-ok', title: 'CallbackOk' })

  host.setBehavior({
    turnDelayMs: 2,
    pendingOnPrompt: {
      event: 'approval/request',
      request: { toolName: 'run_shell', reason: 'confirm command' },
    },
  })

  // 1. pendingBehavior: 'reject' -> ERR_PENDING_INPUT with attached pending item
  await assert.rejects(
    () => client.promptAndWait('s-f1-3-rej', 'needs approval', { pendingBehavior: 'reject' }),
    err => err?.code === 'ERR_PENDING_INPUT'
      && err?.pending?.kind === 'approval'
      && err?.pending?.toolName === 'run_shell',
  )
  await client.cancelSession('s-f1-3-rej')

  // 2. pendingBehavior: 'return' -> resolves with status: 'pending'
  const retRes = await client.promptAndWait('s-f1-3-ret', 'return pending', { pendingBehavior: 'return' })
  assert.equal(retRes.status, 'pending')
  assert.equal(retRes.pending?.kind, 'approval')
  assert.equal(retRes.pending?.toolName, 'run_shell')
  await client.cancelSession('s-f1-3-ret')

  // 3. pendingBehavior: 'callback' throwing an error -> rejects with callback error
  await assert.rejects(
    () => client.promptAndWait('s-f1-3-err', 'callback throw', {
      pendingBehavior: 'callback',
      onPending: () => {
        throw new Error('callback boom')
      },
    }),
    err => err?.message === 'callback boom',
  )
  await client.cancelSession('s-f1-3-err')

  // 4. pendingBehavior: 'callback' returning 'allowed-once' auto-responds and completes turn
  const okRes = await client.promptAndWait('s-f1-3-ok', 'approve me', {
    pendingBehavior: 'callback',
    onPending: item => {
      assert.equal(item.kind, 'approval')
      return 'allowed-once'
    },
  })
  assert.equal(okRes.status, 'completed')
  assert.equal(okRes.text, 'Echo: approve me')
})

test('F1.4: promptAndWait() handles turn errors, accepted: false rejection, and unknown-session stream error', async t => {
  const { host, client } = await setupHostAndClient(t)
  host.seedSession({ sessionId: 's-f1-4', title: 'F1.4' })

  // 1. Turn error emitted by host
  host.setBehavior({ turnError: { code: 'LLM_FAIL', message: 'rate limited' } })
  const errRes = await client.promptAndWait('s-f1-4', 'trigger error')
  assert.equal(errRes.status, 'error')
  assert.equal(errRes.error, 'rate limited')

  // 2. Prompt rejected via { accepted: false }
  host.setBehavior({
    turnError: null,
    onRpc: method => (method === 'session/prompt' ? { accepted: false } : undefined),
  })
  await assert.rejects(
    () => client.promptAndWait('s-f1-4', 'rejected prompt'),
    err => err?.code === 'ERR_PROMPT_REJECTED',
  )

  // 3. Unknown session causes WS SESSION_NOT_FOUND error frame without hanging
  host.setBehavior({ onRpc: null })
  await assert.rejects(
    () => client.promptAndWait('nonexistent-session', 'hello?'),
    err => /SESSION_NOT_FOUND|unknown session/i.test(String(err?.code ?? err?.message)),
  )
})

test('F1.5: watchSession() enforces parameter bounds, throughSeq/maxMessages slicing, early break ws-cancel, and AbortSignal', async t => {
  const { host, client } = await setupHostAndClient(t)
  host.seedSession({
    sessionId: 's-f1-5',
    title: 'Watch Bounds',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'e1' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'e2' }] } } },
      { seq: 3, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'e3' }] } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'e4' }] } } },
      { seq: 5, type: 'turn/end', data: { reason: 'completed' } },
    ],
  })

  // Invalid bounds
  assert.throws(() => client.watchSession('', {}), TypeError)
  assert.throws(() => client.watchSession('s-f1-5', { maxMessages: -1 }), RangeError)
  assert.throws(() => client.watchSession('s-f1-5', { maxMessages: 1.5 }), RangeError)
  assert.throws(() => client.watchSession('s-f1-5', { throughSeq: -1 }), RangeError)
  assert.throws(() => client.watchSession('s-f1-5', { throughSeq: 2.5 }), RangeError)

  // throughSeq: 3 replays only seq 4 and 5 (no snapshot, no seq <= 3)
  const ac1 = new AbortController()
  const replayed = []
  for await (const ev of client.watchSession('s-f1-5', { throughSeq: 3, signal: ac1.signal })) {
    replayed.push(ev)
    if (replayed.length === 2) ac1.abort()
  }
  assert.deepEqual(replayed.map(e => ({ kind: e.kind, seq: e.seq })), [
    { kind: 'event', seq: 4 },
    { kind: 'event', seq: 5 },
  ])

  // maxMessages: 2, throughSeq: null slices snapshot to last 2 events + hasMore: true; early break sends ws-cancel
  const cancelsBeforeBreak = host.getRequests().filter(
    r => r.kind === 'ws-cancel' && r.endpoint === 'session/follow',
  ).length
  const snapshots = []
  for await (const ev of client.watchSession('s-f1-5', { maxMessages: 2, throughSeq: null })) {
    snapshots.push(ev)
    break
  }
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].kind, 'snapshot')
  assert.equal(snapshots[0].hasMore, true)
  assert.deepEqual(snapshots[0].events.map(e => e.seq), [4, 5])
  await waitUntil(
    () => host.getRequests().filter(r => r.kind === 'ws-cancel' && r.endpoint === 'session/follow').length > cancelsBeforeBreak
      && (host.state.sessions.get('s-f1-5')?.followers?.size ?? 0) === 0,
    { label: 'ws-cancel emitted and follower removed after early break' },
  )

  // includeSnapshot: false + assistantStream: false + AbortSignal stops cleanly
  const opensBeforeLive = host.getRequests().filter(
    r => r.kind === 'ws-open' && r.endpoint === 'session/follow',
  ).length
  const ac2 = new AbortController()
  const liveOnly = []
  const watchPromise = (async () => {
    for await (const ev of client.watchSession('s-f1-5', {
      includeSnapshot: false,
      assistantStream: false,
      signal: ac2.signal,
    })) {
      liveOnly.push(ev)
      if (ev.seq === 6) ac2.abort()
    }
  })()

  await waitUntil(
    () => host.getRequests().filter(r => r.kind === 'ws-open' && r.endpoint === 'session/follow').length > opensBeforeLive
      && (host.state.sessions.get('s-f1-5')?.followers?.size ?? 0) > 0,
    { label: 'follower attached for includeSnapshot: false test' },
  )
  host.emitSessionFrame('s-f1-5', {
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'att-1', chunk: { type: 'text-delta', text: 'filtered' } },
  })
  host.emitSessionFrame('s-f1-5', {
    type: 'event',
    event: { seq: 6, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'live' }] } },
  })
  await watchPromise
  assert.equal(liveOnly.length, 1)
  assert.equal(liveOnly[0].kind, 'event')
  assert.equal(liveOnly[0].seq, 6)
})

test('F1.6: respondPending() & listPending() reject invalid shapes, session mismatch, kind mismatch, and unknown IDs', async t => {
  const { host, client } = await setupHostAndClient(t)
  host.seedSession({ sessionId: 's-f1-6a', title: 'Session A' })
  host.seedSession({ sessionId: 's-f1-6b', title: 'Session B' })

  host.queuePending({
    sessionId: 's-f1-6a',
    eventId: 'ev-q1',
    kind: 'question',
    request: {
      questions: [{ id: 'q1', question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    },
  })

  const pending = await client.listPending('s-f1-6a')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].requestId, 'ev-q1')
  assert.equal(pending[0].kind, 'question')

  // Basic parameter validation
  await assert.rejects(() => client.listPending(''), TypeError)
  await assert.rejects(() => client.respondPending('', 'ev-q1', 'allowed-once'), TypeError)
  await assert.rejects(() => client.respondPending('s-f1-6a', '', 'allowed-once'), TypeError)

  // Invalid response shapes -> ERR_INVALID_RESPONSE
  const invalidResponses = [
    null,
    { decision: 'maybe' },
    { answers: [] },
    { answers: [{ id: '', selected: ['Yes'] }] },
    { answers: [{ id: 'q1', selected: [] }] },
    { kind: 'next', decision: 'rejected' },
  ]
  for (const bad of invalidResponses) {
    await assert.rejects(
      () => client.respondPending('s-f1-6a', 'ev-q1', bad),
      err => err?.code === 'ERR_INVALID_RESPONSE',
    )
  }

  // Session mismatch -> ERR_SESSION_MISMATCH
  await assert.rejects(
    () => client.respondPending('s-f1-6b', 'ev-q1', { answers: [{ id: 'q1', selected: ['Yes'] }] }),
    err => err?.code === 'ERR_SESSION_MISMATCH',
  )

  // Kind mismatch (approval decision for a question request) -> ERR_INVALID_RESPONSE
  await assert.rejects(
    () => client.respondPending('s-f1-6a', 'ev-q1', 'allowed-once'),
    err => err?.code === 'ERR_INVALID_RESPONSE',
  )

  // Unknown pending eventId -> host PENDING_NOT_FOUND
  await assert.rejects(
    () => client.respondPending('s-f1-6a', 'nonexistent-ev', 'allowed-once'),
    err => /PENDING_NOT_FOUND|unknown eventId/i.test(String(err?.message)),
  )

  // Valid question answer succeeds and clears pending queue
  const answered = await client.respondPending('s-f1-6a', 'ev-q1', {
    answers: [{ id: 'q1', selected: ['Yes'] }],
  })
  assert.equal(answered.ok, true)
  assert.equal(answered.sessionId, 's-f1-6a')
  assert.equal(answered.requestId, 'ev-q1')
  assert.deepEqual(answered.outcome, { kind: 'result', value: { answers: [{ id: 'q1', selected: ['Yes'] }] } })

  const after = await client.listPending('s-f1-6a', { settleMs: 10 })
  assert.deepEqual(after, [])
})

test('F1.7: exportMarkdown(), rpc(..., signal) abort, close() lifecycle, and HMAC DSH_HOME/cookieFile auth boundaries', async t => {
  const { host, client } = await setupHostAndClient(t)
  host.seedSession({
    sessionId: 's-f1-7',
    title: 'Export & Lifecycle',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'inspect repo' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: '{"path":"secret.txt"}' } },
      { seq: 3, type: 'tool/error', data: { message: 'permission denied' } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } } },
    ],
  })

  // exportMarkdown: invalid ID, unknown session, missing snapshot, includeTools false vs true
  await assert.rejects(() => client.exportMarkdown(''), TypeError)
  await assert.rejects(
    () => client.exportMarkdown('missing-session'),
    err => /SESSION_NOT_FOUND|unknown session/i.test(String(err?.message)),
  )

  host.setBehavior({ allowUnknownSession: true, followAutoEnd: true })
  await assert.rejects(
    () => client.exportMarkdown('empty-no-snapshot'),
    err => err?.code === 'ERR_NO_SNAPSHOT',
  )
  host.setBehavior({ allowUnknownSession: false, followAutoEnd: false })

  const mdNoTools = await client.exportMarkdown('s-f1-7', { includeTools: false })
  assert.match(mdNoTools, /inspect repo/)
  assert.match(mdNoTools, /done/)
  assert.doesNotMatch(mdNoTools, /read_file/)
  assert.doesNotMatch(mdNoTools, /permission denied/)

  const mdWithTools = await client.exportMarkdown('s-f1-7', { includeTools: true })
  assert.match(mdWithTools, /read_file/)
  assert.match(mdWithTools, /permission denied/)

  // rpc() validation and AbortSignal abort
  await assert.rejects(() => client.rpc(''), TypeError)
  host.setBehavior({ rpcDelayMs: 500 })
  const rpcAc = new AbortController()
  const delayedRpc = client.rpc('workspace/list', {}, rpcAc.signal)
  setTimeout(() => rpcAc.abort('abort-rpc'), 20)
  await assert.rejects(
    () => delayedRpc,
    err => err?.name === 'AbortError' && err?.code === 'ABORT_ERR',
  )

  // close() idempotency aborts in-flight RPC and rejects all subsequent operations with ERR_CLIENT_CLOSED
  const inflightRpc = client.rpc('workspace/list', {})
  const c1 = client.close()
  const c2 = client.close()
  assert.equal(c1, c2)
  await Promise.all([c1, c2])
  host.setBehavior({ rpcDelayMs: 0 })

  await assert.rejects(() => inflightRpc, err => err?.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(() => client.connect(), err => err?.code === 'ERR_CLIENT_CLOSED')
  assert.throws(() => client.status(), err => err?.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(() => client.rpc('session/list'), err => err?.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(() => client.listSessions(), err => err?.code === 'ERR_CLIENT_CLOSED')
  assert.throws(() => client.watchSession('s-f1-7'), err => err?.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(() => client.exportMarkdown('s-f1-7'), err => err?.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(() => client.listPending('s-f1-7'), err => err?.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(() => client.respondPending('s-f1-7', 'r1', 'allowed-once'), err => err?.code === 'ERR_CLIENT_CLOSED')
  await assert.rejects(() => client.promptAndWait('s-f1-7', 'hi'), err => err?.code === 'ERR_CLIENT_CLOSED')

  // HMAC auth boundaries via cookieFile and process.env.DSH_HOME (restored deterministically)
  const hmacHost = await createLoopbackHost({ authMode: 'hmac' })
  t.after(async () => {
    await hmacHost.close()
  })
  const authTmp = makeTempDir(t, 'dsh-e2e-t2-auth-')

  // 1. Missing cookieFile -> ERR_COOKIE_FILE_MISSING
  const missingCookieClient = createClient({
    base: hmacHost.url,
    cookieFile: path.join(authTmp, 'missing.cookie'),
  })
  t.after(async () => {
    await missingCookieClient.close()
  })
  await assert.rejects(
    () => missingCookieClient.connect(),
    err => err?.code === 'ERR_COOKIE_FILE_MISSING',
  )

  // 2. Tampered cookieFile -> connect() reports auth_failed and listSessions() rejects with HTTP 401
  const badCookieFile = writeCookieFile(authTmp, 'dsh-auth-bad=v1.bad.sig', 'bad.cookie')
  const badCookieClient = createClient({ base: hmacHost.url, cookieFile: badCookieFile })
  t.after(async () => {
    await badCookieClient.close()
  })
  const badStatus = await badCookieClient.connect()
  assert.equal(badStatus.status, 'auth_failed')
  await assert.rejects(() => badCookieClient.listSessions(), /HTTP 401/)

  // 3 & 4. DSH_HOME/.credentials.yaml missing -> ERR_CREDENTIAL_UNAVAILABLE; valid -> connected
  const prevDshHome = process.env.DSH_HOME
  t.after(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
  })

  try {
    const emptyDshHome = path.join(authTmp, 'empty-home')
    fs.mkdirSync(emptyDshHome, { recursive: true })
    process.env.DSH_HOME = emptyDshHome

    const noCredClient = createClient({ base: hmacHost.url })
    t.after(async () => {
      await noCredClient.close()
    })
    await assert.rejects(
      () => noCredClient.connect(),
      err => err?.code === 'ERR_CREDENTIAL_UNAVAILABLE',
    )

    const validDshHome = path.join(authTmp, 'valid-home')
    fs.mkdirSync(validDshHome, { recursive: true })
    fs.writeFileSync(
      path.join(validDshHome, '.credentials.yaml'),
      `client-connection/browser-session:\n  secret: "${hmacHost.secret}"\n`,
      { encoding: 'utf8', mode: 0o600 },
    )
    process.env.DSH_HOME = validDshHome

    const validCredClient = createClient({ base: hmacHost.url })
    t.after(async () => {
      await validCredClient.close()
    })
    const okStatus = await validCredClient.connect()
    assert.equal(okStatus.status, 'connected')
    const sessions = await validCredClient.listSessions()
    assert.deepEqual(sessions, [])
  } finally {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
  }
})

// ============================================================================
// F2: Package Exports, TypeScript Declarations & Zero-Dependency Contract (5 tests)
// ============================================================================

test('F2.1: package exports resolve "dsh-trail" to dist/api.mjs and reject unexported subpaths', async () => {
  const pkgMod = await import('dsh-trail')
  const distMod = await import('../../dist/api.mjs')

  assert.equal(typeof pkgMod.createClient, 'function')
  assert.equal(pkgMod.createClient, distMod.createClient)
  assert.deepEqual(Object.keys(pkgMod).sort(), Object.keys(distMod).sort())
  assert.equal(Object.keys(pkgMod).length, 30)

  for (const disallowed of ['dsh-trail/src/api.mjs', 'dsh-trail/package.json', 'dsh-trail/nonexistent']) {
    await assert.rejects(
      () => import(disallowed),
      err => err?.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    )
  }
})

test('F2.2: package.json maintains zero runtime dependencies, valid exports/types/files, and clean dist/api.mjs bundle', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))

  assert.equal(pkg.type, 'module')
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0)
  assert.equal(pkg.types, './types/index.d.ts')
  assert.deepEqual(pkg.exports['.'], {
    types: './types/index.d.ts',
    import: './dist/api.mjs',
  })
  assert.ok(Array.isArray(pkg.files))
  assert.ok(pkg.files.includes('dist/api.mjs'))
  assert.ok(pkg.files.includes('types/index.d.ts'))

  const distApiText = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'api.mjs'), 'utf8')
  assert.ok(distApiText.length > 0)
  assert.equal(distApiText.startsWith('#!'), false)
})

test('F2.3: isolated consumer package with zero node_modules executes createClient end-to-end via "dsh-trail"', async t => {
  const tmpConsumer = makeTempDir(t, 'dsh-e2e-t2-consumer-')
  const host = await createLoopbackHost()
  t.after(async () => {
    await host.close()
  })

  // Materialize a minimal installed package layout with no ws/smol-toml dependencies anywhere
  const installedPkgDir = path.join(tmpConsumer, 'node_modules', 'dsh-trail')
  fs.mkdirSync(path.join(installedPkgDir, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(installedPkgDir, 'types'), { recursive: true })
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(installedPkgDir, 'package.json'))
  fs.copyFileSync(path.join(REPO_ROOT, 'dist', 'api.mjs'), path.join(installedPkgDir, 'dist', 'api.mjs'))
  fs.copyFileSync(path.join(REPO_ROOT, 'types', 'index.d.ts'), path.join(installedPkgDir, 'types', 'index.d.ts'))

  fs.writeFileSync(
    path.join(tmpConsumer, 'package.json'),
    JSON.stringify({ name: 'isolated-consumer', private: true, type: 'module' }, null, 2),
    'utf8',
  )
  const cookieFile = writeCookieFile(tmpConsumer, host.cookie)

  const consumerScript = path.join(tmpConsumer, 'consumer.mjs')
  fs.writeFileSync(consumerScript, [
    "import assert from 'node:assert/strict'",
    "import { createClient } from 'dsh-trail'",
    '',
    'const [base, cookiePath] = process.argv.slice(2)',
    'const client = createClient({ base, cookieFile: cookiePath })',
    'try {',
    '  const st = await client.connect()',
    "  assert.equal(st.status, 'connected')",
    "  const created = await client.createSession({ title: 'ZeroDepConsumer' })",
    '  assert.ok(created.sessionId)',
    '',
    '  const seen = []',
    '  for await (const frame of client.watchSession(created.sessionId, { maxMessages: 10 })) {',
    '    seen.push(frame.kind)',
    "    if (frame.kind === 'snapshot') break",
    '  }',
    "  assert.deepEqual(seen, ['snapshot'])",
    '',
    "  const turn = await client.promptAndWait(created.sessionId, 'hello isolated world')",
    "  assert.equal(turn.status, 'completed')",
    "  assert.equal(turn.text, 'Echo: hello isolated world')",
    '',
    '  const md = await client.exportMarkdown(created.sessionId)',
    "  assert.match(md, /Echo: hello isolated world/)",
    '',
    '  process.stdout.write(JSON.stringify({ ok: true, sessionId: created.sessionId, status: turn.status }))',
    '} finally {',
    '  await client.close()',
    '}',
    '',
  ].join('\n'), 'utf8')

  const childEnv = { ...process.env }
  for (const key of Object.keys(childEnv)) {
    if (key.startsWith('DSH_TRAIL_') || key.startsWith('DSH_TUI_') || key === 'DSH_HOME') {
      delete childEnv[key]
    }
  }
  childEnv.HOME = tmpConsumer
  childEnv.USERPROFILE = tmpConsumer
  childEnv.DSH_HOME = tmpConsumer
  childEnv.DSH_TRAIL_AUTO_PROBE = '0'

  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [consumerScript, host.url, cookieFile], {
      cwd: tmpConsumer,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
  })

  assert.equal(result.code, 0, `consumer stderr: ${result.stderr}`)
  assert.equal(result.stderr, '')
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.status, 'completed')
})

test('F2.4: types/index.d.ts declares every runtime export, TrailClient contract, and M1 union types', async () => {
  const pkgMod = await import('dsh-trail')
  const dts = fs.readFileSync(path.join(REPO_ROOT, 'types', 'index.d.ts'), 'utf8')

  for (const exportName of Object.keys(pkgMod)) {
    const fnDecl = new RegExp(`export\\s+function\\s+${exportName}\\s*\\(`)
    assert.match(dts, fnDecl, `types/index.d.ts missing export function ${exportName}`)
  }

  for (const method of [
    'connect(',
    'status(',
    'rpc:',
    'listSessions(',
    'createSession(',
    'sendPrompt(',
    'cancelSession(',
    'followSession(',
    'watchSession(',
    'listPending(',
    'respondPending(',
    'promptAndWait(',
    'exportMarkdown(',
    'close(',
  ]) {
    assert.ok(dts.includes(method), `TrailClient missing declaration for ${method}`)
  }

  assert.match(dts, /export type PromptAndWaitPendingBehavior\s*=[\s\S]*?'reject'[\s\S]*?'return'[\s\S]*?'callback'/)
  assert.match(
    dts,
    /export type PromptAndWaitStatus\s*=[\s\S]*?'completed'[\s\S]*?'error'[\s\S]*?'cancelled'[\s\S]*?'pending'[\s\S]*?'timed_out'/,
  )
  assert.match(dts, /export interface WatchSessionOptions/)
  assert.match(dts, /export interface ExportMarkdownOptions/)
  assert.match(dts, /export interface RespondPendingResult/)
  assert.match(dts, /export interface PromptAndWaitResult/)
})

test('F2.5: dist/api.mjs validates config schemas in parseConfigText/validateConfig and avoids auto-probe when base is given', async t => {
  assert.throws(() => parseConfigText('not = [valid toml'), /TOML|parse/i)
  assert.throws(() => parseConfigText('base = "ftp://127.0.0.1:3080"\n'), /base|http/i)
  assert.throws(() => validateConfig({ splitKeys: 'vim' }), /splitKeys/)
  assert.throws(() => validateConfig({ orientation: 'diagonal' }), /orientation/)
  assert.throws(() => validateConfig({ colorMode: 'cga' }), /colorMode/)
  assert.throws(() => validateConfig({ theme: 'nonexistent-theme' }), /theme/)

  const defaultCfg = parseConfigText(sampleConfig())
  assert.equal(defaultCfg.base, 'http://127.0.0.1:3080')
  assert.equal(defaultCfg.splitKeys, 'tmux')
  assert.equal(defaultCfg.orientation, 'vertical')
  assert.equal(defaultCfg.colorMode, 'auto')

  // Explicit base pointing at an unused port must not auto-probe unrelated hosts
  const liveHost = await createLoopbackHost()
  t.after(async () => {
    await liveHost.close()
  })
  const unusedPort = await getUnusedPort()
  const unusedBase = `http://127.0.0.1:${unusedPort}`

  const client = createClient({ base: unusedBase, allowUnauthenticated: true })
  t.after(async () => {
    await client.close()
  })
  const status = await client.connect()
  assert.equal(status.status, 'disconnected')
  assert.equal(client.base, unusedBase)
  assert.equal(liveHost.getRequests().length, 0)
})
