// Profile, command, --no-open, and cookieFromLaunch security tests for boot.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { EventEmitter } from 'node:events'
import { bootHost, cookieFromLaunch } from '../src/connect/boot.mjs'

function fakeChild(pid = 4242) {
  const child = new EventEmitter()
  child.pid = pid
  child.stdout = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stdout.unref = () => {}
  child.stderr = new EventEmitter()
  child.stderr.setEncoding = () => {}
  child.stderr.unref = () => {}
  child.unref = () => {}
  return child
}

test('the Host writes to a file, not a pipe, so nothing it writes can EPIPE this client', () => {
  let options = null
  bootHost({
    profile: 'web',
    spawnImpl: (_file, _args, opts) => { options = opts; return fakeChild() },
  })
  // A pipe would break the other way round: when this client exits, the read end
  // closes and the Host's next write raises EPIPE inside a process we no longer
  // control. File descriptors shared by both streams leave the Host free to keep
  // writing after we are gone.
  assert.ok(Array.isArray(options.stdio), 'stdio must be an array')
  assert.equal(options.stdio[0], 'ignore')
  assert.equal(typeof options.stdio[1], 'number', 'stdout must be an open file descriptor')
  assert.equal(options.stdio[1], options.stdio[2], 'stdout and stderr share one file')
})

test('a profile name that could reach the shell is refused', () => {
  for (const bad of ['a b', 'x; rm -rf /', 'p|q', '', '../x', undefined, null, 123]) {
    let spawned = false
    assert.throws(
      () => bootHost({ profile: bad, spawnImpl: () => { spawned = true; return fakeChild() } }),
      /profile 名字/,
      JSON.stringify(bad),
    )
    assert.equal(spawned, false)
  }
})

test('an out-of-range port is refused before anything is spawned', () => {
  for (const bad of ['0', '70000', 'abc', '28.5', '', true, false]) {
    let spawned = false
    assert.throws(
      () => bootHost({ profile: 'ok', port: bad, spawnImpl: () => { spawned = true; return fakeChild() } }),
      /1-65535/,
      String(bad),
    )
    assert.equal(spawned, false)
  }
})

test('UT-SEC-06: bootHost rejects shell/cmd metacharacters and control characters in command or DSH_TRAIL_DSH', t => {
  const prev = process.env.DSH_TRAIL_DSH
  t.after(() => {
    if (prev === undefined) delete process.env.DSH_TRAIL_DSH
    else process.env.DSH_TRAIL_DSH = prev
  })

  for (const badCmd of ['dsh & calc', 'dsh|cat', 'dsh"x', "dsh'x", 'dsh>out', '%COMSPEC%', 'dsh;id', 'dsh(1)', 'dsh\nline', 'dsh\x00', '', '   ']) {
    let spawned = false
    assert.throws(
      () => bootHost({ profile: 'ok', command: badCmd, spawnImpl: () => { spawned = true; return fakeChild() } }),
      /无效的启动命令/,
      JSON.stringify(badCmd),
    )
    assert.equal(spawned, false)
  }

  process.env.DSH_TRAIL_DSH = 'dsh & whoami'
  let envSpawned = false
  assert.throws(
    () => bootHost({ profile: 'ok', spawnImpl: () => { envSpawned = true; return fakeChild() } }),
    /无效的启动命令/,
  )
  assert.equal(envSpawned, false)
})

test('UT-SEC-06: bootHost always passes --no-open by default across linux and win32', () => {
  const calls = []
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    return fakeChild()
  }

  bootHost({ profile: 'web', command: 'dsh', platform: 'linux', spawnImpl })
  bootHost({ profile: 'web', port: 2830, command: 'dsh', platform: 'linux', spawnImpl })
  bootHost({ profile: 'web', command: 'C:\\Program Files\\dsh.exe', platform: 'win32', spawnImpl })
  bootHost({ profile: 'web', port: 2830, command: 'C:\\Program Files\\dsh.cmd', platform: 'win32', spawnImpl })

  assert.equal(calls.length, 4)
  assert.deepEqual(calls[0].args, ['--profile', 'web', '--no-open'])
  assert.deepEqual(calls[1].args, ['--profile', 'web', '--port', '2830', '--no-open'])
  assert.equal(calls[2].cmd, 'C:\\Program Files\\dsh.exe')
  assert.deepEqual(calls[2].args, ['--profile', 'web', '--no-open'])
  assert.match(calls[3].cmd, /cmd\.exe$/i)
  assert.equal(calls[3].args[3], '""C:\\Program Files\\dsh.cmd" --profile web --port 2830 --no-open"')
})

test('UT-SEC-07: cookieFromLaunch enforces loopback, protocol, expectedBase, manual redirect, body cancel, and timeout', async () => {
  for (const bad of ['file:///etc/passwd', 'ftp://127.0.0.1/x', 'http://192.168.1.5:2830/?token=a', 'http://example.test/?token=a']) {
    let fetched = false
    await assert.rejects(() => cookieFromLaunch(bad, { fetchImpl: async () => { fetched = true } }))
    assert.equal(fetched, false, bad)
  }

  await assert.rejects(
    () => cookieFromLaunch('http://127.0.0.1:9999/?token=a', {
      expectedBase: 'http://127.0.0.1:2830',
      fetchImpl: async () => { throw new Error('should not fetch') },
    }),
    /origin mismatch/,
  )

  for (const host of ['127.0.0.1:2830', '127.1.2.3:2830', 'localhost:2830', '[::1]:2830']) {
    let seenInit = null
    let cancelled = false
    const cookie = await cookieFromLaunch(`http://${host}/?token=abc`, {
      expectedBase: `http://${host}`,
      fetchImpl: async (_url, init) => {
        seenInit = init
        return {
          headers: { getSetCookie: () => ['other=1', 'dsh-auth-x=v1.a.b; Path=/; HttpOnly'] },
          body: { cancel: async () => { cancelled = true } },
        }
      },
    })
    assert.equal(cookie, 'dsh-auth-x=v1.a.b')
    assert.equal(seenInit.redirect, 'manual')
    assert.equal(cancelled, true)
  }

  let cancelledOnMissing = false
  const missing = await cookieFromLaunch('http://127.0.0.1:2830/?token=abc', {
    fetchImpl: async () => ({
      headers: { getSetCookie: () => [] },
      body: { cancel: async () => { cancelledOnMissing = true } },
    }),
  })
  assert.equal(missing, null)
  assert.equal(cancelledOnMissing, true)

  const hangingServer = http.createServer(() => { /* never replies */ })
  await new Promise(resolve => hangingServer.listen(0, '127.0.0.1', resolve))
  const { port } = hangingServer.address()
  try {
    await assert.rejects(
      () => cookieFromLaunch(`http://127.0.0.1:${port}/?token=abc`, { timeoutMs: 50 }),
      err => err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout|aborted/i.test(err.message),
    )
  } finally {
    hangingServer.closeAllConnections?.()
    await new Promise(resolve => hangingServer.close(resolve))
  }
})

test('bootHost and cookieFromLaunch abort promptly via AbortSignal', async () => {
  const preAborted = new AbortController()
  preAborted.abort()
  let spawned = false
  assert.throws(
    () => bootHost({ profile: 'ok', signal: preAborted.signal, spawnImpl: () => { spawned = true; return fakeChild() } }),
    err => err.name === 'AbortError',
  )
  assert.equal(spawned, false)

  const midCtrl = new AbortController()
  const booted = bootHost({
    profile: 'web',
    command: 'dsh',
    platform: 'linux',
    signal: midCtrl.signal,
    spawnImpl: () => fakeChild(),
  })
  setTimeout(() => midCtrl.abort(), 25)
  const startedAt = Date.now()
  await assert.rejects(
    () => booted.ready('http://127.0.0.1:2830', 10_000, async () => false),
    err => err.name === 'AbortError',
  )
  assert.ok(Date.now() - startedAt < 500, 'ready() must abort promptly instead of sleeping 10s')

  const launchCtrl = new AbortController()
  setTimeout(() => launchCtrl.abort(), 20)
  await assert.rejects(
    () => booted.launchUrl(10_000, launchCtrl.signal),
    err => err.name === 'AbortError',
  )

  await assert.rejects(
    () => cookieFromLaunch('http://127.0.0.1:2830/?token=abc', {
      signal: preAborted.signal,
      fetchImpl: async () => { throw new Error('should not fetch') },
    }),
    err => err.name === 'AbortError',
  )
})
