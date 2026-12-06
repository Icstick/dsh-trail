// Running `serve` without a terminal attached to it.
//
// The point of the cache is that closing the terminal does not stop the recording,
// which only holds if the recorder is not a child of that terminal. So: an OS
// lock file, a local control endpoint (Named Pipe / Unix Domain Socket) authenticated
// by a random nonce, a pid file with ownership verification, and safe OS inspection.
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const MAX_CONTROL_BYTES = 8192
const MAX_CONTROL_RESPONSE_BYTES = 65536
const UDS_PROBE_TIMEOUT_MS = 200
const MAX_POSIX_SUN_PATH_BYTES = 100

export function pidFile(root) {
  return path.join(root, 'serve.pid')
}

export function lockFile(root) {
  return path.join(root, 'serve.lock')
}

function isProtectedRootDir(resolved) {
  const roots = new Set([path.parse(resolved).root])
  for (const candidate of [os.tmpdir(), os.homedir()]) {
    if (!candidate) continue
    roots.add(path.resolve(candidate))
    try { roots.add(fs.realpathSync(candidate)) } catch { /* ignore */ }
  }
  if (roots.has(resolved)) return true
  try {
    if (roots.has(fs.realpathSync(resolved))) return true
  } catch { /* ignore */ }
  return false
}

/**
 * Ensure `dir` exists with `0o700` on newly created segments and tighten `dir`
 * itself on POSIX only when owned by the current uid and not a shared/root dir.
 */
export function ensurePrivateDir(dir) {
  const resolved = path.resolve(dir)
  const missingSegments = []
  let probe = resolved
  while (true) {
    try {
      fs.lstatSync(probe)
      break
    } catch (error) {
      if (error?.code !== 'ENOENT') break
      missingSegments.push(probe)
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
  }

  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 })

  if (process.platform !== 'win32') {
    for (const seg of missingSegments) {
      try { fs.chmodSync(seg, 0o700) } catch { /* ignore */ }
    }
    if (!isProtectedRootDir(resolved)) {
      try {
        const stat = fs.lstatSync(resolved)
        const uid = process.getuid?.()
        if (stat.isDirectory() && !stat.isSymbolicLink() && (uid === undefined || stat.uid === uid) && (stat.mode & 0o077) !== 0) {
          fs.chmodSync(resolved, 0o700)
        }
      } catch { /* ignore */ }
    }
  }
  return resolved
}

/**
 * Tighten `file` to `0o600` on POSIX if it is a regular file owned by the current uid.
 */
export function ensurePrivateFile(file) {
  if (process.platform === 'win32') return
  try {
    const stat = fs.lstatSync(file)
    const uid = process.getuid?.()
    if (stat.isFile() && !stat.isSymbolicLink() && (uid === undefined || stat.uid === uid) && (stat.mode & 0o077) !== 0) {
      fs.chmodSync(file, 0o600)
    }
  } catch { /* ignore */ }
}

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

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(SLEEP_BUF, 0, 0, ms)
}

function isWinTransientAccess(error) {
  return process.platform === 'win32' && (error?.code === 'EPERM' || error?.code === 'EACCES')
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

/**
 * Compute the deterministic local control endpoint for `cacheDir`:
 * - Windows: Named Pipe `\\.\pipe\dsh-trail-serve-<sha256_prefix>`
 * - POSIX: `<cacheDir>/serve.sock` (falling back when > 100 UTF-8 bytes)
 */
export function controlEndpointFor(cacheDir, { platform = process.platform, tmpdir = os.tmpdir(), uid = process.getuid?.() } = {}) {
  const pathImpl = platform === process.platform ? path : (platform === 'win32' ? path.win32 : path.posix)
  const resolved = pathImpl.resolve(cacheDir)
  const canonical = platform === 'win32' ? resolved.toLowerCase() : resolved
  const hash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16)

  if (platform === 'win32') {
    return '\\\\.\\pipe\\dsh-trail-serve-' + hash
  }

  const local = pathImpl.join(resolved, 'serve.sock')
  if (Buffer.byteLength(local, 'utf8') <= MAX_POSIX_SUN_PATH_BYTES) return local

  const perUser = pathImpl.join(tmpdir, 'dsh-trail-' + (uid ?? 'user'), 'serve-' + hash + '.sock')
  if (Buffer.byteLength(perUser, 'utf8') <= MAX_POSIX_SUN_PATH_BYTES) return perUser

  return pathImpl.join(tmpdir, 'dsh-trail-serve-' + hash + '.sock')
}

function isNamedPipe(endpoint) {
  return String(endpoint).startsWith('\\\\.\\pipe\\')
}

function probeUnixSocket(endpoint, timeoutMs = UDS_PROBE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(endpoint)
    let done = false
    const finish = (fn, arg) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      fn(arg)
    }
    const timer = setTimeout(() => {
      finish(reject, Object.assign(new Error('Control endpoint probe timed out: ' + endpoint), { code: 'EADDRINUSE' }))
    }, timeoutMs)
    timer.unref?.()
    socket.once('connect', () => {
      finish(reject, Object.assign(new Error('Control endpoint already in use: ' + endpoint), { code: 'EADDRINUSE' }))
    })
    socket.once('error', error => {
      if (error?.code === 'ECONNREFUSED' || error?.code === 'ENOENT') {
        finish(resolve, false)
      } else {
        finish(reject, error)
      }
    })
  })
}

function constantTimeMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.byteLength !== bufB.byteLength) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

/**
 * Start a local control server over a Windows Named Pipe or POSIX UDS,
 * authenticating every NDJSON command with `nonce`.
 */
export async function startControlServer({
  endpoint,
  nonce,
  getStatus = () => ({}),
  onStop = () => {},
  idleTimeoutMs = 2000,
} = {}) {
  if (typeof endpoint !== 'string' || endpoint.length === 0) {
    throw new Error('startControlServer requires a non-empty endpoint')
  }
  if (typeof nonce !== 'string' || nonce.length === 0) {
    throw new Error('startControlServer requires a non-empty nonce')
  }

  const pipe = isNamedPipe(endpoint)
  if (!pipe) {
    ensurePrivateDir(path.dirname(endpoint))
    if (fs.existsSync(endpoint)) {
      await probeUnixSocket(endpoint)
      try { fs.unlinkSync(endpoint) } catch (err) {
        if (err?.code !== 'ENOENT') throw err
      }
    }
  }

  const sockets = new Set()
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => { try { socket.destroy() } catch { /* ignore */ } })
    socket.setTimeout(idleTimeoutMs, () => { try { socket.destroy() } catch { /* ignore */ } })

    const chunks = []
    let totalBytes = 0
    let handled = false

    const handleLine = async lineBuf => {
      if (handled) return
      handled = true
      let req = null
      try {
        req = JSON.parse(lineBuf.toString('utf8'))
      } catch {
        socket.end('{"ok":false,"error":"bad_request"}\n')
        return
      }
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        socket.end('{"ok":false,"error":"bad_request"}\n')
        return
      }
      if (!constantTimeMatch(req.nonce, nonce)) {
        socket.end('{"ok":false,"error":"unauthorized"}\n')
        return
      }
      if (req.action === 'status') {
        try {
          const status = await getStatus()
          socket.end(JSON.stringify({ ok: true, status }) + '\n')
        } catch {
          socket.end('{"ok":false,"error":"internal_error"}\n')
        }
        return
      }
      if (req.action === 'stop') {
        socket.end(JSON.stringify({ ok: true, stopped: true }) + '\n', () => {
          try { onStop() } catch { /* ignore */ }
        })
        return
      }
      socket.end('{"ok":false,"error":"unknown_action"}\n')
    }

    socket.on('data', chunk => {
      if (handled) return
      const nl = chunk.indexOf(0x0a)
      if (nl === -1) {
        totalBytes += chunk.byteLength
        if (totalBytes > MAX_CONTROL_BYTES) {
          socket.destroy()
          return
        }
        chunks.push(chunk)
        return
      }
      totalBytes += nl
      if (totalBytes > MAX_CONTROL_BYTES) {
        socket.destroy()
        return
      }
      chunks.push(chunk.subarray(0, nl))
      void handleLine(Buffer.concat(chunks))
    })
  })

  await new Promise((resolve, reject) => {
    const onError = error => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(endpoint)
  })

  if (!pipe && process.platform !== 'win32') {
    try { fs.chmodSync(endpoint, 0o600) } catch { /* ignore */ }
  }

  let closed = false
  let closePromise = null
  return {
    endpoint,
    close() {
      if (closed) return closePromise
      closed = true
      closePromise = new Promise(resolve => {
        for (const socket of sockets) {
          try { socket.destroy() } catch { /* ignore */ }
        }
        server.close(() => {
          if (!pipe) {
            try { fs.unlinkSync(endpoint) } catch { /* ignore */ }
          }
          resolve()
        })
      })
      return closePromise
    },
  }
}

/**
 * Send one NDJSON control command (`status` or `stop`) to a running control server.
 */
export function queryControlServer({ endpoint, nonce, action = 'status', timeoutMs = 1500 } = {}) {
  if (typeof endpoint !== 'string' || endpoint.length === 0) {
    return Promise.reject(new Error('queryControlServer requires a non-empty endpoint'))
  }
  if (typeof nonce !== 'string' || nonce.length === 0) {
    return Promise.reject(new Error('queryControlServer requires a non-empty nonce'))
  }

  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint)
    const chunks = []
    let totalBytes = 0
    let finished = false
    let responseBuf = null
    let eofFallback = null

    const cleanup = () => {
      clearTimeout(timer)
      if (eofFallback) clearTimeout(eofFallback)
      socket.removeAllListeners()
      socket.destroy()
    }

    const fail = error => {
      if (finished) return
      if (responseBuf !== null) {
        succeed(responseBuf)
        return
      }
      finished = true
      cleanup()
      reject(error)
    }

    const succeed = buf => {
      if (finished) return
      finished = true
      cleanup()
      const text = buf.toString('utf8').trim()
      if (!text) {
        reject(new Error('Empty response from control server'))
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch (error) {
        reject(error)
      }
    }

    const timer = setTimeout(() => {
      if (responseBuf !== null) {
        succeed(responseBuf)
        return
      }
      fail(Object.assign(new Error('Control query timed out after ' + timeoutMs + 'ms'), { code: 'ETIMEDOUT' }))
    }, timeoutMs)
    timer.unref?.()

    socket.once('error', fail)
    socket.once('connect', () => {
      socket.write(JSON.stringify({ nonce, action }) + '\n')
    })
    socket.on('data', chunk => {
      if (finished || responseBuf !== null) return
      const nl = chunk.indexOf(0x0a)
      if (nl === -1) {
        totalBytes += chunk.byteLength
        if (totalBytes > MAX_CONTROL_RESPONSE_BYTES) {
          fail(new Error('Control response exceeded maximum byte limit'))
          return
        }
        chunks.push(chunk)
        return
      }
      totalBytes += nl
      if (totalBytes > MAX_CONTROL_RESPONSE_BYTES) {
        fail(new Error('Control response exceeded maximum byte limit'))
        return
      }
      chunks.push(chunk.subarray(0, nl))
      responseBuf = Buffer.concat(chunks)
      if (socket.readableEnded || socket.destroyed) {
        succeed(responseBuf)
      } else {
        eofFallback = setTimeout(() => {
          if (!finished && responseBuf !== null) succeed(responseBuf)
        }, 25)
        eofFallback.unref?.()
      }
    })
    socket.once('end', () => {
      if (!finished) succeed(responseBuf ?? Buffer.concat(chunks))
    })
    socket.once('close', () => {
      if (!finished && responseBuf !== null) succeed(responseBuf)
    })
  })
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
