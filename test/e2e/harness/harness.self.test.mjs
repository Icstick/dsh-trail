// Self-tests for Milestone E2E-1 harness infrastructure.
// Verifies loopback-host, mcp-client, tui-runner, assertions, and clean teardown.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { createLoopbackHost } from './loopback-host.mjs'
import { spawnMcpClient } from './mcp-client.mjs'
import { buildIsolatedEnv, runCli, spawnTui, createTempArtPackWorkspace, VirtualScreen, REPO_ROOT } from './tui-runner.mjs'
import {
  visibleWidth,
  graphemeWidth,
  stripAnsi,
  parseOsc52,
  assertSymbolSafety,
  assertHtmlXssSafe,
  assertFrameBounds,
  validateJsonSchema,
  assertJsonSchema,
  hasSgrTruecolor,
  hasAnySgrColor,
  hasDimSgrOrDarkenedRgb,
} from './assertions.mjs'

import { looksLikeHost } from '../../../src/connect/probe.mjs'
import { createRpc } from '../../../src/connect/rpc.mjs'
import { followSession, openStream } from '../../../src/connect/stream.mjs'
import { signCookie } from '../../../src/connect/credentials.mjs'

test('loopback-host: discovery 401, health, HMAC auth, and unary RPCs', async () => {
  const host = await createLoopbackHost({ authMode: 'hmac' })
  try {
    // 1. Discovery contract (looksLikeHost expects 401 'unauthorized' on GET /api/session/list)
    assert.equal(await looksLikeHost(host.url), true)

    // 2. Health endpoint
    const healthRes = await fetch(`${host.url}/health`)
    assert.equal(healthRes.status, 200)
    assert.deepEqual(await healthRes.json(), { ok: true })

    // 3. Rejects missing or tampered cookie in hmac mode
    const unauthRpc = createRpc({ base: host.url })
    await assert.rejects(() => unauthRpc('session/list', {}), /HTTP 401/)

    const badRpc = createRpc({ base: host.url, cookie: 'dsh-auth-x=v1.bad.sig' })
    await assert.rejects(() => badRpc('session/list', {}), /HTTP 401/)

    // 4. Valid HMAC cookie & credentials.mjs signCookie compatibility
    const tmpCredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-self-cred-'))
    const prevDshHome = process.env.DSH_HOME
    try {
      fs.writeFileSync(
        path.join(tmpCredDir, '.credentials.yaml'),
        `client-connection/browser-session:\n  secret: "${host.secret}"\n`,
        'utf8',
      )
      process.env.DSH_HOME = tmpCredDir
      const signed = signCookie(`${host.host}:${host.port}`)
      const rpc = createRpc({ base: host.url, cookie: signed })

      const created = await rpc('session/create', { request: { title: 'Self Test Session', cwd: '/tmp' } })
      assert.ok(created.sessionId)

      const list = await rpc('session/list', { _request: {} })
      assert.equal(list.items.length, 1)
      assert.equal(list.items[0].sessionId, created.sessionId)

      const st = await rpc('session/state', { request: { sessionId: created.sessionId } })
      assert.deepEqual(st.queue, [])
      assert.deepEqual(st.pendingInput, [])

      await rpc('session/rename', { request: { sessionId: created.sessionId, title: 'Renamed' } })
      const proj = await rpc('session/projections', { request: { sessionId: created.sessionId } })
      assert.equal(proj.title, 'Renamed')

      const catalog = await rpc('session/modelCatalog', {})
      assert.ok(Array.isArray(catalog.groups) && catalog.groups.length > 0)

      await rpc('session/selectModel', {
        request: { sessionId: created.sessionId, provider: 'deepseek-official', model: 'deepseek-reasoner' },
      })

      await rpc('session/updateQueue', {
        request: { sessionId: created.sessionId, itemId: 'q1', action: { kind: 'remove' } },
      })

      const page = await rpc('session/page', {
        request: { address: { kind: 'session', sessionId: created.sessionId }, maxMessages: 10 },
      })
      assert.deepEqual(page.records, [])
      assert.equal(page.hasMore, false)

      await rpc('settings/mutate', { ns: 'ui', ops: [{ key: 'theme', value: 'midnight' }] })

      const forked = await rpc('session/fork', { request: { sessionId: created.sessionId } })
      assert.ok(forked.sessionId && forked.sessionId !== created.sessionId)

      const cancelRes = await rpc('session/cancel', { request: { sessionId: created.sessionId } })
      assert.equal(cancelRes.cancelled, true)

      // Unknown method returns HTTP 404
      await assert.rejects(() => rpc('nonexistent/method', {}), /HTTP 404/)

      // Injected RPC error hook
      host.setBehavior({ rpcErrors: { 'workspace/list': { code: 'TEST_ERR', message: 'boom' } } })
      await assert.rejects(() => rpc('workspace/list', {}), /TEST_ERR/)
      host.setBehavior({ rpcErrors: {} })
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
      fs.rmSync(tmpCredDir, { recursive: true, force: true })
    }

    assert.ok(host.getRequests().some(r => r.rpcMethod === 'session/create'))
  } finally {
    await host.close()
    // Idempotent second close
    await host.close()
  }
})

test('loopback-host WS /api/remote.mux: snapshot, throughSeq replay, >125B & >65535B frames, ping/pong, cancel & $events', async () => {
  const host = await createLoopbackHost()
  try {
    const big16 = 'A'.repeat(250)
    const big64 = 'B'.repeat(70_000)
    host.seedSession({
      sessionId: 's-ws-1',
      title: 'WS Test',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'msg1' }] } },
        { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: big16 }] } } },
        { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: big64 }] } } },
      ],
    })

    // 1. Snapshot (throughSeq: null) + >65535B payload + ping/pong heartbeat + AbortController cancel
    const ac1 = new AbortController()
    const frames1 = []
    for await (const frame of followSession({
      base: host.url,
      cookie: host.cookie,
      sessionId: 's-ws-1',
      throughSeq: null,
      pingIntervalMs: 35,
      signal: ac1.signal,
    })) {
      frames1.push(frame)
      if (frames1.length === 1) {
        // Keep connection open long enough for at least 2 WS Ping->Pong cycles
        await new Promise(r => setTimeout(r, 110))
        ac1.abort()
      }
    }
    assert.equal(frames1.length, 1)
    assert.equal(frames1[0].type, 'snapshot')
    assert.equal(frames1[0].header.version, 4)
    assert.equal(frames1[0].records.length, 3)
    assert.equal(frames1[0].records[1].event.data.message.content[0].text, big16)
    assert.equal(frames1[0].records[2].event.data.message.content[0].text, big64)

    // 2. Delta replay (throughSeq: 1 -> seq 2 & 3 only)
    const ac2 = new AbortController()
    const frames2 = []
    for await (const frame of followSession({
      base: host.url,
      cookie: host.cookie,
      sessionId: 's-ws-1',
      throughSeq: 1,
      signal: ac2.signal,
    })) {
      frames2.push(frame)
      if (frames2.length === 2) ac2.abort()
    }
    assert.deepEqual(frames2.map(f => f.event.seq), [2, 3])

    // 3. $events ready + waterfall + $events/result + turn completion + cancel
    host.setBehavior({
      pendingOnPrompt: {
        event: 'approval/request',
        request: { toolName: 'write_file', reason: 'needs approval' },
      },
      chunks: ['Hello ', 'from loopback!'],
      reasoningChunks: ['Thinking...'],
      turnDelayMs: 2,
      chunkDelayMs: 2,
    })

    const rpc = createRpc({ base: host.url, cookie: host.cookie })
    const evAc = new AbortController()
    const followAc = new AbortController()
    let clientId = null
    const eventItems = []
    const followItems = []

    const evLoop = (async () => {
      for await (const item of openStream({
        base: host.url,
        cookie: host.cookie,
        endpoint: '$events',
        args: {},
        signal: evAc.signal,
      })) {
        eventItems.push(item)
        if (item.type === 'ready') clientId = item.clientId
        if (item.type === 'waterfall') {
          await rpc('$events/result', {
            clientId,
            eventId: item.eventId,
            outcome: { kind: 'result', value: 'allowed-once' },
          })
        }
        if (item.type === 'cancel') evAc.abort()
      }
    })()

    const followLoop = (async () => {
      for await (const item of followSession({
        base: host.url,
        cookie: host.cookie,
        sessionId: 's-ws-1',
        throughSeq: 3,
        signal: followAc.signal,
      })) {
        followItems.push(item)
        if (item.type === 'event' && item.event.type === 'turn/end') followAc.abort()
      }
    })()

    // Wait briefly until $events ready arrives so clientId is registered
    for (let i = 0; i < 40 && !clientId; i += 1) {
      await new Promise(r => setTimeout(r, 10))
    }
    assert.ok(clientId, 'received $events ready clientId')

    await rpc('session/prompt', {
      request: {
        sessionId: 's-ws-1',
        requestId: 'req-1',
        mode: 'queue',
        content: [{ type: 'text', text: 'run test' }],
      },
    })

    await Promise.all([evLoop, followLoop])

    assert.ok(eventItems.some(i => i.type === 'waterfall'))
    assert.ok(eventItems.some(i => i.type === 'cancel'))
    assert.ok(followItems.some(i => i.type === 'assistant-stream' && i.frame.type === 'chunk' && i.frame.chunk.text === 'Hello '))
    const turnEnd = followItems.find(i => i.type === 'event' && i.event.type === 'turn/end')
    assert.ok(turnEnd?.event?.data?.usage?.outputTokens > 0)

    assert.ok(host.getRequests().some(r => r.kind === 'ws-cancel' && r.endpoint === 'session/follow'))
  } finally {
    await host.close()
  }
})

test('mcp-client: JSON-RPC request/notify, elicitation presets, stdout purity violations, stderr, and cleanup', async () => {
  const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-self-mcp-mock-'))
  const mockScript = path.join(mockDir, 'mock-mcp.mjs')
  fs.writeFileSync(
    mockScript,
    [
      "import readline from 'node:readline'",
      "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
      "let nextSrvId = 100",
      "const pendingSrv = new Map()",
      "const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')",
      "rl.on('line', line => {",
      "  if (!line.trim()) return",
      "  let msg",
      "  try {",
      "    msg = JSON.parse(line)",
      "  } catch {",
      "    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })",
      "    return",
      "  }",
      "  if ('id' in msg && ('result' in msg || 'error' in msg)) {",
      "    const fn = pendingSrv.get(msg.id)",
      "    pendingSrv.delete(msg.id)",
      "    if (fn) fn(msg)",
      "    return",
      "  }",
      "  if (msg.method === 'initialize') {",
      "    process.stderr.write('mock-mcp diagnostic stderr\\n')",
      "    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } })",
      "    return",
      "  }",
      "  if (msg.method === 'notifications/initialized') {",
      "    send({ jsonrpc: '2.0', method: 'notifications/ready', params: { ok: true } })",
      "    return",
      "  }",
      "  if (msg.method === 'test/elicit') {",
      "    const srvId = nextSrvId++",
      "    const timer = msg.params?.timeoutMs ? setTimeout(() => {",
      "      if (pendingSrv.has(srvId)) {",
      "        pendingSrv.delete(srvId)",
      "        send({ jsonrpc: '2.0', id: msg.id, result: { timedOut: true } })",
      "      }",
      "    }, msg.params.timeoutMs) : null",
      "    pendingSrv.set(srvId, reply => {",
      "      if (timer) clearTimeout(timer)",
      "      send({ jsonrpc: '2.0', id: msg.id, result: { reply } })",
      "    })",
      "    send({ jsonrpc: '2.0', id: srvId, method: 'elicitation/create', params: { message: 'Confirm write?' } })",
      "    return",
      "  }",
      "  if (msg.method === 'test/dirty_stdout') {",
      "    process.stdout.write('CORRUPT_NON_JSON_LINE\\n')",
      "    process.stdout.write(JSON.stringify({ notJsonRpc: true }) + '\\n')",
      "    send({ jsonrpc: '2.0', id: msg.id, result: { dirty: true } })",
      "    return",
      "  }",
      "  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Unknown method' } })",
      "})",
    ].join('\n'),
    'utf8',
  )

  let clientTmpDir = null
  try {
    const client = await spawnMcpClient({
      entry: mockScript,
      commandArgs: [],
      configToml: 'mcpPermission = "read-only"\n',
    })
    clientTmpDir = client.tmpDir
    assert.equal(fs.existsSync(client.configPath), true)

    const initRes = await client.request('initialize', { clientInfo: { name: 'self-test' } })
    assert.equal(initRes.protocolVersion, '2025-03-26')

    client.notify('notifications/initialized')
    await new Promise(r => setTimeout(r, 30))
    assert.equal(client.getNotifications().some(n => n.method === 'notifications/ready'), true)

    client.onServerRequest('approve')
    const approved = await client.request('test/elicit')
    assert.equal(approved.reply.result.action, 'accept')

    client.onServerRequest('reject')
    const rejected = await client.request('test/elicit')
    assert.equal(rejected.reply.result.action, 'decline')

    client.onServerRequest('unsupported')
    const unsupported = await client.request('test/elicit')
    assert.equal(unsupported.reply.error.code, -32601)

    client.onServerRequest('timeout')
    const timedOut = await client.request('test/elicit', { timeoutMs: 40 })
    assert.equal(timedOut.timedOut, true)

    // Valid JSON-RPC 2.0 id:null Parse error should go to getNullIdErrors(), NOT stdoutViolations
    client.sendRaw('{malformed-json\n')
    await client.request('initialize', { clientInfo: { name: 'sync-after-parse-error' } })
    assert.equal(client.getStdoutViolations().length, 0)
    const nullErrs = client.getNullIdErrors()
    assert.equal(nullErrs.length, 1)
    assert.equal(nullErrs[0].id, null)
    assert.equal(nullErrs[0].error.code, -32700)

    await client.request('test/dirty_stdout')
    const violations = client.getStdoutViolations()
    assert.equal(violations.length, 2)
    assert.equal(violations[0].raw, 'CORRUPT_NON_JSON_LINE')
    assert.equal(violations[1].reason, 'not_jsonrpc_2_0')

    assert.match(client.getStderr(), /mock-mcp diagnostic stderr/)

    await client.close()
    assert.equal(fs.existsSync(clientTmpDir), false)
  } finally {
    fs.rmSync(mockDir, { recursive: true, force: true })
  }
})

test('tui-runner: runCli env isolation, spawnTui alt-screen/resize, and createTempArtPackWorkspace', async () => {
  // 1. runCli --version and where isolation
  const ver = await runCli(['--version'])
  assert.equal(ver.code, 0)
  assert.match(ver.stdout, /dsh-trail/)

  const whereRes = await runCli(['where'], { configToml: 'theme = "nord-mist"\n' })
  assert.equal(whereRes.code, 0)
  const whereJson = JSON.parse(whereRes.stdout)
  assert.equal(whereJson.configFile, whereRes.configPath)
  assert.equal(whereJson.configError, null)
  assert.ok(whereJson.configFile.startsWith(os.tmpdir()))

  // 2. spawnTui against loopback-host with IPC resize & clean teardown
  const host = await createLoopbackHost()
  let tui = null
  let tuiTmpDir = null
  try {
    host.seedSession({
      sessionId: 's-tui-self',
      title: 'TUI Self Session',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'HELLO_TUI_HARNESS' }] } },
        { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'REPLY_FROM_LOOPBACK' }] } } },
      ],
    })

    tui = await spawnTui(['open', 's-tui-self'], {
      base: host.url,
      cookie: host.cookie,
      columns: 90,
      rows: 26,
    })
    tuiTmpDir = tui.tmpDir

    await tui.waitForText('REPLY_FROM_LOOPBACK')
    assert.ok(tui.getOutput().includes('\x1b[?1049h'), 'entered alternate screen')
    const frame1 = tui.getLatestFrame({ columns: 90, rows: 26 })
    assert.ok(frame1.plainRows.length <= 26)
    const maxW1 = Math.max(...frame1.plainRows.map(r => r.length))
    assert.ok(maxW1 > 60, `expected initial 90-col frame to exceed 60 cols (got ${maxW1})`)

    const offsetBeforeResize = tui.getOutput().length
    const seqBeforeResize = tui.getUpdateSeq()
    const screenFrame1 = tui.getScreenFrame({ columns: 90, rows: 26 })
    assert.ok(screenFrame1.updateSeq >= 1)
    assert.equal(screenFrame1.columns, 90)
    assert.equal(screenFrame1.viewportRows, 26)
    assert.ok(screenFrame1.cursor.row >= 1 && screenFrame1.cursor.row <= 26)
    assert.ok(screenFrame1.plainRows.some(r => r.includes('REPLY_FROM_LOOPBACK')))

    tui.resize(60, 20)
    await tui.waitForFrame(
      frame => frame.plainRows.length <= 20 && frame.plainRows.every(r => r.length <= 60),
      { fromOffset: offsetBeforeResize },
    )
    const frame2 = tui.getLatestFrame({ columns: 60, rows: 20 })
    assert.ok(frame2.plainRows.length <= 20)
    const screenFrame2 = await tui.waitForScreenFrame(
      f => f.columns === 60
        && f.viewportRows === 20
        && f.plainRows.every(r => visibleWidth(r) <= 60)
        && f.plainRows.some(r => r.includes('REPLY_FROM_LOOPBACK')),
      { fromSeq: seqBeforeResize, columns: 60, rows: 20 },
    )
    assert.ok(screenFrame2.updateSeq > seqBeforeResize)
    assert.ok(screenFrame2.plainRows.some(r => r.includes('REPLY_FROM_LOOPBACK')))

    await tui.close()
    tui = null
    assert.equal(fs.existsSync(tuiTmpDir), false)
  } finally {
    if (tui) await tui.close()
    await host.close()
  }

  // 3. createTempArtPackWorkspace synthetic patch apply/revert & cleanup
  //
  // The host git config may set core.autocrlf=true (this A machine does). createTempArtPackWorkspace
  // runs git init/add/commit with the host config, and the synthetic patch apply/revert below also
  // goes through core.autocrlf: measured here with autocrlf=true, the committed README.md blob is
  // LF while the working tree stays CRLF, so `git status --porcelain` reports a bogus
  // `M README.md` even though the patch was fully reverted. Passing `-c core.autocrlf=false` to
  // that one status call is not enough (the LF/CRLF split is already baked in at commit time); the
  // whole create → patch → runTests → status window has to run under core.autocrlf=false.
  // Use git's config environment so every child git (init, add, commit, apply, status) sees it,
  // and restore the caller environment in finally so the rest of this process keeps the host config.
  const GIT_CONFIG_ENV_KEYS = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']
  const savedGitConfigEnv = Object.fromEntries(GIT_CONFIG_ENV_KEYS.map(key => [key, process.env[key]]))
  const restoreGitConfigEnv = () => {
    for (const key of GIT_CONFIG_ENV_KEYS) {
      const value = savedGitConfigEnv[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  process.env.GIT_CONFIG_COUNT = '1'
  process.env.GIT_CONFIG_KEY_0 = 'core.autocrlf'
  process.env.GIT_CONFIG_VALUE_0 = 'false'
  let ws
  try {
    ws = createTempArtPackWorkspace()
  } catch (err) {
    restoreGitConfigEnv()
    throw err
  }
  const patchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-self-patch-'))
  try {
    const patchFile = path.join(patchDir, 'synthetic.patch')
    fs.writeFileSync(
      patchFile,
      [
        'diff --git a/README.md b/README.md',
        '--- a/README.md',
        '+++ b/README.md',
        '@@ -1 +1,2 @@',
        '+<!-- e2e-synthetic-patch -->',
        ' ' + fs.readFileSync(path.join(ws.dir, 'README.md'), 'utf8').split(/\r?\n/)[0],
        '',
      ].join('\n'),
      'utf8',
    )
    assert.equal(ws.checkPatch(patchFile).ok, true)
    ws.applyPatch(patchFile)
    assert.match(fs.readFileSync(path.join(ws.dir, 'README.md'), 'utf8'), /e2e-synthetic-patch/)
    ws.revertPatch(patchFile)
    assert.doesNotMatch(fs.readFileSync(path.join(ws.dir, 'README.md'), 'utf8'), /e2e-synthetic-patch/)

    const symTest = ws.runTests(['test/symbols.test.mjs'])
    assert.equal(symTest.code, 0)

    // Verify node_modules is not tracked in git ls-files, stays clean in git status,
    // and survives ws.reset() while untracked files are removed and cleanup leaves REPO_ROOT intact.
    const lsFiles = execFileSync('git', ['ls-files'], { cwd: ws.dir, encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean)
    assert.equal(lsFiles.includes('node_modules'), false, 'node_modules must not be tracked by git')
    assert.equal(lsFiles.includes('.gitignore'), true, '.gitignore should be copied into temp workspace')

    const statusOut = execFileSync('git', ['status', '--porcelain'], { cwd: ws.dir, encoding: 'utf8' }).trim()
    assert.equal(statusOut, '', 'temp workspace git status should be clean after runTests()')

    const untrackedFile = path.join(ws.dir, 'src', 'e2e-temp-untracked.txt')
    fs.writeFileSync(untrackedFile, 'temp', 'utf8')
    ws.reset()
    assert.equal(fs.existsSync(untrackedFile), false, 'ws.reset() should remove untracked files')
    assert.equal(fs.existsSync(path.join(ws.dir, 'node_modules')), true, 'ws.reset() should preserve node_modules')
  } finally {
    restoreGitConfigEnv()
    const wsDir = ws.dir
    const repoModules = path.join(REPO_ROOT, 'node_modules')
    const repoModulesExisted = fs.existsSync(repoModules)
    const repoModulesCount = repoModulesExisted ? fs.readdirSync(repoModules).length : 0
    ws.cleanup()
    fs.rmSync(patchDir, { recursive: true, force: true })
    assert.equal(fs.existsSync(wsDir), false)
    if (repoModulesExisted) {
      assert.equal(fs.existsSync(repoModules), true)
      assert.equal(fs.readdirSync(repoModules).length, repoModulesCount)
    }
  }
})

test('assertions: stripAnsi, parseOsc52, assertSymbolSafety, assertHtmlXssSafe, assertFrameBounds, validateJsonSchema', () => {
  // stripAnsi
  assert.equal(stripAnsi('\x1b[38;2;255;0;0mHi\x1b[0m \x1b]8;;https://example.com\x07link\x1b]8;;\x07'), 'Hi link')

  // parseOsc52 (BEL and ST terminators)
  const osc = parseOsc52(
    `\x1b]52;c;${Buffer.from('hello 中文').toString('base64')}\x07`
    + `\x1b]52;p;${Buffer.from('world').toString('base64')}\x1b\\`,
  )
  assert.equal(osc.length, 2)
  assert.deepEqual(osc[0], { target: 'c', base64: Buffer.from('hello 中文').toString('base64'), text: 'hello 中文', bytes: 12 })
  assert.equal(osc[1].target, 'p')
  assert.equal(osc[1].text, 'world')

  // assertSymbolSafety
  assertSymbolSafety("const ok = '\\u2699\\uFE0E'\n// comment bare \\u2699 ignored", { mode: 'source' })
  assert.throws(() => assertSymbolSafety("const bad = '\\u2699 '", { mode: 'source' }))
  assertSymbolSafety('\x1b[32m\u2716\uFE0E\x1b[0m', { mode: 'rendered' })
  assert.throws(() => assertSymbolSafety('\u2726 ', { mode: 'rendered' }))

  // assertHtmlXssSafe
  const safeHtml = '<!doctype html><html><head><style>body{color:#111}</style></head><body><p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt;</p><a href="https://example.com/onerror=1">safe</a></body></html>'
  assertHtmlXssSafe(safeHtml, ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>'])
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><script>alert(1)</script></body></html>', ['<script>alert(1)</script>']))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><img src="x" onerror="alert(1)"></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a href="javascript:alert(1)">x</a></body></html>'))
  // Regression checks for slash-separated HTML5 attributes and entity/control-char obfuscated URIs
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><img/onerror=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><img/onerror="alert(1)"></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg/onload=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a href="javascript&#58;alert(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a href="javascript&#x3a;alert(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a href="javascript&colon;alert(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a href="java\nscript:alert(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a href="java&#x0a;script:alert(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a href="vbscript:msgbox(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a href="data:text/html,<script>alert(1)</script>">x</a></body></html>'))
  // Regression checks for HTML5 uppercase hex entities (&#X...) and <style> opening-tag attributes
  assertHtmlXssSafe('<!doctype html><html><head><style>body{color:#000}</style><style type="text/css">p{margin:0}</style></head><body><p>ok</p></body></html>')
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{color:#000}</style></head><body><a href="javascript&#X3a;alert(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{color:#000}</style></head><body><a href="javascript&#X3A;alert(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{color:#000}</style></head><body><a href="javascript&#X3A(alert(1))">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{color:#000}</style></head><body><a href="javascript&#X3A alert(1)">x</a></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{color:#000}</style></head><body><a href="java&#X0A;script:alert(1)">x</a></body></html>'))
  // Note: in HTML5, '&#X3Aalert(1)' consumes '3Aa' (U+03AA) because 'a' is a hex digit, so it is not a javascript: URI
  assertHtmlXssSafe('<!doctype html><html><head><style>body{color:#000}</style></head><body><a href="javascript&#X3Aalert(1)">x</a></body></html>')
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style onload=alert(1)>body{}</style></head><body></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style/onerror=alert(1)>body{}</style></head><body></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style title="</style>" onload=alert(1)>body{}</style></head><body></body></html>'))
  // Regression checks for HTML5 RAWTEXT </style> end-tag delimiters, <svg><style> foreign content, and requireEscapedPresence
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{margin:0}</style></head><body><style>x</style/foo><script>alert(1)</script><style></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{margin:0}</style></head><body><style>x</style foo><img src=x onerror=alert(1)><style></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{margin:0}</style></head><body><style>x</style\tbar><svg onload=alert(1)><style></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>body{margin:0}</style></head><body><style>x</style title=">"><script>alert(1)</script><style></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>/* <svg> */ body{color:#000}</style></head><body><svg><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assertHtmlXssSafe('<!doctype html><html><head><style>body{color:#000}</style></head><body><svg><style>rect{fill:red}</style><rect/></svg><svg/><style>body{content:"onerror=1"}</style></body></html>')
  assert.throws(() => assertHtmlXssSafe(
    '<!doctype html><html><head><style>body{margin:0}</style></head><body><p>1 &lt; 2</p><style>x</style foo><img src=x onerror=alert(1)><style></style></body></html>',
    ['<style>x</style foo><img src=x onerror=alert(1)><style></style>'],
  ))
  assert.throws(() => assertHtmlXssSafe(
    '<!doctype html><html><body><p>1 &lt; 2</p></body></html>',
    ['<script>alert(1)</script>'],
  ))
  assert.throws(() => assertHtmlXssSafe(
    '<!doctype html><html><body><p>1 &lt; 2</p><style>body{color:#000}</style></body></html>',
    ['<style>body{color:#000}</style>'],
  ))
  assertHtmlXssSafe(
    '<!doctype html><html><body><p>&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;a &amp; b&lt;/a&gt;</p></body></html>',
    ['<a href="x" title=\'y\'>a & b</a>'],
  )
  assertHtmlXssSafe(
    '<!doctype html><html><body><p>&lt;a href=&#34;x&#34; title=&#x27;y&#x27;&gt;z&lt;/a&gt;</p></body></html>',
    ['<a href="x" title=\'y\'>z</a>'],
  )
  assertHtmlXssSafe(
    '<!doctype html><html><body><p>&lt;script>alert(1)&lt;/script></p></body></html>',
    ['<script>alert(1)</script>'],
  )
  // Regression checks for unified HTML5 tokenizer state machine, HTML5 comments (<!-->, <!--->, --!>), and foreign CDATA
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>x</style></head><body><style>a</style foo=bar"baz><script>alert(1)</script><style></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>x</style></head><body><style>a</style "a><script>alert(1)</script><style></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>x</style></head><body><style>a</style x=1"><script>alert(1)</script><style></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><div class=foo"bar><img/onerror=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><div a=1"><img/onerror=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><div "a><img/onerror=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><![CDATA[</svg>]]><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><math><![CDATA[</math>]]><style><img src=x onerror=alert(1)></style></math></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>x</style></head><body><!--><svg><!--y--><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>x</style></head><body><!---><svg><!--y--><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><head><style>x</style></head><body><!--a--!><svg><!--y--><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assertHtmlXssSafe('<!doctype html><html><body><svg><![CDATA[</svg>]]><style>rect{fill:red}</style></svg></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><!--><p>ok</p><style>body{color:#000}</style></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><!--a--!><p>ok</p><style>body{color:#000}</style></body></html>')

  // Regression checks for HTML5 RCDATA/RAWTEXT (<title>, <textarea>, <xmp>, <noembed>, <noframes>, <noscript>)
  // with <style> / <!-- smuggling, broadened HTML_TAG_NAME_RE, and benign RCDATA
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><title><style></title><script>alert(1)</script></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><textarea><style></textarea><script>alert(1)</script></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><xmp><style></xmp><script>alert(1)</script></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><noembed><style></noembed><script>alert(1)</script></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><noframes><style></noframes><script>alert(1)</script></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><noscript><style></noscript><script>alert(1)</script></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><title><style></title attr=">"><script>alert(1)</script></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><textarea><style></textarea/foo><img src=x onerror=alert(1)></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><title><!--</title><img src=x onerror=alert(1)>--></title></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><textarea><!--</textarea><img src=x onerror=alert(1)>--></textarea></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><xmp><!--</xmp><img src=x onerror=alert(1)>--></xmp></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><noembed><!--</noembed><img src=x onerror=alert(1)>--></noembed></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><noframes><!--</noframes><img src=x onerror=alert(1)>--></noframes></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><noscript><!--</noscript><img src=x onerror=alert(1)>--></noscript></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><style><!--</style><img src=x onerror=alert(1)>--></style></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><title onload=alert(1)>ok</title></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><x_1 onerror=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><x_1/onmouseover=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><div" onerror=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><a$ href="javascript:alert(1)">x</a></body></html>'))
  assertHtmlXssSafe('<!doctype html><html><body><title>&lt;img&gt; and <img src=x onerror=alert(1)></title></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><title></title_1><img src=x onerror=alert(1)></title></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><textarea><img src=x onerror=alert(1)></textarea></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><textarea><script>not executed</script></textarea></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><xmp><img src=x onerror=alert(1)></xmp></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><noscript><img src=x onerror=alert(1)></noscript></body></html>')

  // Regression checks for WHATWG §13.2.6.4.7 foreign-content breakout & integration-point CDATA
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><div><![CDATA[><img src=x onerror=alert(1)>]]></div></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><p><![CDATA[><img src=x onerror=alert(1)>]]></p></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><b><![CDATA[><a href=javascript:alert(1)>x</a>]]></b></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><font color=red><![CDATA[><img src=x onerror=alert(1)>]]></font></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><math><div><![CDATA[><img src=x onerror=alert(1)>]]></div></math></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><div><![CDATA[><img src=x onerror=alert(1)>]]></div></foreignObject></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><div/><![CDATA[><img src=x onerror=alert(1)>]]></foreignObject></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><math><mi><div><![CDATA[><img src=x onerror=alert(1)>]]></div></mi></math></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><math><annotation-xml encoding="text/html"><div><![CDATA[><img src=x onerror=alert(1)>]]></div></annotation-xml></math></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><title><img src=x onerror=alert(1)></title></svg></body></html>'))
  assertHtmlXssSafe('<!doctype html><html><body><svg><font><![CDATA[</svg>]]><style>rect{fill:red}</style></font></svg></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><math><annotation-xml encoding="image/svg+xml"><![CDATA[</math>]]><rect/></annotation-xml></math></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><![CDATA[</svg>]]><style>div{color:red}</style></foreignObject></svg></body></html>')

  // Regression checks for unclosed non-special HTML elements inside foreign integration points,
  // foreign </p>/</br> breakouts, and WHATWG §13.2.5.41 bogus comments (</1, <?, </!, </ , </>)
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><span>hi</foreignObject><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><b>hi</foreignObject><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><b>hi</svg></foreignObject><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><b>hi</svg><img src=x onerror=alert(1)></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg><title><span>hi</title><style><img src=x onerror=alert(1)></style></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><math><annotation-xml encoding="text/html"><span>hi</annotation-xml><style><img src=x onerror=alert(1)></style></math></body></html>'))
  assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><div>hi</foreignObject><style><img src=x onerror=alert(1)></style></svg></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><svg><foreignObject><b>hi</svg><style><img src=x onerror=alert(1)></style></svg></body></html>')

  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg></p><![CDATA[><img src=x onerror=alert(1)>]]></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><svg></br><![CDATA[><img src=x onerror=alert(1)>]]></svg></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><math></p><![CDATA[><img src=x onerror=alert(1)>]]></math></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><math></br><![CDATA[><img src=x onerror=alert(1)>]]></math></body></html>'))

  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body></1 <title>><img src=x onerror=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body><?xml <style>><script>alert(1)</script></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body></! <textarea>><img src=x onerror=alert(1)></body></html>'))
  assert.throws(() => assertHtmlXssSafe('<!doctype html><html><body></ <xmp>><img src=x onerror=alert(1)></body></html>'))
  assertHtmlXssSafe('<!doctype html><html><body></><p>ok</p></body></html>')
  assertHtmlXssSafe('<!doctype html><html><body><?xml version="1.0"?><p>ok</p></body></html>')

  // assertFrameBounds
  assertFrameBounds('\x1b[Hhello\r\n世界', 10, 2, 'ok')
  assert.throws(() => assertFrameBounds('\x1b[H123456', 5, 2, 'wide'))
  assert.throws(() => assertFrameBounds('\x1b[Ha\r\nb\r\nc', 5, 2, 'tall'))

  // validateJsonSchema & assertJsonSchema
  const toolSchema = {
    type: 'object',
    required: ['sessionId'],
    additionalProperties: false,
    properties: {
      sessionId: { type: 'string', minLength: 1 },
      includeTools: { type: 'boolean' },
      maxMessages: { type: 'integer', minimum: 1, maximum: 500 },
    },
  }
  assertJsonSchema({ sessionId: 's1', includeTools: true, maxMessages: 50 }, toolSchema)
  assert.equal(validateJsonSchema({ sessionId: '', extra: 1 }, toolSchema).valid, false)
  assert.equal(validateJsonSchema({ sessionId: 's1', maxMessages: 1.5 }, toolSchema).valid, false)
})

test('regression: early-exit child stdin EOF/EPIPE does not crash mcp-client, spawnTui, or runCli', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-self-early-'))
  const earlyExitScript = path.join(tmpDir, 'early-exit.mjs')
  fs.writeFileSync(earlyExitScript, 'process.exit(0)\n', 'utf8')

  try {
    // 1. spawnMcpClient rapid large stdin writes to immediately-exiting child
    const mcp = await spawnMcpClient({ entry: earlyExitScript, commandArgs: [] })
    const mcpTmpDir = mcp.tmpDir
    const bigLine = JSON.stringify({ jsonrpc: '2.0', id: 999, method: 'ping', params: { pad: 'X'.repeat(200_000) } }) + '\n'
    const reqPromise = mcp.request('initialize', { pad: 'Y'.repeat(200_000) }).catch(err => err)
    try {
      for (let i = 0; i < 4; i += 1) {
        mcp.sendRaw(bigLine)
      }
    } catch {
      // Expected if child already marked exited before write
    }
    const reqResult = await reqPromise
    assert.ok(reqResult instanceof Error, 'pending request rejects cleanly when child exits early')
    const mcpExit = await mcp.waitForExit()
    assert.equal(mcpExit.code, 0)
    await mcp.close()
    assert.equal(fs.existsSync(mcpTmpDir), false)

    // 2. spawnTui rapid large stdin writes to immediately-exiting child
    const tui = await spawnTui([], { entry: earlyExitScript })
    const tuiTmpDir = tui.tmpDir
    const bigKeys = 'Z'.repeat(64 * 1024)
    for (let i = 0; i < 6; i += 1) {
      tui.sendKeys(bigKeys)
    }
    const tuiExit = await tui.waitForExit()
    assert.equal(tuiExit.code, 0)
    await tui.close()
    assert.equal(fs.existsSync(tuiTmpDir), false)

    // 3. runCli with large stdin against immediately-exiting child
    const cliRes = await runCli([], { entry: earlyExitScript, stdin: 'W'.repeat(256 * 1024) })
    assert.equal(cliRes.code, 0)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('regression: loopback-host host.close() resolves promptly after raw WS sock.destroy() + fetch()', async () => {
  const host = await createLoopbackHost()
  let sock = null
  try {
    sock = net.connect({ host: host.host, port: host.port })
    const wsKey = crypto.randomBytes(16).toString('base64')
    await new Promise((resolve, reject) => {
      let headerBuf = ''
      const onError = err => reject(err)
      sock.once('error', onError)
      sock.on('data', function onData(chunk) {
        headerBuf += chunk.toString('latin1')
        if (headerBuf.includes('\r\n\r\n')) {
          sock.removeListener('data', onData)
          sock.removeListener('error', onError)
          assert.match(headerBuf, /^HTTP\/1\.1 101 Switching Protocols/i)
          resolve()
        }
      })
      sock.write(
        `GET /api/remote.mux HTTP/1.1\r\n`
        + `Host: ${host.host}:${host.port}\r\n`
        + `Upgrade: websocket\r\n`
        + `Connection: Upgrade\r\n`
        + `Sec-WebSocket-Key: ${wsKey}\r\n`
        + `Sec-WebSocket-Version: 13\r\n`
        + `Cookie: ${host.cookie}\r\n\r\n`,
      )
    })

    // Send a masked WS text frame opening $events so the server tracks an active stream
    const payload = Buffer.from(JSON.stringify({ type: 'open', streamId: 's-raw', endpoint: '$events', payload: { args: {} } }), 'utf8')
    assert.ok(payload.length < 126)
    const mask = crypto.randomBytes(4)
    const frame = Buffer.allocUnsafe(6 + payload.length)
    frame[0] = 0x81
    frame[1] = 0x80 | payload.length
    mask.copy(frame, 2)
    for (let i = 0; i < payload.length; i += 1) frame[6 + i] = payload[i] ^ mask[i & 3]

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for $events ready frame')), 2000)
      timer.unref?.()
      sock.once('data', () => {
        clearTimeout(timer)
        resolve()
      })
      sock.write(frame)
    })

    // Abrupt TCP disconnect without sending WS 0x8 Close frame
    sock.destroy()
    sock = null

    // Keep-alive HTTP fetch on the same host
    const healthRes = await fetch(`${host.url}/health`)
    assert.equal(healthRes.status, 200)
    await healthRes.json()

    // host.close() must resolve promptly rather than hanging on half-open WS socket
    let closeTimer = null
    try {
      await Promise.race([
        host.close(),
        new Promise((_, reject) => {
          closeTimer = setTimeout(() => reject(new Error('host.close() hung after raw WS sock.destroy() + fetch()')), 2000)
        }),
      ])
    } finally {
      if (closeTimer) clearTimeout(closeTimer)
    }
  } finally {
    if (sock && !sock.destroyed) sock.destroy()
    await host.close()
  }
})

test('regression: buildIsolatedEnv strips NO_COLOR/FORCE_COLOR and run.mjs rejects empty --tier ,', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-self-env-'))
  const prevNoColor = process.env.NO_COLOR
  const prevForceColor = process.env.FORCE_COLOR
  try {
    process.env.NO_COLOR = '1'
    process.env.FORCE_COLOR = '3'

    const isolated = buildIsolatedEnv(tmpDir)
    assert.equal(Object.prototype.hasOwnProperty.call(isolated.env, 'NO_COLOR'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(isolated.env, 'FORCE_COLOR'), false)

    // Explicit options.env override remains possible
    const overridden = buildIsolatedEnv(tmpDir, { env: { NO_COLOR: '1' } })
    assert.equal(overridden.env.NO_COLOR, '1')
  } finally {
    if (prevNoColor === undefined) delete process.env.NO_COLOR
    else process.env.NO_COLOR = prevNoColor
    if (prevForceColor === undefined) delete process.env.FORCE_COLOR
    else process.env.FORCE_COLOR = prevForceColor
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  for (const args of [['--tier', ','], ['--tier=,,,']]) {
    const res = spawnSync(process.execPath, [path.join(REPO_ROOT, 'test', 'e2e', 'run.mjs'), ...args], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    assert.equal(res.status, 2, `expected exit 2 for ${args.join(' ')} (got ${res.status}, stderr=${res.stderr})`)
    assert.match(res.stderr, /Invalid tier value/)
  }
})

test('VirtualScreen: full frames, incremental row-diff, CUP/CHA/EL/ED/pendingWrap, wide CJK/VS15, chunk splits, and resize', () => {
  // 1. Initial full frame & coordinated updateSeq (?2026l + CUP + ?25h => +1, ?2026l alone => +1)
  const vs = new VirtualScreen(40, 6)
  assert.equal(vs.getUpdateSeq(), 0)
  vs.feed('\x1b[?2026h\x1b[H\x1b[1;1H\x1b[KTop\r\n\x1b[2;1H\x1b[KBody\x1b[?2026l\x1b[5;12H\x1b[?25h')
  assert.equal(vs.getUpdateSeq(), 1)
  let snap = vs.snapshot()
  assert.deepEqual(snap.cursor, { row: 5, col: 12 })
  assert.equal(snap.plainRows[0], 'Top')
  assert.equal(snap.plainRows[1], 'Body')

  // ?2026l without trailing ?25h also commits once
  vs.feed('\x1b[?2026h\x1b[3;1H\x1b[KRow3\x1b[?2026l')
  assert.equal(vs.getUpdateSeq(), 2)
  assert.equal(vs.snapshot().plainRows[2], 'Row3')

  // 2. Incremental row-diff preserves untouched rows
  vs.feed('\x1b[?2026h\x1b[H\x1b[2;1H\x1b[KUpdated\x1b[?2026l\x1b[5;14H\x1b[?25h')
  assert.equal(vs.getUpdateSeq(), 3)
  snap = vs.snapshot()
  assert.equal(snap.plainRows[0], 'Top')
  assert.equal(snap.plainRows[1], 'Updated')
  assert.equal(snap.plainRows[2], 'Row3')
  assert.deepEqual(snap.cursor, { row: 5, col: 14 })

  // 3. Chunk-split escape sequence does not corrupt cells
  vs.feed('\x1b[4;1H\x1b[38;2;10;')
  vs.feed('20;30mHi\x1b[0m')
  snap = vs.snapshot()
  assert.equal(snap.plainRows[3], 'Hi')
  assert.equal(hasSgrTruecolor(snap.rows[3]), true)

  // 4. pendingWrap on exact full-width bordered line + CHA + EL (0K/1K/2K) + ED (2J)
  const wrapVs = new VirtualScreen(10, 4)
  wrapVs.feed('\x1b[1;1H│12345678│\r\nNext')
  snap = wrapVs.snapshot()
  assert.equal(snap.plainRows[0], '│12345678│')
  assert.equal(snap.plainRows[1], 'Next')
  assert.equal(snap.plainRows[2], '')

  const chaVs = new VirtualScreen(30, 3)
  chaVs.feed('\x1b[1;1Hleft\x1b[20G│ side')
  assert.equal(chaVs.snapshot().plainRows[0].indexOf('│'), 19)

  const elVs = new VirtualScreen(10, 2)
  elVs.feed('\x1b[1;1Habcdefghij\x1b[1;4H\x1b[0K')
  assert.equal(elVs.snapshot().plainRows[0], 'abc')
  elVs.feed('\x1b[2;1H0123456789\x1b[2;3H\x1b[1K')
  assert.equal(elVs.snapshot().plainRows[1], '   3456789')
  elVs.feed('\x1b[2;1H\x1b[2K')
  assert.equal(elVs.snapshot().plainRows[1], '')
  elVs.feed('\x1b[2J')
  assert.equal(elVs.snapshot().plainRows[0], '')

  // 5. Wide CJK chars, VS15 symbols, partial overwrite, and per-row SGR preservation
  const wideVs = new VirtualScreen(20, 3)
  wideVs.feed('\x1b[1;1H\x1b[38;2;120;200;255m中文\x1b[0m \u2699\uFE0E')
  snap = wideVs.snapshot()
  assert.equal(snap.plainRows[0], '中文 \u2699\uFE0E')
  assert.equal(visibleWidth(snap.plainRows[0]), 6)
  assert.equal(graphemeWidth('\u2699\uFE0E'), 1)
  assert.equal(hasSgrTruecolor(snap.rows[0]), true)
  assertSymbolSafety(snap.plainRows[0], { mode: 'rendered', label: 'vs-vs15' })

  // Overwrite 2nd column of '中' cleanly blanks the leading half
  wideVs.feed('\x1b[1;2HX')
  snap = wideVs.snapshot()
  assert.equal(snap.plainRows[0], ' X文 \u2699\uFE0E')
  assert.equal(visibleWidth(snap.plainRows[0]), 6)

  // 6. resize() clips split wide char cleanly without incrementing updateSeq
  const seqBefore = wideVs.getUpdateSeq()
  wideVs.feed('\x1b[2;7H汉')
  wideVs.resize(7, 2)
  assert.equal(wideVs.getUpdateSeq(), seqBefore)
  snap = wideVs.snapshot()
  assert.equal(snap.columns, 7)
  assert.equal(snap.viewportRows, 2)
  assert.equal(snap.plainRows[1], '')
  assert.ok(snap.plainRows.every(r => visibleWidth(r) <= 7))
})

test('assertions SGR helpers: hasSgrTruecolor, hasAnySgrColor, hasDimSgrOrDarkenedRgb', () => {
  // hasSgrTruecolor
  assert.equal(hasSgrTruecolor('\x1b[38;2;10;20;30mX\x1b[0m'), true)
  assert.equal(hasSgrTruecolor('\x1b[48;2;10;20;30mX\x1b[0m'), true)
  assert.equal(hasSgrTruecolor('\x1b[0;38;2;2;38;40mX\x1b[0m'), true)
  assert.equal(hasSgrTruecolor('\x1b[38:2:10:20:30mX\x1b[0m'), true)
  assert.equal(hasSgrTruecolor('\x1b[38;5;196mX\x1b[0m'), false)
  assert.equal(hasSgrTruecolor('\x1b[31mX\x1b[0m'), false)
  assert.equal(hasSgrTruecolor('\x1b[2mX\x1b[0m'), false)
  assert.equal(hasSgrTruecolor('plain text'), false)

  // hasAnySgrColor
  assert.equal(hasAnySgrColor('\x1b[38;2;2;38;40mX\x1b[0m'), true)
  assert.equal(hasAnySgrColor('\x1b[48;2;1;2;3mX\x1b[0m'), true)
  assert.equal(hasAnySgrColor('\x1b[38;5;42mX\x1b[0m'), true)
  assert.equal(hasAnySgrColor('\x1b[48;5;236mX\x1b[0m'), true)
  assert.equal(hasAnySgrColor('\x1b[31mX\x1b[0m'), true)
  assert.equal(hasAnySgrColor('\x1b[44mX\x1b[0m'), true)
  assert.equal(hasAnySgrColor('\x1b[92mX\x1b[0m'), true)
  assert.equal(hasAnySgrColor('\x1b[100mX\x1b[0m'), true)
  assert.equal(hasAnySgrColor('\x1b[0;1;2;7mX\x1b[0m'), false)
  assert.equal(hasAnySgrColor('plain'), false)

  // hasDimSgrOrDarkenedRgb
  assert.equal(hasDimSgrOrDarkenedRgb('\x1b[2mtext\x1b[0m'), true)
  assert.equal(hasDimSgrOrDarkenedRgb('\x1b[33;2mtext\x1b[0m'), true)
  assert.equal(hasDimSgrOrDarkenedRgb('\x1b[38;5;39;2mtext\x1b[0m'), true)
  assert.equal(
    hasDimSgrOrDarkenedRgb('\x1b[38;2;120;125;146mtext\x1b[0m', '\x1b[38;2;205;214;244mtext\x1b[0m'),
    true,
  )
  // Pure blue dimming edge case: max channel & sum drop significantly even though luminance delta is tiny
  assert.equal(
    hasDimSgrOrDarkenedRgb('\x1b[38;2;8;8;152mtext\x1b[0m', '\x1b[38;2;0;0;255mtext\x1b[0m'),
    true,
  )
  // Critical edge case: RGB component R=2 inside 38;2;2;38;40 must NOT be misread as SGR dim 2
  assert.equal(
    hasDimSgrOrDarkenedRgb('\x1b[38;2;2;38;40mtext\x1b[0m', '\x1b[38;2;2;38;40mtext\x1b[0m'),
    false,
  )
  // Equal or brighter RGB / non-dim basic color must return false
  assert.equal(
    hasDimSgrOrDarkenedRgb('\x1b[38;2;220;220;230mtext\x1b[0m', '\x1b[38;2;180;180;190mtext\x1b[0m'),
    false,
  )
  assert.equal(hasDimSgrOrDarkenedRgb('\x1b[36mtext\x1b[0m', '\x1b[36mtext\x1b[0m'), false)
})

test('VirtualScreen regression: chunk-split VS15/VS16 width transitions and 1-column wide-char bounds', () => {
  // 1. Chunk-split VS15 (width 2 -> 1) in 10-col and 2-col screens
  const vs15Wide = new VirtualScreen(10, 2)
  vs15Wide.feed('\u26A1')
  vs15Wide.feed('\uFE0E')
  vs15Wide.feed('X')
  let snap = vs15Wide.snapshot()
  assert.equal(snap.plainRows[0], '\u26A1\uFE0EX')
  assertFrameBounds(snap.rows.join('\r\n'), 10, 2, 'vs15-10col')

  const vs15Narrow = new VirtualScreen(2, 2)
  vs15Narrow.feed('\u26A1')
  vs15Narrow.feed('\uFE0E')
  vs15Narrow.feed('X')
  snap = vs15Narrow.snapshot()
  assert.equal(snap.plainRows[0], '\u26A1\uFE0EX')
  assertFrameBounds(snap.rows.join('\r\n'), 2, 2, 'vs15-2col')

  // 2. Chunk-split VS16 (width 1 -> 2) in 2-col screen (allocates continuation cell & wraps next char)
  const vs16TwoCol = new VirtualScreen(2, 2)
  vs16TwoCol.feed('\u2764')
  vs16TwoCol.feed('\uFE0F')
  vs16TwoCol.feed('X')
  snap = vs16TwoCol.snapshot()
  assertFrameBounds(snap.rows.join('\r\n'), 2, 2, 'vs16-2col')
  assert.equal(snap.plainRows[0], '\u2764\uFE0F')
  assert.equal(snap.plainRows[1], 'X')

  // Chunk-split VS16 when width-1 base char sits in final column (wraps base+VS16 cleanly onto next row)
  const vs16EdgeWrap = new VirtualScreen(2, 3)
  vs16EdgeWrap.feed('A\u2764')
  vs16EdgeWrap.feed('\uFE0F')
  vs16EdgeWrap.feed('X')
  snap = vs16EdgeWrap.snapshot()
  assertFrameBounds(snap.rows.join('\r\n'), 2, 3, 'vs16-edge-wrap')
  assert.equal(snap.plainRows[0], 'A')
  assert.equal(snap.plainRows[1], '\u2764\uFE0F')
  assert.equal(snap.plainRows[2], 'X')

  // Same wrap when already on bottom row of 2x2 screen scrolls cleanly without corruption
  const vs16EdgeScroll = new VirtualScreen(2, 2)
  vs16EdgeScroll.feed('A\u2764')
  vs16EdgeScroll.feed('\uFE0F')
  vs16EdgeScroll.feed('X')
  snap = vs16EdgeScroll.snapshot()
  assertFrameBounds(snap.rows.join('\r\n'), 2, 2, 'vs16-edge-scroll')
  assert.equal(snap.plainRows[0], '\u2764\uFE0F')
  assert.equal(snap.plainRows[1], 'X')

  // Chunk-split VS16 overwriting left half of existing wide char in 4-col screen clears orphaned partner
  const vs16Overwrite = new VirtualScreen(4, 2)
  vs16Overwrite.feed('A\u4E2DD\x1b[1;1H\u2764')
  vs16Overwrite.feed('\uFE0F')
  snap = vs16Overwrite.snapshot()
  assertFrameBounds(snap.rows.join('\r\n'), 4, 2, 'vs16-overwrite-wide')
  assert.equal(snap.plainRows[0], '\u2764\uFE0F D')

  // 3. 1-column screen wide char & chunk-split VS16 normalize safely within 1 column
  const vsOneColWide = new VirtualScreen(1, 2)
  vsOneColWide.feed('中')
  snap = vsOneColWide.snapshot()
  assertFrameBounds(snap.rows.join('\r\n'), 1, 2, '1col-wide')
  assert.ok(visibleWidth(snap.plainRows[0]) <= 1)

  const vsOneColVs16 = new VirtualScreen(1, 2)
  vsOneColVs16.feed('\u2764')
  vsOneColVs16.feed('\uFE0F')
  snap = vsOneColVs16.snapshot()
  assertFrameBounds(snap.rows.join('\r\n'), 1, 2, '1col-vs16')
  assert.ok(visibleWidth(snap.plainRows[0]) <= 1)
})

test('VirtualScreen DECSTBM (CSI r) and scroll/line ops (CSI S, T, L, M) preserve margins and updateSeq', () => {
  const vs = new VirtualScreen(20, 6)
  vs.feed('\x1b[?2026h')
  for (let r = 1; r <= 6; r += 1) {
    vs.feed(`\x1b[${r};1HR${r}`)
  }
  vs.feed('\x1b[?2026l')
  assert.equal(vs.getUpdateSeq(), 1)
  assert.deepEqual(vs.snapshot().plainRows, ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'])

  // Set scroll region [2..5] => moves cursor to (1,1)
  vs.feed('\x1b[2;5r')
  assert.equal(vs.scrollTop, 2)
  assert.equal(vs.scrollBottom, 5)
  assert.deepEqual(vs.snapshot().cursor, { row: 1, col: 1 })

  // CSI 2 S: scroll up 2 inside [2..5]; R1 and R6 untouched
  vs.feed('\x1b[?2026h\x1b[2S\x1b[?2026l')
  assert.equal(vs.getUpdateSeq(), 2)
  assert.deepEqual(vs.snapshot().plainRows, ['R1', 'R4', 'R5', '', '', 'R6'])

  // CSI 1 T: scroll down 1 inside [2..5]; R1 and R6 untouched
  vs.feed('\x1b[?2026h\x1b[1T\x1b[?2026l')
  assert.equal(vs.getUpdateSeq(), 3)
  assert.deepEqual(vs.snapshot().plainRows, ['R1', '', 'R4', 'R5', '', 'R6'])

  // Fill region cleanly, then test CSI L (Insert Line) and CSI M (Delete Line)
  vs.feed('\x1b[2;1H\x1b[KA\x1b[3;1H\x1b[KB\x1b[4;1H\x1b[KC\x1b[5;1H\x1b[KD')
  assert.deepEqual(vs.snapshot().plainRows, ['R1', 'A', 'B', 'C', 'D', 'R6'])

  // Cursor at row 3 (inside [2..5]): CSI 2 L inserts 2 blank lines at row 3
  vs.feed('\x1b[3;2H\x1b[2L')
  assert.deepEqual(vs.snapshot().plainRows, ['R1', 'A', '', '', 'B', 'R6'])

  // Cursor at row 3: CSI 2 M deletes 2 lines at row 3
  vs.feed('\x1b[3;1H\x1b[2M')
  assert.deepEqual(vs.snapshot().plainRows, ['R1', 'A', 'B', '', '', 'R6'])

  // Cursor outside region (row 1 or row 6): IL and DL are no-ops
  vs.feed('\x1b[1;1H\x1b[1L\x1b[6;1H\x1b[1M')
  assert.deepEqual(vs.snapshot().plainRows, ['R1', 'A', 'B', '', '', 'R6'])

  // DECSTBM clamping & invalid region handling: bottom > rows clamps; top >= bottom ignored
  vs.feed('\x1b[3;99r')
  assert.equal(vs.scrollTop, 3)
  assert.equal(vs.scrollBottom, 6)
  vs.feed('\x1b[5;2r')
  assert.equal(vs.scrollTop, 3)
  assert.equal(vs.scrollBottom, 6)

  // CSI r (no params) resets margins to 1..rows and homes cursor; resize also resets margins
  vs.feed('\x1b[r')
  assert.equal(vs.scrollTop, 1)
  assert.equal(vs.scrollBottom, 6)
  assert.deepEqual(vs.snapshot().cursor, { row: 1, col: 1 })

  vs.feed('\x1b[2;4r')
  vs.resize(20, 8)
  assert.equal(vs.scrollTop, 1)
  assert.equal(vs.scrollBottom, 8)
})

test('loopback host approval events emit canonical data.id and data.outcome matching view.mjs', async () => {
  const host = await createLoopbackHost()
  try {
    host.seedSession({ sessionId: 's-app', title: 'ApprovalTest' })
    host.setBehavior({
      pendingOnPrompt: { event: 'approval/confirm', request: { toolName: 'Bash', reason: 'test' } },
      chunks: ['done'],
    })

    const rpc = createRpc({ base: host.url, cookie: host.cookie })
    const evAc = new AbortController()
    let clientId = null
    const evLoop = (async () => {
      for await (const item of openStream({
        base: host.url,
        cookie: host.cookie,
        endpoint: '$events',
        args: {},
        signal: evAc.signal,
      })) {
        if (item.type === 'ready') clientId = item.clientId
        if (item.type === 'waterfall') {
          await rpc('$events/result', {
            clientId,
            eventId: item.eventId,
            outcome: { kind: 'result', value: 'allowed-once' },
          })
        }
        if (item.type === 'cancel') evAc.abort()
      }
    })()

    for (let i = 0; i < 40 && !clientId; i += 1) {
      await new Promise(r => setTimeout(r, 10))
    }
    assert.ok(clientId)

    await rpc('session/prompt', {
      request: {
        sessionId: 's-app',
        requestId: 'req-app-1',
        content: [{ type: 'text', text: 'run' }],
      },
    })

    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      const sess = host.state.sessions.get('s-app')
      if (sess?.events.some(e => e.type === 'approval/decided')) break
      await new Promise(r => setTimeout(r, 20))
    }
    evAc.abort()
    await evLoop.catch(() => {})

    const sess = host.state.sessions.get('s-app')
    const asked = sess?.events.find(e => e.type === 'approval/asked')
    const decided = sess?.events.find(e => e.type === 'approval/decided')
    assert.ok(asked, 'Expected approval/asked event to be emitted')
    assert.ok(typeof asked.data?.id === 'string' && asked.data.id.length > 0, 'approval/asked must populate data.id')
    assert.ok(decided, 'Expected approval/decided event to be emitted')
    assert.equal(decided.data?.id, asked.data.id, 'approval/decided data.id must match approval/asked data.id')
    assert.equal(decided.data?.outcome, 'allowed-once', 'approval/decided must populate data.outcome')
  } finally {
    await host.close()
  }
})
