import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLoopbackHost } from './e2e/harness/loopback-host.mjs'
import { spawnMcpClient } from './e2e/harness/mcp-client.mjs'
import { buildIsolatedEnv } from './e2e/harness/tui-runner.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const MAIN = path.join(ROOT, 'src', 'main.mjs')

const sandbox = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-mcp-stdio-'))

test('CLI help documents mcp and --config, and invalid config/args fail cleanly to stderr with 0 stdout', () => {
  const dir = sandbox()
  try {
    const helpRes = spawnSync(process.execPath, [MAIN, '--help'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, DSH_TRAIL_CONFIG: path.join(dir, 'none.toml') },
    })
    assert.equal(helpRes.status, 0)
    assert.match(helpRes.stdout, /dsh-trail mcp/)
    assert.match(helpRes.stdout, /--config <path>/)

    const badCfg = path.join(dir, 'bad-perm.toml')
    fs.writeFileSync(badCfg, 'mcpPermission = "readwrite"\n')
    const badRes = spawnSync(process.execPath, [MAIN, 'mcp', '--config', badCfg], {
      cwd: ROOT,
      encoding: 'utf8',
      input: '',
      env: { ...process.env, DSH_HOME: path.join(dir, 'empty-dsh') },
    })
    assert.equal(badRes.status, 1)
    assert.equal(badRes.stdout, '', 'stdout must remain empty on config error')
    assert.match(badRes.stderr, /mcpPermission/)

    const extraPos = spawnSync(process.execPath, [MAIN, 'mcp', 'unexpected-arg'], {
      cwd: ROOT,
      encoding: 'utf8',
      input: '',
      env: { ...process.env, DSH_TRAIL_CONFIG: path.join(dir, 'none.toml'), DSH_HOME: path.join(dir, 'empty-dsh') },
    })
    assert.equal(extraPos.status, 1)
    assert.equal(extraPos.stdout, '')
    assert.match(extraPos.stderr, /mcp 不接受额外位置参数/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('real subprocess dsh-trail mcp runs initialize, tools/list, doctor, and read-only guard offline with pure stdout', async () => {
  const mcp = await spawnMcpClient({
    base: 'http://127.0.0.1:9',
  })
  try {
    const initRes = await mcp.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'stdio-offline-test', version: '1.0.0' },
    })
    assert.equal(initRes.serverInfo.name, 'dsh-trail')
    mcp.notify('notifications/initialized')

    const listRes = await mcp.request('tools/list', {})
    assert.equal(listRes.tools.length, 8)

    // doctor succeeds offline without credentials or Host
    const docRes = await mcp.request('tools/call', { name: 'doctor', arguments: {} })
    assert.equal(docRes.isError, undefined)
    const docBody = JSON.parse(docRes.content[0].text)
    assert.ok(Array.isArray(docBody.checks))

    // list_sessions fails gracefully when Host/credentials are absent, without crashing server
    const lsRes = await mcp.request('tools/call', { name: 'list_sessions', arguments: {} })
    assert.equal(lsRes.isError, true)

    // write tool in default read-only mode without elicitation rejects safely with hint
    const createDenied = await mcp.request('tools/call', { name: 'create_session', arguments: {} })
    assert.equal(createDenied.isError, true)
    const deniedBody = JSON.parse(createDenied.content[0].text)
    assert.equal(deniedBody.code, 'ERR_WRITE_DENIED_NO_ELICITATION')
    assert.match(deniedBody.error, /allow-prompt-and-readwrite/)

    // server remains responsive after errors
    const pingRes = await mcp.request('ping', {})
    assert.deepEqual(pingRes, {})

    assert.deepEqual(mcp.getStdoutViolations(), [])
    assert.deepEqual(mcp.getNullIdErrors(), [])
  } finally {
    const exitInfo = await mcp.close()
    assert.equal(exitInfo.code, 0)
  }
})

test('real subprocess dsh-trail mcp works end-to-end against loopback Host with elicitation and allow-prompt-and-readwrite', async () => {
  const host = await createLoopbackHost()
  try {
    const seeded = host.seedSession({
      sessionId: 's-seed',
      title: 'Seeded Session',
      cwd: 'D:/seeded',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hello seed' }] } },
        { seq: 2, type: 'assistant/message', data: { content: [{ type: 'text', text: 'hi there' }] } },
      ],
    })

    // 1. Default read-only mode with elicitation capability
    const mcp = await spawnMcpClient({
      base: host.url,
      cookie: host.cookie,
      onServerRequest: 'approve',
    })
    try {
      await mcp.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: { elicitation: { form: {} } },
        clientInfo: { name: 'stdio-live-test', version: '1.0.0' },
      })
      mcp.notify('notifications/initialized')

      // Read-only tools
      const sessionsRes = await mcp.request('tools/call', { name: 'list_sessions', arguments: {} })
      const sessionsBody = JSON.parse(sessionsRes.content[0].text)
      assert.equal(sessionsBody.sessions.some(s => s.sessionId === seeded.sessionId), true)

      const readRes = await mcp.request('tools/call', {
        name: 'read_session',
        arguments: { sessionId: seeded.sessionId },
      })
      const readBody = JSON.parse(readRes.content[0].text)
      assert.equal(readBody.mode, 'snapshot')
      assert.equal(readBody.events.length, 2)

      const mdRes = await mcp.request('tools/call', {
        name: 'export_markdown',
        arguments: { sessionId: seeded.sessionId },
      })
      assert.match(mdRes.content[0].text, /# Seeded Session/)

      // Write tool approved via elicitation/create
      const createdRes = await mcp.request('tools/call', {
        name: 'create_session',
        arguments: { cwd: 'D:/created' },
      })
      assert.equal(createdRes.isError, undefined)
      const createdBody = JSON.parse(createdRes.content[0].text)
      assert.equal(createdBody.ok, true)
      assert.ok(createdBody.sessionId)
      assert.equal(mcp.getServerRequests().length, 1)
      assert.equal(mcp.getServerRequests()[0].method, 'elicitation/create')

      // Write tool declined via elicitation/create
      mcp.onServerRequest('decline')
      const declinedRes = await mcp.request('tools/call', {
        name: 'send_prompt',
        arguments: { sessionId: createdBody.sessionId, text: 'should be blocked' },
      })
      assert.equal(declinedRes.isError, true)
      assert.equal(JSON.parse(declinedRes.content[0].text).code, 'ERR_WRITE_DENIED_DECLINED')

      // Approve and send_prompt(wait: true) + pending resolution via answer_pending
      mcp.onServerRequest('approve')
      host.setBehavior({ pendingOnPrompt: { kind: 'approval' } })
      const pendingPromptPromise = mcp.request('tools/call', {
        name: 'send_prompt',
        arguments: {
          sessionId: createdBody.sessionId,
          text: 'needs approval',
          wait: true,
          pendingBehavior: 'return',
          timeoutMs: 10000,
        },
      })
      const promptTurn = JSON.parse((await pendingPromptPromise).content[0].text)
      assert.equal(promptTurn.waited, true)
      assert.equal(promptTurn.status, 'pending')

      const pendingListRes = await mcp.request('tools/call', {
        name: 'list_pending',
        arguments: { sessionId: createdBody.sessionId },
      })
      const pendingList = JSON.parse(pendingListRes.content[0].text)
      assert.equal(pendingList.count, 1)

      const answerRes = await mcp.request('tools/call', {
        name: 'answer_pending',
        arguments: {
          sessionId: createdBody.sessionId,
          requestId: pendingList.items[0].requestId,
          decision: 'allowed-once',
        },
      })
      assert.equal(answerRes.isError, undefined)
      assert.equal(JSON.parse(answerRes.content[0].text).ok, true)

      assert.deepEqual(mcp.getStdoutViolations(), [])
      assert.deepEqual(mcp.getNullIdErrors(), [])
    } finally {
      await mcp.close()
    }

    // 2. allow-prompt-and-readwrite config via --config bypasses elicitation completely
    const dir = sandbox()
    const rwCfg = path.join(dir, 'rw.toml')
    fs.writeFileSync(rwCfg, `base = "${host.url}"\nmcpPermission = "allow-prompt-and-readwrite"\n`)
    const mcpRw = await spawnMcpClient({
      base: host.url,
      cookie: host.cookie,
      args: ['--config', rwCfg],
      onServerRequest: 'decline',
    })
    try {
      await mcpRw.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'stdio-rw-test', version: '1.0.0' },
      })
      mcpRw.notify('notifications/initialized')
      host.setBehavior({ pendingOnPrompt: null })
      const res = await mcpRw.request('tools/call', {
        name: 'send_prompt',
        arguments: { sessionId: seeded.sessionId, text: 'direct write', wait: true },
      })
      assert.equal(res.isError, undefined)
      assert.equal(JSON.parse(res.content[0].text).status, 'completed')
      assert.equal(mcpRw.getServerRequests().length, 0)
      assert.deepEqual(mcpRw.getStdoutViolations(), [])
    } finally {
      await mcpRw.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  } finally {
    await host.close()
  }
})

test('subprocess dsh-trail mcp exits promptly on stdin EOF when read_session is hung against HTTP server', async () => {
  const dir = sandbox()
  const hungResponses = []
  let sawHungRpc = false
  const server = http.createServer((req, res) => {
    if (req.url === '/api/session/list' && req.method === 'POST') {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        let rpcId = 'r-1'
        try { rpcId = JSON.parse(Buffer.concat(chunks).toString('utf8')).rpcId ?? rpcId } catch {}
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value: { items: [] } } }))
      })
      return
    }
    if (req.url === '/api/session/page' && req.method === 'POST') {
      sawHungRpc = true
      // Hold RPC connection open without responding until client aborts or server closes
      hungResponses.push(res)
      req.resume()
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const base = `http://127.0.0.1:${addr.port}`
  const { env } = buildIsolatedEnv(dir, {
    base,
    cookie: 'dsh-auth-test=v1.test.sig',
  })

  const child = spawn(process.execPath, [MAIN, 'mcp'], {
    cwd: ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let stdoutBuf = ''
  const frames = []
  const stdoutViolations = []
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    stdoutBuf += chunk
    let nl = stdoutBuf.indexOf('\n')
    while (nl !== -1) {
      const line = stdoutBuf.slice(0, nl).trim()
      stdoutBuf = stdoutBuf.slice(nl + 1)
      if (line) {
        try {
          const parsed = JSON.parse(line)
          if (parsed?.jsonrpc === '2.0') frames.push(parsed)
          else stdoutViolations.push(line)
        } catch {
          stdoutViolations.push(line)
        }
      }
      nl = stdoutBuf.indexOf('\n')
    }
  })

  const exitPromise = new Promise(resolve => {
    child.on('close', (code, signal) => resolve({ code, signal }))
  })

  try {
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'eof-test', version: '1.0.0' } },
    }) + '\n')

    const waitInitStart = Date.now()
    while (!frames.some(f => f.id === 1)) {
      if (Date.now() - waitInitStart > 3000) throw new Error('Timed out waiting for initialize')
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'read_session', arguments: { sessionId: 's-1', beforeSeq: 5, timeoutMs: 20000 } },
    }) + '\n')

    const waitRpcStart = Date.now()
    while (!sawHungRpc) {
      if (Date.now() - waitRpcStart > 3000) throw new Error('Timed out waiting for hung POST /api/session/page')
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    const eofSentAt = Date.now()
    child.stdin.end()

    // The race below is the assertion: it rejects if the child outlives the window.
    // There used to be an `assert.ok(elapsed < 950)` after it, which could never fire —
    // passing the race already proved elapsed was under the limit. One deadline, 1500ms,
    // wide enough for a cold runner and still far under the 20s read_session timeout that
    // would otherwise hold stdin open.
    const exitInfo = await Promise.race([
      exitPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('dsh-trail mcp stayed alive >1500ms after stdin EOF')), 1500)),
    ])
    const elapsed = Date.now() - eofSentAt
    assert.ok(exitInfo.code === 0, `dsh-trail mcp exited ${exitInfo.code} after ${elapsed}ms`)
    assert.equal(exitInfo.code, 0)
    assert.deepEqual(stdoutViolations, [])
  } finally {
    try { child.kill('SIGKILL') } catch {}
    for (const res of hungResponses) {
      try { res.destroy() } catch {}
    }
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
