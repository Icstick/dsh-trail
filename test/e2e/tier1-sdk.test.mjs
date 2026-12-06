// Tier 1 E2E Tests: Headless SDK High-Level API (F1) & Package Exports / Types (F2).
// Opaque-box happy-path coverage using node:* built-ins, ./harness/loopback-host.mjs,
// and the public SDK entrypoints (src/api.mjs, dist/api.mjs, and 'dsh-trail') only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import moduleApi from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as srcApi from '../../src/api.mjs'
import * as distApi from '../../dist/api.mjs'
import { createLoopbackHost } from './harness/loopback-host.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..')

function makeTempDir(t, prefix = 'dsh-e2e-t1-sdk-') {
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

async function waitUntil(predicate, { timeoutMs = 2000, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  assert.ok(predicate(), `timed out waiting for ${label}`)
}

async function setupClientWithCookie(t, hostOptions = {}, createClientFn = srcApi.createClient) {
  const tmpDir = makeTempDir(t)
  const host = await createLoopbackHost({ authMode: 'hmac', ...hostOptions })
  t.after(async () => {
    await host.close()
  })
  const cookieFile = writeCookieFile(tmpDir, host.cookie)
  const client = createClientFn({
    base: host.url,
    cookieFile,
  })
  t.after(async () => {
    await client.close()
  })
  return { tmpDir, host, client, cookieFile }
}

// ============================================================================
// F1: Headless SDK High-Level API (6 tests)
// ============================================================================

test('F1.1: createClient connect, status, createSession, listSessions, sendPrompt, rpc(signal), and close with cookieFile HMAC auth', async t => {
  const { tmpDir, host, client } = await setupClientWithCookie(t)
  host.seedSession({
    sessionId: 's-main-1',
    title: 'Main Session',
    origin: 'cli',
    updatedAt: 2000,
  })
  host.seedSession({
    sessionId: 's-sub-1',
    title: 'Subagent Session',
    origin: 'subagent',
    updatedAt: 1000,
  })

  const connStatus = await client.connect()
  assert.equal(connStatus.status, 'connected')
  assert.equal(connStatus.base, host.url)
  assert.equal(connStatus.totalCount, 2)

  const liveStatus = await client.status()
  assert.equal(liveStatus.status, 'connected')
  assert.equal(liveStatus.base, host.url)

  const defaultSessions = await client.listSessions()
  assert.deepEqual(defaultSessions.map(s => s.sessionId), ['s-main-1'])

  const allSessions = await client.listSessions({ includeSubagents: true })
  assert.deepEqual(allSessions.map(s => s.sessionId), ['s-main-1', 's-sub-1'])

  const created = await client.createSession({ cwd: tmpDir })
  assert.equal(typeof created.sessionId, 'string')
  assert.ok(created.sessionId.length > 0)
  assert.equal(created.cwd, tmpDir)

  const promptReceipt = await client.sendPrompt(created.sessionId, 'Hello from F1.1', { mode: 'queue' })
  assert.equal(promptReceipt.accepted, true)
  assert.equal(promptReceipt.sessionId, created.sessionId)

  const rpcAc = new AbortController()
  const renamed = await client.rpc(
    'session/rename',
    { request: { sessionId: created.sessionId, title: 'Renamed SDK Session' } },
    rpcAc.signal,
  )
  assert.equal(renamed.title, 'Renamed SDK Session')

  const methods = host.getRequests().map(r => r.rpcMethod).filter(Boolean)
  assert.ok(methods.includes('session/list'))
  assert.ok(methods.includes('session/create'))
  assert.ok(methods.includes('session/prompt'))
  assert.ok(methods.includes('session/rename'))

  await client.close()
})

test('F1.2: createClient authenticates via process.env.DSH_HOME .credentials.yaml HMAC signing', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-t1-dshhome-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(async () => {
    await host.close()
  })

  host.seedSession({
    sessionId: 's-hmac-home',
    title: 'DSH_HOME Session',
  })

  const credPath = path.join(tmpDir, '.credentials.yaml')
  fs.writeFileSync(
    credPath,
    `client-connection/browser-session:\n  secret: "${host.secret}"\n`,
    { encoding: 'utf8', mode: 0o600 },
  )

  const prevDshHome = process.env.DSH_HOME
  const restoreDshHome = () => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
  }
  t.after(restoreDshHome)

  let client = null
  try {
    process.env.DSH_HOME = tmpDir
    client = srcApi.createClient({ base: host.url })
    t.after(async () => {
      await client?.close()
    })

    const status = await client.connect()
    assert.equal(status.status, 'connected')
    assert.equal(status.base, host.url)

    const sessions = await client.listSessions()
    assert.deepEqual(sessions.map(s => s.sessionId), ['s-hmac-home'])

    await client.close()
  } finally {
    restoreDshHome()
  }
})

test('F1.3: promptAndWait completes full streaming turn with reasoningChunks, toolCall, and stats', async t => {
  const { host, client } = await setupClientWithCookie(t)
  host.seedSession({ sessionId: 's-turn-full', title: 'Full Turn' })
  await client.connect()

  host.setBehavior({
    chunks: ['Hello ', 'world!'],
    reasoningChunks: ['Step 1: ', 'inspect'],
    toolCall: {
      name: 'read_file',
      arguments: { path: 'README.md' },
      result: 'ok',
    },
    turnDelayMs: 5,
    chunkDelayMs: 2,
  })

  const result = await client.promptAndWait('s-turn-full', 'Analyze project')
  assert.equal(result.sessionId, 's-turn-full')
  assert.equal(typeof result.requestId, 'string')
  assert.ok(result.requestId.length > 0)
  assert.equal(result.status, 'completed')
  assert.equal(result.text, 'Hello world!')
  assert.equal(result.reasoning, 'Step 1: inspect')
  assert.equal(result.turn, 1)
  assert.equal(typeof result.seq, 'number')
  assert.ok(result.seq > 0)
  assert.equal(result.stats.toolCalls, 1)
  assert.ok(result.stats.deltas >= 4)
  assert.ok(result.stats.steps >= 1)
  assert.ok(result.stats.events >= 4)
  // Measured, not clamped to a floor: a host-local turn must still finish well
  // inside the guard, and a NaN/undefined stat fails here instead of passing.
  assert.ok(Number.isFinite(result.stats.durationMs) && result.stats.durationMs < 120_000)
})

test('F1.4: promptAndWait onPending callback plus listPending and respondPending for approval and question', async t => {
  const { host, client } = await setupClientWithCookie(t)
  host.seedSession({ sessionId: 's-pend-approval', title: 'Pending Approval' })
  host.seedSession({ sessionId: 's-pend-question', title: 'Pending Question' })
  await client.connect()

  host.setBehavior({
    pendingOnPrompt: {
      kind: 'approval',
      request: {
        toolName: 'write_file',
        callId: 'call-write-1',
        reason: 'Write output artifact',
      },
    },
    chunks: (_prompt, _session, pendingDecision) => [`Approved:${pendingDecision}`],
    turnDelayMs: 5,
    chunkDelayMs: 2,
  })

  const seenPending = []
  const approvalResult = await client.promptAndWait('s-pend-approval', 'Write output', {
    onPending(item, helpers) {
      seenPending.push(item)
      assert.equal(typeof helpers.respond, 'function')
      assert.equal(typeof helpers.cancel, 'function')
      assert.ok(helpers.signal instanceof AbortSignal)
      return 'allowed-once'
    },
  })

  assert.equal(seenPending.length, 1)
  assert.equal(seenPending[0].kind, 'approval')
  assert.equal(seenPending[0].toolName, 'write_file')
  assert.equal(approvalResult.status, 'completed')
  assert.equal(approvalResult.text, 'Approved:allowed-once')

  // Verify turn/end recorded pendingDecision via watchSession replay
  let turnEndEvent = null
  for await (const ev of client.watchSession('s-pend-approval', { throughSeq: 0 })) {
    if (ev.kind === 'event' && ev.type === 'turn/end') {
      turnEndEvent = ev
      break
    }
  }
  assert.ok(turnEndEvent)
  assert.equal(turnEndEvent.data.pendingDecision, 'allowed-once')

  // Now test listPending + respondPending with a question pending item
  host.setBehavior({ pendingOnPrompt: null })
  const queued = host.queuePending({
    sessionId: 's-pend-question',
    kind: 'question',
    request: {
      questions: [
        {
          id: 'q1',
          question: 'Choose target format?',
          options: [{ label: 'JSON' }, { label: 'Markdown' }],
        },
      ],
    },
  })

  const pendingItems = await client.listPending('s-pend-question')
  assert.equal(pendingItems.length, 1)
  assert.equal(pendingItems[0].requestId, queued.eventId)
  assert.equal(pendingItems[0].kind, 'question')
  assert.equal(pendingItems[0].questions[0].id, 'q1')

  const answerRes = await client.respondPending('s-pend-question', queued.eventId, {
    answers: [{ id: 'q1', selected: ['Markdown'] }],
  })
  assert.equal(answerRes.ok, true)
  assert.equal(answerRes.sessionId, 's-pend-question')
  assert.equal(answerRes.requestId, queued.eventId)
  assert.deepEqual(answerRes.outcome, {
    kind: 'result',
    value: { answers: [{ id: 'q1', selected: ['Markdown'] }] },
  })

  const remaining = await client.listPending('s-pend-question')
  assert.deepEqual(remaining, [])
})

test('F1.5: watchSession AsyncIterable streams snapshot, live assistant-stream + event, throughSeq replay, and cancels WS on break', async t => {
  const { host, client } = await setupClientWithCookie(t)
  host.seedSession({
    sessionId: 's-watch-1',
    title: 'Watch Stream',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'first' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'second' }] } } },
    ],
  })
  await client.connect()

  const watched = []
  let emittedLive = false
  for await (const ev of client.watchSession('s-watch-1', { includeSnapshot: true })) {
    watched.push(ev)
    if (ev.kind === 'snapshot' && !emittedLive) {
      emittedLive = true
      assert.equal(ev.cursor, 2)
      assert.equal(ev.events.length, 2)
      host.emitSessionFrame('s-watch-1', {
        type: 'assistant-stream',
        frame: {
          type: 'chunk',
          attemptId: 'att-live-1',
          turn: 2,
          step: 1,
          chunk: { type: 'text-delta', text: 'live-chunk' },
        },
      })
      host.emitSessionFrame('s-watch-1', {
        type: 'event',
        event: {
          type: 'assistant/message',
          data: { message: { role: 'assistant', content: [{ type: 'text', text: 'live-done' }] } },
        },
      })
    }
    if (watched.some(e => e.kind === 'assistant-stream') && watched.some(e => e.kind === 'event' && e.seq === 3)) {
      break
    }
  }

  assert.equal(watched[0].kind, 'snapshot')
  const streamEv = watched.find(e => e.kind === 'assistant-stream')
  assert.ok(streamEv)
  assert.equal(streamEv.textDelta, 'live-chunk')
  const liveMsgEv = watched.find(e => e.kind === 'event' && e.seq === 3)
  assert.ok(liveMsgEv)
  assert.equal(liveMsgEv.type, 'assistant/message')

  await waitUntil(
    () => host.getRequests().some(r => r.kind === 'ws-cancel' && r.endpoint === 'session/follow'),
    { label: 'ws-cancel after watchSession break' },
  )

  // Replay from throughSeq: 1 -> skips seq 1 and omits snapshot
  const replayed = []
  for await (const ev of client.watchSession('s-watch-1', { throughSeq: 1 })) {
    replayed.push(ev)
    if (ev.seq === 3) break
  }
  assert.equal(replayed.some(e => e.kind === 'snapshot'), false)
  assert.deepEqual(replayed.map(e => e.seq), [2, 3])
})

test('F1.6: exportMarkdown controls includeTools and exportedAt, and close() is idempotent', async t => {
  const { host, client } = await setupClientWithCookie(t)
  host.seedSession({
    sessionId: 's-export-1',
    title: 'Export Session',
    cwd: 'D:/projects/demo',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'List workspace' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'c1', name: 'list_dir', arguments: '{"path":"."}' } },
      { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Workspace is clean.' }] } } },
    ],
  })
  await client.connect()

  const exportedAt = new Date('2026-06-01T12:00:00.000Z')
  const mdWithoutTools = await client.exportMarkdown('s-export-1', { includeTools: false, exportedAt })
  assert.match(mdWithoutTools, /^# Export Session\n/)
  assert.match(mdWithoutTools, /- Session ID: `s-export-1`/)
  assert.match(mdWithoutTools, /- 导出时间: `2026-06-01T12:00:00\.000Z`/)
  assert.match(mdWithoutTools, /## 用户[\s\S]*List workspace/)
  assert.match(mdWithoutTools, /## 助手[\s\S]*Workspace is clean\./)
  assert.equal(mdWithoutTools.includes('list_dir'), false)

  const mdWithTools = await client.exportMarkdown('s-export-1', { includeTools: true, exportedAt })
  assert.match(mdWithTools, /工具调用 `list_dir`/)
  assert.match(mdWithTools, /Workspace is clean\./)

  await client.close()
  await client.close()
})

// ============================================================================
// F2: Package Exports, Zero-Dep dist/api.mjs & types/index.d.ts (6 tests)
// ============================================================================

test('F2.1: package.json exports, types, bin, files, and zero runtime dependencies contract', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.types, './types/index.d.ts')
  assert.deepEqual(pkg.exports, {
    '.': {
      types: './types/index.d.ts',
      import: './dist/api.mjs',
    },
    // The headless client on its own: importing this must not drag the TUI in.
    './core': {
      types: './types/core.d.ts',
      import: './dist/core.mjs',
    },
  })
  assert.deepEqual(pkg.bin, {
    'dsh-trail': './dist/dsh-trail.mjs',
  })
  assert.deepEqual(pkg.files, [
    'dist/dsh-trail.mjs',
    'dist/api.mjs',
    'dist/core.mjs',
    'types/index.d.ts',
    'types/core.d.ts',
    'deploy/config.example.toml',
    'README.md',
    'LICENSE',
  ])
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0)
})

test('F2.2: isolated consumer importing dsh-trail without ws or smol-toml runs createClient end-to-end', async t => {
  const consumerDir = makeTempDir(t, 'dsh-e2e-t1-consumer-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(async () => {
    await host.close()
  })

  host.seedSession({
    sessionId: 's-consumer-1',
    title: 'Consumer Smoke',
  })
  host.setBehavior({
    chunks: ['Consumer ', 'OK!'],
    turnDelayMs: 5,
    chunkDelayMs: 2,
  })

  const pkgDest = path.join(consumerDir, 'node_modules', 'dsh-trail')
  fs.mkdirSync(path.join(pkgDest, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(pkgDest, 'types'), { recursive: true })
  fs.mkdirSync(path.join(pkgDest, 'deploy'), { recursive: true })

  for (const rel of [
    'package.json',
    'dist/api.mjs',
    'dist/dsh-trail.mjs',
    'types/index.d.ts',
    'deploy/config.example.toml',
    'README.md',
    'LICENSE',
  ]) {
    fs.copyFileSync(path.join(REPO_ROOT, rel), path.join(pkgDest, rel))
  }

  assert.equal(fs.existsSync(path.join(consumerDir, 'node_modules', 'ws')), false)
  assert.equal(fs.existsSync(path.join(consumerDir, 'node_modules', 'smol-toml')), false)

  fs.writeFileSync(
    path.join(consumerDir, 'package.json'),
    JSON.stringify({ name: 'isolated-sdk-consumer', private: true, type: 'module' }, null, 2),
    'utf8',
  )
  const cookieFile = writeCookieFile(consumerDir, host.cookie)

  const scriptPath = path.join(consumerDir, 'consumer.mjs')
  fs.writeFileSync(
    scriptPath,
    [
      "import assert from 'node:assert/strict'",
      "import { createClient, parseConfigText, createSessionState, formatSessionMarkdown } from 'dsh-trail'",
      '',
      "const cfg = parseConfigText('base = \"http://127.0.0.1:3080\"\\n')",
      "assert.equal(cfg.base, 'http://127.0.0.1:3080')",
      '',
      'const localState = createSessionState()',
      "localState.ingest({ type: 'snapshot', header: { id: 'local-1', title: 'Local' }, cursor: 1, records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'ping' }] } } }] })",
      "const localMd = formatSessionMarkdown(localState, { sessionId: 'local-1' })",
      'assert.match(localMd, /# Local/)',
      '',
      `const client = createClient({ base: ${JSON.stringify(host.url)}, cookieFile: ${JSON.stringify(cookieFile)} })`,
      'const st = await client.connect()',
      "assert.equal(st.status, 'connected')",
      'const sessions = await client.listSessions()',
      "assert.deepEqual(sessions.map(s => s.sessionId), ['s-consumer-1'])",
      '',
      "const turn = await client.promptAndWait('s-consumer-1', 'hello')",
      "assert.equal(turn.status, 'completed')",
      "assert.equal(turn.text, 'Consumer OK!')",
      '',
      'const events = []',
      "for await (const ev of client.watchSession('s-consumer-1')) {",
      '  events.push(ev.kind)',
      "  if (ev.kind === 'snapshot') break",
      '}',
      "assert.deepEqual(events, ['snapshot'])",
      '',
      "const md = await client.exportMarkdown('s-consumer-1', { exportedAt: new Date('2026-06-01T00:00:00Z') })",
      'assert.match(md, /# Consumer Smoke/)',
      'assert.match(md, /Consumer OK!/)',
      '',
      'await client.close()',
      "process.stdout.write('CONSUMER_E2E_OK\\n')",
    ].join('\n'),
    'utf8',
  )

  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key === 'NODE_PATH' || key.startsWith('DSH_')) delete env[key]
  }
  env.DSH_HOME = path.join(consumerDir, '.dsh-empty')
  env.DSH_TRAIL_AUTO_PROBE = '0'

  const res = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: consumerDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error('isolated consumer script timed out'))
    }, 15_000)
    child.once('error', err => { clearTimeout(timer); reject(err) })
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }) })
  })

  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.signal, null)
  assert.equal(res.stdout.trim(), 'CONSUMER_E2E_OK')
  assert.equal(res.stderr, '')
})

test('F2.3: dist/api.mjs matches all 30 exports of src/api.mjs, has no shebang, and helper exports work', () => {
  const distSource = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'api.mjs'), 'utf8')
  assert.equal(distSource.startsWith('#!'), false, 'dist/api.mjs must not start with a CLI shebang')

  const srcKeys = Object.keys(srcApi).sort()
  const distKeys = Object.keys(distApi).sort()
  assert.equal(srcKeys.length, 30)
  assert.deepEqual(distKeys, srcKeys)
  for (const key of distKeys) {
    assert.equal(typeof distApi[key], 'function', `dist/api.mjs export ${key} must be a function`)
  }

  const theme = distApi.createTheme('midnight', { capability: 'truecolor' })
  assert.equal(theme.name, 'midnight')
  assert.equal(theme.capability, 'truecolor')
  assert.match(theme.paint('user', 'hello'), /\x1b\[[0-9;]+mhello\x1b\[0m/)

  const keymap = distApi.createKeymap()
  const globals = keymap.describe('global')
  assert.ok(Array.isArray(globals) && globals.length > 0)
  assert.equal(typeof keymap.label('quit'), 'string')

  const details = distApi.createDetails()
  assert.equal(details.get('reasoning'), 'summary')
  assert.equal(details.set('reasoning', 'full'), null)
  assert.equal(details.get('reasoning'), 'full')
  assert.match(details.describe(), /reasoning=full/)

  const history = distApi.createPromptHistory({ max: 2 })
  history.record('alpha')
  history.record('beta')
  assert.deepEqual(history.entries(), ['alpha', 'beta'])
  assert.equal(history.prev('draft'), 'beta')

  const sample = distApi.sampleConfig()
  const parsed = distApi.parseConfigText(sample)
  assert.equal(parsed.base, 'http://127.0.0.1:3080')
})

test('F2.4: dist/api.mjs full watchSession, promptAndWait(pendingBehavior: return), listPending, respondPending, exportMarkdown, close workflow', async t => {
  const { host, client } = await setupClientWithCookie(t, {}, distApi.createClient)
  host.seedSession({ sessionId: 's-dist-flow', title: 'Dist Workflow' })
  await client.connect()

  host.setBehavior({
    pendingOnPrompt: {
      kind: 'approval',
      request: { toolName: 'edit_file', callId: 'call-dist-1', reason: 'Apply edit' },
    },
    chunks: (_prompt, _session, decision) => [`Result:${decision}`],
    turnDelayMs: 5,
    chunkDelayMs: 2,
  })

  const watchedEvents = []
  const watchTask = (async () => {
    for await (const ev of client.watchSession('s-dist-flow')) {
      watchedEvents.push(ev)
      if (ev.kind === 'event' && ev.type === 'turn/end') break
    }
  })()

  await waitUntil(
    () => host.getRequests().some(r => r.kind === 'ws-open' && r.endpoint === 'session/follow'),
    { label: 'watchSession WS open' },
  )

  const pendingRes = await client.promptAndWait('s-dist-flow', 'edit file', {
    pendingBehavior: 'return',
  })
  assert.equal(pendingRes.status, 'pending')
  assert.equal(pendingRes.pending?.kind, 'approval')
  assert.equal(pendingRes.pending?.toolName, 'edit_file')

  const listed = await client.listPending('s-dist-flow')
  assert.equal(listed.length, 1)
  assert.equal(listed[0].requestId, pendingRes.pending.requestId)

  const responded = await client.respondPending('s-dist-flow', listed[0].requestId, 'allowed-once')
  assert.equal(responded.ok, true)
  assert.equal(responded.requestId, listed[0].requestId)

  await watchTask
  assert.ok(watchedEvents.some(e => e.kind === 'snapshot'))
  assert.ok(watchedEvents.some(e => e.kind === 'assistant-stream' && e.textDelta === 'Result:allowed-once'))
  assert.ok(watchedEvents.some(e => e.kind === 'event' && e.type === 'turn/end'))

  const md = await client.exportMarkdown('s-dist-flow', {
    includeTools: true,
    exportedAt: new Date('2026-06-01T00:00:00.000Z'),
  })
  assert.match(md, /^# Dist Workflow\n/)
  assert.match(md, /Result:allowed-once/)

  await client.close()
})

test('F2.5: types/index.d.ts declares all 30 exports and TrailClient methods, has no any leaks, and passes stripTypeScriptTypes', async t => {
  const dtsText = fs.readFileSync(path.join(REPO_ROOT, 'types', 'index.d.ts'), 'utf8')

  assert.equal(/:\s*any\b|<any>|\bany\[\]|\bas\s+any\b/.test(dtsText), false, 'unexpected any leak in types/index.d.ts')

  const srcKeys = Object.keys(srcApi).sort()
  assert.equal(srcKeys.length, 30)
  for (const sym of srcKeys) {
    const fnRe = new RegExp(`export\\s+(?:declare\\s+)?(?:function|const)\\s+${sym}\\b`)
    assert.match(dtsText, fnRe, `types/index.d.ts missing export ${sym}`)
  }

  const trailClientMatch = dtsText.match(/export interface TrailClient\s*\{([\s\S]*?)\n\}/)
  assert.ok(trailClientMatch, 'TrailClient interface not found in types/index.d.ts')
  const trailClientBody = trailClientMatch[1]

  const tmpDir = makeTempDir(t, 'dsh-e2e-t1-dts-')
  const dummyClient = srcApi.createClient({
    base: 'http://127.0.0.1:3080',
    cookieFile: writeCookieFile(tmpDir, 'dsh-auth-x=v1.e30.sig'),
  })
  t.after(() => dummyClient.close())

  for (const member of Object.keys(dummyClient)) {
    assert.match(trailClientBody, new RegExp(`\\b${member}\\b`), `TrailClient missing member ${member}`)
  }

  if (typeof moduleApi.stripTypeScriptTypes === 'function') {
    const stripped = moduleApi.stripTypeScriptTypes(dtsText, { mode: 'strip' })
    assert.equal(typeof stripped, 'string')
  }
})

test('F2.6: package.json files entries exist on disk and dist/api.mjs bundles third-party dependencies cleanly', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  assert.equal(Object.hasOwn(pkg, 'dependencies'), false)

  for (const rel of pkg.files) {
    const full = path.join(REPO_ROOT, rel)
    assert.equal(fs.existsSync(full), true, `declared package file missing on disk: ${rel}`)
    const stat = fs.statSync(full)
    assert.ok(stat.size > 0, `declared package file is empty: ${rel}`)
  }

  const distApiText = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'api.mjs'), 'utf8')
  assert.match(distApiText, /Squirrel Chat|BSD-3-Clause/, 'dist/api.mjs should bundle smol-toml license')
  assert.match(distApiText, /Einar Otto Stangvik|MIT License/, 'dist/api.mjs should bundle ws license')
  assert.equal(/from\s+['"](?:ws|smol-toml)['"]/.test(distApiText), false, 'dist/api.mjs must not import ws or smol-toml externally')
})
