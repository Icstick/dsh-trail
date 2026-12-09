// The pid file, lock file, and local control endpoint are how a terminal-less
// daemon is coordinated without risking PID-reuse kills on unrelated processes.
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  pidFile,
  lockFile,
  readPid,
  writePid,
  clearPid,
  looksLikeServe,
  describeProcess,
  acquireServeLock,
  controlEndpointFor,
  startControlServer,
  queryControlServer,
  ensurePrivateDir,
} from '../src/daemon/service.mjs'
import { isServeLockHeld, lockFile as lockFileDirect } from '../src/daemon/lock.mjs'
import { startControlServer as startControlServerDirect, controlEndpointFor as controlEndpointForDirect } from '../src/daemon/ipc.mjs'
import { pidFile as pidFileDirect, readPid as readPidDirect } from '../src/daemon/pid.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-serve-pid-'))

test('a pid record round-trips', () => {
  const file = pidFile(tmp())
  writePid(file, { pid: 4321, at: 100, sessions: ['session-a'] })
  assert.deepEqual(readPid(file), { pid: 4321, at: 100, sessions: ['session-a'] })
})

test('a bare number from an older version still reads', () => {
  const file = pidFile(tmp())
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '9876\n')
  assert.deepEqual(readPid(file), { pid: 9876, sessions: [] })
})

test('a missing or garbled pid file reads as nothing', () => {
  const dir = tmp()
  assert.equal(readPid(pidFile(dir)), null)
  const file = pidFile(dir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'not a pid')
  assert.equal(readPid(file), null)
})

test('clearing twice is not an error', () => {
  const dir = tmp()
  const file = pidFile(dir)
  writePid(file, { pid: 1, sessions: [] })
  assert.equal(clearPid(file), true)
  assert.equal(clearPid(file), false)
  assert.equal(readPid(file), null)
})

test('UT-SEC-05: clearPid with expected pid/nonce only deletes when both match', () => {
  const dir = tmp()
  const file = pidFile(dir)
  writePid(file, { pid: 4321, nonce: 'nonce-1', sessions: ['s1'] })

  assert.equal(clearPid(file, { pid: 9999, nonce: 'nonce-1' }), false)
  assert.notEqual(readPid(file), null)

  assert.equal(clearPid(file, { pid: 4321, nonce: 'wrong' }), false)
  assert.notEqual(readPid(file), null)

  assert.equal(clearPid(file, { pid: 4321, nonce: 'nonce-1' }), true)
  assert.equal(readPid(file), null)

  // clearPid(file, null) must behave like omitted expected without throwing TypeError
  writePid(file, { pid: 4321, nonce: 'nonce-2', sessions: [] })
  assert.equal(clearPid(file, null), true)
  assert.equal(readPid(file), null)
  assert.equal(clearPid(file, null), false)
})

test('UT-SEC-04: win32 node.exe never matches looksLikeServe and spawns nothing', () => {
  let called = false
  const onWindows = { platform: 'win32', run: () => { called = true; return '"node.exe","1234","Console","1","100,000 K"' } }
  assert.equal(looksLikeServe(1234, onWindows), false)
  assert.equal(describeProcess(1234, onWindows), '')
  assert.equal(called, false)
  const stranger = { platform: 'win32', run: () => '"explorer.exe","1234","Console","1","100,000 K"' }
  assert.equal(looksLikeServe(1234, stranger), false)
})

test('a pid that the OS no longer has is not ours', () => {
  assert.equal(looksLikeServe(999999, { platform: 'win32', run: () => '"No tasks are running which match the specified criteria."' }), false)
  assert.equal(looksLikeServe(999999, { platform: 'linux', run: () => '' }), false)
})

test('describeProcess returns nothing when the lookup throws', () => {
  assert.equal(describeProcess(1, { platform: 'linux', run: () => { throw new Error('nope') } }), '')
  assert.equal(describeProcess(-1, { platform: 'linux', run: () => 'node serve' }), '')
})

test('a command line with serve in it is ours, another dsh-trail verb or foreign binary is not', () => {
  const linux = text => ({ platform: 'linux', run: () => text })
  const serve = '/usr/bin/node /home/ubuntu/dsh-trail/src/main.mjs serve --session abc'
  assert.equal(looksLikeServe(1234, linux(serve)), true)
  const seaServe = '/usr/local/bin/dsh-trail serve --session abc'
  assert.equal(looksLikeServe(1234, linux(seaServe)), true)
  const list = '/usr/bin/node /home/ubuntu/dsh-trail/src/main.mjs list'
  assert.equal(looksLikeServe(1234, linux(list)), false)
  const otherRuntime = '/usr/bin/python3 worker.py serve'
  assert.equal(looksLikeServe(1234, linux(otherRuntime)), false)
  const customExec = '/opt/custom/my-trail serve --session s1'
  assert.equal(looksLikeServe(1234, { ...linux(customExec), execPath: '/opt/custom/my-trail' }), true)
})

test('UT-SEC-04: darwin uses ps -p <pid> -o command=', () => {
  const calls = []
  const darwin = text => ({
    platform: 'darwin',
    run: (cmd, args) => { calls.push([cmd, args]); return text },
  })
  assert.equal(looksLikeServe(42, darwin('/usr/local/bin/dsh-trail serve --session s1\n')), true)
  assert.deepEqual(calls[0], ['ps', ['-p', '42', '-o', 'command=']])
  assert.equal(looksLikeServe(42, darwin('/usr/local/bin/node src/main.mjs list\n')), false)
})

test('UT-SEC-05: acquireServeLock enforces exclusive ownership, token-checked release, and stale cleanup', () => {
  const dir = tmp()
  const lock = lockFile(dir)

  const held = acquireServeLock(lock, { endpoint: 'pipe-1' })
  assert.equal(held.pid, process.pid)
  assert.ok(held.token)

  assert.throws(() => acquireServeLock(lock), err => err?.code === 'ELOCKED')

  held.release()
  held.release() // idempotent
  assert.equal(fs.existsSync(lock), false)

  // Stale lock with dead PID is automatically reclaimed
  fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, token: 'dead-token', at: 1 }))
  const reacquired = acquireServeLock(lock, { isAlive: () => false })
  assert.equal(reacquired.pid, process.pid)

  // Tampered token on disk prevents release() from unlinking someone else's lock
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'other-token', at: Date.now() }))
  reacquired.release()
  assert.equal(fs.existsSync(lock), true)
  fs.unlinkSync(lock)
})

test('UT-SEC-05: acquireServeLock respects staleGraceMs for empty initializing lock', () => {
  const dir = tmp()
  const lock = lockFile(dir)
  fs.writeFileSync(lock, '')

  assert.throws(() => acquireServeLock(lock, { staleGraceMs: 60_000 }), err => err?.code === 'ELOCKED')

  const old = new Date(Date.now() - 5000)
  fs.utimesSync(lock, old, old)
  const acquired = acquireServeLock(lock, { staleGraceMs: 1000 })
  acquired.release()
})

test('UT-SEC-05: controlEndpointFor formats Windows named pipe and POSIX UDS with 100-byte fallback', () => {
  const win1 = controlEndpointFor('C:\\Users\\Alice\\Cache', { platform: 'win32' })
  const win2 = controlEndpointFor('c:\\users\\alice\\cache', { platform: 'win32' })
  assert.match(win1, /^\\\\\.\\pipe\\dsh-trail-serve-[0-9a-f]{16}$/)
  assert.equal(win1, win2)

  const shortPosix = controlEndpointFor('/tmp/dsh', { platform: 'linux', tmpdir: '/tmp', uid: 1000 })
  assert.equal(shortPosix, '/tmp/dsh/serve.sock')

  const longCache = '/tmp/' + 'a'.repeat(110) + '/cache'
  const fallbackPosix = controlEndpointFor(longCache, { platform: 'linux', tmpdir: '/tmp', uid: 1000 })
  assert.ok(Buffer.byteLength(fallbackPosix, 'utf8') <= 100)
  assert.match(fallbackPosix, /^\/tmp\/dsh-trail-1000\/serve-[0-9a-f]{16}\.sock$/)
})

test('UT-SEC-05: control server authenticates nonce, serves status/stop, and drops oversized payloads', async () => {
  const dir = tmp()
  const endpoint = controlEndpointFor(dir)
  const nonce = crypto.randomBytes(16).toString('hex')
  let stopped = false

  const server = await startControlServer({
    endpoint,
    nonce,
    getStatus: () => ({ pid: process.pid, sessions: ['s1'] }),
    onStop: () => { stopped = true },
    idleTimeoutMs: 500,
  })

  try {
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(endpoint).mode & 0o777, 0o600)
    }

    const bad = await queryControlServer({ endpoint, nonce: 'wrong-nonce', action: 'status' })
    assert.deepEqual(bad, { ok: false, error: 'unauthorized' })

    const badStop = await queryControlServer({ endpoint, nonce: 'wrong-nonce', action: 'stop' })
    assert.deepEqual(badStop, { ok: false, error: 'unauthorized' })
    assert.equal(stopped, false)

    const unknown = await queryControlServer({ endpoint, nonce, action: 'delete-all' })
    assert.deepEqual(unknown, { ok: false, error: 'unknown_action' })

    const status = await queryControlServer({ endpoint, nonce, action: 'status' })
    assert.equal(status.ok, true)
    assert.deepEqual(status.status, { pid: process.pid, sessions: ['s1'] })

    // Oversized frame (> 8192 bytes) is destroyed cleanly without crashing the server
    await new Promise(resolve => {
      const sock = net.createConnection(endpoint, () => {
        sock.write('x'.repeat(9000))
      })
      sock.on('close', resolve)
      sock.on('error', resolve)
    })

    const stopRes = await queryControlServer({ endpoint, nonce, action: 'stop' })
    assert.deepEqual(stopRes, { ok: true, stopped: true })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(stopped, true)
  } finally {
    await server.close()
  }

  if (process.platform !== 'win32') {
    assert.equal(fs.existsSync(endpoint), false)
  }
})

test('UT-SEC-05: private directory and pid/lock files enforce 0o700/0o600 on POSIX without touching tmpdir', () => {
  const tmpModeBefore = process.platform !== 'win32' ? (fs.statSync(os.tmpdir()).mode & 0o777) : null
  ensurePrivateDir(os.tmpdir())
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(os.tmpdir()).mode & 0o777, tmpModeBefore)
  }

  const base = tmp()
  const nested = path.join(base, 'a', 'b')
  ensurePrivateDir(nested)
  const file = pidFile(nested)
  writePid(file, { pid: process.pid, nonce: 'n', sessions: [] })
  assert.equal(readPid(file).nonce, 'n')
  const held = acquireServeLock(lockFile(nested))
  try {
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(base, 'a')).mode & 0o777, 0o700)
      assert.equal(fs.statSync(nested).mode & 0o777, 0o700)
      assert.equal(fs.statSync(file).mode & 0o777, 0o600)
      assert.equal(fs.statSync(lockFile(nested)).mode & 0o777, 0o600)
    }
  } finally {
    held.release()
  }
})

test('UT-SEC-05: acquireServeLock 6-process concurrent race on stale dead-PID lock has strictly 1 winner and 5 ELOCKED', async () => {
  const dir = tmp()
  const lock = lockFile(dir)
  fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, token: 'dead-token', at: 1 }))

  const serviceUrl = pathToFileURL(path.resolve('src/daemon/service.mjs')).href
  const script = `
    import { acquireServeLock } from ${JSON.stringify(serviceUrl)}
    const startAt = Number(process.env.START_AT || 0)
    while (Date.now() < startAt) {}
    try {
      const lock = acquireServeLock(process.env.LOCK_PATH)
      process.stdout.write(JSON.stringify({ ok: true, pid: lock.pid, token: lock.token }) + '\\n')
      process.stdin.resume()
      process.stdin.once('data', () => {
        lock.release()
        process.exit(0)
      })
      setTimeout(() => { lock.release(); process.exit(0) }, 5000).unref()
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, pid: process.pid, code: err?.code, msg: err?.message }) + '\\n')
      process.exit(0)
    }
  `

  const startAt = String(Date.now() + 200)
  const children = Array.from({ length: 6 }, () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, LOCK_PATH: lock, START_AT: startAt },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdin.on('error', () => {})
    const linePromise = new Promise((resolve, reject) => {
      let out = ''
      let errOut = ''
      child.stdout.on('data', chunk => {
        out += chunk.toString('utf8')
        const nl = out.indexOf('\n')
        if (nl !== -1) resolve(JSON.parse(out.slice(0, nl)))
      })
      child.stderr.on('data', chunk => { errOut += chunk.toString('utf8') })
      child.once('exit', code => {
        if (!out.includes('\n')) reject(new Error(`child exited (${code}) without JSON line: ${errOut}`))
      })
      child.once('error', reject)
    })
    const exitPromise = new Promise(resolve => child.once('exit', resolve))
    return { child, linePromise, exitPromise }
  })

  try {
    const results = await Promise.all(children.map(c => c.linePromise))
    const winners = results.filter(r => r.ok === true)
    const losers = results.filter(r => r.ok === false)
    assert.equal(winners.length, 1, `expected strictly 1 winner, got ${JSON.stringify(results)}`)
    assert.equal(losers.length, 5)
    assert.ok(losers.every(r => r.code === 'ELOCKED'), `expected all losers ELOCKED, got ${JSON.stringify(losers)}`)
  } finally {
    for (const { child } of children) {
      if (child.exitCode === null && !child.stdin.destroyed) {
        try { child.stdin.end('release\n') } catch { /* ignore */ }
      }
    }
    await Promise.all(children.map(c => c.exitPromise))
  }

  assert.equal(fs.existsSync(lock), false)
  assert.equal(fs.existsSync(lock + '.reclaim'), false)
})

test('UT-SEC-05: acquireServeLock recovers stale .reclaim guard and respects active .reclaim guard', () => {
  const dir = tmp()
  const lock = lockFile(dir)
  const reclaim = lock + '.reclaim'

  fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, token: 'dead-token', at: 1 }))
  fs.writeFileSync(reclaim, '')
  assert.throws(() => acquireServeLock(lock, { staleGraceMs: 60_000 }), err => err?.code === 'ELOCKED')

  const old = new Date(Date.now() - 5000)
  fs.utimesSync(reclaim, old, old)
  const acquired = acquireServeLock(lock, { staleGraceMs: 1000 })
  try {
    assert.equal(acquired.pid, process.pid)
    assert.equal(fs.existsSync(reclaim), false)
  } finally {
    acquired.release()
  }

  // Dead-PID .reclaim is also recovered immediately
  fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, token: 'dead-token', at: 1 }))
  fs.writeFileSync(reclaim, JSON.stringify({ pid: 99999999, token: 'dead-reclaim', at: 1 }))
  const acquired2 = acquireServeLock(lock, { staleGraceMs: 60_000 })
  try {
    assert.equal(acquired2.pid, process.pid)
    assert.equal(fs.existsSync(reclaim), false)
  } finally {
    acquired2.release()
  }
})

test('UT-SEC-05: acquireServeLock never expires an alive .reclaim guard via staleGraceMs', () => {
  const dir = tmp()
  const lock = lockFile(dir)
  const reclaim = lock + '.reclaim'

  fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, token: 'dead-token', at: 1 }))
  const reclaimRecord = JSON.stringify({ pid: process.pid, token: 'alive-reclaim-token', at: 1 })
  fs.writeFileSync(reclaim, reclaimRecord)
  const oneHourAgo = new Date(Date.now() - 3600_000)
  fs.utimesSync(reclaim, oneHourAgo, oneHourAgo)

  assert.throws(
    () => acquireServeLock(lock, { staleGraceMs: 1 }),
    err => err?.code === 'ELOCKED',
  )
  assert.equal(fs.readFileSync(reclaim, 'utf8'), reclaimRecord)
})

test('UT-SEC-05: acquireServeLock forwards custom isAlive predicate into .reclaim guard inspection', () => {
  const dir = tmp()
  const lock = lockFile(dir)
  const reclaim = lock + '.reclaim'

  fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, token: 'dead-token', at: 1 }))
  fs.writeFileSync(reclaim, JSON.stringify({ pid: process.pid, token: 'mock-dead-reclaim', at: 1 }))

  const seen = []
  const acquired = acquireServeLock(lock, {
    isAlive: pid => {
      seen.push(pid)
      return false
    },
    staleGraceMs: 60_000,
  })
  try {
    assert.ok(seen.includes(process.pid), `expected isAlive to inspect ${process.pid}, saw ${JSON.stringify(seen)}`)
    assert.equal(acquired.pid, process.pid)
    assert.equal(fs.existsSync(reclaim), false)
  } finally {
    acquired.release()
  }
  assert.deepEqual(fs.readdirSync(dir), [])
})

test('UT-SEC-05: acquireServeLock 8-process concurrent race on simultaneous stale .reclaim and stale lock across 5 rounds', async () => {
  const serviceUrl = pathToFileURL(path.resolve('src/daemon/service.mjs')).href
  const script = `
    import { acquireServeLock } from ${JSON.stringify(serviceUrl)}
    const startAt = Number(process.env.START_AT || 0)
    while (Date.now() < startAt) {}
    try {
      const lock = acquireServeLock(process.env.LOCK_PATH)
      process.stdout.write(JSON.stringify({ ok: true, pid: lock.pid, token: lock.token }) + '\\n')
      process.stdin.resume()
      process.stdin.once('data', () => {
        lock.release()
        process.exit(0)
      })
      setTimeout(() => { lock.release(); process.exit(0) }, 5000).unref()
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, pid: process.pid, code: err?.code, msg: err?.message }) + '\\n')
      process.exit(0)
    }
  `

  for (let round = 0; round < 5; round += 1) {
    const dir = tmp()
    const lock = lockFile(dir)
    const reclaim = lock + '.reclaim'
    fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, token: `dead-lock-${round}`, at: 1 }))
    fs.writeFileSync(reclaim, JSON.stringify({ pid: 99999998, token: `dead-reclaim-${round}`, at: 1 }))

    const startAt = String(Date.now() + 250)
    const children = Array.from({ length: 8 }, () => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        env: { ...process.env, LOCK_PATH: lock, START_AT: startAt },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      child.stdin.on('error', () => {})
      const linePromise = new Promise((resolve, reject) => {
        let out = ''
        let errOut = ''
        child.stdout.on('data', chunk => {
          out += chunk.toString('utf8')
          const nl = out.indexOf('\n')
          if (nl !== -1) resolve(JSON.parse(out.slice(0, nl)))
        })
        child.stderr.on('data', chunk => { errOut += chunk.toString('utf8') })
        child.once('exit', code => {
          if (!out.includes('\n')) reject(new Error(`round ${round} child exited (${code}) without JSON line: ${errOut}`))
        })
        child.once('error', reject)
      })
      const exitPromise = new Promise(resolve => child.once('exit', resolve))
      return { child, linePromise, exitPromise }
    })

    try {
      const results = await Promise.all(children.map(c => c.linePromise))
      const winners = results.filter(r => r.ok === true)
      const losers = results.filter(r => r.ok === false)
      assert.equal(winners.length, 1, `round ${round}: expected strictly 1 winner, got ${JSON.stringify(results)}`)
      assert.equal(losers.length, 7, `round ${round}: expected 7 losers`)
      assert.ok(losers.every(r => r.code === 'ELOCKED'), `round ${round}: expected all losers ELOCKED, got ${JSON.stringify(losers)}`)
    } finally {
      for (const { child } of children) {
        if (child.exitCode === null && !child.stdin.destroyed) {
          try { child.stdin.end('release\n') } catch { /* ignore */ }
        }
      }
      await Promise.all(children.map(c => c.exitPromise))
    }

    assert.deepEqual(fs.readdirSync(dir), [], `round ${round}: expected 0 leftover files in ${dir}`)
  }
})

test('UT-SEC-05: acquireServeLock propagates persistent EPERM/EACCES instead of converting to ELOCKED', () => {
  if (process.platform === 'win32') {
    const principal = execFileSync('whoami', [], { encoding: 'utf8' }).trim()

    // 1. stale_deny_w: stale serve.lock inside write-denied directory
    const dirWriteDenied = tmp()
    const lockWriteDenied = lockFile(dirWriteDenied)
    fs.writeFileSync(lockWriteDenied, JSON.stringify({ pid: 99999999, token: 'stale-token', at: 1 }))
    execFileSync('icacls', [dirWriteDenied, '/deny', `${principal}:(W)`], { stdio: 'pipe' })
    try {
      assert.throws(
        () => acquireServeLock(lockWriteDenied, { isAlive: () => false }),
        err => (err?.code === 'EPERM' || err?.code === 'EACCES') && err?.code !== 'ELOCKED',
        'stale_deny_w must throw EPERM/EACCES, not ELOCKED',
      )
    } finally {
      try { execFileSync('icacls', [dirWriteDenied, '/remove:d', principal], { stdio: 'pipe' }) } catch { /* ignore */ }
      fs.rmSync(dirWriteDenied, { recursive: true, force: true })
    }

    // 2. lock_deny_delete: stale serve.lock with delete denied on the lock file itself
    const dirLockDenied = tmp()
    const lockFileDenied = lockFile(dirLockDenied)
    fs.writeFileSync(lockFileDenied, JSON.stringify({ pid: 99999999, token: 'stale-token', at: 1 }))
    execFileSync('icacls', [lockFileDenied, '/deny', `${principal}:(D)`], { stdio: 'pipe' })
    try {
      assert.throws(
        () => acquireServeLock(lockFileDenied, { isAlive: () => false }),
        err => (err?.code === 'EPERM' || err?.code === 'EACCES') && err?.code !== 'ELOCKED',
        'lock_deny_delete must throw EPERM/EACCES, not ELOCKED',
      )
    } finally {
      try { execFileSync('icacls', [lockFileDenied, '/remove:d', principal], { stdio: 'pipe' }) } catch { /* ignore */ }
      fs.rmSync(dirLockDenied, { recursive: true, force: true })
    }
    return
  }

  if (process.getuid?.() !== 0) {
    const dir = tmp()
    const lock = lockFile(dir)
    fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, token: 'stale-token', at: 1 }))
    fs.chmodSync(dir, 0o500)
    try {
      assert.throws(
        () => acquireServeLock(lock, { isAlive: () => false }),
        err => (err?.code === 'EPERM' || err?.code === 'EACCES') && err?.code !== 'ELOCKED',
      )
    } finally {
      try { fs.chmodSync(dir, 0o700) } catch { /* ignore */ }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('split daemon/pid, daemon/lock, and daemon/ipc modules handle post-listen errors and read-only lock checks', async () => {
  assert.equal(pidFileDirect, pidFile)
  assert.equal(lockFileDirect, lockFile)
  assert.equal(controlEndpointForDirect, controlEndpointFor)
  assert.equal(readPidDirect, readPid)

  const dir = tmp()
  const lock = lockFileDirect(dir)
  assert.equal(isServeLockHeld(lock), false)
  const held = acquireServeLock(lock, { endpoint: 'pipe-direct' })
  assert.equal(isServeLockHeld(lock), true)
  held.release()
  assert.equal(isServeLockHeld(lock), false)

  const endpoint = controlEndpointForDirect(dir)
  const postListenErrors = []
  const ctrl = await startControlServerDirect({
    endpoint,
    nonce: 'post-listen-nonce',
    onError: err => postListenErrors.push(err),
  })
  try {
    // Emitting a post-listen error must be caught by the attached handler instead of crashing.
    ctrl.server.emit('error', Object.assign(new Error('pipe transient failure'), { code: 'EPIPE' }))
    assert.equal(postListenErrors.length, 1)
    assert.equal(postListenErrors[0].code, 'EPIPE')
  } finally {
    await ctrl.close()
  }
})
