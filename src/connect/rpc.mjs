// Unary Remote RPC over node:http. Host stays a real header so an SSH tunnel
// to a peer's loopback works without rewriting the request.
import http from 'node:http'
import https from 'node:https'
import { randomUUID } from 'node:crypto'

const HTTP_PROTOCOLS = ['http:', 'https:']
const ALL_PROTOCOLS = ['http:', 'https:', 'ws:', 'wss:']
const defaultWarning = msg => {
  if (msg) process.stderr.write('dsh-trail: ' + msg + '\n')
}

export function makeAbortError(reason) {
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  if (reason !== undefined) err.cause = reason
  return err
}

export function throwIfAborted(signal) {
  if (signal?.aborted) throw makeAbortError(signal.reason)
}

export function combineSignals(...signals) {
  const active = signals.filter(Boolean)
  if (active.length === 0) return undefined
  if (active.length === 1) return active[0]
  return AbortSignal.any(active)
}

export function isLoopbackHost(hostname) {
  if (typeof hostname !== 'string' || !hostname) return false
  const clean = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (clean === 'localhost' || clean === '::1') return true
  if (/^(?:0{1,4}:){7}0{0,3}1$/.test(clean) || /^::0{0,3}1$/.test(clean)) return true
  return /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(clean)
}

export function assertTransportPolicy(
  base,
  { allowInsecure = false, protocols = ALL_PROTOCOLS } = {},
) {
  const url = new URL(base)
  if (!protocols.includes(url.protocol)) {
    const err = new Error('不支持的协议 ' + url.protocol + '：仅允许 ' + protocols.join(', '))
    err.code = 'ERR_UNSUPPORTED_PROTOCOL'
    throw err
  }
  const loopback = isLoopbackHost(url.hostname)
  const secure = url.protocol === 'https:' || url.protocol === 'wss:'
  if (secure) {
    return { url, protocol: url.protocol, secure: true, loopback, insecureAllowed: false, warning: null }
  }
  if (loopback) {
    return { url, protocol: url.protocol, secure: false, loopback: true, insecureAllowed: false, warning: null }
  }
  if (!allowInsecure) {
    const err = new Error(
      `拒绝向非回环地址 ${url.origin} 明文（${url.protocol}）传输会话 Cookie。` +
      `如需继续，请在 ~/.dsh-trail/config.toml 对应 [[hosts]] 下添加 allow_insecure = true（仅限可信内网/加密隧道），` +
      `或改用 ssh 隧道 / https: 端点。`
    )
    err.code = 'ERR_INSECURE_TRANSPORT'
    throw err
  }
  return {
    url,
    protocol: url.protocol,
    secure: false,
    loopback: false,
    insecureAllowed: true,
    warning: `警告：正在通过非回环明文 ${url.protocol}（${url.origin}）传输会话凭据，存在网络嗅探风险（allow_insecure = true）。`,
  }
}

export function createRpc(baseOrOptions, maybeCookie, maybeOptions = {}) {
  const opts = typeof baseOrOptions === 'string'
    ? { base: baseOrOptions, cookie: maybeCookie, ...(maybeOptions ?? {}) }
    : (baseOrOptions ?? {})
  const {
    base,
    cookie,
    authority: claimed,
    allowInsecure = false,
    onWarning = defaultWarning,
    timeoutMs = 15_000,
    maxResponseBytes = 16 * 1024 * 1024,
  } = opts
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive finite number: ' + timeoutMs)
  }
  if (!Number.isFinite(maxResponseBytes) || maxResponseBytes <= 0) {
    throw new RangeError('maxResponseBytes must be a positive finite number: ' + maxResponseBytes)
  }
  const policy = assertTransportPolicy(base, { allowInsecure, protocols: HTTP_PROTOCOLS })
  if (policy.warning) onWarning?.(policy.warning)
  const url = policy.url
  const secure = policy.secure
  const client = secure ? https : http
  // Behind a tunnel the Host sees the peer's authority; origin and Host must both say so.
  const authority = claimed ?? url.host
  const originScheme = secure ? 'https://' : 'http://'
  return function call(method, args, signal) {
    return new Promise((resolve, reject) => {
      let settled = false
      const finishResolve = value => {
        if (settled) return
        settled = true
        resolve(value)
      }
      const finishReject = error => {
        if (settled) return
        settled = true
        reject(error)
      }
      const body = JSON.stringify({
        type: 'client-request', rpcId: randomUUID(), method, payload: { args },
      })
      const headers = {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        host: authority,
        origin: originScheme + authority,
      }
      if (cookie !== undefined && cookie !== null) headers.cookie = cookie
      const timeoutSignal = AbortSignal.timeout(timeoutMs)
      const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
      const request = client.request({
        host: url.hostname.replace(/^\[|\]$/g, ''),
        port: Number(url.port || (secure ? 443 : 80)),
        path: '/api/' + method,
        method: 'POST',
        headers,
        // A Host that stops answering must not freeze the composer; every call
        // gets a deadline even when the caller brings its own signal.
        signal: combinedSignal,
      }, response => {
        const chunks = []
        let totalBytes = 0
        let ended = false
        let tooLarge = false
        response.on('data', chunk => {
          if (settled || tooLarge) return
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          totalBytes += buf.length
          if (totalBytes > maxResponseBytes) {
            tooLarge = true
            const err = new Error(method + ': response exceeds ' + maxResponseBytes + ' bytes')
            err.code = 'ERR_RESPONSE_TOO_LARGE'
            finishReject(err)
            response.destroy()
            request.destroy()
            return
          }
          chunks.push(buf)
        })
        response.on('error', error => {
          if (timeoutSignal.aborted && !signal?.aborted) {
            finishReject(new Error(method + ': ' + timeoutMs + 'ms 内没有回应'))
          } else {
            finishReject(error)
          }
        })
        response.on('close', () => {
          if (settled || ended || tooLarge) return
          if (timeoutSignal.aborted && !signal?.aborted) {
            finishReject(new Error(method + ': ' + timeoutMs + 'ms 内没有回应'))
          } else if (signal?.aborted) {
            finishReject(makeAbortError(signal.reason))
          } else {
            finishReject(new Error(method + ': response stream closed prematurely'))
          }
        })
        response.on('end', () => {
          ended = true
          if (settled || tooLarge) return
          const text = Buffer.concat(chunks, totalBytes).toString('utf8')
          let envelope
          try { envelope = JSON.parse(text) } catch {
            finishReject(new Error(method + ': HTTP ' + response.statusCode + ' ' + text.slice(0, 200)))
            return
          }
          if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) || envelope.type !== 'server-response') {
            // An error answer (401 / 502 / a proxy page) is often JSON that is not
            // an envelope; dropping the status left the caller unable to tell it
            // from a client-side bug.
            const err = new Error(method + ': unexpected envelope (HTTP ' + response.statusCode + ')')
            err.statusCode = response.statusCode
            finishReject(err)
            return
          }
          const result = envelope.result
          if (!result || typeof result !== 'object' || Array.isArray(result)) {
            finishReject(new Error(method + ': invalid server-response result'))
            return
          }
          if (!result.ok) {
            const code = result.error?.code ?? 'UNKNOWN'
            const message = result.error?.message ?? 'unknown error'
            const error = new Error(method + ': ' + code + ' — ' + message)
            error.code = code
            error.details = result.error?.details
            finishReject(error)
            return
          }
          finishResolve(result.value)
        })
      })
      request.on('error', error => {
        if (timeoutSignal.aborted && !signal?.aborted) {
          finishReject(new Error(method + ': ' + timeoutMs + 'ms 内没有回应'))
        } else {
          finishReject(error)
        }
      })
      request.end(body)
    })
  }
}
