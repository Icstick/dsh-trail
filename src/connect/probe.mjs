// Finding the Host: either one of the documented ports, or whatever is listening
// on loopback and answers the way a DSH Host does.
//
// Safety boundary (written down in docs/state.md): the probe never carries a
// cookie, only ever issues GET, and never leaves loopback. What it cannot avoid is
// that walking every listening port looks like a scan to security software, and
// that a stranger service answering 401 with the body "unauthorized" would be
// mistaken for a Host. Both are noted rather than solved: solving the second needs
// the Host's cooperation, which this client does not control.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { combineSignals, isLoopbackHost, makeAbortError, throwIfAborted } from './rpc.mjs'

const execFileAsync = promisify(execFile)

export const DOCUMENTED_PORTS = [3080, 2830, 19387, 38080]

const LOOPBACK = new Set(['127.0.0.1', '::1', '0.0.0.0', '::'])

/**
 * Only ports owned by a process that could be a Host. Without this filter the
 * probe hits every stranger on loopback — measured on this machine: 65 listening
 * ports, and one of them (the Antigravity language server) answers 401 with the
 * body "unauthorized", which made it look exactly like a DSH Host.
 */
const HOST_PROCESS = /^(node(\.exe)?|dsh|DeepSeek Harness(\.exe)?)/i
const DARWIN_HOST_PROCESS = /^(node|dsh|DeepSeek)/i

const DEFAULT_EXEC_TIMEOUT_MS = 5000
const DEFAULT_EXEC_MAX_BUFFER = 16 * 1024 * 1024

function isAbortError(error, signal) {
  return Boolean(signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR')
}

async function runExec(run, cmd, args, { encoding = 'utf8', timeoutMs, maxBuffer, signal }) {
  if (run) {
    const out = await run(cmd, args, {
      encoding,
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
      signal,
    })
    return typeof out === 'string' ? out : String(out?.stdout ?? out ?? '')
  }
  const { stdout } = await execFileAsync(cmd, args, {
    encoding,
    timeout: timeoutMs,
    maxBuffer,
    windowsHide: true,
    signal,
  })
  return String(stdout ?? '')
}

/** Ports listening on loopback owned by a Host-like process, lowest first. */
export async function listenerPorts({
  platform = process.platform,
  run,
  execTimeoutMs = DEFAULT_EXEC_TIMEOUT_MS,
  maxBuffer = DEFAULT_EXEC_MAX_BUFFER,
  signal,
} = {}) {
  throwIfAborted(signal)
  const ports = new Set()
  const execOpts = { encoding: 'utf8', timeoutMs: execTimeoutMs, maxBuffer, signal }
  try {
    if (platform === 'win32') {
      const [netstatOut, tasklistOut] = await Promise.all([
        runExec(run, 'netstat', ['-ano', '-p', 'TCP'], execOpts),
        runExec(run, 'tasklist', ['/FO', 'CSV', '/NH'], execOpts),
      ])
      throwIfAborted(signal)
      const owners = new Map()
      for (const line of netstatOut.split('\n')) {
        if (!/LISTENING/i.test(line)) continue
        const cols = line.trim().split(/\s+/)
        const match = /([0-9.]+|\[[0-9a-f:]+\]):(\d+)$/i.exec(cols[1] ?? '')
        if (!match) continue
        const host = match[1].replace(/^\[|\]$/g, '')
        if (LOOPBACK.has(host) || isLoopbackHost(host)) owners.set(Number(match[2]), Number(cols[4]))
      }
      const names = new Map()
      for (const line of tasklistOut.split('\n')) {
        const match = /^"([^"]+)","(\d+)"/.exec(line.trim())
        if (match) names.set(Number(match[2]), match[1])
      }
      for (const [port, pid] of owners) {
        if (port > 1024 && port <= 65535 && HOST_PROCESS.test(names.get(pid) ?? '')) ports.add(port)
      }
    } else if (platform === 'darwin') {
      const lsofOut = await runExec(run, 'lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], execOpts)
      throwIfAborted(signal)
      for (const line of lsofOut.split('\n')) {
        if (!/\(LISTEN\)\s*$/i.test(line)) continue
        const trimmed = line.trim()
        if (!trimmed) continue
        const cols = trimmed.split(/\s+/)
        const cmd = (cols[0] ?? '').replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) =>
          String.fromCharCode(parseInt(hex, 16)),
        ).trim()
        if (!DARWIN_HOST_PROCESS.test(cmd)) continue
        const match = /(?:^|\s)(\*|[0-9.]+|\[[0-9a-f:]+\]):(\d+)\s+\(LISTEN\)\s*$/i.exec(trimmed)
        if (!match) continue
        const host = match[1].replace(/^\[|\]$/g, '').toLowerCase()
        if (host !== '*' && !LOOPBACK.has(host) && !isLoopbackHost(host)) continue
        const port = Number(match[2])
        if (port > 1024 && port <= 65535) ports.add(port)
      }
    } else {
      const ssOut = await runExec(run, 'ss', ['-ltnpH'], execOpts)
      throwIfAborted(signal)
      for (const line of ssOut.split('\n')) {
        const cols = line.trim().split(/\s+/)
        const match = /([0-9.]+|\[[0-9a-f:]+\]):(\d+)$/i.exec(cols[3] ?? '')
        const owner = /users:\(\("([^"]+)"/.exec(line)
        if (!match) continue
        const host = match[1].replace(/^\[|\]$/g, '')
        if (!LOOPBACK.has(host) && !isLoopbackHost(host)) continue
        const port = Number(match[2])
        if (port > 1024 && port <= 65535 && HOST_PROCESS.test(owner?.[1] ?? '')) ports.add(port)
      }
    }
  } catch (error) {
    if (isAbortError(error, signal)) {
      throw makeAbortError(signal?.reason ?? error?.cause)
    }
    return []
  }
  return [...ports].sort((left, right) => left - right)
}

async function readBoundedText(response, maxBytes, { strictLimit = false } = {}) {
  const contentLength = response?.headers?.get?.('content-length')
  if (strictLimit && contentLength !== null && contentLength !== undefined) {
    const advertised = Number(contentLength)
    if (Number.isFinite(advertised) && advertised > maxBytes) {
      await response.body?.cancel?.().catch(() => {})
      return { overflow: true, text: '' }
    }
  }
  if (typeof response?.body?.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const bytes = value instanceof Uint8Array ? value : Buffer.from(value)
        if (strictLimit) {
          total += bytes.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch(() => {})
            return { overflow: true, text: '' }
          }
          chunks.push(bytes)
        } else {
          const take = Math.min(bytes.byteLength, maxBytes - total)
          if (take > 0) {
            chunks.push(bytes.subarray(0, take))
            total += take
          }
          if (total >= maxBytes) {
            await reader.cancel().catch(() => {})
            break
          }
        }
      }
    } finally {
      reader.releaseLock?.()
    }
    return { overflow: false, text: Buffer.concat(chunks, total).toString('utf8').trim() }
  }
  if (typeof response?.text === 'function') {
    const raw = String(await response.text())
    if (strictLimit && Buffer.byteLength(raw, 'utf8') > maxBytes) {
      return { overflow: true, text: '' }
    }
    return { overflow: false, text: raw.slice(0, maxBytes).trim() }
  }
  return { overflow: false, text: '' }
}

/**
 * Whether this base answers like a DSH Host. Every unauthenticated path answers
 * 401 with the body "unauthorized", so this is the least revealing request that
 * still tells a Host from a stranger.
 */
export async function looksLikeHost(base, { fetchImpl = fetch, timeoutMs = 800, maxBytes = 1024, signal } = {}) {
  try {
    if (signal?.aborted) return false
    const url = new URL('/api/session/list', base)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !isLoopbackHost(url.hostname)) {
      return false
    }
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: combineSignals(signal, AbortSignal.timeout(timeoutMs)),
    })
    if (response?.status !== 401) {
      await response?.body?.cancel?.().catch(() => {})
      return false
    }
    const { overflow, text } = await readBoundedText(response, maxBytes, { strictLimit: true })
    if (overflow) return false
    return text === 'unauthorized'
  } catch {
    return false
  }
}

/**
 * Structured HTTP reachability & identity probe for diagnostics (`doctor`).
 */
export async function probeHostEndpoint(base, {
  fetchImpl = fetch,
  looksLikeHostImpl,
  timeoutMs = 1500,
  maxBytes = 1024,
  signal,
} = {}) {
  throwIfAborted(signal)
  const url = new URL('/api/session/list', base)
  if (typeof looksLikeHostImpl === 'function' && isLoopbackHost(url.hostname)) {
    const matched = await looksLikeHostImpl(base, signal ? { signal } : undefined)
    throwIfAborted(signal)
    return matched
      ? { ok: true, status: 401, detail: '401 unauthorized' }
      : { ok: false, kind: 'not_host' }
  }
  let response = null
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: combineSignals(signal, AbortSignal.timeout(timeoutMs)),
    })
    const status = response?.status ?? 0
    if (status >= 300 && status < 400) {
      await response?.body?.cancel?.().catch(() => {})
      return { ok: false, kind: 'redirect', status }
    }
    const { text } = await readBoundedText(response, maxBytes, { strictLimit: false })
    if (status === 401 && text === 'unauthorized') {
      return { ok: true, status: 401, detail: '401 unauthorized' }
    }
    return { ok: false, kind: 'occupied', status }
  } catch (error) {
    try { await response?.body?.cancel?.().catch(() => {}) } catch {}
    if (isAbortError(error, signal)) throw makeAbortError(signal?.reason ?? error?.cause)
    const message = String(error?.cause?.code ?? error?.code ?? error?.message ?? error)
    return { ok: false, kind: 'network', message }
  }
}

/** Probe in small waves: seventy ports should not mean seventy sockets at once. */
export async function probeCandidates(bases, { concurrency = 8, signal, ...options } = {}) {
  for (let index = 0; index < bases.length; index += concurrency) {
    throwIfAborted(signal)
    const wave = bases.slice(index, index + concurrency)
    const answers = await Promise.all(wave.map(base => looksLikeHost(base, { ...options, signal })))
    throwIfAborted(signal)
    const hit = answers.indexOf(true)
    if (hit >= 0) return wave[hit]
  }
  return null
}
