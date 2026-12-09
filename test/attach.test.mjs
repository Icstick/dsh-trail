// Offline unit tests for src/connect/attach.mjs: auto-probe rules, dynamic authority
// rebinding, honest disconnected/auth_failed/connected verification, switchHost, and bootLocalHost.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import { createConnectionManager, shouldAutoProbe } from '../src/connect/attach.mjs'

test('shouldAutoProbe enables default loopback and skips explicit overrides or env disable', () => {
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://127.0.0.1:3080', env: {} }), true)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://localhost:2830', env: {} }), true)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://[::1]:3080', env: {} }), true)

  assert.equal(shouldAutoProbe({ resolvedBase: 'http://127.0.0.1:3080', explicitProbe: true }), false)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://127.0.0.1:3080', baseFromEnv: 'http://127.0.0.1:9' }), false)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://127.0.0.1:3080', hostName: 'local' }), false)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://127.0.0.1:3080', bootProfile: 'headless' }), false)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://127.0.0.1:3080', hostEntry: { ssh: 'cloud' } }), false)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://127.0.0.1:3080', cookieFile: '/tmp/c' }), false)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://127.0.0.1:3080', env: { DSH_TRAIL_AUTO_PROBE: '0' } }), false)
  assert.equal(shouldAutoProbe({ resolvedBase: 'http://192.168.1.2:3080', env: {} }), false)
})

test('auto-probe discovers a running Host on another port and signs cookies for discovered authority', async () => {
  const signedAuthorities = []
  let probeAllCalled = 0

  const conn = createConnectionManager({
    config: { base: 'http://127.0.0.1:3080', hosts: [] },
    hostEntry: { name: 'local', base: 'http://127.0.0.1:3080', authority: 'stale:1234', allow_insecure: false },
    base: 'http://127.0.0.1:3080',
    allowUnauthenticated: true,
    deps: {
      looksLikeHost: async target => target === 'http://127.0.0.1:51234',
      probeHost: async () => {
        probeAllCalled += 1
        return 'http://127.0.0.1:51234'
      },
      signCookie: authority => {
        signedAuthorities.push(authority)
        return `dsh-auth-mock=cookie-for-${authority}`
      },
      createRpc: ({ base, authority, cookie }) => async method => {
        assert.equal(base, 'http://127.0.0.1:51234')
        assert.equal(authority, '127.0.0.1:51234')
        assert.equal(cookie, 'dsh-auth-mock=cookie-for-127.0.0.1:51234')
        if (method === 'session/list') {
          return {
            items: [
              { sessionId: 'session-sub', origin: 'subagent', updatedAt: 300, title: 'sub' },
              { sessionId: 'session-main', running: true, updatedAt: 200, cwd: '/app', title: 'Main Task' },
            ],
          }
        }
        return {}
      },
    },
  })

  await conn.init()
  assert.equal(probeAllCalled, 1)
  assert.equal(conn.base, 'http://127.0.0.1:51234')
  assert.equal(conn.authority, '127.0.0.1:51234')
  assert.deepEqual(signedAuthorities, ['127.0.0.1:51234'])

  const status = await conn.checkStatus()
  assert.equal(status.status, 'connected')
  assert.equal(status.sourceLabel, '自动发现')
  assert.equal(status.totalCount, 2)
  assert.equal(status.runningCount, 1)
  assert.equal(status.recentSession.id, 'session-main')
})

test('fast-path skips full port scan when default 3080 answers directly', async () => {
  let probeAllCalled = 0
  const conn = createConnectionManager({
    config: { base: 'http://127.0.0.1:3080', hosts: [] },
    base: 'http://127.0.0.1:3080',
    deps: {
      looksLikeHost: async target => target === 'http://127.0.0.1:3080',
      probeHost: async () => { probeAllCalled += 1; return null },
      signCookie: authority => `cookie-${authority}`,
      createRpc: () => async () => ({ items: [] }),
      openStream: async function* () {
        yield {
          type: 'baseline',
          value: {
            items: [{ workspaceId: 'ws-1', title: 'Space', path: '/work/space', sessionIds: ['s1', 's2'] }],
            archivedSessionIds: ['s2'],
          },
        }
      },
    },
  })

  await conn.init()
  assert.equal(probeAllCalled, 0)
  assert.equal(conn.base, 'http://127.0.0.1:3080')
  const st = await conn.checkStatus()
  assert.equal(st.status, 'connected')
  assert.equal(st.totalCount, 0)
  assert.deepEqual(st.workspaces, [{
    workspaceId: 'ws-1',
    title: 'Space',
    path: '/work/space',
    shortPath: 'work/space',
    sessionCount: 1,
  }])
})

test('checkStatus honestly reports disconnected and auth_failed states instead of pretending attached', async () => {
  // Case 1: Missing .credentials.yaml with Host offline -> disconnected
  const offConn = createConnectionManager({
    config: { base: 'http://127.0.0.1:3080', hosts: [] },
    base: 'http://127.0.0.1:3080',
    allowUnauthenticated: true,
    deps: {
      looksLikeHost: async () => false,
      probeHost: async () => null,
      signCookie: () => { throw new Error('no credentials') },
      credentialsFile: () => '/tmp/missing/.credentials.yaml',
      createRpc: () => async () => { throw new Error('should not rpc without cookie') },
    },
  })
  await offConn.init()
  const offSt = await offConn.checkStatus()
  assert.equal(offSt.status, 'disconnected')
  assert.match(offSt.error, /未检测到运行中的 DSH Host/)

  // Case 2: Port answers looksLikeHost but .credentials.yaml missing -> auth_failed
  const noCredConn = createConnectionManager({
    config: { base: 'http://127.0.0.1:3080', hosts: [] },
    base: 'http://127.0.0.1:3080',
    allowUnauthenticated: true,
    deps: {
      looksLikeHost: async () => true,
      signCookie: () => { throw new Error('no credentials') },
      credentialsFile: () => '/tmp/missing/.credentials.yaml',
      createRpc: () => async () => ({ items: [] }),
    },
  })
  await noCredConn.init()
  const noCredSt = await noCredConn.checkStatus()
  assert.equal(noCredSt.status, 'auth_failed')
  assert.match(noCredSt.error, /未找到本地凭据/)

  // Case 3: Host responds HTTP 401 on session/list (web profile) -> auth_failed
  const web401Conn = createConnectionManager({
    config: { base: 'http://127.0.0.1:3080', hosts: [] },
    base: 'http://127.0.0.1:3080',
    allowUnauthenticated: true,
    deps: {
      looksLikeHost: async () => true,
      signCookie: () => 'cookie-1',
      createRpc: () => async () => { throw new Error('HTTP 401 unauthorized') },
    },
  })
  await web401Conn.init()
  const webSt = await web401Conn.checkStatus()
  assert.equal(webSt.status, 'auth_failed')
  assert.match(webSt.error, /401/)
})

test('interactive reprobe, switchHost, connectCustomBase, and bootLocalHost rebind live targets cleanly', async () => {
  let probeReturn = null
  const tunnelStops = []
  const liveBases = new Set(['http://127.0.0.1:59999', 'http://127.0.0.1:13080', 'http://127.0.0.1:4444'])

  const conn = createConnectionManager({
    config: {
      base: 'http://127.0.0.1:3080',
      hosts: [
        { name: 'local', base: 'http://127.0.0.1:3080' },
        { name: 'remote', base: 'http://127.0.0.1:13080', ssh: 'cloud', ssh_remote_port: 3080 },
      ],
    },
    base: 'http://127.0.0.1:3080',
    allowUnauthenticated: true,
    deps: {
      looksLikeHost: async target => liveBases.has(target),
      probeHost: async cands => {
        if (Array.isArray(cands)) return liveBases.has(cands[0]) ? cands[0] : null
        return probeReturn
      },
      signCookie: auth => 'cookie-' + auth,
      createTunnel: ({ ssh }) => ({ ready: Promise.resolve(), stop: () => tunnelStops.push(ssh) }),
      bootHost: ({ profile, port }) => ({
        pid: 4242,
        describe: () => `dsh --profile ${profile} --port ${port}`,
        ready: async () => { liveBases.add('http://127.0.0.1:3080'); return true },
        launchUrl: async () => 'http://127.0.0.1:3080/?token=abc',
      }),
      cookieFromLaunch: async () => 'dsh-auth-launch=ok',
      createRpc: ({ base, cookie }) => async () => {
        if (!liveBases.has(base)) throw new Error('connect ECONNREFUSED')
        return { items: [{ sessionId: `s-on-${base}-${cookie}`, title: 'Active', updatedAt: 10 }] }
      },
    },
  })

  await conn.init()
  assert.equal((await conn.checkStatus()).status, 'disconnected')

  // Later, user opens DSH desktop on random port 59999 and presses `r`
  probeReturn = 'http://127.0.0.1:59999'
  const reprobed = await conn.reprobe()
  assert.equal(reprobed.status, 'connected')
  assert.equal(conn.base, 'http://127.0.0.1:59999')

  // Switch to SSH tunnel host, then switch to manual URL -> previous tunnel is stopped
  const swRemote = await conn.switchHost('remote')
  assert.equal(swRemote.status, 'connected')
  assert.equal(conn.base, 'http://127.0.0.1:13080')

  await assert.rejects(() => conn.connectCustomBase('http://192.168.1.50:3080'), /allow_insecure/)
  const manual = await conn.connectCustomBase('127.0.0.1:4444')
  assert.equal(manual.status, 'connected')
  assert.equal(conn.base, 'http://127.0.0.1:4444')
  assert.deepEqual(tunnelStops, ['cloud'])

  // bootLocalHost exchanges launch cookie cleanly
  const booted = await conn.bootLocalHost({ profile: 'web', port: 3080 })
  assert.equal(booted.status, 'connected')
  assert.equal(conn.cookie, 'dsh-auth-launch=ok')
})

test('P0-6: attach with an SSH tunnel never adds process SIGINT/SIGTERM listeners, and cleanup() still stops the tunnel', async () => {
  const sigintBefore = process.listenerCount('SIGINT')
  const sigtermBefore = process.listenerCount('SIGTERM')

  let releaseTunnel = () => {}
  const tunnelGate = new Promise(resolve => { releaseTunnel = resolve })
  const tunnelStops = []
  const remoteEntry = { name: 'remote', base: 'http://127.0.0.1:13080', ssh: 'cloud', ssh_remote_port: 3080 }

  const conn = createConnectionManager({
    config: { base: 'http://127.0.0.1:3080', hosts: [remoteEntry] },
    hostEntry: remoteEntry,
    base: 'http://127.0.0.1:13080',
    allowUnauthenticated: true,
    deps: {
      createTunnel: ({ ssh }) => ({ ready: tunnelGate, stop: () => tunnelStops.push(ssh) }),
      signCookie: authority => 'cookie-' + authority,
      createRpc: () => async () => ({ items: [] }),
    },
  })

  // Mid-startup the tunnel is still dialing. That window is where the library used
  // to install SIGINT/SIGTERM handlers and process.exit(130), killing an embedding
  // host (MCP server, SDK caller) that owns its own signal policy.
  let settled = false
  const initPromise = conn.init().then(value => { settled = true; return value })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false, 'init() should still be waiting on tunnel.ready')
  assert.equal(process.listenerCount('SIGINT'), sigintBefore)
  assert.equal(process.listenerCount('SIGTERM'), sigtermBefore)

  releaseTunnel()
  await initPromise
  assert.equal(process.listenerCount('SIGINT'), sigintBefore)
  assert.equal(process.listenerCount('SIGTERM'), sigtermBefore)

  // Teardown now belongs to cleanup(), which main.mjs and client.close() call.
  conn.cleanup()
  assert.deepEqual(tunnelStops, ['cloud'])
})

test('a detached child is handed its own tunnel port, overriding the one in the config', async () => {
  const ports = []
  const remoteEntry = { name: 'remote3', base: 'http://127.0.0.1:13093', ssh: 'cloud3', ssh_local_port: 13093, ssh_remote_port: 3080 }
  const previous = process.env.DSH_TRAIL_SSH_LOCAL_PORT
  process.env.DSH_TRAIL_SSH_LOCAL_PORT = '13193'
  try {
    const conn = createConnectionManager({
      config: { base: 'http://127.0.0.1:3080', hosts: [remoteEntry] },
      hostEntry: remoteEntry,
      base: 'http://127.0.0.1:13093',
      allowUnauthenticated: true,
      deps: {
        createTunnel: ({ localPort }) => {
          ports.push(localPort)
          return { ready: Promise.resolve(), stop: () => {} }
        },
        signCookie: authority => 'cookie-' + authority,
        createRpc: () => async () => ({ items: [] }),
      },
    })
    await conn.init()
    conn.cleanup()
    // The config names the port the parent is bound to; the override is the only way
    // a detached child can dial the same host without racing for it.
    assert.deepEqual(ports, [13193])
  } finally {
    if (previous === undefined) delete process.env.DSH_TRAIL_SSH_LOCAL_PORT
    else process.env.DSH_TRAIL_SSH_LOCAL_PORT = previous
  }
})

test('P0-6: cleanup() during the ssh dial window still stops the pending tunnel', async () => {
  let releaseTunnel = () => {}
  const tunnelGate = new Promise(resolve => { releaseTunnel = resolve })
  const tunnelStops = []
  const remoteEntry = { name: 'remote2', base: 'http://127.0.0.1:13082', ssh: 'cloud2', ssh_remote_port: 3080 }

  const conn = createConnectionManager({
    config: { base: 'http://127.0.0.1:3080', hosts: [remoteEntry] },
    hostEntry: remoteEntry,
    base: 'http://127.0.0.1:13082',
    allowUnauthenticated: true,
    deps: {
      createTunnel: ({ ssh }) => ({ ready: tunnelGate, stop: () => tunnelStops.push(ssh) }),
      signCookie: authority => 'cookie-' + authority,
      createRpc: () => async () => ({ items: [] }),
    },
  })

  // A dial is still in flight: state.tunnel has not been assigned yet, so this is
  // exactly the window where a naive cleanup() finds nothing to stop.
  const initPromise = conn.init().catch(error => error)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(tunnelStops, [], 'the tunnel must still be dialing')

  conn.cleanup()
  assert.deepEqual(tunnelStops, ['cloud2'], 'cleanup() must stop a tunnel that has not finished dialing')

  releaseTunnel()
  await initPromise
})

test('Tier5 Finding 3: checkStatus() clears and unrefs its 1200ms workspace timeout so standalone client connect()+close() exits promptly', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-attach-timer-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  const secret = randomBytes(32)
  const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const mintCookie = authority => {
    const now = Date.now()
    const body = b64url(JSON.stringify({ version: 1, authority, issuedAt: now, expiresAt: now + 86_400_000 }))
    const sig = b64url(createHmac('sha256', secret).update(body).digest())
    const name = 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
    return `${name}=v1.${body}.${sig}`
  }

  const server = http.createServer((req, res) => {
    if (req.url === '/api/session/list') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'server-response', rpcId: null, result: { ok: true, value: { items: [] } } }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  const wss = new WebSocketServer({ server, path: '/api/remote.mux' })
  wss.on('connection', ws => {
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw))
      if (msg.type === 'open' && msg.endpoint === 'workspace/follow') {
        ws.send(JSON.stringify({
          type: 'item',
          streamId: msg.streamId,
          value: { type: 'baseline', value: { items: [], archivedSessionIds: [], pinnedSessionIds: [] } },
        }))
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    for (const c of wss.clients) c.terminate()
    await new Promise(resolve => wss.close(resolve))
    await new Promise(resolve => server.close(resolve))
  })

  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`
  const cookieFile = path.join(tmpDir, 'cookie.txt')
  fs.writeFileSync(cookieFile, mintCookie(`127.0.0.1:${port}`) + '\n', 'utf8')

  const apiUrl = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'api.mjs')).href
  const script = `
    import assert from 'node:assert/strict'
    const { createClient } = await import(process.env.API_MODULE_URL)
    const client = createClient({ base: process.env.TEST_BASE, cookieFile: process.env.TEST_COOKIE })
    const st = await client.connect()
    assert.equal(st.status, 'connected')
    await client.close()
    process.stdout.write('FAST_EXIT_OK\\n')
  `
  const t0 = Date.now()
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, API_MODULE_URL: apiUrl, TEST_BASE: base, TEST_COOKIE: cookieFile, DSH_TRAIL_AUTO_PROBE: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', d => { stdout += d })
  child.stderr.on('data', d => { stderr += d })
  const status = await new Promise((resolve, reject) => {
    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(new Error('child process timed out after 5000ms'))
    }, 5000)
    child.once('error', err => { clearTimeout(killTimer); reject(err) })
    child.once('close', code => { clearTimeout(killTimer); resolve(code) })
  })
  const elapsed = Date.now() - t0
  assert.equal(status, 0, `child failed (status=${status}): ${stderr}`)
  assert.equal(stdout.trim(), 'FAST_EXIT_OK')
  // The leak this guards against is a 1200ms timer that outlives the client, so a leak
  // shows up as elapsed = startup + 1200. 700 assumed a fast startup and went red on a
  // darwin runner that spent ~760ms before the script even ran. 1200 is the leak itself:
  // a leaking build still lands above it, a slow runner no longer does.
  assert.ok(elapsed < 1200, `expected prompt exit without 1200ms timer leak, took ${elapsed}ms`)
})

test('P1-12a: a failed init() stops the SSH tunnel it already dialed', async () => {
  const tunnelStops = []
  const remoteEntry = { name: 'remote-fail', base: 'http://127.0.0.1:13083', ssh: 'cloud-fail', ssh_remote_port: 3080 }
  const conn = createConnectionManager({
    config: { base: 'http://127.0.0.1:3080', hosts: [remoteEntry] },
    hostEntry: remoteEntry,
    base: 'http://127.0.0.1:13083',
    // Missing cookie file: init() fails after the tunnel is already dialed.
    cookieFile: path.join(os.tmpdir(), 'dsh-attach-missing-' + randomBytes(6).toString('hex') + '.cookie'),
    allowUnauthenticated: false,
    deps: {
      createTunnel: ({ ssh }) => ({ ready: Promise.resolve(), stop: () => tunnelStops.push(ssh) }),
      signCookie: () => 'cookie-x',
      createRpc: () => async () => ({ items: [] }),
    },
  })

  await assert.rejects(() => conn.init(), err => err.code === 'ERR_COOKIE_FILE_MISSING')
  assert.deepEqual(tunnelStops, ['cloud-fail'], 'the tunnel dialed before the failure must be stopped')
})

test('P1-12b: checkStatus() closes the workspace stream it abandons at its 1200ms deadline', async t => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/session/list') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'server-response', rpcId: null, result: { ok: true, value: { items: [] } } }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  // Handshake only: no workspace baseline ever arrives, so checkStatus() gives up at
  // its 1200ms deadline and has to close the stream it abandoned.
  let connections = 0
  const wss = new WebSocketServer({ server, path: '/api/remote.mux' })
  wss.on('connection', () => { connections += 1 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const conn = createConnectionManager({
    config: { base: `http://127.0.0.1:${port}` },
    base: `http://127.0.0.1:${port}`,
    allowUnauthenticated: true,
    env: { DSH_TRAIL_AUTO_PROBE: '0' },
    deps: { signCookie: () => 'dsh-auth-mock=cookie' },
  })
  t.after(async () => {
    conn.cleanup()
    for (const client of wss.clients) client.terminate()
    await new Promise(resolve => wss.close(resolve))
    await new Promise(resolve => server.close(resolve))
  })

  await conn.init()
  const startedAt = Date.now()
  const st = await conn.checkStatus()
  const elapsed = Date.now() - startedAt
  assert.equal(st.status, 'connected')
  assert.ok(elapsed >= 1100, `checkStatus() must still give up at its 1200ms deadline, took ${elapsed}ms`)
  assert.equal(connections, 1, 'the workspace stream must have actually connected')

  // The abandoned stream belongs to checkStatus(): leaving it to the reader's own
  // 2500ms timeout keeps a socket (and a slot) alive after the caller has moved on.
  // 800ms is deliberately shorter than that 2500ms fallback -- a build that only
  // lets readWorkspaces time out on its own still holds the socket here.
  const deadline = Date.now() + 800
  while (wss.clients.size > 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.equal(wss.clients.size, 0, 'the abandoned workspace WebSocket must be closed once checkStatus() returns')
})

test('ConnectionManager multiplexes followSession, $events, and workspace/follow on 1 WS and closes on cleanup/switchHost', async t => {
  const startMockHost = async tag => {
    const server = http.createServer((req, res) => {
      if (req.url === '/api/session/list') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'server-response', rpcId: null, result: { ok: true, value: { items: [] } } }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    let connections = 0
    const wss = new WebSocketServer({ server, path: '/api/remote.mux' })
    wss.on('connection', ws => {
      connections += 1
      ws.on('message', raw => {
        const msg = JSON.parse(String(raw))
        if (msg.type !== 'open') return
        if (msg.endpoint === '$events') {
          ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: { type: 'ready', clientId: tag + '-ev' } }))
        } else if (msg.endpoint === 'workspace/follow') {
          ws.send(JSON.stringify({
            type: 'item',
            streamId: msg.streamId,
            value: { type: 'baseline', value: { items: [], archivedSessionIds: [] } },
          }))
          ws.send(JSON.stringify({ type: 'end', streamId: msg.streamId }))
        } else if (msg.endpoint === 'session/follow') {
          ws.send(JSON.stringify({
            type: 'item',
            streamId: msg.streamId,
            value: { type: 'snapshot', cursor: 1, records: [{ event: { seq: 1, type: 'assistant/message', data: { content: [{ type: 'text', text: tag }] } } }] },
          }))
          ws.send(JSON.stringify({ type: 'end', streamId: msg.streamId }))
        }
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    return {
      base: `http://127.0.0.1:${port}`,
      get connections() { return connections },
      wss,
      close: async () => {
        for (const c of wss.clients) c.terminate()
        await new Promise(resolve => wss.close(resolve))
        await new Promise(resolve => server.close(resolve))
      },
    }
  }

  const hostA = await startMockHost('host-a')
  const hostB = await startMockHost('host-b')
  t.after(async () => {
    await hostA.close()
    await hostB.close()
  })

  const conn = createConnectionManager({
    config: {
      base: hostA.base,
      hosts: [
        { name: 'a', base: hostA.base },
        { name: 'b', base: hostB.base },
      ],
    },
    hostName: 'a',
    base: hostA.base,
    allowUnauthenticated: true,
    env: { DSH_TRAIL_AUTO_PROBE: '0' },
    deps: { signCookie: auth => 'dsh-auth=' + auth },
  })
  t.after(() => conn.cleanup())

  await conn.init()

  const evCtrl = new AbortController()
  const evPromise = (async () => {
    const out = []
    for await (const frame of conn.openStream({ endpoint: '$events', args: {}, signal: evCtrl.signal })) {
      out.push(frame)
      if (frame.type === 'ready') break
    }
    return out
  })()
  const wsPromise = (async () => {
    const out = []
    for await (const frame of conn.openStream({ endpoint: 'workspace/follow', args: {} })) out.push(frame)
    return out
  })()
  const sessPromise = (async () => {
    const out = []
    for await (const frame of conn.followSession({ sessionId: 's1' })) out.push(frame)
    return out
  })()

  const [evFrames, wsFrames, sessFrames] = await Promise.all([evPromise, wsPromise, sessPromise])
  assert.equal(hostA.connections, 1, 'followSession, $events, and workspace/follow must share 1 WS connection')
  assert.equal(evFrames[0].clientId, 'host-a-ev')
  assert.equal(wsFrames[0].type, 'baseline')
  assert.equal(sessFrames[0].type, 'snapshot')

  // Open a lingering $events stream on hostA, then switchHost('b') -> hostA socket must close cleanly
  const lingerCtrl = new AbortController()
  const lingerIter = conn.openStream({ endpoint: '$events', args: {}, signal: lingerCtrl.signal })[Symbol.asyncIterator]()
  const readyStep = await lingerIter.next()
  assert.equal(readyStep.value.clientId, 'host-a-ev')
  assert.equal(hostA.wss.clients.size, 1)

  const stB = await conn.switchHost('b')
  assert.equal(stB.status, 'connected')
  const deadline = Date.now() + 500
  while (hostA.wss.clients.size > 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(hostA.wss.clients.size, 0, 'switchHost must close the previous host mux WebSocket')
  lingerCtrl.abort()
  await lingerIter.next().catch(() => {})
})

test('ConnectionManager propagates AbortSignal across init (probe/tunnel/boot) and checkStatus', async t => {
  // 1. Abort mid-probeHost during explicitProbe init()
  const probeCtrl = new AbortController()
  let receivedProbeSignal = null
  const probeConn = createConnectionManager({
    explicitProbe: true,
    allowUnauthenticated: true,
    deps: {
      probeHost: (_cands, opts) => {
        receivedProbeSignal = opts?.signal
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          }, { once: true })
        })
      },
    },
  })
  setTimeout(() => probeCtrl.abort(), 15)
  await assert.rejects(() => probeConn.init({ signal: probeCtrl.signal }), err => err.name === 'AbortError')
  assert.equal(receivedProbeSignal?.aborted, true)

  // 2. Abort mid-SSH tunnel during init() stops the half-open tunnel
  const tunnelCtrl = new AbortController()
  const stoppedTunnels = []
  let releaseGate
  const gate = new Promise(resolve => { releaseGate = resolve })
  const tunnelConn = createConnectionManager({
    hostEntry: { name: 'r', base: 'http://127.0.0.1:13099', ssh: 'box' },
    base: 'http://127.0.0.1:13099',
    allowUnauthenticated: true,
    deps: {
      createTunnel: ({ ssh }) => ({ ready: gate, stop: () => { stoppedTunnels.push(ssh); releaseGate() } }),
    },
  })
  setTimeout(() => tunnelCtrl.abort(), 15)
  await assert.rejects(() => tunnelConn.init({ signal: tunnelCtrl.signal }), err => err.name === 'AbortError')
  assert.deepEqual(stoppedTunnels, ['box'])

  // 3. Abort mid-bootHost during init() aborts boot polling immediately
  const bootCtrl = new AbortController()
  const bootConn = createConnectionManager({
    base: 'http://127.0.0.1:13098',
    bootProfile: 'headless',
    bootTimeoutMs: 10_000,
    allowUnauthenticated: true,
    env: { DSH_TRAIL_AUTO_PROBE: '0' },
    deps: {
      probeHost: async () => null,
      bootHost: ({ signal }) => ({
        pid: 123,
        describe: () => 'dsh --profile headless',
        ready: (_base, _ms, _probe, readySig) => new Promise((_resolve, reject) => {
          const sig = readySig ?? signal
          sig?.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          }, { once: true })
        }),
      }),
    },
  })
  setTimeout(() => bootCtrl.abort(), 15)
  const bootStart = Date.now()
  await assert.rejects(() => bootConn.init({ signal: bootCtrl.signal }), err => err.name === 'AbortError')
  assert.ok(Date.now() - bootStart < 500)

  // 4. Abort mid-checkStatus() cancels pending RPC and workspace stream
  const statusCtrl = new AbortController()
  let rpcAborted = false
  let streamAborted = false
  const server = http.createServer(() => { /* hang session/list */ })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  })
  const { port } = server.address()
  const statusConn = createConnectionManager({
    base: `http://127.0.0.1:${port}`,
    allowUnauthenticated: true,
    env: { DSH_TRAIL_AUTO_PROBE: '0' },
    deps: {
      signCookie: () => 'cookie-1',
      createRpc: () => (_method, _args, sig) => new Promise((_resolve, reject) => {
        sig?.addEventListener('abort', () => {
          rpcAborted = true
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      }),
    },
  })
  await statusConn.init()
  setTimeout(() => statusCtrl.abort(), 15)
  await assert.rejects(() => statusConn.checkStatus({ signal: statusCtrl.signal }), err => err.name === 'AbortError')
  assert.equal(rpcAborted, true)

  // Also test abort during workspace/follow inside checkStatus()
  const statusCtrl2 = new AbortController()
  const statusConn2 = createConnectionManager({
    base: `http://127.0.0.1:${port}`,
    allowUnauthenticated: true,
    env: { DSH_TRAIL_AUTO_PROBE: '0' },
    deps: {
      signCookie: () => 'cookie-1',
      createRpc: () => async () => ({ items: [] }),
      openStream: async function* ({ signal }) {
        await new Promise(resolve => {
          signal?.addEventListener('abort', () => { streamAborted = true; resolve() }, { once: true })
        })
      },
    },
  })
  await statusConn2.init()
  setTimeout(() => statusCtrl2.abort(), 15)
  await assert.rejects(() => statusConn2.checkStatus({ signal: statusCtrl2.signal }), err => err.name === 'AbortError')
  assert.equal(streamAborted, true)
})
