// Finding the Host without being told where it is. Two things can go wrong: miss
// it (a user-visible annoyance) or hit the wrong thing (a security problem), so
// most of these tests are about what the probe refuses to touch.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { listenerPorts, looksLikeHost, probeCandidates, DOCUMENTED_PORTS } from '../src/connect/probe.mjs'

const windowsRun = (netstat, tasks) => (cmd) => {
  if (cmd === 'netstat') return netstat
  if (cmd === 'tasklist') return tasks
  throw new Error('unexpected ' + cmd)
}

test('only ports owned by a Host-like process are considered', () => {
  const netstat = [
    '  TCP    127.0.0.1:63977        0.0.0.0:0              LISTENING       17520',
    '  TCP    127.0.0.1:54204        0.0.0.0:0              LISTENING       20088',
    '  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4',
    '  TCP    127.0.0.1:8799         0.0.0.0:0              LISTENING       9001',
  ].join('\r\n')
  const tasks = [
    '"DeepSeek Harness.exe","17520","Console","1","300,000 K"',
    '"language_server.exe","20088","Console","1","200,000 K"',
    '"System","4","Services","0","100 K"',
    '"node.exe","9001","Console","1","50,000 K"',
  ].join('\r\n')
  const ports = listenerPorts({ platform: 'win32', run: windowsRun(netstat, tasks) })
  // The language server answers 401 "unauthorized" just like a Host; it is exactly
  // the kind of stranger this filter exists to keep out.
  assert.deepEqual(ports, [8799, 63977])
})

test('privileged ports and non-loopback listeners are dropped', () => {
  const netstat = [
    '  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       100',
    '  TCP    192.168.1.5:9000       0.0.0.0:0              LISTENING       9001',
    '  TCP    127.0.0.1:9001         0.0.0.0:0              LISTENING       9001',
  ].join('\n')
  const tasks = '"node.exe","100","x","0","1 K"\r\n"node.exe","9001","x","0","1 K"'
  assert.deepEqual(listenerPorts({ platform: 'win32', run: windowsRun(netstat, tasks) }), [9001])
})

test('the Linux probe reads the owning process from ss', () => {
  const ss = [
    'LISTEN 0      128    127.0.0.1:3080   0.0.0.0:*    users:(("node",pid=4242,fd=20))',
    'LISTEN 0      128    127.0.0.1:5432   0.0.0.0:*    users:(("postgres",pid=777,fd=5))',
    'LISTEN 0      128        [::1]:8080      [::]:*    users:(("node",pid=4243,fd=21))',
  ].join('\n')
  const ports = listenerPorts({ platform: 'linux', run: () => ss })
  assert.deepEqual(ports, [3080, 8080])
})

test('the macOS probe parses lsof TCP LISTEN output and handles missing lsof', () => {
  const lsof = [
    'COMMAND         PID   USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
    'node          12345   user   21u  IPv4 0x1234567890abcdef      0t0  TCP 127.0.0.1:2830 (LISTEN)',
    'dsh           12346   user   22u  IPv4 0x1234567890abcdef      0t0  TCP *:38080 (LISTEN)',
    'DeepSeek\\x20  12347   user   23u  IPv6 0x1234567890abcdef      0t0  TCP [::1]:19387 (LISTEN)',
    'DeepSeek\\x20Ha 12348 user   24u  IPv4 0x1234567890abcdef      0t0  TCP 127.0.0.1:19387 (LISTEN)',
    'postgres      12349   user   25u  IPv4 0x1234567890abcdef      0t0  TCP 127.0.0.1:5432 (LISTEN)',
    'rapportd      12350   user   26u  IPv4 0x1234567890abcdef      0t0  TCP 127.0.0.1:50000 (LISTEN)',
    'node          12351   user   27u  IPv4 0x1234567890abcdef      0t0  TCP 192.168.1.5:9000 (LISTEN)',
    'node          12352   user   28u  IPv4 0x1234567890abcdef      0t0  TCP 127.0.0.1:80 (LISTEN)',
  ].join('\n')
  assert.deepEqual(listenerPorts({ platform: 'darwin', run: () => lsof }), [2830, 19387, 38080])
  assert.deepEqual(listenerPorts({ platform: 'darwin', run: () => { throw new Error('no lsof') } }), [])
})

test('a missing tool yields no candidates instead of throwing', () => {
  assert.deepEqual(listenerPorts({ platform: 'linux', run: () => { throw new Error('no ss') } }), [])
})

const fakeFetch = (status, body) => async () => ({ status, text: async () => body })

test('a Host is recognised by 401 plus its exact body', async () => {
  assert.equal(await looksLikeHost('http://127.0.0.1:1', { fetchImpl: fakeFetch(401, 'unauthorized\n') }), true)
  assert.equal(await looksLikeHost('http://127.0.0.1:1', { fetchImpl: fakeFetch(401, 'Unauthorized: need token') }), false)
  assert.equal(await looksLikeHost('http://127.0.0.1:1', { fetchImpl: fakeFetch(404, 'unauthorized') }), false)
  assert.equal(await looksLikeHost('http://127.0.0.1:1', { fetchImpl: async () => { throw new Error('refused') } }), false)
})

test('UT-SEC-07: looksLikeHost rejects non-loopback targets and disables redirects', async () => {
  let fetched = false
  assert.equal(
    await looksLikeHost('http://192.168.1.10:2830', { fetchImpl: async () => { fetched = true; return { status: 401 } } }),
    false,
  )
  assert.equal(fetched, false)

  let targetHits = 0
  const targetServer = http.createServer((_req, res) => {
    targetHits += 1
    res.writeHead(401)
    res.end('unauthorized')
  })
  await new Promise(resolve => targetServer.listen(0, '127.0.0.1', resolve))
  const targetPort = targetServer.address().port

  const redirectServer = http.createServer((_req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/api/session/list` })
    res.end()
  })
  await new Promise(resolve => redirectServer.listen(0, '127.0.0.1', resolve))
  const redirectPort = redirectServer.address().port

  try {
    assert.equal(await looksLikeHost(`http://127.0.0.1:${redirectPort}`), false)
    assert.equal(targetHits, 0)
  } finally {
    targetServer.closeAllConnections?.()
    redirectServer.closeAllConnections?.()
    await new Promise(resolve => targetServer.close(resolve))
    await new Promise(resolve => redirectServer.close(resolve))
  }
})

test('UT-SEC-09: looksLikeHost enforces 1024-byte cap via content-length and streaming reader', async () => {
  let clCancelled = false
  assert.equal(
    await looksLikeHost('http://127.0.0.1:1', {
      fetchImpl: async () => ({
        status: 401,
        headers: new Headers({ 'content-length': '2048' }),
        body: {
          cancel: async () => { clCancelled = true },
          getReader: () => { throw new Error('should not read body when content-length > maxBytes') },
        },
      }),
    }),
    false,
  )
  assert.equal(clCancelled, true)

  let streamCancelled = false
  const bigStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(600))
      controller.enqueue(new Uint8Array(600))
      controller.enqueue(new Uint8Array(600))
      controller.close()
    },
    cancel() { streamCancelled = true },
  })
  assert.equal(
    await looksLikeHost('http://127.0.0.1:1', {
      fetchImpl: async () => ({ status: 401, headers: new Headers(), body: bigStream }),
    }),
    false,
  )
  assert.equal(streamCancelled, true)

  const okStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('unauthorized\n'))
      controller.close()
    },
  })
  assert.equal(
    await looksLikeHost('http://127.0.0.1:1', {
      fetchImpl: async () => ({ status: 401, headers: new Headers(), body: okStream }),
    }),
    true,
  )

  const floodServer = http.createServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'text/plain' })
    res.end('unauthorized' + ' '.repeat(2048))
  })
  await new Promise(resolve => floodServer.listen(0, '127.0.0.1', resolve))
  const { port } = floodServer.address()
  try {
    assert.equal(await looksLikeHost(`http://127.0.0.1:${port}`), false)
  } finally {
    floodServer.closeAllConnections?.()
    await new Promise(resolve => floodServer.close(resolve))
  }
})

test('candidates are probed in waves and stop at the first Host', async () => {
  const seen = []
  const fetchImpl = url => {
    seen.push(url.port)
    const hit = url.port === '3'
    return Promise.resolve({ status: hit ? 401 : 404, text: async () => (hit ? 'unauthorized' : 'no') })
  }
  const found = await probeCandidates(['http://127.0.0.1:1', 'http://127.0.0.1:2', 'http://127.0.0.1:3', 'http://127.0.0.1:4'], { fetchImpl })
  assert.equal(found, 'http://127.0.0.1:3')
  // Sorted by wave: the fourth candidate is in the same wave as the hit, the
  // first wave still had to be asked.
  assert.deepEqual(seen, ['1', '2', '3', '4'])
})

test('the documented ports are what the probe tries first', () => {
  assert.deepEqual(DOCUMENTED_PORTS, [3080, 2830, 19387, 38080])
})
