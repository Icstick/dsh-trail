// Tier 2 opaque-box boundary, error & corner-case E2E tests for MCP Server (F3, F4, F5).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnMcpClient } from './harness/mcp-client.mjs'
import { REPO_ROOT, runCli } from './harness/tui-runner.mjs'
import { assertJsonSchema } from './harness/assertions.mjs'

function parseToolJson(result) {
  assert.ok(result && Array.isArray(result.content) && result.content.length > 0, 'tool result must contain content')
  assert.equal(result.content[0].type, 'text')
  return JSON.parse(result.content[0].text)
}

async function initMcp(mcp, capabilities = {}) {
  const initRes = await mcp.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities,
    clientInfo: { name: 'tier2-mcp-e2e', version: '1.0.0' },
  })
  mcp.notify('notifications/initialized')
  return initRes
}

async function waitUntil(predicate, timeoutMs = 2000, stepMs = 10) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
  assert.fail(`Condition not met within ${timeoutMs}ms`)
}

// ============================================================================
// F3: Zero-dependency stdio MCP Server (6 tests)
// ============================================================================

test('F3.1: pre-initialize enforcement (-32002), ping pre-init, protocol fallback, and unknown method (-32601)', async t => {
  const mcp = await spawnMcpClient({ configToml: 'mcpPermission = "read-only"\n' })
  t.after(() => mcp.close())

  // ping is allowed before initialize
  assert.deepEqual(await mcp.request('ping'), {})

  // All other methods before initialize must reject with -32002
  for (const [method, params] of [
    ['tools/list', undefined],
    ['tools/call', { name: 'doctor', arguments: {} }],
    ['resources/list', undefined],
  ]) {
    await assert.rejects(
      () => mcp.requestRaw(method, params),
      err => err.code === -32002 && /not initialized/i.test(err.message),
    )
  }

  // Unsupported protocolVersion falls back to 2025-06-18
  const initRes = await mcp.request('initialize', {
    protocolVersion: '2020-01-01',
    capabilities: {},
    clientInfo: { name: 'legacy-client', version: '0.1.0' },
  })
  assert.equal(initRes.protocolVersion, '2025-06-18')
  assert.equal(initRes.serverInfo?.name, 'dsh-trail')
  assert.deepEqual(initRes.capabilities?.tools, { listChanged: false })

  mcp.notify('notifications/initialized')

  // Unknown method after initialize rejects with -32601
  await assert.rejects(
    () => mcp.requestRaw('resources/list'),
    err => err.code === -32601 && /Method not found/i.test(err.message),
  )

  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F3.2: malformed JSON-RPC frames (-32700, -32600, -32602), notification silence, and EOF flush', async t => {
  const mcp = await spawnMcpClient()
  t.after(() => mcp.close())

  // 1. Parse error -> id: null, -32700
  mcp.sendRaw('{bad json\n')
  // 2. Batch array -> id: null, -32600
  mcp.sendRaw('[{"jsonrpc":"2.0","id":9001,"method":"ping"}]\n')
  // 3. Invalid object id -> id: null, -32600
  mcp.sendRaw('{"jsonrpc":"2.0","id":{"nested":1},"method":"ping"}\n')
  // 4. Missing jsonrpc version -> -32600 (id preserved, does not crash transport)
  mcp.sendRaw('{"id":"raw-no-ver","method":"ping"}\n')
  // 5. Missing method -> -32600
  mcp.sendRaw('{"jsonrpc":"2.0","id":"raw-no-method"}\n')
  // 6. Notification with primitive params and unknown method -> MUST remain silent
  mcp.sendRaw('{"jsonrpc":"2.0","method":"unknown/notif","params":123}\n')

  // 7. Request with primitive params -> -32602
  await assert.rejects(
    () => mcp.requestRaw('ping', 'bad-primitive-params'),
    err => err.code === -32602,
  )

  // Sentinel ping confirms server stayed healthy and flushed prior lines
  assert.deepEqual(await mcp.request('ping'), {})

  const nullErrs = mcp.getNullIdErrors()
  assert.equal(nullErrs.length, 3)
  assert.equal(nullErrs[0].error.code, -32700)
  assert.equal(nullErrs[1].error.code, -32600)
  assert.equal(nullErrs[2].error.code, -32600)
  assert.deepEqual(mcp.getNotifications(), [])
  assert.deepEqual(mcp.getStdoutViolations(), [])

  // Trailing notification frame without trailing newline on stdin EOF exits cleanly
  mcp.sendRaw('{"jsonrpc":"2.0","method":"notifications/initialized"}')
  const exitInfo = await mcp.close()
  assert.equal(exitInfo.code, 0)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F3.3: initialize, tools/list, and tools/call invalid envelope params (-32602)', async t => {
  const mcp = await spawnMcpClient()
  t.after(() => mcp.close())

  // initialize with non-object params / non-string protocolVersion
  await assert.rejects(
    () => mcp.requestRaw('initialize', 'bad-params'),
    err => err.code === -32602,
  )
  await assert.rejects(
    () => mcp.requestRaw('initialize', { protocolVersion: 123 }),
    err => err.code === -32602,
  )

  await initMcp(mcp)

  // tools/list with array params
  await assert.rejects(
    () => mcp.requestRaw('tools/list', []),
    err => err.code === -32602,
  )

  // tools/call envelope errors -> -32602
  for (const badParams of [
    {},
    { name: '' },
    { name: 42 },
    { name: 'doctor', arguments: 'not-an-object' },
    { name: 'doctor', arguments: [] },
    { name: 'does_not_exist', arguments: {} },
  ]) {
    await assert.rejects(
      () => mcp.requestRaw('tools/call', badParams),
      err => err.code === -32602,
    )
  }

  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F3.4: offline lazy startup (doctor offline, dead host errors non-fatal) and live Host RPC recovery', async t => {
  // Part A: dead Host with no credentials
  const offlineMcp = await spawnMcpClient({ base: 'http://127.0.0.1:9' })
  t.after(() => offlineMcp.close())

  await initMcp(offlineMcp)

  // doctor runs offline without touching stdout
  const docRes = await offlineMcp.request('tools/call', { name: 'doctor', arguments: {} })
  assert.notEqual(docRes.isError, true)
  const docJson = parseToolJson(docRes)
  assert.equal(docJson.exitCode, 1)
  assert.ok(Array.isArray(docJson.checks) && docJson.checks.length > 0)

  // list_sessions fails cleanly without crashing MCP server
  const failList = await offlineMcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  assert.equal(failList.isError, true)
  const failJson = parseToolJson(failList)
  assert.ok(typeof failJson.error === 'string' && failJson.error.length > 0)

  assert.deepEqual(await offlineMcp.request('ping'), {})
  assert.deepEqual(offlineMcp.getStdoutViolations(), [])
  await offlineMcp.close()

  // Part B: live Host temporary RPC error then recovery
  const host = await createLoopbackHost()
  t.after(() => host.close())
  host.seedSession({ sessionId: 's-recover', title: 'Recovered Session' })
  host.setBehavior({
    rpcErrors: {
      'session/list': { code: 'HOST_BUSY', message: 'temporarily unavailable' },
    },
  })

  const liveMcp = await spawnMcpClient({ base: host.url, cookie: host.cookie })
  t.after(() => liveMcp.close())

  await initMcp(liveMcp)

  const errRes = await liveMcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  assert.equal(errRes.isError, true)
  const errJson = parseToolJson(errRes)
  assert.match(errJson.error, /HOST_BUSY|temporarily unavailable/i)

  host.setBehavior({ rpcErrors: {} })

  const okRes = await liveMcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  assert.notEqual(okRes.isError, true)
  const okJson = parseToolJson(okRes)
  assert.equal(okJson.count, 1)
  assert.equal(okJson.sessions[0].sessionId, 's-recover')
  assert.deepEqual(liveMcp.getStdoutViolations(), [])
})

test('F3.5: notifications/cancelled aborts in-flight slow tool call and keeps server responsive', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())
  host.seedSession({ sessionId: 's-slow', title: 'Slow Session' })
  host.setBehavior({ rpcDelayMs: 5000 })

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "allow-prompt-and-readwrite"\n',
  })
  t.after(() => mcp.close())

  await initMcp(mcp)

  const startedAt = Date.now()
  const slowCall = mcp.requestRaw(
    'tools/call',
    { name: 'list_sessions', arguments: {} },
    { id: 77, timeoutMs: 5000 },
  )

  await waitUntil(() => host.getRequests().some(r => r.rpcMethod === 'session/list'))
  mcp.notify('notifications/cancelled', { requestId: 77, reason: 'client cancelled' })

  const cancelled = await slowCall
  assert.ok(Date.now() - startedAt < 4000, 'cancelled call must return before 5000ms RPC delay')
  assert.equal(cancelled.result.isError, true)
  const errPayload = parseToolJson(cancelled.result)
  assert.equal(errPayload.code, 'ABORT_ERR')
  assert.match(errPayload.error, /abort|cancel/i)

  // Server stays healthy after cancellation
  host.setBehavior({ rpcDelayMs: 0 })
  assert.deepEqual(await mcp.request('ping'), {})
  const okAfter = await mcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  assert.notEqual(okAfter.isError, true)
  assert.equal(parseToolJson(okAfter).count, 1)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F3.6: CLI/config errors before MCP loop exit non-zero with 0 bytes on stdout', async () => {
  const extraArg = await runCli(['mcp', 'extra-positional'])
  assert.equal(extraArg.code, 1)
  assert.equal(extraArg.stdout, '')
  assert.ok(extraArg.stderr.trim().length > 0)

  const badToml = await runCli(['mcp'], { configToml: 'not = [valid toml\n' })
  assert.equal(badToml.code, 1)
  assert.equal(badToml.stdout, '')
  assert.ok(badToml.stderr.trim().length > 0)

  const missingHost = await runCli(['mcp', '--host', 'nonexistent'], {
    configToml: 'base = "http://127.0.0.1:3080"\n',
  })
  assert.equal(missingHost.code, 1)
  assert.equal(missingHost.stdout, '')
  assert.match(missingHost.stderr, /nonexistent/)
})

// ============================================================================
// F4: 8 MCP Tools & Strict JSON Schema Validation (6 tests)
// ============================================================================

test('F4.1: tools/list returns exact 8 tools with strict additionalProperties: false schemas', async t => {
  const mcp = await spawnMcpClient()
  t.after(() => mcp.close())

  await initMcp(mcp)
  const { tools } = await mcp.request('tools/list')
  assert.equal(tools.length, 8)

  const byName = new Map(tools.map(tool => [tool.name, tool]))
  assert.deepEqual(
    [...byName.keys()].sort(),
    [
      'answer_pending',
      'create_session',
      'doctor',
      'export_markdown',
      'list_pending',
      'list_sessions',
      'read_session',
      'send_prompt',
    ],
  )

  const expectedRequired = {
    list_sessions: undefined,
    read_session: ['sessionId'],
    list_pending: ['sessionId'],
    export_markdown: ['sessionId'],
    doctor: undefined,
    create_session: undefined,
    send_prompt: ['sessionId', 'text'],
    answer_pending: ['sessionId', 'requestId'],
  }

  for (const [name, tool] of byName) {
    assert.equal(typeof tool.description, 'string', `${name} needs description`)
    assert.ok(tool.description.length > 0, `${name} description non-empty`)
    assert.equal(tool.inputSchema?.type, 'object', `${name} inputSchema.type`)
    assert.equal(tool.inputSchema?.additionalProperties, false, `${name} additionalProperties: false`)
    assert.deepEqual(tool.inputSchema?.required, expectedRequired[name], `${name} required fields`)
  }

  // Validate representative valid payloads against returned JSON Schemas
  assertJsonSchema({ includeSubagents: true }, byName.get('list_sessions').inputSchema, 'list_sessions')
  assertJsonSchema({ sessionId: 's1', maxMessages: 50, includeTools: false }, byName.get('read_session').inputSchema, 'read_session')
  assertJsonSchema({ sessionId: 's1', settleMs: 0 }, byName.get('list_pending').inputSchema, 'list_pending')
  assertJsonSchema({ sessionId: 's1', maxMessages: 2000 }, byName.get('export_markdown').inputSchema, 'export_markdown')
  assertJsonSchema({ host: 'local', verbose: true }, byName.get('doctor').inputSchema, 'doctor')
  assertJsonSchema({ cwd: '/tmp/proj' }, byName.get('create_session').inputSchema, 'create_session')
  assertJsonSchema({ sessionId: 's1', text: 'hi', mode: 'steer', timeoutMs: 100 }, byName.get('send_prompt').inputSchema, 'send_prompt')
  assertJsonSchema({ sessionId: 's1', requestId: 'r1', answers: [{ id: 'q1', selected: ['Yes'] }] }, byName.get('answer_pending').inputSchema, 'answer_pending')

  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F4.2: extra/unknown arguments and out-of-range/wrong types fail with ERR_INVALID_ARGUMENTS before Host RPC', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "allow-prompt-and-readwrite"\n',
  })
  t.after(() => mcp.close())

  await initMcp(mcp)

  const invalidCalls = [
    ['list_sessions', { extra: 1 }],
    ['list_sessions', { includeSubagents: 'yes' }],
    ['doctor', { foo: 'bar' }],
    ['read_session', { sessionId: 's1', extra: true }],
    ['read_session', { sessionId: '' }],
    ['read_session', { sessionId: 's1', maxMessages: 0 }],
    ['read_session', { sessionId: 's1', maxMessages: 2001 }],
    ['read_session', { sessionId: 's1', beforeSeq: -1 }],
    ['read_session', { sessionId: 's1', timeoutMs: 99 }],
    ['export_markdown', { sessionId: 's1', maxMessages: 0 }],
    ['export_markdown', { sessionId: 's1', maxMessages: 5001 }],
    ['list_pending', { sessionId: 's1', settleMs: -1 }],
    ['list_pending', { sessionId: 's1', includeState: 1 }],
  ]

  for (const [name, args] of invalidCalls) {
    const res = await mcp.request('tools/call', { name, arguments: args })
    assert.equal(res.isError, true, `${name}(${JSON.stringify(args)}) must return isError=true`)
    const payload = parseToolJson(res)
    assert.equal(payload.code, 'ERR_INVALID_ARGUMENTS', `${name} code`)
    assert.equal(payload.tool, name)
  }

  assert.equal(host.getRequests().length, 0)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F4.3: create_session mutual exclusion and answer_pending XOR/nested answer validation', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    onServerRequest: 'approve',
  })
  t.after(() => mcp.close())

  await initMcp(mcp, { elicitation: { form: {} } })

  const invalidCalls = [
    ['create_session', { cwd: '/a', workspaceId: 'ws-1' }],
    ['create_session', { cwd: '   ' }],
    ['create_session', { workspaceId: '' }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1' }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1', decision: 'allowed-once', kind: 'next' }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1', decision: 'allowed-once', answers: [{ id: 'q1', selected: ['a'] }] }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1', decision: 'maybe' }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1', kind: 'skip' }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1', answers: [] }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1', answers: [{ id: 'q1', selected: [] }] }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1', answers: [{ id: '', selected: ['a'] }] }],
    ['answer_pending', { sessionId: 's1', requestId: 'r1', answers: [{ id: 'q1', selected: ['a'], extra: 1 }] }],
  ]

  for (const [name, args] of invalidCalls) {
    const res = await mcp.request('tools/call', { name, arguments: args })
    assert.equal(res.isError, true, `${name}(${JSON.stringify(args)}) must fail`)
    const payload = parseToolJson(res)
    assert.equal(payload.code, 'ERR_INVALID_ARGUMENTS')
  }

  // Validation fires BEFORE elicitation or Host RPC
  assert.equal(mcp.getServerRequests().length, 0)
  assert.equal(host.getRequests().length, 0)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F4.4: send_prompt boundary validation (whitespace text, mode, timeoutMs, pendingBehavior, wait)', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    onServerRequest: 'approve',
  })
  t.after(() => mcp.close())

  await initMcp(mcp, { elicitation: { form: {} } })

  for (const args of [
    { sessionId: 's1', text: '   \t\n ' },
    { sessionId: '', text: 'hi' },
    { sessionId: 's1', text: 'hi', mode: 'invalid' },
    { sessionId: 's1', text: 'hi', timeoutMs: 50 },
    { sessionId: 's1', text: 'hi', timeoutMs: 600_001 },
    { sessionId: 's1', text: 'hi', timeoutMs: 150.5 },
    { sessionId: 's1', text: 'hi', pendingBehavior: 'callback' },
    { sessionId: 's1', text: 'hi', wait: 'true' },
  ]) {
    const res = await mcp.request('tools/call', { name: 'send_prompt', arguments: args })
    assert.equal(res.isError, true, `send_prompt(${JSON.stringify(args)}) must fail`)
    const payload = parseToolJson(res)
    assert.equal(payload.code, 'ERR_INVALID_ARGUMENTS')
  }

  assert.equal(mcp.getServerRequests().length, 0)
  assert.equal(host.getRequests().length, 0)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F4.5: read_session & export_markdown missing session, beforeSeq page filtering, ERR_NO_SNAPSHOT, and ERR_READ_TIMEOUT', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-page',
    title: 'Paged Session',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hello' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'first reply' }] } } },
      { seq: 3, type: 'tool/call', data: { toolName: 'run_cmd', callId: 'c1', input: {} } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'after tool' }] } } },
    ],
  })

  const mcp = await spawnMcpClient({ base: host.url, cookie: host.cookie })
  t.after(() => mcp.close())

  await initMcp(mcp)

  // 1. Missing session -> SESSION_NOT_FOUND
  const missingRead = await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 'missing-session' },
  })
  assert.equal(missingRead.isError, true)
  assert.equal(parseToolJson(missingRead).code, 'SESSION_NOT_FOUND')

  // 2. beforeSeq page with maxMessages=1 -> hasMore=true
  const page1 = await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-page', beforeSeq: 3, maxMessages: 1, includeTools: false },
  })
  assert.notEqual(page1.isError, true)
  const page1Json = parseToolJson(page1)
  assert.equal(page1Json.mode, 'page')
  assert.equal(page1Json.hasMore, true)
  assert.equal(page1Json.count, 1)
  assert.equal(page1Json.events[0].seq, 2)

  // 3. beforeSeq page with includeTools=false filters out tool/* events
  const page2 = await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-page', beforeSeq: 4, maxMessages: 10, includeTools: false },
  })
  assert.notEqual(page2.isError, true)
  const page2Json = parseToolJson(page2)
  assert.equal(page2Json.mode, 'page')
  assert.equal(page2Json.hasMore, false)
  assert.equal(page2Json.count, 2)
  assert.equal(page2Json.events.some(ev => String(ev.type).startsWith('tool/')), false)

  // 4. Empty stream ending without snapshot -> ERR_NO_SNAPSHOT for read_session & export_markdown
  host.setBehavior({ allowUnknownSession: true, followAutoEnd: true })

  const noSnapRead = await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 'ghost-ended' },
  })
  assert.equal(noSnapRead.isError, true)
  assert.equal(parseToolJson(noSnapRead).code, 'ERR_NO_SNAPSHOT')

  const noSnapExport = await mcp.request('tools/call', {
    name: 'export_markdown',
    arguments: { sessionId: 'ghost-ended' },
  })
  assert.equal(noSnapExport.isError, true)
  assert.equal(parseToolJson(noSnapExport).code, 'ERR_NO_SNAPSHOT')

  // 5. Hung snapshot stream -> ERR_READ_TIMEOUT
  host.setBehavior({ allowUnknownSession: true, followAutoEnd: false })
  const timedOutRead = await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 'ghost-hang', timeoutMs: 120 },
  })
  assert.equal(timedOutRead.isError, true)
  assert.equal(parseToolJson(timedOutRead).code, 'ERR_READ_TIMEOUT')

  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F4.6: doctor invalid host argument, unknown host entry, and unreachable Host report', async t => {
  const mcp = await spawnMcpClient({
    configToml: [
      'base = "http://127.0.0.1:9"',
      '',
      '[[hosts]]',
      'name = "local"',
      'base = "http://127.0.0.1:9"',
      '',
    ].join('\n'),
  })
  t.after(() => mcp.close())

  await initMcp(mcp)

  const emptyHost = await mcp.request('tools/call', {
    name: 'doctor',
    arguments: { host: '' },
  })
  assert.equal(emptyHost.isError, true)
  assert.equal(parseToolJson(emptyHost).code, 'ERR_INVALID_ARGUMENTS')

  const unknownHost = await mcp.request('tools/call', {
    name: 'doctor',
    arguments: { host: 'missing-host' },
  })
  assert.notEqual(unknownHost.isError, true)
  const unknownJson = parseToolJson(unknownHost)
  assert.equal(unknownJson.exitCode, 1)
  assert.ok(Array.isArray(unknownJson.checks))
  assert.ok(unknownJson.checks.some(c => c.status === 'fail'))

  const deadHost = await mcp.request('tools/call', {
    name: 'doctor',
    arguments: { host: 'local', verbose: true },
  })
  assert.notEqual(deadHost.isError, true)
  const deadJson = parseToolJson(deadHost)
  assert.equal(deadJson.exitCode, 1)
  assert.ok(deadJson.summary.fail >= 1)

  assert.deepEqual(mcp.getStdoutViolations(), [])
})

// ============================================================================
// F5: Default read-only Boundary, TOML mcpPermission & elicitation/create (6 tests)
// ============================================================================

test('F5.1: TOML mcpPermission rejects invalid values and deploy/config.example.toml uses LF with mcpPermission docs', async t => {
  for (const line of [
    'mcpPermission = "readwrite"',
    'mcpPermission = "allow-all"',
    'mcpPermission = true',
    'mcpPermission = 123',
  ]) {
    const res = await runCli(['mcp'], { configToml: `${line}\n` })
    assert.equal(res.code, 1, `${line} must fail`)
    assert.equal(res.stdout, '', `${line} must emit 0 stdout bytes`)
    assert.match(res.stderr, /mcpPermission/)
  }

  const exampleRaw = fs.readFileSync(path.join(REPO_ROOT, 'deploy', 'config.example.toml'), 'utf8')
  assert.equal(exampleRaw.includes('\r\n'), false, 'deploy/config.example.toml must use LF line endings')
  assert.match(exampleRaw, /mcpPermission = "read-only"/)
  assert.match(exampleRaw, /allow-prompt-and-readwrite/)

  // Explicit read-only starts cleanly
  const mcp = await spawnMcpClient({ configToml: 'mcpPermission = "read-only"\n' })
  t.after(() => mcp.close())
  assert.deepEqual(await mcp.request('ping'), {})
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F5.2: default read-only without elicitation capability denies all 3 write tools while read-only tools succeed', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())
  host.seedSession({ sessionId: 's-ro', title: 'Read Only Session' })
  host.queuePending({ sessionId: 's-ro', eventId: 'p-ro', kind: 'approval' })

  // No mcpPermission configured -> defaults to read-only
  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: `base = "${host.url}"\n`,
  })
  t.after(() => mcp.close())

  // Client does NOT advertise capabilities.elicitation
  await initMcp(mcp, {})

  for (const [name, args] of [
    ['create_session', {}],
    ['send_prompt', { sessionId: 's-ro', text: 'blocked write' }],
    ['answer_pending', { sessionId: 's-ro', requestId: 'p-ro', decision: 'allowed-once' }],
  ]) {
    const res = await mcp.request('tools/call', { name, arguments: args })
    assert.equal(res.isError, true, `${name} must be denied`)
    const payload = parseToolJson(res)
    assert.equal(payload.code, 'ERR_WRITE_DENIED_NO_ELICITATION')
    assert.match(payload.error, /allow-prompt-and-readwrite/)
  }

  // Zero write RPCs reached Host
  const writeRpcs = host.getRequests().filter(
    r => r.rpcMethod === 'session/create' || r.rpcMethod === 'session/prompt' || r.rpcMethod === '$events/result',
  )
  assert.deepEqual(writeRpcs, [])

  // Read-only tools succeed without elicitation
  const listRes = await mcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  assert.notEqual(listRes.isError, true)
  assert.equal(parseToolJson(listRes).count, 1)

  const docRes = await mcp.request('tools/call', { name: 'doctor', arguments: {} })
  assert.notEqual(docRes.isError, true)

  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F5.3: elicitation/create decline, cancel, unchecked approved=false, and ANSI-stripped summary', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())
  host.seedSession({ sessionId: 's-el', title: 'Elicitation Test' })

  const mcp = await spawnMcpClient({ base: host.url, cookie: host.cookie })
  t.after(() => mcp.close())

  await initMcp(mcp, { elicitation: { form: {} } })

  // 1. User declines -> ERR_WRITE_DENIED_DECLINED, summary strips ANSI & newlines
  mcp.onServerRequest('decline')
  const declined = await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-el', text: 'hello \x1b[31mred\x1b[0m\nline2' },
  })
  assert.equal(declined.isError, true)
  const declinedPayload = parseToolJson(declined)
  assert.equal(declinedPayload.code, 'ERR_WRITE_DENIED_DECLINED')
  assert.match(declinedPayload.error, /allow-prompt-and-readwrite/)

  const elicitReq = mcp.getServerRequests()[0]
  assert.equal(elicitReq.method, 'elicitation/create')
  assert.match(elicitReq.params.message, /hello red/)
  assert.equal(elicitReq.params.message.includes('\x1b'), false)
  assert.equal(elicitReq.params.message.includes('\n'), false)
  assert.deepEqual(elicitReq.params.requestedSchema?.required, ['approved'])

  // 2. User cancels -> ERR_WRITE_DENIED_CANCELLED
  mcp.onServerRequest('cancel')
  const cancelled = await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: '/tmp/proj' },
  })
  assert.equal(cancelled.isError, true)
  const cancelledPayload = parseToolJson(cancelled)
  assert.equal(cancelledPayload.code, 'ERR_WRITE_DENIED_CANCELLED')
  assert.match(cancelledPayload.error, /allow-prompt-and-readwrite/)

  // 3. User accepts with approved: false -> ERR_WRITE_DENIED_UNCHECKED
  mcp.onServerRequest(() => ({ result: { action: 'accept', content: { approved: false } } }))
  const unchecked = await mcp.request('tools/call', {
    name: 'answer_pending',
    arguments: { sessionId: 's-el', requestId: 'r1', decision: 'allowed-once' },
  })
  assert.equal(unchecked.isError, true)
  const uncheckedPayload = parseToolJson(unchecked)
  assert.equal(uncheckedPayload.code, 'ERR_WRITE_DENIED_UNCHECKED')
  assert.match(uncheckedPayload.error, /allow-prompt-and-readwrite/)

  assert.equal(host.getRequests().length, 0)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F5.4: elicitation/create -32601 unsupported and notifications/cancelled during pending elicitation', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  const mcp = await spawnMcpClient({ base: host.url, cookie: host.cookie })
  t.after(() => mcp.close())

  await initMcp(mcp, { elicitation: { form: {} } })

  // 1. Client responds -32601 -> ERR_WRITE_DENIED_NO_ELICITATION
  mcp.onServerRequest('unsupported')
  const unsupported = await mcp.request('tools/call', {
    name: 'create_session',
    arguments: {},
  })
  assert.equal(unsupported.isError, true)
  const unsupPayload = parseToolJson(unsupported)
  assert.equal(unsupPayload.code, 'ERR_WRITE_DENIED_NO_ELICITATION')
  assert.match(unsupPayload.error, /allow-prompt-and-readwrite/)

  // 2. Client cancels request while elicitation/create is pending -> ERR_WRITE_DENIED_CANCELLED
  mcp.onServerRequest('timeout')
  const reqPromise = mcp.request(
    'tools/call',
    { name: 'create_session', arguments: {} },
    { id: 88 },
  )

  await waitUntil(() => mcp.getServerRequests().length >= 2)
  mcp.notify('notifications/cancelled', { requestId: 88, reason: 'aborted elicitation' })

  const cancelled = await reqPromise
  assert.equal(cancelled.isError, true)
  const cancelPayload = parseToolJson(cancelled)
  assert.equal(cancelPayload.code, 'ERR_WRITE_DENIED_CANCELLED')
  assert.match(cancelPayload.error, /allow-prompt-and-readwrite/)

  assert.equal(host.getRequests().length, 0)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F5.5: elicitation/create timeout expires with ERR_WRITE_DENIED_TIMEOUT', { timeout: 45_000 }, async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  const mcp = await spawnMcpClient({ base: host.url, cookie: host.cookie })
  t.after(() => mcp.close())

  await initMcp(mcp, { elicitation: { form: {} } })
  mcp.onServerRequest('timeout')

  const res = await mcp.request(
    'tools/call',
    { name: 'create_session', arguments: {} },
    { timeoutMs: 36_000 },
  )
  assert.equal(res.isError, true)
  const payload = parseToolJson(res)
  assert.equal(payload.code, 'ERR_WRITE_DENIED_TIMEOUT')
  assert.match(payload.error, /allow-prompt-and-readwrite/)

  assert.equal(mcp.getServerRequests().length, 1)
  assert.equal(host.getRequests().length, 0)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

test('F5.6: mcpPermission = "allow-prompt-and-readwrite" bypasses elicitation, and invalid args fail before elicitation', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())
  host.seedSession({ sessionId: 's-rw', title: 'RW Session' })
  host.seedSession({ sessionId: 's-rw-pending', title: 'RW Pending Session' })
  host.queuePending({ sessionId: 's-rw-pending', eventId: 'p-rw', kind: 'approval' })

  // Part A: permissive config bypasses elicitation even without capability and with 'decline' handler
  const rwMcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: `base = "${host.url}"\nmcpPermission = "allow-prompt-and-readwrite"\n`,
    onServerRequest: 'decline',
  })
  t.after(() => rwMcp.close())

  await initMcp(rwMcp, {})

  const created = await rwMcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: '/tmp/rw-work' },
  })
  assert.notEqual(created.isError, true)
  const createdJson = parseToolJson(created)
  assert.equal(createdJson.ok, true)
  assert.ok(createdJson.sessionId)

  const prompted = await rwMcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-rw', text: 'execute directly', wait: true },
  })
  assert.notEqual(prompted.isError, true)
  const promptedJson = parseToolJson(prompted)
  assert.equal(promptedJson.waited, true)
  assert.equal(promptedJson.status, 'completed')

  const answered = await rwMcp.request('tools/call', {
    name: 'answer_pending',
    arguments: { sessionId: 's-rw-pending', requestId: 'p-rw', decision: 'allowed-once' },
  })
  assert.notEqual(answered.isError, true)
  const answeredJson = parseToolJson(answered)
  assert.equal(answeredJson.ok, true)

  assert.equal(rwMcp.getServerRequests().length, 0)
  assert.deepEqual(rwMcp.getStdoutViolations(), [])
  await rwMcp.close()

  // Part B: in read-only mode, invalid args fail with ERR_INVALID_ARGUMENTS BEFORE elicitation
  const roMcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    onServerRequest: 'approve',
  })
  t.after(() => roMcp.close())

  await initMcp(roMcp, { elicitation: { form: {} } })

  const badWrite = await roMcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-rw', text: '   ' },
  })
  assert.equal(badWrite.isError, true)
  assert.equal(parseToolJson(badWrite).code, 'ERR_INVALID_ARGUMENTS')
  assert.equal(roMcp.getServerRequests().length, 0)
  assert.deepEqual(roMcp.getStdoutViolations(), [])
})
