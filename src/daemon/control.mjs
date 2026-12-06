// Lifecycle control for the background `serve` daemon (status, stop, detached spawn).
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { isSea } from '../runtime.mjs'
import {
  pidFile,
  lockFile,
  readPid,
  clearPid,
  looksLikeServe,
  describeProcess,
  ensurePrivateDir,
  ensurePrivateFile,
  inspectServeLock,
  queryControlServer,
} from './service.mjs'

export const MAX_SERVE_LOG_BYTES = 5 * 1024 * 1024

export function tailLogLines(logPath, maxLines = 5) {
  let fd = null
  try {
    const stat = fs.statSync(logPath)
    if (!stat.isFile() || stat.size === 0) return []
    const readBytes = Math.min(stat.size, 16384)
    const offset = Math.max(0, stat.size - readBytes)
    const buf = Buffer.alloc(readBytes)
    fd = fs.openSync(logPath, 'r')
    const n = fs.readSync(fd, buf, 0, readBytes, offset)
    const raw = buf.subarray(0, n).toString('utf8')
    const lines = raw
      .split(/\r?\n/)
      .map(line => stripTerminalControls(line, { preserveNewlines: false }).trim())
      .filter(Boolean)
    return lines.slice(-maxLines)
  } catch {
    return []
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch {}
    }
  }
}

export function isServeLockHeld(lockPath) {
  // Read-only. Acquiring the lock to ask whether it is held meant creating and
  // then deleting the file, which can yank it out from under a serve that is
  // starting in that same window.
  const { state } = inspectServeLock(lockPath)
  return state === 'alive' || state === 'initializing'
}

export async function inspectServeStatus(cacheRoot) {
  const pid = pidFile(cacheRoot)
  const lockPath = lockFile(cacheRoot)
  const logPath = path.join(cacheRoot, 'serve.log')
  const record = readPid(pid)
  if (!record) {
    return { running: false, hasPidFile: false, pid: null, sessions: [], lines: ['没有在跑的 serve。'] }
  }

  let controlResult = null
  if (record.endpoint && record.nonce) {
    try {
      controlResult = await queryControlServer({
        endpoint: record.endpoint,
        nonce: record.nonce,
        action: 'status',
        timeoutMs: 1200,
      })
    } catch {}
  }

  const lines = []
  let running = false
  let pidOut = record.pid
  let sessionsOut = record.sessions ?? []

  if (controlResult?.ok) {
    running = true
    const st = controlResult.status ?? {}
    sessionsOut = st.sessions ?? record.sessions ?? []
    pidOut = st.pid ?? record.pid
    const startedAt = st.at ?? record.at
    lines.push('serve 在跑  pid ' + pidOut + '  (' + (st.endpoint ?? record.endpoint) + ')')
    if (startedAt) lines.push('  启动于 ' + new Date(startedAt).toLocaleString())
    if (sessionsOut.length) lines.push('  跟着 ' + sessionsOut.join(', '))
  } else {
    const posixAlive = looksLikeServe(record.pid)
    const lockHeld = !posixAlive && isServeLockHeld(lockPath)
    const alive = posixAlive || lockHeld
    running = alive
    const desc = describeProcess(record.pid) || (alive ? '控制通道未响应' : '进程不在了')
    lines.push((alive ? 'serve 在跑' : 'serve 已经不在') + '  pid ' + record.pid + '  (' + desc + ')')
    if (record.at) lines.push('  启动于 ' + new Date(record.at).toLocaleString())
    if (record.sessions?.length) lines.push('  跟着 ' + record.sessions.join(', '))
    if (!alive) lines.push('  这是上一轮留下的 pid 文件：dsh-trail serve --stop 会清掉它')
  }

  const recentLogs = tailLogLines(logPath, 5)
  if (recentLogs.length > 0) {
    lines.push('  最近日志 (' + logPath + ')：')
    for (const line of recentLogs) lines.push('    ' + line)
  }

  return { running, hasPidFile: true, pid: pidOut, sessions: sessionsOut, lines }
}

export async function stopServeProcess(cacheRoot) {
  const pid = pidFile(cacheRoot)
  const lockPath = lockFile(cacheRoot)
  const record = readPid(pid)
  if (!record) {
    return { ok: true, message: '没有在跑的 serve。' }
  }

  if (record.endpoint && record.nonce) {
    let res = null
    try {
      res = await queryControlServer({
        endpoint: record.endpoint,
        nonce: record.nonce,
        action: 'stop',
        timeoutMs: 1500,
      })
    } catch {}

    if (res?.ok) {
      const deadline = Date.now() + 1500
      while (Date.now() < deadline && readPid(pid)?.nonce === record.nonce) {
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      return { ok: true, message: '已让 pid ' + record.pid + ' 停下。' }
    }
    if (res && res.error === 'unauthorized') {
      return { ok: false, message: 'pid ' + record.pid + ' 控制通道鉴权不匹配（拒绝误停）。' }
    }
  }

  if (looksLikeServe(record.pid)) {
    try {
      process.kill(record.pid)
    } catch (error) {
      return { ok: false, message: '停不下来：' + (error?.message ?? error) }
    }
    clearPid(pid, { pid: record.pid, ...(record.nonce ? { nonce: record.nonce } : {}) })
    return { ok: true, message: '已让 pid ' + record.pid + ' 停下。' }
  }

  if (isServeLockHeld(lockPath)) {
    return { ok: false, message: 'pid ' + record.pid + ' 仍持有锁但控制通道不可达，拒绝盲杀；请手动检查。' }
  }

  clearPid(pid, { pid: record.pid, ...(record.nonce ? { nonce: record.nonce } : {}) })
  return { ok: true, message: 'pid ' + record.pid + ' 已经不在了（或不是当前 serve），已清掉陈旧记录。' }
}

export async function spawnDetachedServe({ argv, cacheRoot, extraEnv = {} }) {
  ensurePrivateDir(cacheRoot)
  const pid = pidFile(cacheRoot)
  const logPath = path.join(cacheRoot, 'serve.log')
  const backupPath = path.join(cacheRoot, 'serve.log.1')
  try {
    const logStat = fs.statSync(logPath)
    if (logStat.size >= MAX_SERVE_LOG_BYTES) {
      try { fs.unlinkSync(backupPath) } catch {}
      fs.renameSync(logPath, backupPath)
      ensurePrivateFile(backupPath)
    }
  } catch {}

  const logFd = fs.openSync(logPath, 'a', 0o600)
  ensurePrivateFile(logPath)
  const spawnArgs = isSea() ? argv : [process.argv[1], ...argv]
  let child
  let childExited = false
  try {
    child = spawn(process.execPath, spawnArgs, {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env, ...extraEnv, DSH_TRAIL_SERVE_CHILD: '1' },
      windowsHide: true,
    })
    child.once('exit', () => { childExited = true })
    child.unref()
  } finally {
    try { fs.closeSync(logFd) } catch {}
  }

  // Wait for the child to publish its pid record, because the caller is about to
  // tell the user the daemon is running. Returning before the record exists means
  // the message says "started" while "serve --status" finds nothing, and on a slow
  // machine the child's own startup can easily outlast the old 1.5s window.
  const deadline = Date.now() + 10_000
  let ready = false
  while (Date.now() < deadline) {
    const rec = readPid(pid)
    if (rec?.pid === child.pid && rec?.nonce) { ready = true; break }
    if (childExited) break
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  if (!ready) {
    throw new Error(childExited
      ? 'serve 子进程启动后立刻退出；看 ' + logPath + ' 里的原因'
      : 'serve 子进程 10s 内没有写 pid 文件；看 ' + logPath)
  }
  return child.pid
}
