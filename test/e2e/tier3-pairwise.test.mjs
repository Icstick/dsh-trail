// Milestone E2E-4 — Tier 3: Cross-Feature Pairwise Combinations (F1–F12)
// Opaque-box tests using node:* built-ins, package entrypoints, and ./harness/* only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createClient, parseConfigText } from 'dsh-trail'
import * as distApi from '../../dist/api.mjs'
import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnMcpClient } from './harness/mcp-client.mjs'
import { runCli, spawnTui, createTempArtPackWorkspace, REPO_ROOT } from './harness/tui-runner.mjs'
import {
  visibleWidth,
  stripAnsi,
  assertSymbolSafety,
  assertHtmlXssSafe,
  assertFrameBounds,
  assertJsonSchema,
} from './harness/assertions.mjs'

const RUNNING_TELEMETRY_RE = /[\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f\u27f3]\s*(?:运行中|工具执行中)/
const SIDEPANEL_LAST_RE = /last\s+(?:\d+(?:\.\d+)?s|\d+ms)/

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function makeTempDir(t, prefix = 'dsh-e2e-t3-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  return dir
}

function parseToolJsonResult(res) {
  assert.equal(Boolean(res?.isError), false, `Expected tool success, got error: ${JSON.stringify(res)}`)
  assert.ok(Array.isArray(res?.content) && res.content.length > 0, 'Expected non-empty tool content')
  return JSON.parse(res.content[0].text)
}

function parseToolErrorResult(res) {
  assert.equal(res?.isError, true, `Expected tool isError: true, got: ${JSON.stringify(res)}`)
  assert.ok(Array.isArray(res?.content) && res.content.length > 0, 'Expected non-empty error content')
  return JSON.parse(res.content[0].text)
}

async function initMcpSession(mcp, { elicitation = true } = {}) {
  const capabilities = elicitation ? { elicitation: { form: {} } } : {}
  const initRes = await mcp.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities,
    clientInfo: { name: 'tier3-pairwise', version: '1.0.0' },
  })
  assert.ok(initRes?.protocolVersion)
  mcp.notify('notifications/initialized')
  return initRes
}

function discoverArtPatches() {
  const artDir = path.join(REPO_ROOT, 'art-packs')
  assert.equal(fs.existsSync(artDir), true, 'Expected art-packs/ directory to exist (M4)')
  const patches = fs.readdirSync(artDir, { withFileTypes: true })
    .filter(ent => ent.isFile() && ent.name.endsWith('.patch'))
    .map(ent => path.join(artDir, ent.name))
    .sort()
  assert.ok(patches.length >= 2, `Expected >= 2 .patch files in art-packs/, found ${patches.length}`)
  const contents = patches.map(p => {
    const text = fs.readFileSync(p, 'utf8')
    assert.ok(text.trim().length > 0, `Expected non-empty .patch file: ${path.basename(p)}`)
    return text
  })
  assert.notEqual(
    contents[0],
    contents[1],
    `Expected distinct art-pack patch contents between ${path.basename(patches[0])} and ${path.basename(patches[1])}`,
  )
  return patches
}

function gitStatusPorcelain(cwd) {
  return execFileSync('git', ['status', '--porcelain'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

// ============================================================================
// P01 (F1 + F2): Package Entrypoint + Auth Paths + SDK Streaming/Turn/Export
// ============================================================================
test('P01 (F1+F2): package entrypoint createClient works via cookieFile and DSH_HOME across watchSession, promptAndWait, exportMarkdown, and close', async t => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.exports?.['.']?.import, './dist/api.mjs')
  assert.equal(pkg.exports?.['.']?.types, './types/index.d.ts')
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0)
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'types', 'index.d.ts')), true)
  assert.equal(typeof distApi.createClient, 'function')
  assert.equal(createClient, distApi.createClient)

  const parsedCfg = parseConfigText('base = "http://127.0.0.1:3080"\n')
  assert.equal(parsedCfg.base, 'http://127.0.0.1:3080')

  const tmpDir = makeTempDir(t, 'dsh-e2e-p01-')
  const cookiePath = path.join(tmpDir, 'cookie.txt')
  const dshHome = path.join(tmpDir, 'dsh-home')
  const sessionCwd = path.join(tmpDir, 'work')
  fs.mkdirSync(dshHome, { recursive: true })
  fs.mkdirSync(sessionCwd, { recursive: true })

  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  host.setBehavior({
    turnDelayMs: 5,
    chunkDelayMs: 3,
    toolCall: { name: 'read_file', arguments: { path: 'README.md' }, result: 'TOOL_OUTPUT_P01' },
    chunks: ['SDK ', 'turn ', 'complete.'],
  })

  fs.writeFileSync(cookiePath, host.cookie, 'utf8')
  const clientA = createClient({ base: host.url, cookieFile: cookiePath })
  t.after(() => clientA.close())

  const statusA = await clientA.connect()
  assert.equal(statusA.status, 'connected')

  const created = await clientA.createSession({ cwd: sessionCwd })
  assert.ok(created?.sessionId)

  // Verify watchSession early break sends ws-cancel and cleans up underlying stream
  const watched = []
  for await (const frame of clientA.watchSession(created.sessionId)) {
    watched.push(frame)
    if (frame.kind === 'snapshot') break
  }
  assert.equal(watched.length, 1)
  assert.equal(watched[0].kind, 'snapshot')
  await sleep(30)
  assert.ok(
    host.getRequests().some(r => r.kind === 'ws-cancel' && r.endpoint === 'session/follow'),
    'expected ws-cancel after early break from watchSession',
  )

  const turn = await clientA.promptAndWait(created.sessionId, 'Run P01 check')
  assert.equal(turn.status, 'completed')
  assert.equal(turn.text, 'SDK turn complete.')
  assert.ok(turn.stats.toolCalls >= 1)

  const fixedDate = new Date('2026-06-01T12:00:00Z')
  const mdWithTools = await clientA.exportMarkdown(created.sessionId, {
    includeTools: true,
    exportedAt: fixedDate,
  })
  const mdNoTools = await clientA.exportMarkdown(created.sessionId, {
    includeTools: false,
    exportedAt: fixedDate,
  })
  assert.match(mdWithTools, /SDK turn complete\./)
  assert.match(mdWithTools, /read_file/)
  assert.match(mdWithTools, /README\.md/)
  assert.match(mdNoTools, /SDK turn complete\./)
  assert.doesNotMatch(mdNoTools, /read_file/)

  await clientA.close()
  await assert.rejects(() => clientA.rpc('session/list', {}), /ERR_CLIENT_CLOSED|closed/i)

  // Path B: HMAC credentials via DSH_HOME/.credentials.yaml
  fs.writeFileSync(
    path.join(dshHome, '.credentials.yaml'),
    `client-connection/browser-session:\n  secret: "${host.secret}"\n`,
    'utf8',
  )
  const prevDshHome = process.env.DSH_HOME
  t.after(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
  })

  process.env.DSH_HOME = dshHome
  const clientB = createClient({ base: host.url })
  t.after(() => clientB.close())
  await clientB.connect()
  const sessions = await clientB.listSessions()
  assert.ok(sessions.some(s => s.sessionId === created.sessionId))
  await clientB.close()
})

// ============================================================================
// P02 (F1 + F3 + F4): SDK State Observed & Mutated Across Stdio MCP Server
// ============================================================================
test('P02 (F1+F3+F4): SDK session/prompt state observed by MCP read_session/export_markdown and MCP send_prompt observed by SDK watchSession', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p02-')
  const cookiePath = path.join(tmpDir, 'cookie.txt')
  const sessionCwd = path.join(tmpDir, 'work')
  fs.mkdirSync(sessionCwd, { recursive: true })

  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  host.setBehavior({
    turnDelayMs: 5,
    chunkDelayMs: 2,
    toolCall: { name: 'grep_search', arguments: { q: 'needle' }, result: 'FOUND_IN_FILE' },
    chunks: ['Cross-layer ', 'SDK->MCP ', 'response.'],
  })

  fs.writeFileSync(cookiePath, host.cookie, 'utf8')
  const client = createClient({ base: host.url, cookieFile: cookiePath })
  t.after(() => client.close())
  await client.connect()

  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "allow-prompt-and-readwrite"\n',
  })
  t.after(() => mcp.close())

  await initMcpSession(mcp)
  const listRes = await mcp.request('tools/list', {})
  assert.equal(listRes.tools.length, 8)

  // SDK creates & drives turn 1
  const created = await client.createSession({ cwd: sessionCwd })
  const sdkTurn = await client.promptAndWait(created.sessionId, 'SDK prompt one')
  assert.equal(sdkTurn.status, 'completed')

  // MCP observes session list, read_session (with/without tools), and export_markdown
  const mcpSessions = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'list_sessions',
    arguments: {},
  }))
  assert.ok(mcpSessions.sessions.some(s => s.sessionId === created.sessionId))

  const readNoTools = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: created.sessionId, includeTools: false },
  }))
  const readWithTools = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: created.sessionId, includeTools: true },
  }))
  assert.equal(readNoTools.mode, 'snapshot')
  assert.ok(readWithTools.events.some(ev => ev.type === 'tool/call' && JSON.stringify(ev).includes('grep_search')))
  assert.equal(readNoTools.events.some(ev => String(ev.type).startsWith('tool/')), false)

  const mdRes = await mcp.request('tools/call', {
    name: 'export_markdown',
    arguments: { sessionId: created.sessionId, includeTools: true },
  })
  assert.equal(Boolean(mdRes.isError), false)
  assert.match(mdRes.content[0].text, /Cross-layer SDK->MCP response\./)
  assert.match(mdRes.content[0].text, /grep_search/)

  // Now MCP creates session 2 and sends prompt while SDK watchSession observes live events
  host.setBehavior({
    toolCall: null,
    chunks: ['Live ', 'MCP->SDK ', 'stream!'],
    turnDelayMs: 10,
    chunkDelayMs: 10,
  })
  const created2 = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: sessionCwd },
  }))
  assert.equal(created2.ok, true)
  assert.ok(created2.sessionId)

  const ac = new AbortController()
  const observed = []
  const watchPromise = (async () => {
    for await (const ev of client.watchSession(created2.sessionId, { signal: ac.signal })) {
      observed.push(ev)
      if (ev.kind === 'event' && ev.type === 'turn/end') {
        ac.abort()
      }
    }
  })()

  await sleep(40)
  const mcpPromptRes = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: created2.sessionId, text: 'Prompt from MCP', wait: true },
  }))
  assert.equal(mcpPromptRes.waited, true)
  assert.equal(mcpPromptRes.status, 'completed')
  assert.equal(mcpPromptRes.text, 'Live MCP->SDK stream!')

  await watchPromise
  assert.ok(observed.some(e => e.kind === 'snapshot'))
  assert.ok(observed.some(e => e.kind === 'assistant-stream'))
  assert.ok(observed.some(e => e.kind === 'event' && e.type === 'turn/end'))

  assert.deepEqual(mcp.getStdoutViolations(), [])
  assert.deepEqual(mcp.getNullIdErrors(), [])
})

// ============================================================================
// P03 (F1 + F5): SDK Pending State Paired with MCP list_pending / answer_pending
// ============================================================================
test('P03 (F1+F5): SDK pending question state gated by MCP read-only elicitation decline vs approve', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p03-')
  const cookiePath = path.join(tmpDir, 'cookie.txt')

  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  host.seedSession({ sessionId: 's-p03', title: 'Pending Gate Session', cwd: tmpDir })
  host.setBehavior({
    turnDelayMs: 5,
    chunkDelayMs: 5,
    chunks: ['Proceeding with staging deploy.'],
    pendingOnPrompt: {
      kind: 'question',
      request: {
        questions: [
          {
            id: 'q1',
            question: 'Target environment?',
            options: [{ label: 'staging' }, { label: 'prod' }],
          },
        ],
      },
    },
  })

  fs.writeFileSync(cookiePath, host.cookie, 'utf8')
  const client = createClient({ base: host.url, cookieFile: cookiePath })
  t.after(() => client.close())
  await client.connect()

  // Trigger turn via SDK; pause on pending question
  const pendingTurn = await client.promptAndWait('s-p03', 'Deploy app', {
    pendingBehavior: 'return',
    snapshotFallbackMs: 120,
  })
  assert.equal(pendingTurn.status, 'pending')
  assert.equal(pendingTurn.pending?.kind, 'question')
  const reqId = pendingTurn.pending.requestId
  assert.ok(reqId)

  // SDK listPending sees item, and mismatched decision shape is rejected
  const sdkPending = await client.listPending('s-p03')
  assert.equal(sdkPending.length, 1)
  assert.equal(sdkPending[0].requestId, reqId)
  await assert.rejects(
    () => client.respondPending('s-p03', reqId, 'allowed-once'),
    /ERR_INVALID_RESPONSE|question/i,
  )

  // Spawn MCP in default read-only mode
  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "read-only"\n',
    onServerRequest: 'decline',
  })
  t.after(() => mcp.close())
  await initMcpSession(mcp, { elicitation: true })

  // Read-only list_pending works without elicitation
  const listed = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'list_pending',
    arguments: { sessionId: 's-p03' },
  }))
  assert.equal(listed.count, 1)
  assert.equal(listed.items[0].requestId, reqId)
  assert.equal(mcp.getServerRequests().length, 0)

  // Write tool answer_pending declined by user -> fails cleanly & preserves pending item
  const denied = parseToolErrorResult(await mcp.request('tools/call', {
    name: 'answer_pending',
    arguments: {
      sessionId: 's-p03',
      requestId: reqId,
      answers: [{ id: 'q1', selected: ['staging'] }],
    },
  }))
  assert.equal(denied.code, 'ERR_WRITE_DENIED_DECLINED')
  assert.match(denied.error, /allow-prompt-and-readwrite/)

  const stillPending = await client.listPending('s-p03')
  assert.equal(stillPending.length, 1)

  // Now user approves elicitation -> answer_pending resolves and turn completes
  const ac = new AbortController()
  const events = []
  const watchDone = (async () => {
    for await (const ev of client.watchSession('s-p03', { signal: ac.signal })) {
      events.push(ev)
      if (ev.kind === 'event' && ev.type === 'turn/end') ac.abort()
    }
  })()

  mcp.onServerRequest('approve')
  const approved = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'answer_pending',
    arguments: {
      sessionId: 's-p03',
      requestId: reqId,
      answers: [{ id: 'q1', selected: ['staging'] }],
    },
  }))
  assert.equal(approved.ok, true)
  assert.equal(approved.requestId, reqId)

  await watchDone
  assert.ok(events.some(e => e.kind === 'event' && e.type === 'assistant/message'))
  const afterPending = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'list_pending',
    arguments: { sessionId: 's-p03' },
  }))
  assert.equal(afterPending.count, 0)
  assert.deepEqual(mcp.getStdoutViolations(), [])
})

// ============================================================================
// P04 (F3 + F5): MCP Lifecycle, Elicitation Variants, Summary Sanitization, TOML Config Validation
// ============================================================================
test('P04 (F3+F5): MCP elicitation outcomes, control-char summary sanitization, invalid TOML mcpPermission rejection, and config.example.toml contract', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p04-')
  const examplePath = path.join(REPO_ROOT, 'deploy', 'config.example.toml')
  const exampleRaw = fs.readFileSync(examplePath, 'utf8')
  assert.equal(exampleRaw.includes('\r\n'), false, 'deploy/config.example.toml must use LF line endings')
  assert.match(exampleRaw, /mcpPermission = "read-only"/)

  // Verify `dsh-trail init` output matches deploy/config.example.toml byte-for-byte
  const initCfgPath = path.join(tmpDir, 'init-cfg', 'config.toml')
  const initRes = await runCli(['init'], { configPath: initCfgPath })
  assert.equal(initRes.code, 0, initRes.stderr)
  assert.equal(fs.readFileSync(initCfgPath, 'utf8'), exampleRaw)

  // Invalid mcpPermission value fails CLI startup before serving MCP
  const badCfgRes = await runCli(['mcp'], {
    configToml: 'mcpPermission = "yolo-mode"\n',
  })
  assert.equal(badCfgRes.code, 1)
  assert.equal(badCfgRes.stdout, '')
  assert.match(badCfgRes.stderr, /mcpPermission/)

  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())
  host.seedSession({ sessionId: 's-p04', title: 'Elicitation Session', cwd: tmpDir })

  // 1. Elicitation-capable client testing all outcomes + ANSI control stripping
  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "read-only"\n',
    onServerRequest: 'decline',
  })
  t.after(() => mcp.close())
  await initMcpSession(mcp, { elicitation: true })

  // Send ANSI escape + newlines in send_prompt text; verify elicitation summary strips controls
  const declined = parseToolErrorResult(await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: {
      sessionId: 's-p04',
      text: 'Hello \x1b[31mRED\x1b[0m\nLineTwo',
    },
  }))
  assert.equal(declined.code, 'ERR_WRITE_DENIED_DECLINED')
  const srvReqs = mcp.getServerRequests()
  assert.equal(srvReqs.length, 1)
  assert.equal(srvReqs[0].method, 'elicitation/create')
  assert.equal(srvReqs[0].params?.requestedSchema?.properties?.approved?.type, 'boolean')
  const msgSummary = String(srvReqs[0].params?.message ?? '')
  assert.equal(/[\x00-\x1f\x7f]/.test(msgSummary), false, 'elicitation summary must strip control chars')
  assert.match(msgSummary, /Send prompt/i)
  assert.match(msgSummary, /Hello RED LineTwo/)

  // Cancel preset
  mcp.onServerRequest('cancel')
  const cancelled = parseToolErrorResult(await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: tmpDir },
  }))
  assert.equal(cancelled.code, 'ERR_WRITE_DENIED_CANCELLED')

  // Unchecked accept (approved: false)
  mcp.onServerRequest(() => ({ result: { action: 'accept', content: { approved: false } } }))
  const unchecked = parseToolErrorResult(await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: tmpDir },
  }))
  assert.equal(unchecked.code, 'ERR_WRITE_DENIED_UNCHECKED')

  // Unsupported (-32601)
  mcp.onServerRequest('unsupported')
  const unsupported = parseToolErrorResult(await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: tmpDir },
  }))
  assert.equal(unsupported.code, 'ERR_WRITE_DENIED_NO_ELICITATION')

  // Approved -> executes real create_session
  mcp.onServerRequest('approve')
  const approved = parseToolJsonResult(await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: tmpDir },
  }))
  assert.equal(approved.ok, true)
  assert.ok(approved.sessionId)
  assert.deepEqual(mcp.getStdoutViolations(), [])
  assert.deepEqual(mcp.getNullIdErrors(), [])

  // 2. Client initialized WITHOUT elicitation capability
  const mcpNoCap = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: 'mcpPermission = "read-only"\n',
  })
  t.after(() => mcpNoCap.close())
  await initMcpSession(mcpNoCap, { elicitation: false })
  const noCapErr = parseToolErrorResult(await mcpNoCap.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: tmpDir },
  }))
  assert.equal(noCapErr.code, 'ERR_WRITE_DENIED_NO_ELICITATION')
  assert.equal(mcpNoCap.getServerRequests().length, 0)
  assert.deepEqual(mcpNoCap.getStdoutViolations(), [])
})

// ============================================================================
// P05 (F4 + F5): Schema Validation vs Permission Gating Precedence Across 8 Tools
// ============================================================================
test('P05 (F4+F5): tools/list schema contract and strict validation-before-permission-before-connect order', async t => {
  // Use unreachable port so any unintended connection attempt fails immediately
  const offlineBase = 'http://127.0.0.1:9'
  const mcpRo = await spawnMcpClient({
    base: offlineBase,
    cookie: 'dsh-auth-offline=v1.e30.sig',
    configToml: 'mcpPermission = "read-only"\n',
  })
  t.after(() => mcpRo.close())
  await initMcpSession(mcpRo, { elicitation: false })

  const toolsList = await mcpRo.request('tools/list', {})
  assert.equal(toolsList.tools.length, 8)
  const expectedTools = new Set([
    'list_sessions',
    'read_session',
    'send_prompt',
    'create_session',
    'list_pending',
    'answer_pending',
    'export_markdown',
    'doctor',
  ])
  assert.deepEqual(new Set(toolsList.tools.map(tool => tool.name)), expectedTools)

  for (const tool of toolsList.tools) {
    assertJsonSchema(tool.inputSchema, {
      type: 'object',
      required: ['type', 'properties', 'additionalProperties'],
      properties: {
        type: { const: 'object' },
        properties: { type: 'object' },
        additionalProperties: { const: false },
      },
    }, `tools/list[${tool.name}].inputSchema`)
  }

  // Validation MUST run BEFORE permission check and BEFORE host connect
  const invalidCalls = [
    { name: 'create_session', arguments: { cwd: '/tmp/a', workspaceId: 'ws-1' } },
    { name: 'send_prompt', arguments: { sessionId: 's1', text: 'hi', mode: 'bad-mode' } },
    { name: 'send_prompt', arguments: { sessionId: 's1' } },
    { name: 'answer_pending', arguments: { sessionId: 's1', requestId: 'r1', decision: 'allowed-once', kind: 'next' } },
    { name: 'answer_pending', arguments: { sessionId: 's1', requestId: 'r1' } },
  ]
  for (const call of invalidCalls) {
    const err = parseToolErrorResult(await mcpRo.request('tools/call', call))
    assert.equal(err.code, 'ERR_INVALID_ARGUMENTS', `Expected ERR_INVALID_ARGUMENTS for ${call.name}`)
  }
  assert.equal(mcpRo.getServerRequests().length, 0)

  // Valid write args in read-only (no elicitation) MUST hit permission denial before connect
  const gatedErr = parseToolErrorResult(await mcpRo.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: '/tmp/a' },
  }))
  assert.equal(gatedErr.code, 'ERR_WRITE_DENIED_NO_ELICITATION')

  // Offline doctor (read-only, requiresConnection: false) succeeds; invalid read args fail cleanly
  const doctorRes = parseToolJsonResult(await mcpRo.request('tools/call', {
    name: 'doctor',
    arguments: {},
  }))
  assert.ok(Array.isArray(doctorRes.checks) && doctorRes.checks.length > 0)

  const badRead = parseToolErrorResult(await mcpRo.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's1', maxMessages: 0 },
  }))
  assert.equal(badRead.code, 'ERR_INVALID_ARGUMENTS')

  // Server remains healthy for ping after multiple tool errors
  const pong = await mcpRo.request('ping', {})
  assert.deepEqual(pong, {})
  assert.deepEqual(mcpRo.getStdoutViolations(), [])
})

// ============================================================================
// P06 (F2 + F3): Package bin/exports Contract & Built dist/dsh-trail.mjs MCP Server
// ============================================================================
test('P06 (F2+F3): package bin dist/dsh-trail.mjs serves stdio MCP initialize and 8-tool tools/list with zero stdout violations', async t => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.bin?.['dsh-trail'], './dist/dsh-trail.mjs')
  assert.equal(pkg.exports?.['.']?.import, './dist/api.mjs')
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0)
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'dist', 'dsh-trail.mjs')), true)

  const mcp = await spawnMcpClient({
    entry: 'dist/dsh-trail.mjs',
    commandArgs: ['mcp'],
    configToml: 'mcpPermission = "read-only"\n',
  })
  t.after(() => mcp.close())

  const initRes = await initMcpSession(mcp, { elicitation: true })
  assert.equal(initRes.serverInfo?.name, 'dsh-trail')

  const listRes = await mcp.request('tools/list', {})
  assert.equal(listRes.tools.length, 8)
  const names = new Set(listRes.tools.map(tool => tool.name))
  for (const expected of [
    'list_sessions',
    'read_session',
    'send_prompt',
    'create_session',
    'list_pending',
    'answer_pending',
    'export_markdown',
    'doctor',
  ]) {
    assert.equal(names.has(expected), true, `Missing MCP tool in dist/dsh-trail.mjs: ${expected}`)
  }
  assert.deepEqual(mcp.getStdoutViolations(), [])
  assert.deepEqual(mcp.getNullIdErrors(), [])
})

// ============================================================================
// P07 (F6 + F7): Context Progress Bar + Streaming Rate/Duration + /find Highlight & Reset
// ============================================================================
test('P07 (F6+F7): wide context warn bar and live streaming rate/duration co-exist with /find highlight, jump, and Esc reset', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p07-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-p07',
    title: 'Find + Context',
    cwd: tmpDir,
    projections: {
      contextPressure: { projectedTokens: 112640, contextWindow: 128000 }, // 88% warn
    },
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Check ALPHA_TOKEN first' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'History has ALPHA_TOKEN and BETA_TOKEN' }] } } },
    ],
  })
  host.setBehavior({
    turnDelayMs: 60,
    chunkDelayMs: 120,
    chunks: ['Streaming ', 'ALPHA_TOKEN ', 'payload ', 'finished.'],
  })

  const tui = await spawnTui(['open', 's-p07'], {
    base: host.url,
    cookie: host.cookie,
    columns: 130,
    rows: 36,
  })
  t.after(() => tui.close())

  // 1. Initial wide view: sidePanel + top status bar show 88% warn context
  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('88% !') && joined.includes('接近上限') && joined.includes('ctx 88%')
  }, { label: 'p07-initial' })

  // 2. Run /find ALPHA_TOKEN and jump via Enter
  const beforeFindOffset = tui.getOutput().length
  tui.sendKeys('/find ALPHA_TOKEN\r')
  await tui.waitForFrame(
    f => f.plainRows.some(r => r.includes('搜索 "ALPHA_TOKEN" · 2 条命中')),
    { fromOffset: beforeFindOffset },
  )

  const beforeCloseListSeq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  const afterFindFrame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return !joined.includes('↑↓ 选 · Enter 跳转') && joined.includes('搜索 "ALPHA_TOKEN"')
    },
    { fromSeq: beforeCloseListSeq, label: 'p07-find-highlight' },
  )
  assert.match(afterFindFrame.rows.join('\n'), /\x1b\[[0-9;]*mALPHA_TOKEN\x1b\[[0-9;]*m/, 'ALPHA_TOKEN should be ANSI-highlighted')

  // 3. Submit prompt while search is active -> observe live streaming rate/elapsed + sidepanel last duration on end
  const streamSeq = tui.getUpdateSeq()
  tui.sendKeys('go\r')
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return (RUNNING_TELEMETRY_RE.test(joined) || /\belapsed\b/.test(joined)) && joined.includes('c/s')
    },
    { fromSeq: streamSeq, timeoutMs: 8000, label: 'p07-streaming' },
  )

  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return SIDEPANEL_LAST_RE.test(joined)
        && joined.includes('finished.')
        && joined.includes('搜索 "ALPHA_TOKEN"')
        && !/\belapsed\b/.test(joined)
        && !RUNNING_TELEMETRY_RE.test(joined)
    },
    { fromSeq: streamSeq, timeoutMs: 8000, label: 'p07-post-turn' },
  )

  // 4. Alt+G jump next match, then Esc clears search while preserving ctx & sidepanel last duration
  const beforeJumpOffset = tui.getOutput().length
  tui.sendKeys('\u001bg')
  await tui.waitForFrame(
    f => f.plainRows.some(r => r.includes('命中 1/2') || r.includes('搜索 "ALPHA_TOKEN" 1/2')),
    { fromOffset: beforeJumpOffset },
  )
  await sleep(50)

  const escSeq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await sleep(50)
  const clearedFrame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return !joined.includes('搜索 "ALPHA_TOKEN"') && joined.includes('ctx 88%') && SIDEPANEL_LAST_RE.test(joined)
    },
    { fromSeq: escSeq, label: 'p07-cleared' },
  )
  assertSymbolSafety(clearedFrame.rows.join('\n'), { mode: 'rendered', label: 'p07-cleared' })
})

// ============================================================================
// P08 (F6 + F9): Context Bar & Streaming Timing Under Split Ratio Adjust & Narrow Resize
// ============================================================================
test('P08 (F6+F9): split ratio adjustment and narrow IPC resize preserve bounds and degrade context bar cleanly during streaming', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p08-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's1',
    title: 'Crit Pane',
    cwd: tmpDir,
    projections: {
      contextPressure: { projectedTokens: 117760, contextWindow: 128000 }, // 92% critical
    },
    events: [
      { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Pane 1 ready' }] } } },
    ],
  })
  host.seedSession({
    sessionId: 's2',
    title: 'Ok Pane',
    cwd: tmpDir,
    projections: {
      contextPressure: { projectedTokens: 32000, contextWindow: 128000 }, // 25%
    },
    events: [
      { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Pane 2 ready' }] } } },
    ],
  })
  host.setBehavior({
    turnDelayMs: 60,
    chunkDelayMs: 120,
    chunks: ['Split ', 'stream ', 'chunk ', 'done.'],
  })

  const tui = await spawnTui(['open', 's1', 's2'], {
    base: host.url,
    cookie: host.cookie,
    columns: 110,
    rows: 30,
  })
  t.after(() => tui.close())

  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('Pane 1 ready') && joined.includes('Pane 2 ready') && joined.includes('ctx 92%')
  }, { label: 'p08-initial' })

  // Adjust split ratio twice: 50% -> 55% -> 60%
  const off1 = tui.getOutput().length
  tui.sendKeys('\u0002>')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('分屏比例 55% / 45%')), { fromOffset: off1 })

  const off2 = tui.getOutput().length
  tui.sendKeys('\u0002>')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('分屏比例 60% / 40%')), { fromOffset: off2 })

  // Trigger stream in split pane 1 (split view has no sidepanel and no bottom 耗时)
  const streamSeq = tui.getUpdateSeq()
  tui.sendKeys('stream\r')
  await tui.waitForScreenFrame(
    f => RUNNING_TELEMETRY_RE.test(f.plainRows.join('\n')),
    { fromSeq: streamSeq, label: 'p08-streaming' },
  )
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('chunk done.') && !RUNNING_TELEMETRY_RE.test(joined)
    },
    { fromSeq: streamSeq, label: 'p08-post-stream' },
  )

  // Narrow IPC resize -> bounds must hold, no NaN/Infinity
  const resizeSeq = tui.getUpdateSeq()
  tui.resize(58, 20)
  const narrowFrame = await tui.waitForScreenFrame(
    f => f.plainRows.length <= 20
      && f.plainRows.every(r => visibleWidth(r) <= 58)
      && f.plainRows.join('\n').includes('92%'),
    { fromSeq: resizeSeq, columns: 58, rows: 20, label: 'p08-narrow' },
  )
  const narrowJoined = narrowFrame.plainRows.join('\n')
  assert.equal(/NaN|Infinity/i.test(narrowJoined), false)
  assert.ok(narrowJoined.includes('92%'), 'expected degraded critical context percentage (92%) at 58x20')

  // Reset split ratio back to 50/50 at narrow width
  const resetSeq = tui.getUpdateSeq()
  tui.sendKeys('\u0002=')
  await tui.waitForScreenFrame(
    f => f.plainRows.some(r => r.includes('分屏比例已重置为 50% / 50%')),
    { fromSeq: resetSeq, columns: 58, rows: 20, label: 'p08-narrow-reset' },
  )
})

// ============================================================================
// P09 (F7 + F8): /find Highlighting + Numbered Code Blocks + Alt+C + /copy code N
// ============================================================================
test('P09 (F7+F8): /find highlight in code blocks does not corrupt Alt+C selection or /copy code N OSC52 output', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p09-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  const code1 = 'const findMeVar = 42;\nconsole.log(findMeVar);'
  const code2 = 'def second_fn():\n    return "findMeVar_two"'
  const mdBody = [
    'Here are two code blocks:',
    '```js',
    code1,
    '```',
    '',
    '```python',
    code2,
    '```',
  ].join('\n')

  host.seedSession({
    sessionId: 's-p09',
    title: 'Find + Copy Code',
    cwd: tmpDir,
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'show code' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: mdBody }] } } },
    ],
  })

  const tui = await spawnTui(['open', 's-p09'], {
    base: host.url,
    cookie: host.cookie,
    columns: 100,
    rows: 30,
  })
  t.after(() => tui.close())

  await tui.waitForFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('── js · #1 ──') && joined.includes('── python · #2 ──')
  })

  // Search for findMeVar and close list
  const findOff = tui.getOutput().length
  tui.sendKeys('/find findMeVar\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('搜索 "findMeVar"')), { fromOffset: findOff })
  const listCloseSeq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  const highlightedFrame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return !joined.includes('↑↓ 选 · Enter 跳转') && joined.includes('搜索 "findMeVar"')
    },
    { fromSeq: listCloseSeq, label: 'p09-highlight' },
  )
  assert.match(highlightedFrame.rows.join('\n'), /\x1b\[[0-9;]*mfindMeVar\x1b\[[0-9;]*m/)

  // Alt+C twice to select code block #2
  const altC1Off = tui.getOutput().length
  tui.sendKeys('\u001bc')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('已选代码块 #1/2')), { fromOffset: altC1Off })
  const altC2Off = tui.getOutput().length
  tui.sendKeys('\u001bc')
  await tui.waitForFrame(
    f => f.plainRows.some(r => r.includes('已选代码块 #2/2')) && f.plainRows.some(r => r.includes('[已选]')),
    { fromOffset: altC2Off },
  )

  // Copy code block 1 and 2 via /copy code N; OSC52 payloads must equal exact code without ANSI or headers
  const copy1Off = tui.getOutput().length
  tui.sendKeys('/copy code 1\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('已复制代码块') && r.includes('(OSC52)')), { fromOffset: copy1Off })

  const copy2Off = tui.getOutput().length
  tui.sendKeys('/copy code 2\r')
  await tui.waitForFrame(
    f => f.plainRows.some(r => r.includes('已复制代码块') && r.includes('(OSC52)')) && tui.getOsc52().length >= 2,
    { fromOffset: copy2Off },
  )

  const osc = tui.getOsc52()
  assert.equal(osc.length, 2)
  assert.equal(osc[0].text, code1)
  assert.equal(osc[1].text, code2)
  assert.equal(osc[0].text.includes('\x1b'), false)
  assert.equal(osc[0].text.includes('── js · #1 ──'), false)

  // Esc clears active search highlight cleanly
  const escSeq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await sleep(50)
  await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('搜索 "findMeVar"'), { fromSeq: escSeq, label: 'p09-clear' })
})

// ============================================================================
// P10 (F7 + F10): /find Active Search + /export HTML --tools + Session Switch Reset
// ============================================================================
test('P10 (F7+F10): active /find search does not leak ANSI/chrome into /export HTML and resets on /recent session switch', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p10-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  const now = Date.now()
  host.seedSession({
    sessionId: 's1',
    title: 'Search Export S1',
    cwd: tmpDir,
    updatedAt: now - 5000,
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'locate needle_x please' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'c1', name: 'read', arguments: '{"path":"a.txt"}' } },
      { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'tool found needle_x' }] } } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Done with needle_x' }] } } },
    ],
  })
  host.seedSession({
    sessionId: 's2',
    title: 'Target Switch S2',
    cwd: tmpDir,
    updatedAt: now,
    events: [
      { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Switched cleanly to S2' }] } } },
    ],
  })

  const tui = await spawnTui(['open', 's1'], {
    base: host.url,
    cookie: host.cookie,
    columns: 100,
    rows: 30,
  })
  t.after(() => tui.close())

  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Done with needle_x'),
    { label: 'p10-init' },
  )

  // Activate /find needle_x
  const findOff = tui.getOutput().length
  tui.sendKeys('/find needle_x\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('搜索 "needle_x"')), { fromOffset: findOff })
  const closeFindSeq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('↑↓ 选 · Enter 跳转') && f.plainRows.join('\n').includes('搜索 "needle_x"'),
    { fromSeq: closeFindSeq, label: 'p10-find-closed' },
  )

  // Export while search is active
  const exportOff = tui.getOutput().length
  tui.sendKeys('/export out.html --format html --tools\r')
  await tui.waitForFrame(
    f => f.plainRows.some(r => r.includes('已导出 [HTML]：out.html')),
    { fromOffset: exportOff },
  )

  const outHtmlPath = path.join(tmpDir, 'out.html')
  assert.equal(fs.existsSync(outHtmlPath), true)
  const html = fs.readFileSync(outHtmlPath, 'utf8')
  assertHtmlXssSafe(html, [], { label: 'p10-html' })
  assert.match(html, /needle_x/)
  assert.match(html, /<aside class="entry tool-call">/)
  assert.match(html, /a\.txt/)
  assert.equal(html.includes('\x1b['), false, 'exported HTML must not contain ANSI escape codes')
  assert.equal(html.includes('搜索 "needle_x"'), false, 'exported HTML must not contain /find UI chrome')

  // Switch to s2 via Ctrl+B r (recent switcher); s2 has newest updatedAt so it is top item
  const recentSeq = tui.getUpdateSeq()
  tui.sendKeys('\u0002r')
  await tui.waitForScreenFrame(
    f => f.plainRows.some(r => r.includes('最近会话')),
    { fromSeq: recentSeq, label: 'p10-recent' },
  )
  const switchSeq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('Switched cleanly to S2') && !joined.includes('搜索 "needle_x"')
    },
    { fromSeq: switchSeq, label: 'p10-switched' },
  )
})

// ============================================================================
// P11 (F8 + F10): Numbered Code Blocks + XSS Payloads Copied via OSC52 & Exported to HTML/JSON
// ============================================================================
test('P11 (F8+F10): untrusted XSS payloads in code blocks and tools stay raw in OSC52 copy and JSON export while safely escaped in HTML export', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p11-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  const xss1 = '<script>alert(1)</script>'
  const xss2 = '<img src=x onerror=alert(1)>'
  const xss3 = '<a href="javascript:alert(1)">click</a>'
  const toolXss = '<svg/onload=alert(1)>'
  const codeBody = `${xss1}\n${xss2}\n${xss3}`

  host.seedSession({
    sessionId: 's-p11',
    title: 'XSS + Code + Export',
    cwd: tmpDir,
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'render payloads' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'c-xss', name: 'inspect', arguments: JSON.stringify({ target: toolXss }) } },
      { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-xss', content: [{ type: 'text', text: 'inspected' }] } } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '```html\n' + codeBody + '\n```' }] } } },
    ],
  })

  const tui = await spawnTui(['open', 's-p11'], {
    base: host.url,
    cookie: host.cookie,
    columns: 100,
    rows: 30,
  })
  t.after(() => tui.close())

  await tui.waitForFrame(f => f.plainRows.join('\n').includes('── html · #1 ──'))

  // Copy code block 1 via OSC52 (payload is well under 48 KiB limit)
  const copyOff = tui.getOutput().length
  tui.sendKeys('/copy code 1\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('已复制代码块') && r.includes('(OSC52)')), { fromOffset: copyOff })

  const osc = tui.getOsc52()
  assert.equal(osc.length, 1)
  assert.equal(osc[0].text, codeBody)

  // Export HTML + tools
  const htmlOff = tui.getOutput().length
  tui.sendKeys('/export xss.html --format html --tools\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('已导出 [HTML]：xss.html')), { fromOffset: htmlOff })

  // Export JSON + tools
  const jsonOff = tui.getOutput().length
  tui.sendKeys('/export xss.json --format json --tools\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('已导出 [JSON]：xss.json')), { fromOffset: jsonOff })

  const html = fs.readFileSync(path.join(tmpDir, 'xss.html'), 'utf8')
  assertHtmlXssSafe(html, [xss1, xss2, xss3, toolXss], { label: 'p11-xss-html' })
  assert.match(html, /<aside class="entry tool-call">/)

  const jsonData = JSON.parse(fs.readFileSync(path.join(tmpDir, 'xss.json'), 'utf8'))
  assert.equal(jsonData.version, 1)
  assert.equal(jsonData.includeTools, true)
  assert.ok(jsonData.counts?.toolCalls >= 1)
  assert.ok(JSON.stringify(jsonData.turns).includes(xss1))
})

// ============================================================================
// P12 (F9 + F11): Split Ratio Adjust + Recent Switch + /mascot duo Empty-Session & Wide Sidepanel
// ============================================================================
test('P12 (F9+F11): /mascot duo renders safely across split recent-session switch, ratio adjust, unsplit, and wide sidePanel', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p12-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  const now = Date.now()
  host.seedSession({
    sessionId: 's1',
    title: 'Split One',
    cwd: tmpDir,
    updatedAt: now - 10_000,
    events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Alpha pane' }] } } }],
  })
  host.seedSession({
    sessionId: 's2',
    title: 'Split Two',
    cwd: tmpDir,
    updatedAt: now - 5_000,
    events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Beta pane' }] } } }],
  })
  host.seedSession({
    sessionId: 's3',
    title: 'Empty Duo Target',
    cwd: tmpDir,
    updatedAt: now + 60_000,
    events: [],
  })

  const tui = await spawnTui(['open', 's1', 's2'], {
    base: host.url,
    cookie: host.cookie,
    columns: 110,
    rows: 30,
  })
  t.after(() => tui.close())

  await tui.waitForFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('Alpha pane') && joined.includes('Beta pane')
  })

  // Switch mascot to duo
  const mascotOff = tui.getOutput().length
  tui.sendKeys('/mascot duo\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('看板娘：双人互动')), { fromOffset: mascotOff })

  // Switch focus to pane 2 (Ctrl+B w), open recent switcher (Ctrl+B r), select s3 (top item)
  const focusOff = tui.getOutput().length
  tui.sendKeys('\u0002w')
  await sleep(40)
  tui.sendKeys('\u0002r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('最近会话 · 格 2')), { fromOffset: focusOff })

  const switchOff = tui.getOutput().length
  tui.sendKeys('\r')
  const splitDuoFrame = await tui.waitForFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return !joined.includes('最近会话 · 格 2') && /鲸鱼娘 \u2665\uFE0E? 哈基米 贴贴互动中/.test(joined)
    },
    { fromOffset: switchOff },
  )
  assertFrameBounds(splitDuoFrame.raw, 110, 30, 'p12-split-duo')
  assertSymbolSafety(splitDuoFrame.raw, { mode: 'rendered', label: 'p12-split-duo' })

  // Adjust split ratio
  const ratioOff = tui.getOutput().length
  tui.sendKeys('\u0002>')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('分屏比例 55% / 45%')), { fromOffset: ratioOff })

  // Unsplit to focused empty s3 and resize wide -> wide sidePanel shows 看板娘 / 双人互动
  const unsplitOff = tui.getOutput().length
  tui.sendKeys('\u0002z')
  await sleep(40)
  tui.resize(124, 38)
  const wideFrame = await tui.waitForFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('看板娘') && joined.includes('双人互动') && /鲸鱼娘 \u2665\uFE0E? 哈基米 贴贴互动中/.test(joined)
    },
    { fromOffset: unsplitOff },
  )
  assertFrameBounds(wideFrame.raw, 124, 38, 'p12-wide-duo')
  assertSymbolSafety(wideFrame.raw, { mode: 'rendered', label: 'p12-wide-duo' })
})

// ============================================================================
// P13 (F10 + F11): /mascot Pose & Preview + Extension Auto-Detected /export (.html/.json/.md)
// ============================================================================
test('P13 (F10+F11): /mascot slacking and preview do not pollute extension-auto-detected .html, .json, and .md /export files', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p13-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-p13',
    title: 'Mascot Export Cleanliness',
    cwd: tmpDir,
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hello clean transcript' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Clean transcript body' }] } } },
    ],
  })

  const tui = await spawnTui(['open', 's-p13'], {
    base: host.url,
    cookie: host.cookie,
    columns: 124,
    rows: 38,
  })
  t.after(() => tui.close())

  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Clean transcript body'))

  const slackSeq = tui.getUpdateSeq()
  tui.sendKeys('/mascot slacking\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('看板娘') && f.plainRows.join('\n').includes('摸鱼打盹'),
    { fromSeq: slackSeq },
  )

  const prevSeq = tui.getUpdateSeq()
  tui.sendKeys('/mascot preview duo\r')
  await tui.waitForScreenFrame(
    f => /鲸鱼娘 \u2665\uFE0E? 哈基米 贴贴互动中/.test(f.plainRows.join('\n')) && f.plainRows.some(r => r.includes('Esc 关闭')),
    { fromSeq: prevSeq },
  )

  // Close preview cleanly via Esc + wait
  const escSeq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await sleep(50)
  await tui.waitForScreenFrame(
    f => !/鲸鱼娘 \u2665\uFE0E? 哈基米 贴贴互动中/.test(f.plainRows.join('\n')),
    { fromSeq: escSeq },
  )

  // Auto-detect export formats purely from file extensions
  const seqHtml = tui.getUpdateSeq()
  tui.sendKeys('/export report.html\r')
  await tui.waitForScreenFrame(f => f.plainRows.some(r => r.includes('已导出 [HTML]：report.html')), { fromSeq: seqHtml })

  const seqJson = tui.getUpdateSeq()
  tui.sendKeys('/export report.json\r')
  await tui.waitForScreenFrame(f => f.plainRows.some(r => r.includes('已导出 [JSON]：report.json')), { fromSeq: seqJson })

  const seqMd = tui.getUpdateSeq()
  tui.sendKeys('/export report.md\r')
  await tui.waitForScreenFrame(f => f.plainRows.some(r => r.includes('已导出 [MD]：report.md')), { fromSeq: seqMd })

  const html = fs.readFileSync(path.join(tmpDir, 'report.html'), 'utf8')
  const json = JSON.parse(fs.readFileSync(path.join(tmpDir, 'report.json'), 'utf8'))
  const md = fs.readFileSync(path.join(tmpDir, 'report.md'), 'utf8')

  assertHtmlXssSafe(html, [], { label: 'p13-html' })
  assert.match(html, /Clean transcript body/)
  assert.equal(html.includes('摸鱼打盹'), false)
  assert.equal(html.includes('看板娘'), false)

  assert.equal(json.version, 1)
  assert.equal(json.sessionId, 's-p13')
  assert.equal(JSON.stringify(json.turns).includes('摸鱼打盹'), false)

  assert.match(md, /^# Mascot Export Cleanliness/)
  assert.match(md, /Clean transcript body/)
  assert.equal(md.includes('摸鱼打盹'), false)
})

// ============================================================================
// P14 (F6 + F11): /mascot auto Dynamic Working Pose + Live Streaming Rate/Context Bar
// ============================================================================
test('P14 (F6+F11): /mascot auto transitions to working pose during live streaming alongside context bar and streaming rate', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p14-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-p14',
    title: 'Auto Mascot + Stream',
    cwd: tmpDir,
    projections: {
      contextPressure: { projectedTokens: 64000, contextWindow: 128000 }, // 50%
    },
    events: [
      { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Ready for work' }] } } },
    ],
  })
  host.setBehavior({
    turnDelayMs: 80,
    chunkDelayMs: 140,
    chunks: ['Working ', 'mascot ', 'live ', 'stream!'],
  })

  const tui = await spawnTui(['open', 's-p14'], {
    base: host.url,
    cookie: host.cookie,
    columns: 124,
    rows: 38,
  })
  t.after(() => tui.close())

  await tui.waitForFrame(f => f.plainRows.join('\n').includes('Ready for work'))

  const autoOff = tui.getOutput().length
  tui.sendKeys('/mascot auto\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('看板娘：auto (自动联动)')), { fromOffset: autoOff })

  // Start prompt -> during streaming, sidePanel must simultaneously show 50% ctx, rate c/s, AND 认真干活
  const streamSeq = tui.getUpdateSeq()
  tui.sendKeys('work\r')
  const liveFrame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return RUNNING_TELEMETRY_RE.test(joined)
        && joined.includes('ctx 50%')
        && joined.includes('50%')
        && joined.includes('c/s')
        && joined.includes('看板娘')
        && joined.includes('认真干活')
    },
    { fromSeq: streamSeq, timeoutMs: 8000, label: 'p14-live' },
  )
  assertSymbolSafety(liveFrame.rows.join('\n'), { mode: 'rendered', label: 'p14-live' })

  // Wait for completion
  const doneFrame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('stream!') && SIDEPANEL_LAST_RE.test(joined) && !RUNNING_TELEMETRY_RE.test(joined)
    },
    { fromSeq: streamSeq, timeoutMs: 8000, label: 'p14-done' },
  )
  assertSymbolSafety(doneFrame.rows.join('\n'), { mode: 'rendered', label: 'p14-done' })
})

// ============================================================================
// P15 (F12 + F6/F7/F9/F11): Art-Pack engineering + Streaming/Context + /find + Split Resize + /mascot
// ============================================================================
test('P15 (F12+F6/F7/F9/F11): engineering artPack preserves TUI interaction & narrow bounds', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p15-')

  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())
  host.seedSession({
    sessionId: 's1',
    title: 'ArtPack1 S1',
    cwd: tmpDir,
    projections: { contextPressure: { projectedTokens: 112640, contextWindow: 128000 } }, // 88%
    events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'FIND_NEEDLE_P15' }] } } }],
  })
  host.seedSession({
    sessionId: 's2',
    title: 'ArtPack1 S2',
    cwd: tmpDir,
    events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Second pane P15' }] } } }],
  })
  host.setBehavior({
    turnDelayMs: 60,
    chunkDelayMs: 120,
    chunks: ['Patched ', 'stream ', 'chunk ', 'done.'],
  })

  const tui = await spawnTui(['open', 's1', 's2'], {
    base: host.url,
    cookie: host.cookie,
    configToml: 'artPack = "engineering"\n',
    columns: 124,
    rows: 38,
  })
  t.after(() => tui.close())

  // F12 + F6: Verify seeded 88% context pressure renders in engineering split TUI frame
  const initialFrame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('FIND_NEEDLE_P15') && joined.includes('Second pane P15') && joined.includes('88%')
  }, { label: 'p15-eng-initial' })
  assertSymbolSafety(initialFrame.rows.join('\n'), { mode: 'rendered', forbidBareEmoji: true, label: 'p15-eng-initial' })

  // F12 + F6: Trigger live streaming turn under engineering and verify live indicator, rate, and completion
  const streamSeq = tui.getUpdateSeq()
  tui.sendKeys('go\r')
  const liveStreamFrame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return RUNNING_TELEMETRY_RE.test(joined) && joined.includes('c/s') && joined.includes('88%')
    },
    { fromSeq: streamSeq, timeoutMs: 8000, label: 'p15-eng-streaming' },
  )
  assertSymbolSafety(liveStreamFrame.rows.join('\n'), { mode: 'rendered', forbidBareEmoji: true, label: 'p15-eng-streaming' })

  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('chunk done.') && joined.includes('88%') && !RUNNING_TELEMETRY_RE.test(joined)
    },
    { fromSeq: streamSeq, timeoutMs: 8000, label: 'p15-eng-post-stream' },
  )

  tui.sendKeys('/mascot working\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('看板娘：认真干活')))

  const findOff = tui.getOutput().length
  tui.sendKeys('/find FIND_NEEDLE_P15\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('搜索 "FIND_NEEDLE_P15"')), { fromOffset: findOff })
  tui.sendKeys('\r')
  await sleep(50)
  tui.sendKeys('\u001b')
  await sleep(50)

  const ratioOff = tui.getOutput().length
  tui.sendKeys('\u0002<')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('分屏比例 45% / 55%')), { fromOffset: ratioOff })

  const resizeSeq = tui.getUpdateSeq()
  tui.resize(50, 24)
  const narrowFrame = await tui.waitForScreenFrame(
    f => f.plainRows.length <= 24
      && f.plainRows.every(r => visibleWidth(r) <= 50)
      && f.plainRows.join('\n').includes('88%'),
    { fromSeq: resizeSeq, columns: 50, rows: 24, label: 'p15-eng-narrow' },
  )
  assertSymbolSafety(narrowFrame.rows.join('\n'), { mode: 'rendered', forbidBareEmoji: true, label: 'p15-eng-narrow' })
})

// ============================================================================
// P16 (F12 + F8/F10): Art-Pack atelier + /home + Empty Welcome + Dark/Light Themes + Code Copy + /export
// ============================================================================
test('P16 (F12+F8/F10): atelier artPack renders /home, empty welcome, & dark/light themes, and supports /copy code & /export', async t => {
  const tmpDir = makeTempDir(t, 'dsh-e2e-p16-')

  const host = await createLoopbackHost({ authMode: 'hmac' })
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-empty',
    title: 'ArtPack2 Empty Welcome',
    cwd: tmpDir,
    events: [],
  })

  const codeText = 'export const patchedArtPack = 2;'
  host.seedSession({
    sessionId: 's-code',
    title: 'ArtPack2 Code + Export',
    cwd: tmpDir,
    events: [
      { seq: 1, type: 'tool/call', data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ file: 'patched_arg_p16' }) } },
      { seq: 2, type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'patched tool ok' }] } } },
      { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '```js\n' + codeText + '\n```' }] } } },
    ],
  })

  // 1. /home menu rendering under atelier
  const homeTui = await spawnTui([], {
    base: host.url,
    cookie: host.cookie,
    configToml: 'artPack = "atelier"\n',
    columns: 80,
    rows: 24,
  })
  t.after(() => homeTui.close())
  const homeFrame = await homeTui.waitForFrame(f => f.plainRows.join('\n').includes('dsh-trail'))
  assertFrameBounds(homeFrame.raw, 80, 24, 'p16-home')
  assertSymbolSafety(homeFrame.raw, { mode: 'rendered', forbidBareEmoji: true, label: 'p16-home' })
  await homeTui.close()

  // 2. Empty-session welcome view rendering under atelier
  const emptyTui = await spawnTui(['open', 's-empty'], {
    base: host.url,
    cookie: host.cookie,
    configToml: 'artPack = "atelier"\n',
    columns: 100,
    rows: 30,
  })
  t.after(() => emptyTui.close())
  const emptyFrame = await emptyTui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('●') && joined.includes('s-empty')
  }, { label: 'p16-empty-welcome' })
  assertSymbolSafety(emptyFrame.rows.join('\n'), { mode: 'rendered', forbidBareEmoji: true, label: 'p16-empty-symbols' })
  const hasTopBorder = emptyFrame.plainRows.length > 0 && /^\s*[╭┌]/.test(emptyFrame.plainRows[0])
  const hasBottomBorder = emptyFrame.plainRows.length > 0 && /^\s*[╰└]/.test(emptyFrame.plainRows[emptyFrame.plainRows.length - 1])
  // R1: default Layout C has 1 top-bar row (after optional top border) and 2 bottom composer rows (rule + input, 0 status bar)
  const bodyStart = hasTopBorder ? 2 : 1
  const bodyEnd = hasBottomBorder ? -3 : -2
  const bodyRows = emptyFrame.plainRows.slice(bodyStart, bodyEnd)
  const bodyLines = bodyRows
    .map(r => r.replace(/^\s*│|│\s*$/g, '').trim())
    .filter(line => line.length > 0)
  const bodyText = bodyLines.join('\n')
  assert.ok(
    bodyLines.length >= 4,
    `expected >= 4 non-empty interior welcome lines for s-empty, got ${bodyLines.length}:\n${emptyFrame.plainRows.join('\n')}`,
  )
  assert.ok(
    /[\u2580\u2584\u2588]/.test(bodyText) || bodyText.includes('dsh-trail') || bodyText.includes('直接输入'),
    `expected welcome/sprite signal inside interior body of s-empty, got:\n${bodyText}`,
  )
  await emptyTui.close()

  // 3. Session view across initial dark theme, paper-light theme, /copy code 1, and /export HTML
  const tui = await spawnTui(['open', 's-code'], {
    base: host.url,
    cookie: host.cookie,
    configToml: 'artPack = "atelier"\n',
    columns: 100,
    rows: 30,
  })
  t.after(() => tui.close())

  const darkFrame = await tui.waitForFrame(f => f.plainRows.join('\n').includes('── js · #1 ──'))
  assertFrameBounds(darkFrame.raw, 100, 30, 'p16-dark')
  assertSymbolSafety(darkFrame.raw, { mode: 'rendered', forbidBareEmoji: true, label: 'p16-dark-symbols' })

  const themeOff = tui.getOutput().length
  tui.sendKeys('/theme paper-light\r')
  const lightFrame = await tui.waitForFrame(f => f.plainRows.some(r => r.includes('已切换主题：paper-light')), { fromOffset: themeOff })
  assertFrameBounds(lightFrame.raw, 100, 30, 'p16-paper-light')
  assertSymbolSafety(lightFrame.raw, { mode: 'rendered', forbidBareEmoji: true, label: 'p16-paper-light' })

  const copyOff = tui.getOutput().length
  tui.sendKeys('/copy code 1\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('已复制代码块') && r.includes('(OSC52)')), { fromOffset: copyOff })
  assert.equal(tui.getOsc52()[0]?.text, codeText)

  const expOff = tui.getOutput().length
  tui.sendKeys('/export patched.html --tools\r')
  await tui.waitForFrame(f => f.plainRows.some(r => r.includes('已导出 [HTML]：patched.html')), { fromOffset: expOff })

  const html = fs.readFileSync(path.join(tmpDir, 'patched.html'), 'utf8')
  assertHtmlXssSafe(html, [], { label: 'p16-html' })
  assert.match(html, /patched_arg_p16/)
})
