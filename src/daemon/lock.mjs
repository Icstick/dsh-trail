// Exclusive lock file acquisition and non-destructive read-only lock probing for `serve`.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ensurePrivateDir, ensurePrivateFile } from '../private-fs.mjs'
import { isPidAlive } from './pid.mjs'

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(SLEEP_BUF, 0, 0, ms)
}

function isWinTransientAccess(error) {
  return process.platform === 'win32' && (error?.code === 'EPERM' || error?.code === 'EACCES')
}

/** Path to the daemon exclusive lock file under `root`. */
export function lockFile(root) {
  return path.join(root, 'serve.lock')
}

function safeRemove(targetPath, { bestEffort = false } = {}) {
  const trash = `${targetPath}.trash.${process.pid}.${crypto.randomUUID()}`
  let renamed = false
  for (let i = 0; i < 4; i += 1) {
    try {
      fs.renameSync(targetPath, trash)
      renamed = true
      break
    } catch (error) {
      if (error?.code === 'ENOENT') return { removed: false, missing: true }
      if (isWinTransientAccess(error) && i < 3) {
        sleepSync(2)
        continue
      }
      if (isWinTransientAccess(error)) {
        if (bestEffort) return { removed: false, error }
        return { removed: false, transientError: error }
      }
      if (bestEffort) return { removed: false, error }
      throw error
    }
  }
  if (renamed) {
    for (let i = 0; i < 4; i += 1) {
      try {
        fs.unlinkSync(trash)
        break
      } catch (error) {
        if (error?.code === 'ENOENT') break
        if (isWinTransientAccess(error) && i < 3) {
          sleepSync(2)
          continue
        }
        if (isWinTransientAccess(error)) break
        if (bestEffort) break
        throw error
      }
    }
  }
  return { removed: true }
}

function fileFingerprint(stat, raw) {
  return crypto
    .createHash('sha256')
    .update(String(stat.dev))
    .update('\0')
    .update(String(stat.ino))
    .update('\0')
    .update(String(stat.birthtimeNs))
    .update('\0')
    .update(String(stat.mtimeNs))
    .update('\0')
    .update(String(stat.size))
    .update('\0')
    .update(raw)
    .digest('hex')
    .slice(0, 16)
}

function inspectLockFile(filePath, { isAlive, staleGraceMs }) {
  let raw = ''
  let stat = null
  for (let i = 0; i < 4; i += 1) {
    try {
      stat = fs.statSync(filePath, { bigint: true })
      raw = fs.readFileSync(filePath, 'utf8')
      break
    } catch (readErr) {
      if (readErr?.code === 'ENOENT') return { state: 'missing' }
      if (isWinTransientAccess(readErr) && i < 3) {
        sleepSync(2)
        continue
      }
      if (isWinTransientAccess(readErr)) {
        return { state: 'contended', error: readErr }
      }
      throw readErr
    }
  }
  const fp = fileFingerprint(stat, raw)
  if (!raw.trim()) {
    const mtimeMs = Number(stat.mtimeNs) / 1e6
    if (Date.now() - mtimeMs < staleGraceMs) {
      return { state: 'initializing', stat, fp }
    }
    return { state: 'stale', reason: 'empty-expired', stat, fp }
  }
  let holder = null
  try { holder = JSON.parse(raw) } catch { holder = null }
  if (holder && Number.isInteger(holder.pid) && holder.pid > 0 && isAlive(holder.pid)) {
    return { state: 'alive', holder, stat, fp }
  }
  return { state: 'stale', holder, stat, fp }
}

/**
 * Read-only view of the serve lock: what it contains and whether that holder is
 * still alive. Never creates, replaces or deletes the file -- asking "is serve
 * running?" must not disturb a serve that is starting at the same moment.
 */
export function inspectServeLock(lockPath, { isAlive = isPidAlive, staleGraceMs = 1000 } = {}) {
  return inspectLockFile(lockPath, { isAlive, staleGraceMs })
}

/**
 * Non-destructive read-only probe checking whether a serve lock is currently held
 * by a live or initializing daemon instance.
 */
export function isServeLockHeld(lockPath, options = {}) {
  const { state } = inspectServeLock(lockPath, options)
  return state === 'alive' || state === 'initializing'
}

function createWxLockFile(filePath, buildRecord) {
  for (let i = 0; i < 4; i += 1) {
    let fd = null
    try {
      fd = fs.openSync(filePath, 'wx', 0o600)
      ensurePrivateFile(filePath)
      const token = crypto.randomUUID()
      const record = buildRecord(token)
      const payload = Buffer.from(JSON.stringify(record), 'utf8')
      let written = 0
      while (written < payload.length) {
        written += fs.writeSync(fd, payload, written, payload.length - written)
      }
      return { created: true, fd, token, record }
    } catch (error) {
      if (fd !== null) {
        try { fs.closeSync(fd) } catch { /* ignore */ }
        try { safeRemove(filePath, { bestEffort: true }) } catch { /* ignore */ }
        throw error
      }
      if (error?.code === 'EEXIST') {
        return { created: false, exists: true }
      }
      if (isWinTransientAccess(error)) {
        if (i < 3) {
          sleepSync(3)
          continue
        }
        return { created: false, transientBlocked: true, error }
      }
      throw error
    }
  }
  return { created: false, transientBlocked: true }
}

function releaseTokenFile(filePath, fd, token) {
  try { fs.closeSync(fd) } catch { /* ignore */ }
  let matches = false
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const current = JSON.parse(raw)
    matches = current?.token === token
  } catch {
    matches = false
  }
  if (matches) {
    safeRemove(filePath, { bestEffort: true })
  }
}

function acquireGuardedFile(targetPath, { isAlive, staleGraceMs, depth = 0 }) {
  const created = createWxLockFile(targetPath, token => ({
    pid: process.pid,
    token,
    at: Date.now(),
  }))
  if (created.created) {
    let released = false
    return {
      busy: false,
      retry: false,
      token: created.token,
      release() {
        if (released) return
        released = true
        releaseTokenFile(targetPath, created.fd, created.token)
      },
    }
  }
  if (created.transientBlocked) {
    return { busy: false, retry: true, transientError: created.error }
  }

  const status = inspectLockFile(targetPath, { isAlive, staleGraceMs })
  if (status.state === 'missing') {
    return { busy: false, retry: true }
  }
  if (status.state === 'contended') {
    sleepSync(2)
    return {
      busy: false,
      retry: true,
      ...(status.error ? { transientError: status.error } : {}),
    }
  }
  if (status.state === 'initializing') {
    return { busy: true, holder: null }
  }
  if (status.state === 'alive') {
    return { busy: true, holder: status.holder }
  }

  if (depth >= 2) {
    const rm = safeRemove(targetPath)
    return {
      busy: false,
      retry: true,
      ...(rm.transientError ? { transientError: rm.transientError } : {}),
    }
  }

  const targetFp = status.fp
  const claimPath = `${targetPath}.${targetFp}.claim`
  const claimGuard = acquireGuardedFile(claimPath, { isAlive, staleGraceMs, depth: depth + 1 })
  if (claimGuard.busy) {
    return { busy: true, holder: claimGuard.holder ?? null }
  }
  if (claimGuard.retry) {
    return {
      busy: false,
      retry: true,
      ...(claimGuard.transientError ? { transientError: claimGuard.transientError } : {}),
    }
  }

  let ownershipTransferred = false
  try {
    const rechecked = inspectLockFile(targetPath, { isAlive, staleGraceMs })
    if (rechecked.state === 'initializing' || rechecked.state === 'alive') {
      return { busy: true, holder: rechecked.holder ?? null }
    }
    if (rechecked.state === 'contended') {
      return {
        busy: false,
        retry: true,
        ...(rechecked.error ? { transientError: rechecked.error } : {}),
      }
    }
    if (rechecked.state !== 'stale' || rechecked.fp !== targetFp) {
      return { busy: false, retry: true }
    }
    const rm = safeRemove(targetPath)
    if (rm.transientError) {
      return { busy: false, retry: true, transientError: rm.transientError }
    }
    const reclaimed = createWxLockFile(targetPath, token => ({
      pid: process.pid,
      token,
      at: Date.now(),
    }))
    if (!reclaimed.created) {
      return {
        busy: false,
        retry: true,
        ...(reclaimed.error ? { transientError: reclaimed.error } : {}),
      }
    }
    let released = false
    ownershipTransferred = true
    return {
      busy: false,
      retry: false,
      token: reclaimed.token,
      release() {
        if (released) return
        released = true
        try {
          releaseTokenFile(targetPath, reclaimed.fd, reclaimed.token)
        } finally {
          claimGuard.release()
        }
      },
    }
  } finally {
    if (!ownershipTransferred) {
      claimGuard.release()
    }
  }
}

function acquireReclaimGuard(reclaimPath, { isAlive, staleGraceMs }) {
  return acquireGuardedFile(reclaimPath, { isAlive, staleGraceMs, depth: 0 })
}

/**
 * Acquire an exclusive daemon lock file using `wx` (`O_CREAT | O_EXCL`) and an
 * open fd, cleaning up stale locks only under an exclusive `.reclaim` guard
 * (and fingerprint-scoped `.claim` mutex) so concurrent starters cannot unlink
 * a winner's newly created lock or trigger Windows DELETE_PENDING races.
 */
export function acquireServeLock(lockPath, { isAlive = isPidAlive, staleGraceMs = 1000, endpoint } = {}) {
  ensurePrivateDir(path.dirname(lockPath))
  const reclaimPath = lockPath + '.reclaim'
  const maxAttempts = 16
  let lastTransientError = null
  let sawActiveHolder = false

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const created = createWxLockFile(lockPath, token => ({
      pid: process.pid,
      token,
      at: Date.now(),
      ...(endpoint ? { endpoint } : {}),
    }))

    if (created.created) {
      let released = false
      return {
        fd: created.fd,
        path: lockPath,
        pid: process.pid,
        token: created.token,
        release() {
          if (released) return
          released = true
          releaseTokenFile(lockPath, created.fd, created.token)
        },
      }
    }

    if (created.transientBlocked) {
      lastTransientError = created.error ?? lastTransientError
      if (attempt < maxAttempts - 1) {
        sleepSync(3)
        continue
      }
      break
    }

    const status = inspectLockFile(lockPath, { isAlive, staleGraceMs })
    if (status.state === 'missing') {
      lastTransientError = null
      continue
    }
    if (status.state === 'contended') {
      if (status.error) lastTransientError = status.error
      sleepSync(3)
      continue
    }
    if (status.state === 'initializing') {
      sawActiveHolder = true
      throw Object.assign(new Error('serve lock is held (initializing)'), { code: 'ELOCKED', holder: null })
    }
    if (status.state === 'alive') {
      sawActiveHolder = true
      throw Object.assign(new Error('serve lock held by pid ' + status.holder.pid), { code: 'ELOCKED', holder: status.holder })
    }

    const staleFp = status.fp
    const reclaim = acquireReclaimGuard(reclaimPath, { isAlive, staleGraceMs })
    if (reclaim.busy) {
      sawActiveHolder = true
      throw Object.assign(new Error('serve lock is held (reclaiming)'), { code: 'ELOCKED', holder: reclaim.holder ?? null })
    }
    if (reclaim.retry) {
      if (reclaim.transientError) {
        lastTransientError = reclaim.transientError
      } else {
        lastTransientError = null
      }
      sleepSync(2)
      continue
    }

    try {
      const rechecked = inspectLockFile(lockPath, { isAlive, staleGraceMs })
      if (rechecked.state === 'missing') {
        lastTransientError = null
        continue
      }
      if (rechecked.state === 'contended') {
        if (rechecked.error) lastTransientError = rechecked.error
        sleepSync(3)
        continue
      }
      if (rechecked.state === 'initializing') {
        sawActiveHolder = true
        throw Object.assign(new Error('serve lock is held (initializing)'), { code: 'ELOCKED', holder: null })
      }
      if (rechecked.state === 'alive') {
        sawActiveHolder = true
        throw Object.assign(new Error('serve lock held by pid ' + rechecked.holder.pid), { code: 'ELOCKED', holder: rechecked.holder })
      }
      if (rechecked.state === 'stale' && rechecked.fp === staleFp) {
        const rm = safeRemove(lockPath)
        if (rm.transientError) {
          lastTransientError = rm.transientError
          sleepSync(2)
          continue
        }
        lastTransientError = null
      } else {
        lastTransientError = null
      }
    } finally {
      reclaim.release()
    }
  }

  if (lastTransientError && !sawActiveHolder) {
    throw lastTransientError
  }
  throw Object.assign(new Error('failed to acquire serve lock: ' + lockPath), { code: 'ELOCKED', holder: null })
}
