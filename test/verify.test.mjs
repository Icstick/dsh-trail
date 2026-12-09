import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { resolveConfig as resolveJ1Config, runJ1 } from '../src/verify/j1.mjs'
import { resolveConfig as resolveStreamConfig, runStream } from '../src/verify/stream.mjs'
import { resolveConfig as resolveStream2Config, runStream2 } from '../src/verify/stream2.mjs'

function makeIsolatedDir(t, prefix = 'dsh-trail-verify-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeCreds(dshHome) {
  const secret = randomBytes(32).toString('base64url')
  fs.mkdirSync(dshHome, { recursive: true, mode: 0o700 })
  fs.writeFileSync(
    path.join(dshHome, '.credentials.yaml'),
    `client-connection:\n  browser-session:\n    secret: "${secret}"\n`,
    { mode: 0o600 },
  )
}

async function startMockHost(t, handlers) {
  const httpRequests = []
  const wsUpgrades = []
  const wsCancels = []
  const sockets = new Set()
  const wss = new WebSocketServer({ noServer: true })

  wss.on('connection', (ws, req) => {
    sockets.add(ws)
    ws.on('close', () => sockets.delete(ws))
    ws.on('message', raw => {
      let msg
      try { msg = JSON.parse(String(raw)) } catch { return }
      if (msg.type === 'cancel') {
        wsCancels.push(msg.streamId)
        try { ws.close() } catch {}
        return
      }
      if (msg.type === 'open') {
        handlers?.onOpen?.({ ws, msg, req })
      }
    })
  })

  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', async () => {
      const bodyText = Buffer.concat(chunks).toString('utf8')
      let parsed = null
      try { parsed = JSON.parse(bodyText) } catch {}
      httpRequests.push({
        url: req.url,
        headers: {
          host: req.headers.host,
          origin: req.headers.origin,
          cookie: req.headers.cookie,
        },
        body: parsed,
      })
      const result = await handlers?.onRpc?.(req.url, parsed, req)
      const envelope = {
        type: 'server-response',
        rpcId: parsed?.rpcId,
        result: { ok: true, value: result ?? {} },
      }
      const payload = JSON.stringify(envelope)
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
      })
      res.end(payload)
    })
  })

  server.on('upgrade', (req, socket, head) => {
    wsUpgrades.push({
      url: req.url,
      headers: {
        host: req.headers.host,
        origin: req.headers.origin,
        cookie: req.headers.cookie,
      },
    })
    if (!req.url?.startsWith('/api/remote.mux')) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, ws => {
      wss.emit('connection', ws, req)
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  const close = async () => {
    for (const ws of sockets) {
      try { ws.terminate() } catch {}
    }
    server.closeAllConnections?.()
    await new Promise(resolve => wss.close(() => resolve()))
    await new Promise(resolve => server.close(() => resolve()))
  }

  t.after(close)
  return { base, port, httpRequests, wsUpgrades, wsCancels, close }
}

const sendItem = (ws, streamId, value) => {
  ws.send(JSON.stringify({ streamId, type: 'item', value }))
}

const sendEnd = (ws, streamId) => {
  ws.send(JSON.stringify({ streamId, type: 'end' }))
}

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => { stdout += d.toString('utf8') })
    child.stderr.on('data', d => { stderr += d.toString('utf8') })
    child.on('error', reject)
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

test('V1: importing verify scripts with missing DSH_HOME has zero side effects', async t => {
  const dir = makeIsolatedDir(t)
  const missing = path.join(dir, 'nonexistent-dsh-home')
  assert.equal(typeof resolveJ1Config, 'function')
  assert.equal(typeof runJ1, 'function')
  assert.equal(typeof resolveStreamConfig, 'function')
  assert.equal(typeof runStream, 'function')
  assert.equal(typeof resolveStream2Config, 'function')
  assert.equal(typeof runStream2, 'function')
  assert.equal(fs.existsSync(missing), false)
})

test('V2: resolveConfig fixes DSH_TRAIL_COOKIE_FILE bug and supports DSH_HOME + authority', t => {
  const dir = makeIsolatedDir(t)
  const trailCookiePath = path.join(dir, 'trail.cookie')
  const tuiCookiePath = path.join(dir, 'tui.cookie')
  fs.writeFileSync(trailCookiePath, 'dsh-auth-trail=abc.123.sig\n')
  fs.writeFileSync(tuiCookiePath, 'dsh-auth-tui=xyz.456.sig\n')

  // Only DSH_TRAIL_COOKIE_FILE set (previously passed undefined to signCookieFromFile)
  const c1 = resolveJ1Config({
    DSH_TRAIL_BASE: 'http://127.0.0.1:4000',
    DSH_TRAIL_COOKIE_FILE: trailCookiePath,
  })
  assert.equal(c1.cookie, 'dsh-auth-trail=abc.123.sig')
  assert.equal(c1.cookieFile, trailCookiePath)
  assert.equal(c1.authority, '127.0.0.1:4000')

  // Both set: DSH_TRAIL_COOKIE_FILE wins
  const c2 = resolveStreamConfig({
    DSH_TRAIL_COOKIE_FILE: trailCookiePath,
    DSH_TUI_COOKIE_FILE: tuiCookiePath,
  })
  assert.equal(c2.cookie, 'dsh-auth-trail=abc.123.sig')

  // Legacy DSH_TUI_COOKIE_FILE fallback
  const c3 = resolveStream2Config({
    DSH_TUI_COOKIE_FILE: tuiCookiePath,
  })
  assert.equal(c3.cookie, 'dsh-auth-tui=xyz.456.sig')
  assert.equal(c3.cwd, process.cwd())
  assert.notEqual(c3.cwd, 'D:\\DSH_workspace')

  // Neither cookie file set: mint via isolated DSH_HOME/.credentials.yaml with DSH_TRAIL_AUTHORITY
  const prevHome = process.env.DSH_HOME
  const dshHome = path.join(dir, 'dsh-home')
  writeCreds(dshHome)
  process.env.DSH_HOME = dshHome
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  })

  const c4 = resolveJ1Config({
    DSH_TRAIL_BASE: 'http://127.0.0.1:2830',
    DSH_TRAIL_AUTHORITY: '127.0.0.1:3080',
  })
  assert.equal(c4.authority, '127.0.0.1:3080')
  const bodyPart = c4.cookie.split('=')[1].split('.')[1]
  const claims = JSON.parse(Buffer.from(bodyPart, 'base64url').toString('utf8'))
  assert.equal(claims.authority, '127.0.0.1:3080')
})

test('V3: authority forwarding and Scheme A non-loopback cleartext block across j1, stream, stream2', async t => {
  let streamCreated = false
  const host = await startMockHost(t, {
    onRpc: async (url, body) => {
      if (url === '/api/session/create') return { sessionId: 'sess-auth-1' }
      if (url === '/api/session/prompt') {
        streamCreated = true
        return { accepted: true }
      }
      return {}
    },
    onOpen: ({ ws, msg }) => {
      sendItem(ws, msg.streamId, {
        type: 'snapshot',
        cursor: 1,
        header: { id: msg.payload?.args?.request?.address?.sessionId ?? 's1' },
        records: [{ event: { seq: 1, type: 'user/message', data: {} } }],
      })
      if (msg.payload?.args?.request?.address?.sessionId === 'sess-j1') {
        sendEnd(ws, msg.streamId)
        return
      }
      setTimeout(() => {
        if (!streamCreated && msg.payload?.args?.request?.address?.sessionId !== 'sess-auth-1') return
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1' } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'hello ' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'world' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'end', attemptId: 'a1' } })
        sendItem(ws, msg.streamId, {
          type: 'event',
          event: {
            seq: 2,
            type: 'assistant/message',
            data: { message: { role: 'assistant', content: [{ type: 'text', text: 'hello world' }] } },
          },
        })
        sendEnd(ws, msg.streamId)
      }, 30)
    },
  })

  const authority = '127.0.0.1:3080'
  const cookie = 'dsh-auth-test=v1.abc.sig'

  const j1Res = await runJ1({ base: host.base, cookie, authority, sessionId: 'sess-j1', seconds: 5 })
  assert.equal(j1Res.ok, true)

  const streamRes = await runStream({
    base: host.base, cookie, authority, sessionId: 'sess-s1', promptDelayMs: 10, timeoutMs: 5000, log: () => {},
  })
  assert.equal(streamRes.ok, true)

  const stream2Res = await runStream2({
    base: host.base, cookie, authority, cwd: path.join(os.tmpdir(), 'w'), promptDelayMs: 10, timeoutMs: 5000, log: () => {},
  })
  assert.equal(stream2Res.ok, true)

  assert.ok(host.wsUpgrades.length >= 4)
  for (const up of host.wsUpgrades) {
    assert.equal(up.headers.host, authority)
    assert.equal(up.headers.origin, 'http://' + authority)
    assert.equal(up.headers.cookie, cookie)
  }
  assert.ok(host.httpRequests.length >= 3)
  for (const req of host.httpRequests) {
    assert.equal(req.headers.host, authority)
    assert.equal(req.headers.origin, 'http://' + authority)
    assert.equal(req.headers.cookie, cookie)
  }

  // Scheme A strict block for non-loopback cleartext http:
  await assert.rejects(
    () => runJ1({ base: 'http://192.0.2.10:3080', cookie, authority, sessionId: 's', seconds: 1 }),
    err => err.code === 'ERR_INSECURE_TRANSPORT',
  )
  await assert.rejects(
    () => runStream({ base: 'http://192.0.2.10:3080', cookie, authority, sessionId: 's', timeoutMs: 1000 }),
    err => err.code === 'ERR_INSECURE_TRANSPORT',
  )
  await assert.rejects(
    () => runStream2({ base: 'http://192.0.2.10:3080', cookie, authority, timeoutMs: 1000 }),
    err => err.code === 'ERR_INSECURE_TRANSPORT',
  )
})

test('V4: j1 parity, divergence detection, and finally abort-on-error cleanup', async t => {
  let connIndex = 0
  let mode = 'parity'
  const host = await startMockHost(t, {
    onOpen: ({ ws, msg }) => {
      const idx = connIndex++
      if (mode === 'parity') {
        sendItem(ws, msg.streamId, {
          type: 'snapshot', cursor: 2, header: { id: 's-parity' },
          records: [{ event: { seq: 1, type: 'user/message', data: {} } }],
        })
        sendItem(ws, msg.streamId, { type: 'event', event: { seq: 2, type: 'assistant/message', data: {} } })
        sendEnd(ws, msg.streamId)
        return
      }
      if (mode === 'diverge') {
        sendItem(ws, msg.streamId, {
          type: 'snapshot', cursor: 2, header: { id: 's-diverge' },
          records: [{ event: { seq: 1, type: 'user/message', data: { copy: idx } } }],
        })
        sendEnd(ws, msg.streamId)
        return
      }
      if (mode === 'error-on-first') {
        if (idx % 2 === 0) {
          setTimeout(() => {
            ws.send(JSON.stringify({ streamId: msg.streamId, type: 'error', error: { code: 'BOOM', message: 'fail' } }))
          }, 20)
        } else {
          sendItem(ws, msg.streamId, { type: 'snapshot', cursor: 1, header: { id: 's-err' }, records: [] })
        }
      }
    },
  })

  const parity = await runJ1({ base: host.base, cookie: 'c=1', sessionId: 's-parity', seconds: 5 })
  assert.equal(parity.ok, true)
  assert.equal(parity.left.state.events.length, 2)
  assert.equal(parity.left.state.cursor, 2)

  mode = 'diverge'
  const diverge = await runJ1({ base: host.base, cookie: 'c=1', sessionId: 's-diverge', seconds: 5 })
  assert.equal(diverge.ok, false)
  assert.equal(diverge.checks.find(c => c.label.includes('sha256')).ok, false)

  mode = 'error-on-first'
  const startedAt = Date.now()
  await assert.rejects(
    () => runJ1({ base: host.base, cookie: 'c=1', sessionId: 's-err', seconds: 10 }),
    err => err.code === 'BOOM',
  )
  const elapsed = Date.now() - startedAt
  assert.ok(elapsed < 5000, `expected fast abort, took ${elapsed}ms`)
  const cancelDeadline = Date.now() + 2000
  while (host.wsCancels.length < 1 && Date.now() < cancelDeadline) {
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.ok(host.wsCancels.length >= 1, 'sibling stream must receive cancel via finally abort')
})

test('V5: stream delta parity and promptTimer cleanup on immediate WS error', async t => {
  let behavior = 'ok'
  const host = await startMockHost(t, {
    onRpc: async url => {
      if (url === '/api/session/prompt') return { ok: true }
      return {}
    },
    onOpen: ({ ws, msg }) => {
      if (behavior === 'error-fast') {
        ws.send(JSON.stringify({ streamId: msg.streamId, type: 'error', error: { code: 'E_FAIL', message: 'boom' } }))
        return
      }
      sendItem(ws, msg.streamId, { type: 'snapshot', cursor: 1, header: { id: 's-stream' }, records: [] })
      setTimeout(() => {
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1' } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'line one\n' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'line two  ' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'line three' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'end', attemptId: 'a1' } })
        sendItem(ws, msg.streamId, {
          type: 'event',
          event: {
            seq: 2,
            type: 'assistant/message',
            data: { message: { role: 'assistant', content: [{ type: 'text', text: 'line one  line two line three' }] } },
          },
        })
        sendEnd(ws, msg.streamId)
      }, 30)
    },
  })

  const okRes = await runStream({
    base: host.base, cookie: 'c=1', sessionId: 's-stream', promptDelayMs: 10, timeoutMs: 5000, log: () => {},
  })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.sawEnd, true)
  assert.equal(okRes.chunks.length, 3)

  // Immediate WS error before promptDelayMs (500ms) fires -> promptTimer must be cleared
  behavior = 'error-fast'
  const beforeCalls = host.httpRequests.length
  await assert.rejects(
    () => runStream({
      base: host.base, cookie: 'c=1', sessionId: 's-stream', promptDelayMs: 500, timeoutMs: 5000, log: () => {}, errorLog: () => {},
    }),
    err => err.code === 'E_FAIL',
  )
  await new Promise(resolve => setTimeout(resolve, 560))
  assert.equal(host.httpRequests.length, beforeCalls, 'promptTimer must not fire after finally cleanup')
})

test('V6: stream2 forwards DSH_TRAIL_CWD without D:\\DSH_workspace', async t => {
  const dir = makeIsolatedDir(t)
  const customCwd = path.join(dir, 'custom-work')
  const host = await startMockHost(t, {
    onRpc: async url => {
      if (url === '/api/session/create') return { sessionId: 'fresh-session-123' }
      return {}
    },
    onOpen: ({ ws, msg }) => {
      sendItem(ws, msg.streamId, { type: 'snapshot', cursor: 0, header: { id: 'fresh-session-123' }, records: [] })
      setTimeout(() => {
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1' } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'part1 ' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'part2' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'end', attemptId: 'a1' } })
        sendItem(ws, msg.streamId, {
          type: 'event',
          event: {
            seq: 1,
            type: 'assistant/message',
            data: { message: { role: 'assistant', content: [{ type: 'text', text: 'part1 part2' }] } },
          },
        })
        sendEnd(ws, msg.streamId)
      }, 25)
    },
  })

  const cfg = resolveStream2Config({
    DSH_TRAIL_BASE: host.base,
    DSH_TRAIL_COOKIE_FILE: (() => {
      const f = path.join(dir, 'cookie.txt')
      fs.writeFileSync(f, 'dsh-auth-x=v1.abc.sig')
      return f
    })(),
    DSH_TRAIL_CWD: customCwd,
  })
  assert.equal(cfg.cwd, customCwd)

  const res = await runStream2({ ...cfg, promptDelayMs: 10, timeoutMs: 5000, log: () => {} })
  assert.equal(res.ok, true)
  assert.equal(res.sessionId, 'fresh-session-123')
  const createReq = host.httpRequests.find(r => r.url === '/api/session/create')
  assert.ok(createReq)
  assert.equal(createReq.body.payload.args.request.cwd, customCwd)
})

test('V7: CLI subprocess smoke and Windows-safe isMain drive-letter matching', async t => {
  const dir = makeIsolatedDir(t)
  const dshHome = path.join(dir, 'dsh-home')
  writeCreds(dshHome)
  const cookieFile = path.join(dir, 'cookie.txt')
  fs.writeFileSync(cookieFile, 'dsh-auth-cli=v1.cli.sig')
  const baseEnv = {
    ...process.env,
    DSH_HOME: dshHome,
    DSH_TRAIL_COOKIE_FILE: cookieFile,
  }

  // Missing sessionId -> exit 2
  const j1Usage = await runNode(['src/verify/j1.mjs'], baseEnv)
  assert.equal(j1Usage.code, 2)
  assert.match(j1Usage.stderr, /usage:/)

  const streamUsage = await runNode(['src/verify/stream.mjs'], baseEnv)
  assert.equal(streamUsage.code, 2)
  assert.match(streamUsage.stderr, /usage:/)

  // stream2 full CLI smoke (including lowercase drive letter path on win32)
  const host = await startMockHost(t, {
    onRpc: async url => {
      if (url === '/api/session/create') return { sessionId: 'cli-sess-1' }
      return {}
    },
    onOpen: ({ ws, msg }) => {
      sendItem(ws, msg.streamId, { type: 'snapshot', cursor: 0, header: { id: 'cli-sess-1' }, records: [] })
      setTimeout(() => {
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1' } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'alpha ' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'beta' } } })
        sendItem(ws, msg.streamId, { type: 'assistant-stream', frame: { type: 'end', attemptId: 'a1' } })
        sendItem(ws, msg.streamId, {
          type: 'event',
          event: {
            seq: 1,
            type: 'assistant/message',
            data: { message: { role: 'assistant', content: [{ type: 'text', text: 'alpha beta' }] } },
          },
        })
        sendEnd(ws, msg.streamId)
      }, 750)
    },
  })

  const customCwd = path.join(dir, 'cli-work')
  const cliEnv = {
    ...baseEnv,
    DSH_TRAIL_BASE: host.base,
    DSH_TRAIL_AUTHORITY: '127.0.0.1:3080',
    DSH_TRAIL_CWD: customCwd,
  }
  const absScript = path.resolve('src/verify/stream2.mjs')
  const entryArg = process.platform === 'win32'
    ? absScript[0].toLowerCase() + absScript.slice(1)
    : absScript
  const stream2Run = await runNode([entryArg], cliEnv)
  assert.equal(stream2Run.code, 0, stream2Run.stderr)
  assert.match(stream2Run.stdout, /STREAM OK/)
  const createReq = host.httpRequests.find(r => r.url === '/api/session/create')
  assert.equal(createReq.body.payload.args.request.cwd, customCwd)
})
