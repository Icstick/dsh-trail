// Defensive transport policy, bounding, signal, and envelope tests for rpc.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRpc, assertTransportPolicy, isLoopbackHost } from '../src/connect/rpc.mjs'

const execFileAsync = promisify(execFile)

async function startServer(handler, host = '127.0.0.1') {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, host, resolve))
  const { port } = server.address()
  const baseHost = host.includes(':') ? `[${host}]` : host
  return {
    port,
    base: `http://${baseHost}:${port}`,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

test('a Host that never answers times out instead of hanging', async () => {
  const srv = await startServer(() => { /* deliberately never responds */ })
  try {
    const rpc = createRpc({ base: srv.base, cookie: 'dsh=x', timeoutMs: 80 })
    await assert.rejects(() => rpc('session/list', { _request: {} }), /80ms 内没有回应/)
  } finally {
    await srv.close()
  }
})

test('UT-SEC-02: isLoopbackHost accepts loopback variants and rejects non-loopback hosts', () => {
  for (const ok of ['localhost', 'LOCALHOST', 'localhost.', '::1', '[::1]', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001', '127.0.0.1', '127.0.0.0', '127.255.255.255', '127.1.2.3']) {
    assert.equal(isLoopbackHost(ok), true, ok)
  }
  for (const bad of ['', null, undefined, '0.0.0.0', '::', '192.168.1.10', '10.0.0.1', '172.16.0.1', '100.64.0.5', '127.0.0.256', '128.0.0.1', 'example.test', 'sub.localhost']) {
    assert.equal(isLoopbackHost(bad), false, String(bad))
  }
})

test('UT-SEC-02: assertTransportPolicy enforces Scheme A and rejects unsupported protocols', () => {
  for (const ok of ['http://127.0.0.1:2830', 'http://127.1.2.3:2830', 'http://localhost:2830', 'http://[::1]:2830', 'http://[0:0:0:0:0:0:0:1]:2830', 'https://example.test', 'wss://example.test']) {
    const policy = assertTransportPolicy(ok)
    assert.equal(policy.warning, null, ok)
    assert.equal(policy.insecureAllowed, false, ok)
  }

  for (const badProto of ['ftp://127.0.0.1:21', 'file:///etc/passwd']) {
    assert.throws(() => assertTransportPolicy(badProto), err => err.code === 'ERR_UNSUPPORTED_PROTOCOL')
  }
  assert.throws(() => createRpc({ base: 'ws://127.0.0.1:2830', cookie: 'x' }), err => err.code === 'ERR_UNSUPPORTED_PROTOCOL')

  for (const blocked of ['http://192.0.2.10:3080', 'http://192.168.1.10:3080', 'http://100.64.0.5:3080', 'ws://192.168.1.10:3080', 'ws://100.64.0.5:3080']) {
    assert.throws(
      () => assertTransportPolicy(blocked),
      err => err.code === 'ERR_INSECURE_TRANSPORT'
        && err.message.includes('~/.dsh-trail/config.toml')
        && err.message.includes('[[hosts]]')
        && err.message.includes('allow_insecure = true')
        && err.message.includes('ssh')
        && err.message.includes('https:'),
      blocked,
    )
  }

  const allowed = assertTransportPolicy('http://192.0.2.10:3080', { allowInsecure: true })
  assert.equal(allowed.insecureAllowed, true)
  assert.equal(allowed.loopback, false)
  assert.equal(typeof allowed.warning, 'string')
  assert.ok(allowed.warning.length > 0)
})

test('UT-SEC-02: createRpc blocks non-loopback cleartext before network and emits warning when allowInsecure=true', () => {
  for (const blocked of ['http://192.0.2.10:3080', 'http://192.168.1.10:3080', 'http://100.64.0.5:3080']) {
    assert.throws(() => createRpc({ base: blocked, cookie: 'dsh=secret' }), err => err.code === 'ERR_INSECURE_TRANSPORT')
  }

  const warnings = []
  const rpc = createRpc({
    base: 'http://192.0.2.10:3080',
    cookie: 'dsh=secret',
    allowInsecure: true,
    onWarning: msg => warnings.push(msg),
  })
  assert.equal(typeof rpc, 'function')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /allow_insecure = true/)
})

test('UT-SEC-09: createRpc supports positional signature, authority/origin headers, and optional cookie', async () => {
  let seenHeaders = null
  const srv = await startServer((req, res) => {
    seenHeaders = req.headers
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value: { hello: 'world' } } }))
  })
  try {
    const rpcPos = createRpc(srv.base, 'dsh=pos', { authority: '127.0.0.1:3080', timeoutMs: 500 })
    const res1 = await rpcPos('session/list', {})
    assert.deepEqual(res1, { hello: 'world' })
    assert.equal(seenHeaders.host, '127.0.0.1:3080')
    assert.equal(seenHeaders.origin, 'http://127.0.0.1:3080')
    assert.equal(seenHeaders.cookie, 'dsh=pos')

    const rpcNoCookie = createRpc({ base: srv.base, timeoutMs: 500 })
    await rpcNoCookie('session/list', {})
    assert.equal('cookie' in seenHeaders, false)
  } finally {
    await srv.close()
  }
})

test('UT-SEC-09: createRpc rejects invalid numeric options and enforces maxResponseBytes across multi-byte UTF-8', async () => {
  assert.throws(() => createRpc({ base: 'http://127.0.0.1:2830', timeoutMs: 0 }), RangeError)
  assert.throws(() => createRpc({ base: 'http://127.0.0.1:2830', maxResponseBytes: -1 }), RangeError)

  const srv = await startServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write('{"type":"server-response","result":{"ok":true,"value":"')
    res.write(Buffer.from('中'.repeat(500))) // 1500 bytes
    res.end('"}}')
  })
  try {
    const rpc = createRpc({ base: srv.base, cookie: 'dsh=x', maxResponseBytes: 1024, timeoutMs: 500 })
    await assert.rejects(() => rpc('session/list', {}), err => err.code === 'ERR_RESPONSE_TOO_LARGE')
  } finally {
    await srv.close()
  }
})

test('UT-SEC-09: createRpc combines caller signal with timeoutMs without misattributing abort vs timeout', async () => {
  const srv = await startServer(() => { /* never replies */ })
  try {
    const rpc = createRpc({ base: srv.base, cookie: 'dsh=x', timeoutMs: 250 })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 20)
    await assert.rejects(
      () => rpc('session/list', {}, controller.signal),
      err => err.name === 'AbortError' && !/没有回应/.test(err.message),
    )

    const idleSignal = new AbortController().signal
    await assert.rejects(
      () => rpc('session/list', {}, idleSignal),
      /250ms 内没有回应/,
    )
  } finally {
    await srv.close()
  }
})

test('UT-SEC-09: createRpc handles premature stream close and validates envelope & result shape', async () => {
  let mode = 'premature'
  const srv = await startServer((_req, res) => {
    if (mode === 'premature') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"type":"server-response"')
      res.socket.destroy()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    if (mode === 'null') res.end('null')
    else if (mode === 'wrong-type') res.end(JSON.stringify({ type: 'other' }))
    else if (mode === 'null-result') res.end(JSON.stringify({ type: 'server-response', result: null }))
    else if (mode === 'missing-error') res.end(JSON.stringify({ type: 'server-response', result: { ok: false } }))
  })
  try {
    const rpc = createRpc({ base: srv.base, cookie: 'dsh=x', timeoutMs: 500 })
    await assert.rejects(() => rpc('m', {}), /closed prematurely|socket hang up|ECONNRESET/i)

    mode = 'null'
    await assert.rejects(() => rpc('m', {}), /unexpected envelope/)

    mode = 'wrong-type'
    await assert.rejects(() => rpc('m', {}), /unexpected envelope/)

    mode = 'null-result'
    await assert.rejects(() => rpc('m', {}), /invalid server-response result/)

    mode = 'missing-error'
    await assert.rejects(() => rpc('m', {}), err => err.code === 'UNKNOWN' && /UNKNOWN/.test(err.message))
  } finally {
    await srv.close()
  }
})

test('createRpc succeeds on IPv6 loopback http://[::1]:port when HTTP_PROXY and NO_PROXY=::1 are set', async () => {
  const seen = []
  let proxyHits = 0
  const srv = await startServer((req, res) => {
    seen.push({
      host: req.headers.host,
      origin: req.headers.origin,
      cookie: req.headers.cookie,
    })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value: { ipv6: true } } }))
  }, '::1')
  const proxy = await startServer((_req, res) => {
    proxyHits += 1
    res.writeHead(502, { 'content-type': 'text/plain' })
    res.end('unexpected proxy hit')
  }, '127.0.0.1')

  const savedProxyEnv = Object.keys(process.env)
    .filter(k => /^(?:http|no)_proxy$/i.test(k))
    .map(k => [k, process.env[k]])

  try {
    for (const [k] of savedProxyEnv) delete process.env[k]
    process.env.HTTP_PROXY = proxy.base
    process.env.NO_PROXY = '::1'

    const rpc = createRpc({ base: srv.base, cookie: 'dsh=ipv6', timeoutMs: 1000 })
    const res1 = await rpc('session/list', {})
    assert.deepEqual(res1, { ipv6: true })

    const rpcAuth = createRpc({
      base: srv.base,
      cookie: 'dsh=tun',
      authority: '127.0.0.1:3080',
      timeoutMs: 1000,
    })
    const res2 = await rpcAuth('session/list', {})
    assert.deepEqual(res2, { ipv6: true })

    // Also exercise a fresh Node process with NODE_USE_ENV_PROXY=1 so Node 24's
    // HTTP_PROXY/NO_PROXY matcher is verified even if the parent runner omitted it.
    const rpcModuleUrl = new URL('../src/connect/rpc.mjs', import.meta.url).href
    const script = [
      `import { createRpc } from ${JSON.stringify(rpcModuleUrl)};`,
      `const rpc = createRpc({ base: ${JSON.stringify(srv.base)}, cookie: 'dsh=sub', timeoutMs: 1000 });`,
      `const out = await rpc('session/list', {});`,
      `console.log(JSON.stringify(out));`,
    ].join('\n')
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        env: {
          ...process.env,
          NODE_USE_ENV_PROXY: '1',
          HTTP_PROXY: proxy.base,
          NO_PROXY: '::1',
        },
        timeout: 5000,
      },
    )
    assert.deepEqual(JSON.parse(stdout.trim()), { ipv6: true })

    assert.equal(proxyHits, 0)
    assert.equal(seen.length, 3)
    assert.equal(seen[0].host, `[::1]:${srv.port}`)
    assert.equal(seen[0].origin, `http://[::1]:${srv.port}`)
    assert.equal(seen[0].cookie, 'dsh=ipv6')
    assert.equal(seen[1].host, '127.0.0.1:3080')
    assert.equal(seen[1].origin, 'http://127.0.0.1:3080')
    assert.equal(seen[1].cookie, 'dsh=tun')
    assert.equal(seen[2].host, `[::1]:${srv.port}`)
    assert.equal(seen[2].origin, `http://[::1]:${srv.port}`)
    assert.equal(seen[2].cookie, 'dsh=sub')
  } finally {
    for (const k of Object.keys(process.env)) {
      if (/^(?:http|no)_proxy$/i.test(k)) delete process.env[k]
    }
    for (const [k, v] of savedProxyEnv) {
      if (v !== undefined) process.env[k] = v
    }
    await proxy.close()
    await srv.close()
  }
})
