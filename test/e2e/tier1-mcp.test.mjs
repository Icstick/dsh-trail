// Tier 1 E2E tests for MCP Server (F3), 8 MCP Tools & Schema Validation (F4),
// and Default Read-Only Boundary & Elicitation Confirmation (F5).
// Opaque-box tests using only Node built-ins, ./harness/*, and public ../../dist/api.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnMcpClient } from './harness/mcp-client.mjs'
import { runCli, REPO_ROOT } from './harness/tui-runner.mjs'
import { assertJsonSchema } from './harness/assertions.mjs'
import { sampleConfig, parseConfigText } from '../../src/api.mjs'

function parseToolJson(result) {
  assert.ok(result && Array.isArray(result.content) && result.content.length >= 1, 'expected MCP tool content array')
  assert.equal(result.content[0].type, 'text')
  return JSON.parse(result.content[0].text)
}

async function initMcp(mcp, {
  protocolVersion = '2025-06-18',
  capabilities = {},
  clientInfo = { name: 'tier1-mcp-e2e', version: '1.0.0' },
} = {}) {
  const initRes = await mcp.request('initialize', {
    protocolVersion,
    capabilities,
    clientInfo,
  })
  mcp.notify('notifications/initialized')
  return initRes
}

async function waitForCondition(predicate, timeoutMs = 3000, intervalMs = 10) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  return false
}

// ============================================================================
// F3: Zero-Dependency Stdio MCP Server (5 tests)
// ============================================================================

test('F3.1: MCP initialize handshake, serverInfo, capabilities, notifications/initialized, and ping', async t => {
  const mcp = await spawnMcpClient({ base: 'http://127.0.0.1:9' })
  t.after(() => mcp.close())

  const initRes = await mcp.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'e2e-f3-1', version: '1.0.0' },
  })

  assert.equal(initRes.protocolVersion, '2025-06-18')
  assert.equal(initRes.serverInfo?.name, 'dsh-trail')
  assert.equal(typeof initRes.serverInfo?.version, 'string')
  assert.ok(initRes.serverInfo.version.length > 0)
  assert.equal(initRes.capabilities?.tools?.listChanged, false)

  mcp.notify('notifications/initialized')

  const pingRes = await mcp.request('ping')
  assert.deepEqual(pingRes, {})
  assert.deepEqual(mcp.getStdoutViolations(), [])
  assert.deepEqual(mcp.getNullIdErrors(), [])
})

test('F3.2: protocolVersion negotiation supports 2025-03-26, 2024-11-05, and falls back for unknown versions', async () => {
  const cases = [
    { requested: '2025-03-26', expected: '2025-03-26' },
    { requested: '2024-11-05', expected: '2024-11-05' },
    { requested: '1999-01-01', expected: '2025-06-18' },
  ]

  for (const { requested, expected } of cases) {
    const mcp = await spawnMcpClient({ base: 'http://127.0.0.1:9' })
    try {
      const initRes = await initMcp(mcp, { protocolVersion: requested })
      assert.equal(initRes.protocolVersion, expected)
      const pingRes = await mcp.request('ping')
      assert.deepEqual(pingRes, {})
      assert.deepEqual(mcp.getStdoutViolations(), [])
    } finally {
      await mcp.close()
    }
  }
})

test('F3.3: lazy offline-tolerant startup runs initialize, tools/list, ping, and doctor with Host offline', async t => {
  const mcp = await spawnMcpClient({
    base: 'http://127.0.0.1:9',
    configToml: 'base = "http://127.0.0.1:9"\n',
  })
  t.after(() => mcp.close())

  const initRes = await initMcp(mcp)
  assert.equal(initRes.serverInfo.name, 'dsh-trail')

  const pingRes = await mcp.request('ping')
  assert.deepEqual(pingRes, {})

  const listRes = await mcp.request('tools/list')
  assert.equal(listRes.tools.length, 8)

  const docRes = await mcp.request('tools/call', { name: 'doctor', arguments: {} })
  assert.notEqual(docRes.isError, true)
  const report = parseToolJson(docRes)
  assert.equal(typeof report.exitCode, 'number')
  assert.ok(Array.isArray(report.checks) && report.checks.length > 0)

  const exitInfo = await mcp.close()
  assert.equal(exitInfo.code, 0)
  assert.equal(exitInfo.signal, null)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F3.4: stdout purity, stderr isolation, and notifications/cancelled aborts in-flight request cleanly', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-f3-cancel',
    title: 'Cancel Test Session',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'seed' }] } },
    ],
  })

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "allow-prompt-and-readwrite"\n',
  })
  t.after(() => mcp.close())

  await initMcp(mcp)

  // Warm connection first so the subsequent write call blocks predictably in turnDelayMs.
  const initialList = await mcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  assert.equal(parseToolJson(initialList).count, 1)

  host.setBehavior({ turnDelayMs: 2500, chunks: ['should-not-finish'] })

  const cancelReqId = 777
  const inFlightPromise = mcp.requestRaw('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-f3-cancel', text: 'slow turn', wait: true },
  }, { id: cancelReqId, timeoutMs: 8000 })

  const promptDispatched = await waitForCondition(
    () => host.getRequests().some(r => r.rpcMethod === 'session/prompt'),
    3000,
  )
  assert.equal(promptDispatched, true, 'expected session/prompt RPC to reach loopback host')

  mcp.notify('notifications/cancelled', { requestId: cancelReqId, reason: 'client cancelled' })

  const cancelledEnvelope = await inFlightPromise
  assert.equal(cancelledEnvelope.id, cancelReqId)
  assert.notEqual(cancelledEnvelope.result?.isError, true)
  const cancelledBody = parseToolJson(cancelledEnvelope.result)
  assert.equal(cancelledBody.waited, true)
  assert.equal(cancelledBody.sessionId, 's-f3-cancel')
  assert.equal(cancelledBody.status, 'cancelled')

  // Server must remain responsive after cancellation.
  const pingAfter = await mcp.request('ping')
  assert.deepEqual(pingAfter, {})
  assert.equal(typeof mcp.getStderr(), 'string')
  assert.deepEqual(mcp.getStdoutViolations(), [])
  assert.deepEqual(mcp.getNullIdErrors(), [])
})

test('F3.5: dsh-trail --help documents mcp and graceful stdin EOF shutdown exits 0', async t => {
  const helpRes = await runCli(['--help'])
  assert.equal(helpRes.code, 0)
  assert.equal(helpRes.signal, null)
  assert.match(helpRes.stdout, /\bmcp\b/)

  const mcp = await spawnMcpClient({ base: 'http://127.0.0.1:9' })
  t.after(() => mcp.close())

  await initMcp(mcp)
  assert.deepEqual(await mcp.request('ping'), {})

  const exitInfo = await mcp.close()
  assert.equal(exitInfo.code, 0)
  assert.equal(exitInfo.signal, null)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

// ============================================================================
// F4: 8 MCP Tools & Strict JSON Schema Validation (6 tests)
// ============================================================================

test('F4.1: tools/list returns exact 8 tools with strict inputSchema validated via assertJsonSchema', async t => {
  const mcp = await spawnMcpClient({ base: 'http://127.0.0.1:9' })
  t.after(() => mcp.close())

  await initMcp(mcp)
  const listRes = await mcp.request('tools/list')
  assert.ok(Array.isArray(listRes.tools))

  const expectedNames = [
    'list_sessions',
    'read_session',
    'list_pending',
    'export_markdown',
    'doctor',
    'create_session',
    'send_prompt',
    'answer_pending',
  ]
  const actualNames = listRes.tools.map(tool => tool.name)
  assert.deepEqual([...actualNames].sort(), [...expectedNames].sort())

  const byName = new Map(listRes.tools.map(tool => [tool.name, tool]))
  for (const name of expectedNames) {
    const spec = byName.get(name)
    assert.ok(spec, `missing tool ${name}`)
    assert.equal(typeof spec.description, 'string')
    assert.ok(spec.description.length > 0)
    assert.equal(spec.inputSchema?.type, 'object', `${name} inputSchema.type must be object`)
    assert.equal(spec.inputSchema?.additionalProperties, false, `${name} inputSchema.additionalProperties must be false`)
  }

  assertJsonSchema({}, byName.get('list_sessions').inputSchema, 'list_sessions (empty)')
  assertJsonSchema({ includeSubagents: true }, byName.get('list_sessions').inputSchema, 'list_sessions (full)')

  assertJsonSchema(
    { sessionId: 's1', maxMessages: 50, beforeSeq: 10, includeTools: false, timeoutMs: 5000 },
    byName.get('read_session').inputSchema,
    'read_session',
  )
  assertJsonSchema(
    { sessionId: 's1', includeState: true, includeStream: true, settleMs: 25 },
    byName.get('list_pending').inputSchema,
    'list_pending',
  )
  assertJsonSchema(
    { sessionId: 's1', includeTools: true, maxMessages: 1000 },
    byName.get('export_markdown').inputSchema,
    'export_markdown',
  )
  assertJsonSchema({ host: 'local', allHosts: false, verbose: true }, byName.get('doctor').inputSchema, 'doctor')
  assertJsonSchema({ cwd: '/tmp/proj' }, byName.get('create_session').inputSchema, 'create_session (cwd)')
  assertJsonSchema({ workspaceId: 'ws-1' }, byName.get('create_session').inputSchema, 'create_session (ws)')
  assertJsonSchema(
    {
      sessionId: 's1',
      text: 'hello',
      mode: 'queue',
      wait: true,
      timeoutMs: 10000,
      cancelOnTimeout: false,
      pendingBehavior: 'return',
    },
    byName.get('send_prompt').inputSchema,
    'send_prompt',
  )
  assertJsonSchema(
    { sessionId: 's1', requestId: 'req-1', decision: 'allowed-once' },
    byName.get('answer_pending').inputSchema,
    'answer_pending (decision)',
  )
  assertJsonSchema(
    { sessionId: 's1', requestId: 'req-2', answers: [{ id: 'q1', selected: ['Yes'] }] },
    byName.get('answer_pending').inputSchema,
    'answer_pending (answers)',
  )
  assertJsonSchema(
    { sessionId: 's1', requestId: 'req-3', kind: 'next', clientId: 'c1' },
    byName.get('answer_pending').inputSchema,
    'answer_pending (kind)',
  )
})

test('F4.2: list_sessions returns seeded sessions and respects includeSubagents flag', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-f4-main',
    title: 'Primary Session',
    cwd: '/workspace/main',
    origin: 'loopback',
    running: false,
    updatedAt: 2000,
  })
  host.seedSession({
    sessionId: 's-f4-sub',
    title: 'Subagent Worker',
    cwd: '/workspace/sub',
    origin: 'subagent',
    running: true,
    updatedAt: 1000,
  })

  const mcp = await spawnMcpClient({ base: host.url, cookie: host.cookie })
  t.after(() => mcp.close())
  await initMcp(mcp)

  const defaultRes = await mcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  assert.notEqual(defaultRes.isError, true)
  const defaultBody = parseToolJson(defaultRes)
  assert.equal(defaultBody.base, host.url)
  assert.equal(defaultBody.count, 1)
  assert.equal(defaultBody.sessions[0].sessionId, 's-f4-main')
  assert.equal(defaultBody.sessions[0].title, 'Primary Session')
  assert.equal(defaultBody.sessions[0].cwd, '/workspace/main')
  assert.equal(defaultBody.sessions[0].running, false)
  assert.equal(defaultBody.sessions[0].origin, 'loopback')

  const allRes = await mcp.request('tools/call', {
    name: 'list_sessions',
    arguments: { includeSubagents: true },
  })
  assert.notEqual(allRes.isError, true)
  const allBody = parseToolJson(allRes)
  assert.equal(allBody.count, 2)
  assert.deepEqual(
    allBody.sessions.map(s => s.sessionId).sort(),
    ['s-f4-main', 's-f4-sub'],
  )
})

test('F4.3: read_session supports snapshot mode (includeTools filter) and beforeSeq page mode', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-f4-read',
    title: 'Read Session',
    cwd: '/workspace/read',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'first' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'reply 1' }] } } },
      { seq: 3, type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: '{"path":"a.txt"}' } },
      { seq: 4, type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 5, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'final' }] } } },
    ],
  })

  const mcp = await spawnMcpClient({ base: host.url, cookie: host.cookie })
  t.after(() => mcp.close())
  await initMcp(mcp)

  const snapFull = parseToolJson(await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-f4-read', includeTools: true },
  }))
  assert.equal(snapFull.sessionId, 's-f4-read')
  assert.equal(snapFull.mode, 'snapshot')
  assert.equal(snapFull.title, 'Read Session')
  assert.equal(snapFull.cwd, '/workspace/read')
  assert.equal(snapFull.cursor, 5)
  assert.equal(snapFull.hasMore, false)
  assert.equal(snapFull.running, false)
  assert.equal(snapFull.queueLength, 0)
  assert.equal(snapFull.pendingCount, 0)
  assert.equal(snapFull.count, 5)
  assert.equal(snapFull.events.some(e => e.type === 'tool/call'), true)

  const snapNoTools = parseToolJson(await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-f4-read', includeTools: false },
  }))
  assert.equal(snapNoTools.mode, 'snapshot')
  assert.equal(snapNoTools.count, 3)
  assert.equal(snapNoTools.events.every(e => !String(e.type).startsWith('tool/')), true)

  const pageRes = parseToolJson(await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-f4-read', beforeSeq: 5, maxMessages: 2, includeTools: true },
  }))
  assert.equal(pageRes.sessionId, 's-f4-read')
  assert.equal(pageRes.mode, 'page')
  assert.equal(pageRes.beforeSeq, 5)
  assert.equal(pageRes.hasMore, true)
  assert.equal(pageRes.count, 2)
  assert.deepEqual(pageRes.events.map(e => e.seq), [3, 4])
})

test('F4.4: export_markdown returns sanitized Markdown with optional includeTools', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-f4-md',
    title: 'Markdown Export',
    cwd: '/workspace/md',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Inspect config' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'c-md', name: 'inspect_file', arguments: '{"path":"app.toml"}' } },
      { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-md', isError: false, content: [{ type: 'text', text: 'port = 3080' }] } } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Config looks clean.' }] } } },
    ],
  })

  const mcp = await spawnMcpClient({ base: host.url, cookie: host.cookie })
  t.after(() => mcp.close())
  await initMcp(mcp)

  const withoutToolsRes = await mcp.request('tools/call', {
    name: 'export_markdown',
    arguments: { sessionId: 's-f4-md', includeTools: false },
  })
  assert.notEqual(withoutToolsRes.isError, true)
  const mdWithoutTools = withoutToolsRes.content[0].text
  assert.match(mdWithoutTools, /^# Markdown Export/m)
  assert.match(mdWithoutTools, /s-f4-md/)
  assert.match(mdWithoutTools, /Inspect config/)
  assert.match(mdWithoutTools, /Config looks clean\./)
  assert.equal(mdWithoutTools.includes('inspect_file'), false)

  const withToolsRes = await mcp.request('tools/call', {
    name: 'export_markdown',
    arguments: { sessionId: 's-f4-md', includeTools: true },
  })
  assert.notEqual(withToolsRes.isError, true)
  const mdWithTools = withToolsRes.content[0].text
  assert.match(mdWithTools, /^# Markdown Export/m)
  assert.match(mdWithTools, /Inspect config/)
  assert.match(mdWithTools, /inspect_file/)
  assert.match(mdWithTools, /Config looks clean\./)
})

test('F4.5: doctor tool executes offline and returns structured JSON report', async t => {
  const mcp = await spawnMcpClient({
    base: 'http://127.0.0.1:9',
    configToml: 'base = "http://127.0.0.1:9"\nmcpPermission = "read-only"\n',
  })
  t.after(() => mcp.close())
  await initMcp(mcp)

  const res = await mcp.request('tools/call', {
    name: 'doctor',
    arguments: { verbose: true },
  })
  assert.notEqual(res.isError, true)

  const report = parseToolJson(res)
  assert.equal(typeof report.exitCode, 'number')
  assert.equal(typeof report.version, 'string')
  assert.ok(report.version.length > 0)
  assert.ok(report.runtime && typeof report.runtime === 'object')
  assert.ok(report.summary && typeof report.summary === 'object')
  assert.equal(typeof report.summary.ok, 'number')
  assert.equal(typeof report.summary.warn, 'number')
  assert.equal(typeof report.summary.fail, 'number')
  assert.ok(Array.isArray(report.checks) && report.checks.length > 0)
  for (const check of report.checks) {
    assert.equal(typeof check.id, 'string')
    assert.equal(typeof check.category, 'string')
    assert.equal(typeof check.status, 'string')
    assert.equal(typeof check.message, 'string')
  }
})

test('F4.6: create_session, send_prompt (wait=false & wait=true), list_pending, and answer_pending full lifecycle', async t => {
  const host = await createLoopbackHost({
    behavior: { chunks: ['Immediate turn complete!'], turnDelayMs: 5, chunkDelayMs: 2 },
  })
  t.after(() => host.close())

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "allow-prompt-and-readwrite"\n',
  })
  t.after(() => mcp.close())
  await initMcp(mcp)

  // 1. create_session
  const created = parseToolJson(await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: '/tmp/e2e-mcp-lifecycle' },
  }))
  assert.equal(created.ok, true)
  assert.equal(typeof created.sessionId, 'string')
  assert.ok(created.sessionId.length > 0)
  assert.equal(created.cwd, '/tmp/e2e-mcp-lifecycle')
  const sid = created.sessionId

  // 2. send_prompt with wait: false
  const asyncReceipt = parseToolJson(await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: sid, text: 'hello fire-and-forget', wait: false },
  }))
  assert.equal(asyncReceipt.waited, false)
  assert.equal(asyncReceipt.sessionId, sid)
  assert.equal(asyncReceipt.mode, 'queue')
  assert.equal(asyncReceipt.accepted, true)
  assert.equal(typeof asyncReceipt.requestId, 'string')

  // Wait for the async turn to settle before next turn
  const idle = await waitForCondition(() => host.state.sessions.get(sid)?.running === false, 3000)
  assert.equal(idle, true)

  // 3. send_prompt with wait: true completing cleanly
  const syncResult = parseToolJson(await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: sid, text: 'hello sync', wait: true },
  }))
  assert.equal(syncResult.waited, true)
  assert.equal(syncResult.sessionId, sid)
  assert.equal(syncResult.status, 'completed')
  assert.equal(syncResult.text, 'Immediate turn complete!')

  // 4. send_prompt with wait: true pausing on pending approval -> list_pending -> answer_pending
  host.setBehavior({
    pendingOnPrompt: {
      kind: 'approval',
      request: { toolName: 'write_file', reason: 'Approve creating output.txt' },
    },
    chunks: ['Write approved!'],
  })

  const pendingTurn = parseToolJson(await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: sid, text: 'trigger approval', wait: true, pendingBehavior: 'return' },
  }))
  assert.equal(pendingTurn.waited, true)
  assert.equal(pendingTurn.status, 'pending')
  assert.ok(pendingTurn.pending?.requestId)

  const pendingList = parseToolJson(await mcp.request('tools/call', {
    name: 'list_pending',
    arguments: { sessionId: sid },
  }))
  assert.equal(pendingList.sessionId, sid)
  assert.equal(pendingList.count, 1)
  assert.equal(pendingList.items[0].requestId, pendingTurn.pending.requestId)
  assert.equal(pendingList.items[0].kind, 'approval')

  const answered = parseToolJson(await mcp.request('tools/call', {
    name: 'answer_pending',
    arguments: {
      sessionId: sid,
      requestId: pendingList.items[0].requestId,
      decision: 'allowed-once',
    },
  }))
  assert.equal(answered.ok, true)
  assert.equal(answered.sessionId, sid)
  assert.equal(answered.requestId, pendingList.items[0].requestId)
  assert.deepEqual(answered.outcome, { kind: 'result', value: 'allowed-once' })
})

// ============================================================================
// F5: Default read-only Boundary, Config & Interactive Confirmation (5 tests)
// ============================================================================

test('F5.1: deploy/config.example.toml matches sampleConfig() with LF endings and read-only mcpPermission default', () => {
  const examplePath = path.join(REPO_ROOT, 'deploy', 'config.example.toml')
  const exampleText = fs.readFileSync(examplePath, 'utf8')

  assert.equal(exampleText.includes('\r\n'), false, 'deploy/config.example.toml must use LF endings')
  assert.equal(exampleText, sampleConfig(), 'deploy/config.example.toml must match sampleConfig()')
  assert.match(exampleText, /mcpPermission/)
  assert.match(exampleText, /allow-prompt-and-readwrite/)

  assert.equal(parseConfigText(exampleText).mcpPermission, 'read-only')
  assert.equal(parseConfigText('').mcpPermission, 'read-only')
  assert.equal(
    parseConfigText('mcpPermission = "allow-prompt-and-readwrite"\n').mcpPermission,
    'allow-prompt-and-readwrite',
  )
})

test('F5.2: default read-only config allows all 5 read-only tools directly with zero elicitation/create requests', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-f5-ro',
    title: 'Read-Only Session',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'check' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } } },
    ],
  })

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: '',
    onServerRequest: 'decline',
  })
  t.after(() => mcp.close())

  await initMcp(mcp, { capabilities: { elicitation: { form: {} } } })

  const docRes = await mcp.request('tools/call', { name: 'doctor', arguments: {} })
  const listRes = await mcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  const readRes = await mcp.request('tools/call', { name: 'read_session', arguments: { sessionId: 's-f5-ro' } })
  const pendRes = await mcp.request('tools/call', { name: 'list_pending', arguments: { sessionId: 's-f5-ro' } })
  const expRes = await mcp.request('tools/call', { name: 'export_markdown', arguments: { sessionId: 's-f5-ro' } })

  for (const res of [docRes, listRes, readRes, pendRes, expRes]) {
    assert.notEqual(res.isError, true)
  }
  assert.equal(parseToolJson(listRes).count, 1)
  assert.equal(parseToolJson(readRes).sessionId, 's-f5-ro')
  assert.equal(parseToolJson(pendRes).count, 0)
  assert.match(expRes.content[0].text, /Read-Only Session/)
  assert.equal(mcp.getServerRequests().length, 0)
})

test('F5.3: default read-only mode triggers elicitation/create for write tools and executes on approval', async t => {
  const host = await createLoopbackHost({
    behavior: { chunks: ['Approved response'], turnDelayMs: 5, chunkDelayMs: 2 },
  })
  t.after(() => host.close())

  host.seedSession({ sessionId: 's-f5-approve', title: 'Approve Target' })
  host.queuePending({
    sessionId: 's-f5-approve',
    eventId: 'ev-f5-q1',
    kind: 'question',
    request: { questions: [{ id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }] }] },
  })

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: '',
    onServerRequest: 'approve',
  })
  t.after(() => mcp.close())

  await initMcp(mcp, { capabilities: { elicitation: { form: {} } } })

  const created = await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: '/tmp/f5-approved-dir' },
  })
  assert.notEqual(created.isError, true)
  assert.equal(parseToolJson(created).ok, true)

  const prompted = await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-f5-approve', text: 'approved write prompt', wait: false },
  })
  assert.notEqual(prompted.isError, true)
  assert.equal(parseToolJson(prompted).accepted, true)

  const answered = await mcp.request('tools/call', {
    name: 'answer_pending',
    arguments: {
      sessionId: 's-f5-approve',
      requestId: 'ev-f5-q1',
      answers: [{ id: 'q1', selected: ['Yes'] }],
    },
  })
  assert.notEqual(answered.isError, true)
  assert.equal(parseToolJson(answered).ok, true)

  const srvReqs = mcp.getServerRequests()
  assert.equal(srvReqs.length, 3)
  for (const req of srvReqs) {
    assert.equal(req.method, 'elicitation/create')
    assert.equal(typeof req.params?.message, 'string')
    assert.ok(req.params.message.trim().length > 0)
    assert.equal(req.params?.requestedSchema?.type, 'object')
    assert.equal(req.params?.requestedSchema?.properties?.approved?.type, 'boolean')
    assert.deepEqual(req.params?.requestedSchema?.required, ['approved'])
    assertJsonSchema({ approved: true }, req.params.requestedSchema, 'elicitation.requestedSchema')
  }
  assert.match(srvReqs[0].params.message, /\/tmp\/f5-approved-dir/)
  assert.match(srvReqs[1].params.message, /s-f5-approve/)
  assert.match(srvReqs[2].params.message, /ev-f5-q1/)
})

test('F5.4: default read-only mode denies write tools on decline or missing elicitation without Host RPC', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())
  host.seedSession({ sessionId: 's-f5-deny', title: 'Deny Target' })

  // 1. User declines elicitation
  const mcpDecline = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: '',
    onServerRequest: 'decline',
  })
  t.after(() => mcpDecline.close())
  await initMcp(mcpDecline, { capabilities: { elicitation: { form: {} } } })

  const deniedCalls = [
    ['create_session', { cwd: '/tmp/denied-cwd' }],
    ['send_prompt', { sessionId: 's-f5-deny', text: 'blocked prompt' }],
    ['answer_pending', { sessionId: 's-f5-deny', requestId: 'ev-none', decision: 'allowed-once' }],
  ]
  for (const [name, args] of deniedCalls) {
    const res = await mcpDecline.request('tools/call', { name, arguments: args })
    assert.equal(res.isError, true)
    const body = parseToolJson(res)
    assert.equal(body.code, 'ERR_WRITE_DENIED_DECLINED')
    assert.match(body.error, /allow-prompt-and-readwrite/)
  }
  assert.equal(mcpDecline.getServerRequests().length, 3)

  // 2. Client does not advertise elicitation capability
  const mcpNoCap = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: '',
    onServerRequest: 'approve',
  })
  t.after(() => mcpNoCap.close())
  await initMcp(mcpNoCap, { capabilities: {} })

  const noCapRes = await mcpNoCap.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-f5-deny', text: 'no elicitation cap' },
  })
  assert.equal(noCapRes.isError, true)
  const noCapBody = parseToolJson(noCapRes)
  assert.equal(noCapBody.code, 'ERR_WRITE_DENIED_NO_ELICITATION')
  assert.match(noCapBody.error, /allow-prompt-and-readwrite/)
  assert.equal(mcpNoCap.getServerRequests().length, 0)

  // Neither denied client should have dispatched any RPC to the Host.
  assert.equal(host.getRequests().length, 0)
})

test('F5.5: mcpPermission = "allow-prompt-and-readwrite" executes all write tools directly without elicitation', async t => {
  const host = await createLoopbackHost({
    behavior: { chunks: ['Permitted write'], turnDelayMs: 5, chunkDelayMs: 2 },
  })
  t.after(() => host.close())

  host.seedSession({ sessionId: 's-f5-rw', title: 'ReadWrite Target' })

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "allow-prompt-and-readwrite"\n',
    onServerRequest: 'decline',
  })
  t.after(() => mcp.close())

  await initMcp(mcp, { capabilities: {} })

  const created = await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: '/tmp/f5-rw-dir' },
  })
  assert.notEqual(created.isError, true)
  assert.equal(parseToolJson(created).ok, true)

  const prompted = await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-f5-rw', text: 'direct write prompt', wait: true },
  })
  assert.notEqual(prompted.isError, true)
  const promptBody = parseToolJson(prompted)
  assert.equal(promptBody.waited, true)
  assert.equal(promptBody.status, 'completed')
  assert.equal(promptBody.text, 'Permitted write')

  host.queuePending({
    sessionId: 's-f5-rw',
    eventId: 'ev-f5-rw1',
    kind: 'approval',
    request: { toolName: 'edit_file', reason: 'Permitted mode approval' },
  })

  const answered = await mcp.request('tools/call', {
    name: 'answer_pending',
    arguments: {
      sessionId: 's-f5-rw',
      requestId: 'ev-f5-rw1',
      decision: 'allowed-once',
    },
  })
  assert.notEqual(answered.isError, true)
  assert.equal(parseToolJson(answered).ok, true)

  assert.equal(mcp.getServerRequests().length, 0)
})
