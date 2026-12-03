// Tier 4 — Real-World Application Scenarios (F1–F12) for dsh-trail E2E suite.
// Opaque-box tests exercising SDK entrypoint, MCP Server, TUI workbench, exports, mascot, and art-packs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createClient } from 'dsh-trail'
import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnMcpClient } from './harness/mcp-client.mjs'
import { runCli, spawnTui, createTempArtPackWorkspace, REPO_ROOT } from './harness/tui-runner.mjs'
import {
  visibleWidth,
  stripAnsi,
  assertSymbolSafety,
  assertHtmlXssSafe,
  assertFrameBounds,
  validateJsonSchema,
  assertJsonSchema,
} from './harness/assertions.mjs'

const RUNNING_TELEMETRY_RE = /[\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f\u27f3]\s*(?:运行中|工具执行中)/
const SIDEPANEL_LAST_RE = /last\s+(?:\d+(?:\.\d+)?s|\d+ms)/

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function pollUntil(fn, { timeoutMs = 5000, intervalMs = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const val = await fn()
      if (val) return val
    } catch (err) {
      lastErr = err
    }
    await sleep(intervalMs)
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`,
  )
}

function collectMjsFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectMjsFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      out.push(full)
    }
  }
  return out.sort((a, b) => a.localeCompare(b))
}

// ---------------------------------------------------------------------------
// Scenario 1 — Headless Bot / Automation Pipeline (F1, F2)
// ---------------------------------------------------------------------------
test('Scenario 1: Headless Bot / Automation Pipeline via package entrypoint (F1, F2)', async t => {
  assert.equal(typeof createClient, 'function', 'dsh-trail package entrypoint must export createClient')

  const host = await createLoopbackHost({ authMode: 'hmac' })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-t4-s1-'))
  const dshHome = path.join(tmpDir, 'dsh-home')
  const workspaceDir = path.join(tmpDir, 'workspace')
  const cookieFile = path.join(tmpDir, 'bot-cookie.txt')
  fs.mkdirSync(dshHome, { recursive: true })
  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.writeFileSync(
    path.join(dshHome, '.credentials.yaml'),
    `client-connection/browser-session:\n  secret: "${host.secret}"\n`,
    { encoding: 'utf8', mode: 0o600 },
  )
  fs.writeFileSync(cookieFile, host.cookie, { encoding: 'utf8', mode: 0o600 })

  const prevDshHome = process.env.DSH_HOME
  let client = null
  let cookieClient = null

  t.after(async () => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    await cookieClient?.close?.().catch(() => {})
    await client?.close?.().catch(() => {})
    await host.close().catch(() => {})
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  // Authenticate via isolated process.env.DSH_HOME .credentials.yaml
  process.env.DSH_HOME = dshHome
  client = createClient({ base: host.url })
  const connStatus = await client.connect()
  assert.equal(connStatus.status, 'connected')
  assert.equal(connStatus.base, host.url)

  // Also verify cookieFile authentication lifecycle cleanly
  cookieClient = createClient({ base: host.url, cookieFile })
  const cookieStatus = await cookieClient.connect()
  assert.equal(cookieStatus.status, 'connected')
  await cookieClient.close()
  cookieClient = null

  // Create a fresh session for the automation pipeline
  const created = await client.createSession({ cwd: workspaceDir })
  assert.ok(created?.sessionId, 'createSession should return sessionId')
  const sessionId = created.sessionId

  // Stream live deltas via watchSession and verify early `break` sends ws-cancel
  host.setBehavior({
    chunks: ['Delta-1 ', 'Delta-2 ', 'Delta-3'],
    turnDelayMs: 5,
    chunkDelayMs: 25,
  })

  const watchedKinds = []
  let sawDelta = false
  let promptTriggered = false
  for await (const ev of client.watchSession(sessionId, {
    throughSeq: null,
    assistantStream: true,
    signal: AbortSignal.timeout(8000),
  })) {
    watchedKinds.push(ev.kind)
    if (ev.kind === 'snapshot' && !promptTriggered) {
      promptTriggered = true
      await client.sendPrompt(sessionId, 'Stream delta check')
    }
    if (ev.kind === 'assistant-stream' && ev.streamType === 'chunk' && typeof ev.textDelta === 'string' && ev.textDelta.length > 0) {
      sawDelta = true
      break
    }
  }
  assert.equal(sawDelta, true, 'watchSession must yield live assistant-stream text-delta before early break')
  assert.ok(watchedKinds.includes('snapshot'), 'watchSession must yield initial snapshot')

  await pollUntil(
    () => host.getRequests().some(r => r.kind === 'ws-cancel' && r.endpoint === 'session/follow'),
    { label: 'ws-cancel recorded after watchSession early break' },
  )

  // Wait for the first turn to settle before launching promptAndWait with pending approval
  await pollUntil(async () => {
    const st = await client.rpc('session/state', { request: { sessionId } })
    return st.running === false
  }, { label: 'session idle before promptAndWait' })

  // Run promptAndWait with interactive pending approval + tool call
  host.setBehavior({
    pendingOnPrompt: {
      event: 'approval/request',
      request: { toolName: 'apply_patch', reason: 'Apply automated hotfix' },
    },
    toolCall: {
      callId: 'call-bot-1',
      name: 'apply_patch',
      arguments: '{"file":"service.mjs"}',
      result: 'ok',
    },
    chunks: ['Automated hotfix ', 'applied cleanly.'],
    turnDelayMs: 5,
    chunkDelayMs: 5,
  })

  const seenPending = []
  const turnResult = await client.promptAndWait(sessionId, 'Apply hotfix to service.mjs', {
    timeoutMs: 8000,
    onPending: async (item, helpers) => {
      seenPending.push(item)
      assert.equal(item.kind, 'approval')
      assert.ok(item.requestId)
      await helpers.respond('allowed-once')
      // Return undefined so promptAndWait does not invoke respondPending twice
      return undefined
    },
  })

  assert.equal(seenPending.length, 1, 'onPending should fire once for the approval request')
  assert.equal(turnResult.sessionId, sessionId)
  assert.equal(turnResult.status, 'completed')
  assert.equal(turnResult.text, 'Automated hotfix applied cleanly.')
  assert.ok(turnResult.stats.toolCalls >= 1, 'stats.toolCalls should record tool execution')
  assert.ok(turnResult.stats.deltas >= 1, 'stats.deltas should record streamed deltas')

  // Export Markdown with tool calls included
  const md = await client.exportMarkdown(sessionId, { includeTools: true })
  assert.match(md, /Apply hotfix to service\.mjs/)
  assert.match(md, /Automated hotfix applied cleanly\./)
  assert.match(md, /apply_patch/)
  assert.match(md, /service\.mjs/)

  // Clean idempotent close with zero leaked handles
  await client.close()
  await client.close()
  client = null
})

// ---------------------------------------------------------------------------
// Scenario 2 — External AI Agent Mounting `dsh-trail mcp` in Safe Default Mode (F3, F4, F5)
// ---------------------------------------------------------------------------
test('Scenario 2: External AI Agent Mounting dsh-trail mcp in Safe Default Mode (F3, F4, F5)', async t => {
  const host = await createLoopbackHost({ authMode: 'hmac' })
  const seeded = host.seedSession({
    sessionId: 's-mcp-safe',
    title: 'Safe MCP Inspection Session',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Inspect project health' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'All checks green.' }] } } },
    ],
  })

  const mcp = await spawnMcpClient({
    base: host.url,
    secret: host.secret,
    configToml: `base = "${host.url}"\n`,
  })

  t.after(async () => {
    await mcp.close().catch(() => {})
    await host.close().catch(() => {})
  })

  // 1. Handshake with elicitation capability advertised
  const initRes = await mcp.request('initialize', {
    protocolVersion: '2025-06-18',
    clientInfo: { name: 'external-ai-agent', version: '1.0.0' },
    capabilities: { elicitation: {} },
  })
  assert.equal(initRes.serverInfo?.name, 'dsh-trail')
  assert.ok(initRes.capabilities?.tools)
  mcp.notify('notifications/initialized')

  // 2. Validate tools/list exposes all 8 tools with strict schemas
  const listed = await mcp.request('tools/list', {})
  const tools = listed.tools
  assert.ok(Array.isArray(tools), 'tools/list must return an array of tools')
  const expectedToolNames = [
    'list_sessions',
    'read_session',
    'send_prompt',
    'create_session',
    'list_pending',
    'answer_pending',
    'export_markdown',
    'doctor',
  ]
  assert.deepEqual(
    tools.map(tool => tool.name).sort(),
    [...expectedToolNames].sort(),
    'tools/list must expose all 8 MCP tools',
  )

  const schemaByTool = new Map(tools.map(tool => [tool.name, tool.inputSchema]))
  for (const name of expectedToolNames) {
    const schema = schemaByTool.get(name)
    assert.ok(schema && typeof schema === 'object', `${name} must declare inputSchema`)
    assert.equal(schema.type, 'object', `${name} inputSchema.type must be object`)
    assert.equal(schema.additionalProperties, false, `${name} inputSchema must forbid additionalProperties`)
  }
  // Exercise assertJsonSchema / validateJsonSchema directly against live MCP tool schemas
  assertJsonSchema({ sessionId: seeded.sessionId, includeTools: true }, schemaByTool.get('read_session'), 'read_session valid')
  assert.equal(
    validateJsonSchema({ sessionId: '', unexpectedExtra: true }, schemaByTool.get('read_session')).valid,
    false,
    'read_session schema must reject empty sessionId and unexpected properties',
  )
  assertJsonSchema({ sessionId: seeded.sessionId, text: 'hello' }, schemaByTool.get('send_prompt'), 'send_prompt valid')
  assert.equal(
    validateJsonSchema({ sessionId: seeded.sessionId }, schemaByTool.get('send_prompt')).valid,
    false,
    'send_prompt schema must require text',
  )

  // 3. Execute read-only tools directly without triggering elicitation
  const doctorRes = await mcp.request('tools/call', { name: 'doctor', arguments: {} })
  assert.notEqual(doctorRes.isError, true)
  const doctorPayload = JSON.parse(doctorRes.content[0].text)
  assert.ok(Array.isArray(doctorPayload.checks) && doctorPayload.checks.length > 0)

  const listRes = await mcp.request('tools/call', { name: 'list_sessions', arguments: {} })
  assert.notEqual(listRes.isError, true)
  const listPayload = JSON.parse(listRes.content[0].text)
  assert.ok(listPayload.sessions.some(s => s.sessionId === seeded.sessionId))

  const readRes = await mcp.request('tools/call', {
    name: 'read_session',
    arguments: { sessionId: seeded.sessionId, includeTools: true },
  })
  assert.notEqual(readRes.isError, true)
  const readPayload = JSON.parse(readRes.content[0].text)
  assert.equal(readPayload.mode, 'snapshot')
  assert.ok(readPayload.events.length >= 2)
  assert.equal(mcp.getServerRequests().length, 0, 'read-only tools must not emit elicitation requests')

  // 4. Execute write tools via interactive elicitation/create approval
  mcp.onServerRequest('approve')
  host.setBehavior({
    pendingOnPrompt: {
      event: 'approval/request',
      request: { toolName: 'run_shell', reason: 'Execute test suite' },
    },
    chunks: ['Test suite passed.'],
    turnDelayMs: 5,
    chunkDelayMs: 5,
  })

  const promptRes = await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: {
      sessionId: seeded.sessionId,
      text: 'Run verification tests',
      wait: true,
      pendingBehavior: 'return',
    },
  })
  assert.notEqual(promptRes.isError, true)
  const promptPayload = JSON.parse(promptRes.content[0].text)
  assert.equal(promptPayload.status, 'pending')
  assert.ok(promptPayload.pending?.requestId)

  const reqsAfterPrompt = mcp.getServerRequests()
  assert.equal(reqsAfterPrompt.length, 1, 'send_prompt in read-only mode must issue elicitation/create')
  assert.equal(reqsAfterPrompt[0].method, 'elicitation/create')
  assert.ok(reqsAfterPrompt[0].params?.requestedSchema?.properties?.approved)

  const answerRes = await mcp.request('tools/call', {
    name: 'answer_pending',
    arguments: {
      sessionId: seeded.sessionId,
      requestId: promptPayload.pending.requestId,
      decision: 'allowed-once',
    },
  })
  assert.notEqual(answerRes.isError, true)
  const answerPayload = JSON.parse(answerRes.content[0].text)
  assert.equal(answerPayload.ok, true)
  assert.equal(answerPayload.result?.settled, true)
  assert.equal(mcp.getServerRequests().length, 2, 'answer_pending in read-only mode must issue elicitation/create')

  // 5. Verify safe rejection path when user declines elicitation
  mcp.onServerRequest('decline')
  const declinedRes = await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: seeded.sessionId, text: 'Unauthorized write attempt' },
  })
  assert.equal(declinedRes.isError, true, 'declined write tool must return isError: true')
  const declinedPayload = JSON.parse(declinedRes.content[0].text)
  assert.equal(declinedPayload.code, 'ERR_WRITE_DENIED_DECLINED')
  assert.match(declinedPayload.error, /allow-prompt-and-readwrite/)

  assert.deepEqual(mcp.getStdoutViolations(), [], 'MCP stdout must contain only valid JSON-RPC 2.0 frames')
  assert.deepEqual(mcp.getNullIdErrors(), [], 'No id:null JSON-RPC parse errors expected')
})

// ---------------------------------------------------------------------------
// Scenario 3 — Permissive CI/Automation MCP Session Lifecycle (F3, F4, F5, F1)
// ---------------------------------------------------------------------------
test('Scenario 3: Permissive CI/Automation MCP Session Lifecycle and Invalid Config Rejection (F3, F4, F5, F1)', async t => {
  const host = await createLoopbackHost({ authMode: 'hmac' })
  const mcp = await spawnMcpClient({
    base: host.url,
    cookie: host.cookie,
    configToml: `base = "${host.url}"\nmcpPermission = "allow-prompt-and-readwrite"\n`,
    onServerRequest: 'decline',
  })

  t.after(async () => {
    await mcp.close().catch(() => {})
    await host.close().catch(() => {})
  })

  await mcp.request('initialize', {
    protocolVersion: '2025-06-18',
    clientInfo: { name: 'ci-runner', version: '2.0.0' },
    capabilities: {},
  })
  mcp.notify('notifications/initialized')

  // 1. create_session without elicitation
  const createdRes = await mcp.request('tools/call', {
    name: 'create_session',
    arguments: { cwd: '/tmp/ci-pipeline' },
  })
  assert.notEqual(createdRes.isError, true)
  const createdPayload = JSON.parse(createdRes.content[0].text)
  assert.equal(createdPayload.ok, true)
  const sessionId = createdPayload.sessionId
  assert.ok(sessionId)

  // 2. send_prompt triggering a pending approval
  host.setBehavior({
    pendingOnPrompt: {
      event: 'approval/request',
      request: { toolName: 'deploy_release', reason: 'Publish staging build' },
    },
    toolCall: {
      callId: 'ci-tool-1',
      name: 'deploy_release',
      arguments: '{"target":"staging"}',
      result: 'deployed',
    },
    chunks: ['Staging release published.'],
    turnDelayMs: 5,
    chunkDelayMs: 5,
  })

  const promptRes = await mcp.request('tools/call', {
    name: 'send_prompt',
    arguments: {
      sessionId,
      text: 'Deploy release to staging',
      wait: true,
      pendingBehavior: 'return',
    },
  })
  assert.notEqual(promptRes.isError, true)
  const promptPayload = JSON.parse(promptRes.content[0].text)
  assert.equal(promptPayload.status, 'pending')
  const pendingId = promptPayload.pending?.requestId
  assert.ok(pendingId)

  // 3. list_pending
  const pendingRes = await mcp.request('tools/call', {
    name: 'list_pending',
    arguments: { sessionId },
  })
  assert.notEqual(pendingRes.isError, true)
  const pendingPayload = JSON.parse(pendingRes.content[0].text)
  assert.equal(pendingPayload.count, 1)
  assert.equal(pendingPayload.items[0].requestId, pendingId)

  // 4. answer_pending
  const answerRes = await mcp.request('tools/call', {
    name: 'answer_pending',
    arguments: {
      sessionId,
      requestId: pendingId,
      decision: 'allowed-once',
    },
  })
  assert.notEqual(answerRes.isError, true)
  const answerPayload = JSON.parse(answerRes.content[0].text)
  assert.equal(answerPayload.ok, true)
  assert.equal(answerPayload.result?.settled, true)

  // 5. Wait for turn completion before export_markdown so snapshot has assistant/message + tool/call
  await pollUntil(async () => {
    const readRes = await mcp.request('tools/call', {
      name: 'read_session',
      arguments: { sessionId, includeTools: true },
    })
    const snap = JSON.parse(readRes.content[0].text)
    return snap.running === false && snap.events.some(ev => ev.type === 'assistant/message')
  }, { label: 'CI turn completion in read_session' })

  const exportRes = await mcp.request('tools/call', {
    name: 'export_markdown',
    arguments: { sessionId, includeTools: true },
  })
  assert.notEqual(exportRes.isError, true)
  const exportedMd = exportRes.content[0].text
  assert.match(exportedMd, /Deploy release to staging/)
  assert.match(exportedMd, /Staging release published\./)
  assert.match(exportedMd, /deploy_release/)

  assert.equal(mcp.getServerRequests().length, 0, 'allow-prompt-and-readwrite must not trigger elicitation/create')
  assert.deepEqual(mcp.getStdoutViolations(), [], 'MCP stdout must remain protocol-pure')
  assert.deepEqual(mcp.getNullIdErrors(), [])

  // 6. Verify invalid mcpPermission value in TOML config is rejected cleanly before MCP starts
  const badConfigRes = await runCli(['mcp'], {
    configToml: 'mcpPermission = "invalid-mode"\n',
  })
  assert.notEqual(badConfigRes.code, 0, 'invalid mcpPermission must exit non-zero')
  assert.equal(badConfigRes.stdout, '', 'invalid config rejection must emit nothing on stdout')
  assert.match(badConfigRes.stderr, /mcpPermission/, 'stderr must explain invalid mcpPermission')
})

// ---------------------------------------------------------------------------
// Scenario 4 — Interactive TUI Coding & Review Workbench (F6, F7, F8, F9)
// ---------------------------------------------------------------------------
test('Scenario 4: Interactive TUI Coding & Review Workbench (F6, F7, F8, F9)', async t => {
  const host = await createLoopbackHost()
  const now = Date.now()
  host.seedSession({
    sessionId: 's-workbench-a',
    title: 'Workbench Alpha',
    updatedAt: now - 10_000,
    projections: {
      contextPressure: { projectedTokens: 64_000, contextWindow: 128_000 }, // 50%
    },
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Inspect alpha_needle implementation' }] } },
      {
        seq: 2,
        type: 'assistant/message',
        data: {
          message: {
            role: 'assistant',
            content: [{
              type: 'text',
              text: 'Here is alpha_needle with a snippet:\n\n```js\nconst alphaNeedle = 42;\nconsole.log(alphaNeedle);\n```',
            }],
          },
        },
      },
      { seq: 3, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Verify second alpha_needle occurrence' }] } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Confirmed alpha_needle in module B.' }] } } },
    ],
  })
  host.seedSession({
    sessionId: 's-workbench-b',
    title: 'Workbench Beta',
    updatedAt: now - 2_000,
    projections: {
      contextPressure: { projectedTokens: 115_200, contextWindow: 128_000 }, // 90%
    },
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Inspect beta release branch' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Beta branch verification complete.' }] } } },
    ],
  })

  host.setBehavior({
    chunks: ['Streaming ', 'live ', 'workbench ', 'metrics ', 'output.'],
    turnDelayMs: 25,
    chunkDelayMs: 120,
  })

  // outerBorder = false enables sidePanel + statusBar at 120x35
  const tui = await spawnTui(['open', 's-workbench-a'], {
    base: host.url,
    cookie: host.cookie,
    columns: 120,
    rows: 35,
    configToml: 'outerBorder = false\n',
  })

  t.after(async () => {
    await tui.close().catch(() => {})
    await host.close().catch(() => {})
  })

  // Initial render: context progress bar (50%) + numbered code block header
  await tui.waitForScreenFrame(
    frame => {
      const joined = frame.plainRows.join('\n')
      return joined.includes('Confirmed alpha_needle in module B.')
        && joined.includes('ctx 50%')
        && /(?:64k|64000)\s*\/\s*(?:128k|128000)/.test(joined)
        && joined.includes('── js · #1 ──')
    },
    { timeoutMs: 8000, label: 'scenario4-initial' },
  )

  // Send prompt and observe live streaming rate/duration, then completed sidepanel duration
  const streamSeq = tui.getUpdateSeq()
  tui.sendKeys('Check live streaming telemetry\r')

  await tui.waitForScreenFrame(
    frame => {
      const joined = frame.plainRows.join('\n')
      return RUNNING_TELEMETRY_RE.test(joined) && joined.includes('c/s')
    },
    { fromSeq: streamSeq, timeoutMs: 8000, label: 'scenario4-streaming' },
  )
  await tui.waitForScreenFrame(
    frame => {
      const joined = frame.plainRows.join('\n')
      return joined.includes('Streaming live workbench metrics output.')
        && SIDEPANEL_LAST_RE.test(joined)
        && !RUNNING_TELEMETRY_RE.test(joined)
    },
    { fromSeq: streamSeq, timeoutMs: 8000, label: 'scenario4-done' },
  )

  // /find workflow: popup -> Esc #1 keeps rule bar + ANSI highlight -> F3/Shift+F3 jump -> Esc #2 clears
  const findOffset = tui.getOutput().length
  tui.sendKeys('/find alpha_needle\r')
  await tui.waitForFrame(
    frame => {
      const joined = frame.plainRows.join('\n')
      return joined.includes('搜索 "alpha_needle"') && joined.includes('条命中')
    },
    { fromOffset: findOffset },
  )

  const esc1Seq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  const highlightedFrame = await tui.waitForScreenFrame(
    frame => {
      const joined = frame.plainRows.join('\n')
      return joined.includes('搜索 "alpha_needle"') && !joined.includes('条命中')
    },
    { fromSeq: esc1Seq, label: 'scenario4-find-highlight' },
  )
  assert.match(
    highlightedFrame.rows.join('\n'),
    /\x1b\[[0-9;]*malpha_needle\x1b\[/,
    'active /find highlight must wrap matched keyword in ANSI SGR styling',
  )

  const jumpNextOffset = tui.getOutput().length
  tui.sendKeys('\u001bOR') // F3
  await tui.waitForText(/命中 \d+\/\d+/, { fromOffset: jumpNextOffset })

  const jumpPrevOffset = tui.getOutput().length
  tui.sendKeys('\u001b[1;2R') // Shift+F3
  await tui.waitForText(/命中 \d+\/\d+/, { fromOffset: jumpPrevOffset })

  const esc2Seq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    frame => !frame.plainRows.join('\n').includes('搜索 "alpha_needle"'),
    { fromSeq: esc2Seq, label: 'scenario4-find-clear' },
  )

  // Clear the unit anchor left by F3/Shift+F3 navigation (Esc #3) before copying code block #1
  const esc3Seq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    frame => !frame.plainRows.some(r => r.includes('▸')),
    { fromSeq: esc3Seq, label: 'scenario4-anchor-clear' },
  )

  // Copy numbered code block via /copy code 1 and verify OSC52 payload
  const copyOffset = tui.getOutput().length
  tui.sendKeys('/copy code 1\r')
  await tui.waitForText('已复制代码块', { fromOffset: copyOffset })
  const osc52Items = tui.getOsc52()
  assert.ok(osc52Items.length >= 1, 'OSC52 sequence must be emitted on /copy code 1')
  assert.ok(
    osc52Items.some(item => item.text.includes('const alphaNeedle = 42;')),
    'OSC52 clipboard payload must contain code block #1 text',
  )

  // Split pane via Ctrl+B o + Enter
  const splitOffset = tui.getOutput().length
  tui.sendKeys('\u0002o')
  await tui.waitForText('选择分屏会话', { fromOffset: splitOffset })
  const splitEnterSeq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    frame => {
      const joined = frame.plainRows.join('\n')
      return joined.includes('Workbench Alpha')
        && joined.includes('Workbench Beta')
        && joined.includes('Beta branch verification complete.')
        && joined.includes('ctx 90%')
        && !joined.includes('ctx 50%')
        && frame.plainRows.some(
          r => r.includes('\u25cb') && r.includes('#') && r.includes('Workbench Alpha') && r.includes('空闲')
            && r.includes('\u25cf') && r.includes('Workbench Beta') && r.includes('[焦点]'),
        )
    },
    { fromSeq: splitEnterSeq, label: 'scenario4-split-open' },
  )

  // Adjust split ratio via Ctrl+B >, Ctrl+B <, Ctrl+B =
  const gtOffset = tui.getOutput().length
  tui.sendKeys('\u0002>')
  await tui.waitForText('分屏比例 55% / 45%', { fromOffset: gtOffset })

  const ltOffset = tui.getOutput().length
  tui.sendKeys('\u0002<')
  await tui.waitForText('分屏比例 50% / 50%', { fromOffset: ltOffset })

  const gt2Offset = tui.getOutput().length
  tui.sendKeys('\u0002>')
  await tui.waitForText('分屏比例 55% / 45%', { fromOffset: gt2Offset })

  const eqOffset = tui.getOutput().length
  tui.sendKeys('\u0002=')
  await tui.waitForText('分屏比例已重置为 50% / 50%', { fromOffset: eqOffset })

  // Switch focused split pane via recent session switcher (Ctrl+B r + Enter)
  const recentOffset = tui.getOutput().length
  tui.sendKeys('\u0002r')
  await tui.waitForText('最近会话', { fromOffset: recentOffset })
  const recentEnterOffset = tui.getOutput().length
  tui.sendKeys('\r')
  await tui.waitForText('已切换当前格', { fromOffset: recentEnterOffset })

  // IPC resize to 60x22 and verify frame bounds
  const resizeSeq = tui.getUpdateSeq()
  tui.resize(60, 22)
  await tui.waitForScreenFrame(
    frame => frame.plainRows.length <= 22
      && frame.plainRows.every(r => visibleWidth(r) <= 60)
      && frame.plainRows.join('\n').includes('Workbench Alpha'),
    { fromSeq: resizeSeq, columns: 60, rows: 22, label: 'scenario4-resized-60x22' },
  )
})

// ---------------------------------------------------------------------------
// Scenario 5 — TUI Multi-Format Export, XSS Hardening & Mascot Interaction (F10, F11, F8)
// ---------------------------------------------------------------------------
test('Scenario 5: TUI Multi-Format Export, XSS Hardening & Mascot Interaction (F10, F11, F8)', async t => {
  const host = await createLoopbackHost()
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-t4-s5-export-'))
  const xssScript = '<script>alert(1)</script>'
  const xssImg = '<img src=x onerror=alert(1)>'
  const xssLink = '<a href="javascript:alert(1)">click</a>'

  host.seedSession({
    sessionId: 's-xss-mascot',
    cwd: exportDir,
    title: `Security Audit ${xssScript}`,
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: `Audit ${xssScript} and ${xssImg}` }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'tc-xss-1', name: 'sanitize_html', arguments: JSON.stringify({ sample: xssImg }) } },
      { seq: 3, type: 'tool/error', data: { callId: 'tc-xss-1', error: `Rejected ${xssScript}` } },
      {
        seq: 4,
        type: 'assistant/message',
        data: {
          message: {
            role: 'assistant',
            content: [{
              type: 'text',
              text: `Neutralized ${xssLink}\n\n\`\`\`html\n${xssImg}\n\`\`\``,
            }],
          },
        },
      },
    ],
  })

  const tui = await spawnTui(['open', 's-xss-mascot'], {
    base: host.url,
    cookie: host.cookie,
    columns: 120,
    rows: 35,
    configToml: 'outerBorder = false\n',
  })

  t.after(async () => {
    await tui.close().catch(() => {})
    await host.close().catch(() => {})
    fs.rmSync(exportDir, { recursive: true, force: true })
  })

  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('Neutralized'),
    { timeoutMs: 8000, label: 'scenario5-init' },
  )

  // 1. Drive /mascot list -> Esc, working, duo, preview duo -> Esc, auto
  const listSeq = tui.getUpdateSeq()
  tui.sendKeys('/mascot list\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('看板娘姿态'),
    { fromSeq: listSeq, label: 'scenario5-mascot-list' },
  )
  const listCloseSeq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    frame => !frame.plainRows.join('\n').includes('看板娘姿态'),
    { fromSeq: listCloseSeq, label: 'scenario5-mascot-list-close' },
  )

  const workSeq = tui.getUpdateSeq()
  tui.sendKeys('/mascot working\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('认真干活') && frame.plainRows.join('\n').includes('看板娘'),
    { fromSeq: workSeq, label: 'scenario5-mascot-working' },
  )

  const duoSeq = tui.getUpdateSeq()
  tui.sendKeys('/mascot duo\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('双人互动'),
    { fromSeq: duoSeq, label: 'scenario5-mascot-duo' },
  )

  const previewSeq = tui.getUpdateSeq()
  tui.sendKeys('/mascot preview duo\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('看板娘预览'),
    { fromSeq: previewSeq, label: 'scenario5-mascot-preview' },
  )
  const previewCloseSeq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    frame => !frame.plainRows.join('\n').includes('看板娘预览'),
    { fromSeq: previewCloseSeq, label: 'scenario5-mascot-preview-close' },
  )

  const autoSeq = tui.getUpdateSeq()
  tui.sendKeys('/mascot auto\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('看板娘：auto'),
    { fromSeq: autoSeq, label: 'scenario5-mascot-auto' },
  )

  // Verify 1-cell sprite / terminal symbol safety and frame bounds
  assertSymbolSafety(tui.getPlainOutput(), { mode: 'rendered', forbidBareEmoji: true, label: 'scenario5-mascot' })
  tui.getScreenFrame({ columns: 120, rows: 35, label: 'scenario5-mascot-frame' })

  // 2. Export standalone HTML via extension auto-detection + --tools and verify XSS safety
  const htmlOffset = tui.getOutput().length
  tui.sendKeys('/export xss-report.html --tools\r')
  await tui.waitForText('已导出 [HTML]', { fromOffset: htmlOffset })

  const htmlPath = path.join(exportDir, 'xss-report.html')
  assert.equal(fs.existsSync(htmlPath), true, 'xss-report.html must be written to session cwd')
  const htmlBody = fs.readFileSync(htmlPath, 'utf8')
  assertHtmlXssSafe(htmlBody, [xssScript, xssImg, xssLink], { label: 'scenario5-export-html' })
  assert.match(htmlBody, /sanitize_html/, 'HTML export with --tools must include tool call name')

  // 3. Export structured JSON via extension auto-detection + --tools and validate schema
  const jsonOffset = tui.getOutput().length
  tui.sendKeys('/export session-dump.json --tools\r')
  await tui.waitForText('已导出 [JSON]', { fromOffset: jsonOffset })

  const jsonPath = path.join(exportDir, 'session-dump.json')
  assert.equal(fs.existsSync(jsonPath), true, 'session-dump.json must be written to session cwd')
  const exportedJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))

  const exportSchema = {
    type: 'object',
    required: ['version', 'sessionId', 'title', 'cwd', 'exportedAt', 'includeTools', 'metadata', 'turns', 'counts'],
    properties: {
      version: { const: 1 },
      sessionId: { const: 's-xss-mascot' },
      title: { type: 'string', minLength: 1 },
      cwd: { type: 'string' },
      exportedAt: { type: 'string', minLength: 1 },
      includeTools: { const: true },
      metadata: {
        type: 'object',
        required: ['agentPreset', 'model', 'contextPressure', 'tokenUsage', 'sessionStats'],
      },
      turns: { type: 'array', minItems: 4 },
      counts: {
        type: 'object',
        required: ['user', 'assistant', 'toolCalls', 'toolErrors'],
        properties: {
          user: { type: 'integer', minimum: 1 },
          assistant: { type: 'integer', minimum: 1 },
          toolCalls: { type: 'integer', minimum: 1 },
          toolErrors: { type: 'integer', minimum: 1 },
        },
      },
    },
  }
  assertJsonSchema(exportedJson, exportSchema, 'scenario5-export-json')
  assert.ok(exportedJson.turns.some(turn => turn.kind === 'tool_call' && turn.name === 'sanitize_html'))
  assert.ok(exportedJson.turns.some(turn => turn.kind === 'tool_error'))
})

// ---------------------------------------------------------------------------
// Scenario 6 — Visual `artPack` Configuration, Live Switching & Rollback Workflow (F12, F6, F11)
// ---------------------------------------------------------------------------
test('Scenario 6: Visual artPack Evaluation, Live Switching & Rollback Workflow (F12, F6, F11)', async t => {
  const host = await createLoopbackHost()
  const activeTuis = new Set()

  t.after(async () => {
    for (const handle of activeTuis) {
      await handle.close().catch(() => {})
    }
    await host.close().catch(() => {})
  })

  for (const mjsFile of collectMjsFiles(path.join(REPO_ROOT, 'src'))) {
    assertSymbolSafety(fs.readFileSync(mjsFile, 'utf8'), {
      mode: 'source',
      forbidBareEmoji: false,
      label: `src:${path.relative(REPO_ROOT, mjsFile)}`,
    })
  }

  const emptySid = 's-art-empty'
  const activeSid = 's-art-active'
  host.seedSession({
    sessionId: emptySid,
    title: 'Empty Art Session',
    projections: { contextPressure: { projectedTokens: 1200, contextWindow: 128_000 } },
    events: [],
  })
  host.seedSession({
    sessionId: activeSid,
    title: 'Active Art Session',
    projections: { contextPressure: { projectedTokens: 96_000, contextWindow: 128_000 } },
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Render styled transcript card' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Styled response:\n\n```js\nconst artPack = true;\n```' }] } } },
    ],
  })

  const framesByPack = new Map()
  for (const packName of ['engineering', 'atelier']) {
    for (const themeName of ['midnight', 'paper-light']) {
      const homeTui = await spawnTui([], {
        base: host.url,
        cookie: host.cookie,
        columns: 100,
        rows: 32,
        configToml: `theme = "${themeName}"\nartPack = "${packName}"\n`,
      })
      activeTuis.add(homeTui)
      const homeFrame = await homeTui.waitForScreenFrame(
        frame => /新建会话|最近会话|DeepSeek/.test(frame.plainRows.join('\n')),
        { timeoutMs: 8000, label: `${packName}-${themeName}-home` },
      )
      if (themeName === 'midnight') framesByPack.set(`${packName}:home`, homeFrame.rows.join('\n'))
      assertSymbolSafety(homeTui.getPlainOutput(), {
        mode: 'rendered',
        forbidBareEmoji: true,
        label: `${packName}-${themeName}-home`,
      })
      await homeTui.close()
      activeTuis.delete(homeTui)

      const emptyTui = await spawnTui(['open', emptySid], {
        base: host.url,
        cookie: host.cookie,
        columns: 100,
        rows: 32,
        configToml: `theme = "${themeName}"\nartPack = "${packName}"\n`,
      })
      activeTuis.add(emptyTui)
      const emptyFrame = await emptyTui.waitForScreenFrame(
        frame => frame.plainRows.join('\n').includes('直接输入开始新会话'),
        { timeoutMs: 8000, label: `${packName}-${themeName}-empty` },
      )
      if (themeName === 'midnight') framesByPack.set(`${packName}:empty`, emptyFrame.rows.join('\n'))
      assertSymbolSafety(emptyTui.getPlainOutput(), {
        mode: 'rendered',
        forbidBareEmoji: true,
        label: `${packName}-${themeName}-empty`,
      })
      await emptyTui.close()
      activeTuis.delete(emptyTui)

      const activeTui = await spawnTui(['open', activeSid], {
        base: host.url,
        cookie: host.cookie,
        columns: 120,
        rows: 35,
        configToml: `theme = "${themeName}"\nartPack = "${packName}"\nouterBorder = false\n`,
      })
      activeTuis.add(activeTui)
      await activeTui.waitForScreenFrame(
        frame => {
          const joined = frame.plainRows.join('\n')
          return joined.includes('Styled response:') && joined.includes('ctx 75%')
        },
        { timeoutMs: 8000, label: `${packName}-${themeName}-active-init` },
      )
      const duoSeq = activeTui.getUpdateSeq()
      activeTui.sendKeys('/mascot duo\r')
      const activeFrame = await activeTui.waitForScreenFrame(
        frame => {
          const joined = frame.plainRows.join('\n')
          return joined.includes('Styled response:')
            && joined.includes('ctx 75%')
            && joined.includes('看板娘')
            && joined.includes('双人互动')
        },
        { fromSeq: duoSeq, timeoutMs: 8000, label: `${packName}-${themeName}-active` },
      )
      if (themeName === 'midnight') framesByPack.set(`${packName}:active`, activeFrame.rows.join('\n'))
      assert.match(activeFrame.plainRows.join('\n'), /[\u2580\u2584\u2588]/)
      assertSymbolSafety(activeTui.getPlainOutput(), {
        mode: 'rendered',
        forbidBareEmoji: true,
        label: `${packName}-${themeName}-active`,
      })

      if (packName === 'engineering' && themeName === 'midnight') {
        const swSeq = activeTui.getUpdateSeq()
        activeTui.sendKeys('/artpack atelier\r')
        await activeTui.waitForScreenFrame(
          f => f.plainRows.some(r => r.includes('已切换视觉风格：atelier')),
          { fromSeq: swSeq, timeoutMs: 8000, label: 'scenario6-artpack-atelier' },
        )
        const revSeq = activeTui.getUpdateSeq()
        activeTui.sendKeys('/artpack default\r')
        await activeTui.waitForScreenFrame(
          f => f.plainRows.some(r => r.includes('已切换视觉风格：default')),
          { fromSeq: revSeq, timeoutMs: 8000, label: 'scenario6-artpack-default' },
        )
      }

      await activeTui.close()
      activeTuis.delete(activeTui)
    }
  }

  assert.notEqual(framesByPack.get('engineering:home'), framesByPack.get('atelier:home'))
  assert.notEqual(framesByPack.get('engineering:empty'), framesByPack.get('atelier:empty'))
  assert.notEqual(framesByPack.get('engineering:active'), framesByPack.get('atelier:active'))
})
