// Local IPC control endpoint (Windows Named Pipe / POSIX Unix Domain Socket)
// with constant-time nonce authentication and post-listen error handling.
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { ensurePrivateDir } from '../private-fs.mjs'

const MAX_CONTROL_BYTES = 8192
const MAX_CONTROL_RESPONSE_BYTES = 65536
const UDS_PROBE_TIMEOUT_MS = 200
const MAX_POSIX_SUN_PATH_BYTES = 100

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
  onError,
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

  // Keep a post-listen error handler attached so runtime socket/pipe errors do
  // not turn into uncaught EventEmitter 'error' crashes after listen() resolves.
  const onPostListenError = error => {
    onError?.(error)
  }

  await new Promise((resolve, reject) => {
    const onListenError = error => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.removeListener('error', onListenError)
      server.on('error', onPostListenError)
      resolve()
    }
    server.once('error', onListenError)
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
    server,
    close() {
      if (closed) return closePromise
      closed = true
      closePromise = new Promise(resolve => {
        for (const socket of sockets) {
          try { socket.destroy() } catch { /* ignore */ }
        }
        server.close(() => {
          server.removeListener('error', onPostListenError)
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
