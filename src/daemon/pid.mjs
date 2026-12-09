// PID file lifecycle and conservative POSIX process inspection for `dsh-trail serve`.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { ensurePrivateDir, ensurePrivateFile } from '../private-fs.mjs'

/** Path to the daemon PID record under `root`. */
export function pidFile(root) {
  return path.join(root, 'serve.pid')
}

/** Whether `pid` currently exists in the OS process table. */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** The record written at start: pid, when, and which Sessions it follows. */
export function readPid(file) {
  let raw
  try { raw = fs.readFileSync(file, 'utf8') } catch { return null }
  try {
    const parsed = JSON.parse(raw)
    // A bare number parses as JSON too, so it has to be answered before the
    // object shape: it is what an older version might have left behind.
    if (Number.isInteger(parsed)) return parsed > 0 ? { pid: parsed, sessions: [] } : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed : null
  } catch {
    return null
  }
}

/** Atomically write a PID record with private 0o600 permissions. */
export function writePid(file, record) {
  ensurePrivateDir(path.dirname(file))
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
    ensurePrivateFile(tmp)
    fs.renameSync(tmp, file)
    ensurePrivateFile(file)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
}

/** Remove `file` unconditionally or only when `expected` pid/nonce still match. */
export function clearPid(file, expected) {
  if (expected == null) {
    try {
      fs.unlinkSync(file)
      return true
    } catch {
      return false
    }
  }
  const current = readPid(file)
  if (!current) return false
  if (expected.pid !== undefined && current.pid !== expected.pid) return false
  if (expected.nonce !== undefined && current.nonce !== expected.nonce) return false
  try {
    fs.unlinkSync(file)
    return true
  } catch {
    return false
  }
}

/**
 * One line describing what the OS thinks that pid is; '' when unavailable.
 * On Windows returns '' conservatively (no PowerShell/tasklist overhead or blind kills).
 * On macOS uses `ps`; on Linux reads `/proc/<pid>/cmdline`.
 */
export function describeProcess(pid, { platform = process.platform, run } = {}) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return ''
  try {
    if (platform === 'win32') {
      return ''
    }
    if (platform === 'darwin') {
      const runner = run ?? execFileSync
      return String(runner('ps', ['-p', String(n), '-o', 'command='], { encoding: 'utf8', timeout: 1000 })).trim()
    }
    const raw = run
      ? String(run('cat', ['/proc/' + n + '/cmdline'], { encoding: 'utf8' }))
      : fs.readFileSync('/proc/' + n + '/cmdline', 'utf8')
    return raw.replace(/\0/g, ' ').trim()
  } catch {
    return ''
  }
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesServeRuntime(text, execPath) {
  if (/\bnode(?:\.exe)?\b/i.test(text)) return true
  if (/\bdsh-trail(?:\.exe)?\b/i.test(text)) return true
  const base = path.basename(String(execPath ?? '')).replace(/\.exe$/i, '')
  if (base) {
    const re = new RegExp(`(?:^|[\\s/\\\\])${escapeRegExp(base)}(?:\\.exe)?(?:\\s|$)`, 'i')
    if (re.test(text)) return true
  }
  return false
}

/**
 * Whether the pid still looks like a `dsh-trail serve` process on POSIX.
 * On Windows returns `false` conservatively so PID reuse can never kill an unrelated process.
 */
export function looksLikeServe(pid, options = {}) {
  const platform = options?.platform ?? process.platform
  if (platform === 'win32') return false
  const text = describeProcess(pid, options)
  if (!text) return false
  if (!/\bserve\b/.test(text)) return false
  return matchesServeRuntime(text, options?.execPath ?? process.execPath)
}
