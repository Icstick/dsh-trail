// Direct unit tests for src/daemon/control.mjs: read-only lock probing,
// tailLogLines, inspectServeStatus, stopServeProcess, and spawnDetachedServe.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MAX_SERVE_LOG_BYTES,
  isServeLockHeld,
  tailLogLines,
  inspectServeStatus,
  stopServeProcess,
  spawnDetachedServe,
} from '../src/daemon/control.mjs'
import { controlEndpointFor, startControlServer } from '../src/daemon/ipc.mjs'
import { lockFile } from '../src/daemon/lock.mjs'
import { pidFile, readPid, writePid } from '../src/daemon/pid.mjs'

function makeSandbox(t, prefix = 'dsh-daemon-ctrl-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('MAX_SERVE_LOG_BYTES is 5 MiB and tailLogLines strips controls and caps tail lines', t => {
  assert.equal(MAX_SERVE_LOG_BYTES, 5 * 1024 * 1024)

  const dir = makeSandbox(t)
  assert.deepEqual(tailLogLines(path.join(dir, 'missing.log')), [])
  assert.deepEqual(tailLogLines(dir), [])

  const emptyLog = path.join(dir, 'empty.log')
  fs.writeFileSync(emptyLog, '')
  assert.deepEqual(tailLogLines(emptyLog), [])

  const bigLog = path.join(dir, 'serve.log')
  const pad = 'x'.repeat(20_000) + '\n'
  const lines = [
    pad,
    'line-1 \x1b[31mred\x1b[0m',
    '   ',
    'line-2 \x1b]2;title\x07clean',
    'line-3',
    'line-4',
    'line-5',
  ]
  fs.writeFileSync(bigLog, lines.join('\n'), 'utf8')
  const tailed = tailLogLines(bigLog, 3)
  assert.deepEqual(tailed, ['line-3', 'line-4', 'line-5'])

  const allSmall = path.join(dir, 'small.log')
  fs.writeFileSync(allSmall, 'alpha \x1b[32mok\x1b[0m\nbeta\x07\n\ngamma\n', 'utf8')
  assert.deepEqual(tailLogLines(allSmall, 5), ['alpha ok', 'beta', 'gamma'])
})

test('inspectServeStatus handles missing pid, live IPC server, stale pid, and held lock without IPC', async t => {
  const dir = makeSandbox(t)
  const emptyStatus = await inspectServeStatus(dir)
  assert.equal(emptyStatus.running, false)
  assert.equal(emptyStatus.hasPidFile, false)
  assert.equal(emptyStatus.pid, null)
  assert.deepEqual(emptyStatus.sessions, [])
  assert.deepEqual(emptyStatus.lines, ['没有在跑的 serve。'])

  // Live IPC server path
  const endpoint = controlEndpointFor(dir)
  const nonce = 'nonce-live-1'
  const startedAt = Date.now() - 1000
  const srv = await startControlServer({
    endpoint,
    nonce,
    getStatus: () => ({
      pid: process.pid,
      at: startedAt,
      endpoint,
      sessions: ['s-alpha', 's-beta'],
    }),
  })
  t.after(() => srv.close().catch(() => {}))

  writePid(pidFile(dir), {
    pid: process.pid,
    at: startedAt,
    endpoint,
    nonce,
    sessions: ['s-alpha'],
  })
  fs.writeFileSync(path.join(dir, 'serve.log'), 'booted\nfollowing 2 sessions\n', 'utf8')

  const liveStatus = await inspectServeStatus(dir)
  assert.equal(liveStatus.running, true)
  assert.equal(liveStatus.hasPidFile, true)
  assert.equal(liveStatus.pid, process.pid)
  assert.deepEqual(liveStatus.sessions, ['s-alpha', 's-beta'])
  const liveText = liveStatus.lines.join('\n')
  assert.match(liveText, /serve 在跑/)
  assert.match(liveText, /s-alpha, s-beta/)
  assert.match(liveText, /最近日志/)
  assert.match(liveText, /following 2 sessions/)

  await srv.close()

  // Stale pid file (dead pid, no lock)
  const staleDir = makeSandbox(t)
  writePid(pidFile(staleDir), {
    pid: 2147483646,
    at: startedAt,
    endpoint: controlEndpointFor(staleDir),
    nonce: 'dead-nonce',
    sessions: ['s-old'],
  })
  const staleStatus = await inspectServeStatus(staleDir)
  assert.equal(staleStatus.running, false)
  assert.equal(staleStatus.hasPidFile, true)
  assert.match(staleStatus.lines.join('\n'), /serve 已经不在/)
  assert.match(staleStatus.lines.join('\n'), /serve --stop 会清掉它/)

  // Held lock with unreachable control channel keeps running: true
  const lockedDir = makeSandbox(t)
  const lFile = lockFile(lockedDir)
  fs.writeFileSync(lFile, JSON.stringify({ pid: process.pid, token: 'tok', at: Date.now() }))
  assert.equal(isServeLockHeld(lFile), true)
  writePid(pidFile(lockedDir), {
    pid: process.pid,
    at: startedAt,
    endpoint: controlEndpointFor(lockedDir),
    nonce: 'unreachable-nonce',
    sessions: ['s-locked'],
  })
  const lockedStatus = await inspectServeStatus(lockedDir)
  assert.equal(lockedStatus.running, true)
  assert.match(lockedStatus.lines.join('\n'), /serve 在跑/)
})

test('stopServeProcess enforces nonce auth, honors live IPC stop, refuses blind kill on live lock, and cleans stale pid', async t => {
  const emptyDir = makeSandbox(t)
  const emptyStop = await stopServeProcess(emptyDir)
  assert.equal(emptyStop.ok, true)
  assert.equal(emptyStop.message, '没有在跑的 serve。')

  // Auth mismatch refuses stop and does not trigger onStop
  const dir = makeSandbox(t)
  const endpoint = controlEndpointFor(dir)
  let stoppedCalls = 0
  const srv = await startControlServer({
    endpoint,
    nonce: 'server-secret-nonce',
    onStop: () => {
      stoppedCalls += 1
      try { fs.unlinkSync(pidFile(dir)) } catch {}
    },
  })
  t.after(() => srv.close().catch(() => {}))

  writePid(pidFile(dir), {
    pid: process.pid,
    endpoint,
    nonce: 'wrong-nonce',
  })
  const badAuthStop = await stopServeProcess(dir)
  assert.equal(badAuthStop.ok, false)
  assert.match(badAuthStop.message, /控制通道鉴权不匹配/)
  assert.equal(stoppedCalls, 0)

  // Matching nonce stops cleanly and waits for pid clearance
  writePid(pidFile(dir), {
    pid: process.pid,
    endpoint,
    nonce: 'server-secret-nonce',
  })
  const goodStop = await stopServeProcess(dir)
  assert.equal(goodStop.ok, true)
  assert.match(goodStop.message, /已让 pid/)
  assert.equal(stoppedCalls, 1)
  assert.equal(readPid(pidFile(dir)), null)

  await srv.close()

  // Live lock without reachable IPC refuses blind kill
  const lockedDir = makeSandbox(t)
  fs.writeFileSync(lockFile(lockedDir), JSON.stringify({ pid: process.pid, token: 't', at: Date.now() }))
  writePid(pidFile(lockedDir), {
    pid: 2147483646,
    endpoint: controlEndpointFor(lockedDir),
    nonce: 'gone',
  })
  const lockedStop = await stopServeProcess(lockedDir)
  assert.equal(lockedStop.ok, false)
  assert.match(lockedStop.message, /仍持有锁但控制通道不可达/)
  assert.ok(readPid(pidFile(lockedDir)))

  // Stale pid without lock is cleared cleanly
  const staleDir = makeSandbox(t)
  writePid(pidFile(staleDir), {
    pid: 2147483646,
    endpoint: controlEndpointFor(staleDir),
    nonce: 'stale-n',
  })
  const staleStop = await stopServeProcess(staleDir)
  assert.equal(staleStop.ok, true)
  assert.match(staleStop.message, /已清掉陈旧记录/)
  assert.equal(readPid(pidFile(staleDir)), null)
})

test('spawnDetachedServe rotates 5 MiB logs, surfaces fast child exit, and resolves on pid publication', async t => {
  const dir = makeSandbox(t)
  const scriptDir = makeSandbox(t, 'dsh-daemon-child-')
  const prevArgv1 = process.argv[1]
  t.after(() => { process.argv[1] = prevArgv1 })

  // 1. Child exits immediately without writing pid
  const failScript = path.join(scriptDir, 'fail-child.mjs')
  fs.writeFileSync(failScript, 'console.error("fatal boom"); process.exit(2)\n', 'utf8')
  process.argv[1] = failScript

  // Pre-create >= 5 MiB serve.log to exercise log rotation to serve.log.1
  const logPath = path.join(dir, 'serve.log')
  fs.writeFileSync(logPath, Buffer.alloc(MAX_SERVE_LOG_BYTES, 0x61))

  await assert.rejects(
    () => spawnDetachedServe({ argv: ['--test'], cacheRoot: dir }),
    err => /serve 子进程启动后立刻退出/.test(err.message),
  )
  assert.equal(fs.existsSync(path.join(dir, 'serve.log.1')), true, 'oversized serve.log should rotate to serve.log.1')

  // 2. Child publishes pid+nonce and stays alive briefly
  const okDir = makeSandbox(t)
  const okScript = path.join(scriptDir, 'ok-child.mjs')
  fs.writeFileSync(
    okScript,
    [
      'import fs from "node:fs"',
      'import path from "node:path"',
      'const cacheRoot = process.env.TEST_CACHE_ROOT',
      'const pidPath = path.join(cacheRoot, "serve.pid")',
      'fs.writeFileSync(pidPath, JSON.stringify({ pid: process.pid, nonce: "child-ok", sessions: ["s1"] }))',
      'setTimeout(() => process.exit(0), 250)',
    ].join('\n'),
    'utf8',
  )
  process.argv[1] = okScript
  const childPid = await spawnDetachedServe({
    argv: ['--session', 's1'],
    cacheRoot: okDir,
    extraEnv: { TEST_CACHE_ROOT: okDir },
  })
  t.after(() => {
    try { process.kill(childPid) } catch {}
  })
  assert.equal(Number.isInteger(childPid) && childPid > 0, true)
  const rec = readPid(pidFile(okDir))
  assert.equal(rec?.pid, childPid)
  assert.equal(rec?.nonce, 'child-ok')
})
