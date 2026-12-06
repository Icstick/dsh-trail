// One Remote stream over /api/remote.mux, exposed as an async iterable of frames.
import WebSocket from 'ws'
import { randomUUID } from 'node:crypto'
import { assertTransportPolicy, isLoopbackHost } from './rpc.mjs'

export { assertTransportPolicy, isLoopbackHost }

const STREAM_PROTOCOLS = ['http:', 'https:', 'ws:', 'wss:']
const defaultWarning = msg => {
  if (msg) process.stderr.write('dsh-trail: ' + msg + '\n')
}

export async function* openStream({
  base,
  cookie,
  authority: claimed,
  allowInsecure = false,
  onWarning = defaultWarning,
  endpoint,
  args,
  signal,
  maxPayload = 16 * 1024 * 1024,
  maxInbox = 4096,
  pingIntervalMs = 20_000,
}) {
  if (!Number.isFinite(maxPayload) || maxPayload <= 0) {
    throw new RangeError('maxPayload must be a positive finite number: ' + maxPayload)
  }
  if (!Number.isInteger(maxInbox) || maxInbox <= 0) {
    throw new RangeError('maxInbox must be a positive integer: ' + maxInbox)
  }
  const policy = assertTransportPolicy(base, { allowInsecure, protocols: STREAM_PROTOCOLS })
  if (policy.warning) onWarning?.(policy.warning)
  if (signal?.aborted) return

  const url = policy.url
  const secure = policy.secure
  const authority = claimed ?? url.host
  const originScheme = secure ? 'https://' : 'http://'
  const wsUrl = new URL('/api/remote.mux', url)
  wsUrl.protocol = secure ? 'wss:' : 'ws:'
  const headers = {
    origin: originScheme + authority,
    host: authority,
  }
  if (cookie !== undefined && cookie !== null) headers.cookie = cookie
  const socket = new WebSocket(wsUrl.href, { headers, maxPayload })

  const streamId = randomUUID()
  let inbox = []
  let head = 0
  let paused = false
  let wake = null
  let closed = false
  let failure = null
  let pingTimer = null
  let alive = true
  let abortedLocally = false

  const queued = () => inbox.length - head
  const highWater = Math.max(1, Math.floor(maxInbox * 0.75))
  const lowWater = maxInbox <= 1 ? 0 : Math.min(highWater - 1, Math.floor(maxInbox * 0.25))

  const pump = () => { if (wake) { const resume = wake; wake = null; resume() } }
  const clearHeartbeat = () => {
    if (pingTimer) {
      clearInterval(pingTimer)
      pingTimer = null
    }
  }
  const closeSocket = () => {
    try {
      if (socket.readyState === WebSocket.OPEN) socket.close()
      else if (socket.readyState === WebSocket.CONNECTING) socket.terminate()
    } catch {}
  }

  socket.on('open', () => {
    // A send that throws inside this ws listener would escape as a process-level
    // exception. A failed open frame is the heartbeat's call, not the socket's.
    try { socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } })) } catch {}
    alive = true
    if (Number.isFinite(pingIntervalMs) && pingIntervalMs > 0) {
      pingTimer = setInterval(() => {
        // A paused socket is not being read, so the pong for the last ping cannot
        // arrive: judging the peer dead here killed a stream that was merely
        // waiting on its reader. Resume restarts the countdown below.
        if (paused) {
          alive = true
          return
        }
        if (!alive) {
          failure = Object.assign(
            new Error('stream ' + endpoint + ': heartbeat timeout'),
            { code: 'ERR_HEARTBEAT_TIMEOUT' },
          )
          clearHeartbeat()
          try { socket.terminate() } catch {}
          pump()
          return
        }
        alive = false
        try {
          if (socket.readyState === WebSocket.OPEN) socket.ping()
        } catch {}
      }, pingIntervalMs)
      pingTimer.unref?.()
    }
  })
  socket.on('pong', () => { alive = true })
  socket.on('message', data => {
    alive = true
    if (failure) return
    let frame
    try { frame = JSON.parse(String(data)) } catch { return }
    if (!frame || typeof frame !== 'object' || frame.streamId !== streamId) return
    if (queued() >= maxInbox) {
      failure = Object.assign(
        new Error('stream ' + endpoint + ': inbox overflow (' + maxInbox + ')'),
        { code: 'ERR_STREAM_OVERFLOW' },
      )
      clearHeartbeat()
      try {
        if (socket.readyState === WebSocket.OPEN) socket.close(1008, 'inbox overflow')
        else socket.terminate()
      } catch {}
      pump()
      return
    }
    inbox.push(frame)
    if (!paused && queued() >= highWater) {
      paused = true
      try { socket._socket?.pause?.() } catch {}
    }
    pump()
  })
  socket.on('error', error => {
    if (abortedLocally || signal?.aborted) return
    if (!failure) failure = error
    pump()
  })
  socket.on('close', () => {
    clearHeartbeat()
    closed = true
    pump()
  })

  const abort = () => {
    abortedLocally = true
    clearHeartbeat()
    try {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'cancel', streamId }))
      }
    } catch {}
    closeSocket()
    pump()
  }
  signal?.addEventListener('abort', abort, { once: true })

  try {
    while (true) {
      if (signal?.aborted) return
      if (queued() > 0) {
        const frame = inbox[head]
        inbox[head] = undefined
        head += 1
        if (head === inbox.length) {
          inbox.length = 0
          head = 0
        } else if (head >= 1024 && head * 2 >= inbox.length) {
          inbox = inbox.slice(head)
          head = 0
        }
        if (paused && queued() <= lowWater) {
          paused = false
          // Pings sent while paused went unanswered by construction, so start the
          // countdown over here instead of failing on the first tick after resume.
          alive = true
          try { socket._socket?.resume?.() } catch {}
        }
        if (frame.type === 'error') {
          const code = frame.error?.code ?? 'UNKNOWN'
          const message = frame.error?.message ?? 'unknown error'
          const error = new Error('stream ' + endpoint + ': ' + code + ' — ' + message)
          error.code = code
          throw error
        }
        if (frame.type === 'end') return
        if (frame.type === 'item') { yield frame.value; continue }
        // Newer Host, older client: skipping one frame beats dropping a live
        // stream over a kind this build has never heard of.
        continue
      }
      if (failure) throw failure
      if (closed) return
      await new Promise(resolve => { wake = resolve })
    }
  } finally {
    clearHeartbeat()
    signal?.removeEventListener('abort', abort)
    closeSocket()
    inbox.length = 0
    head = 0
  }
}

/**
 * @param throughSeq resume point: the Host replays everything after this seq, so
 *   a dropped stream can be re-opened without losing or duplicating events.
 */
export async function* followSession({
  base,
  cookie,
  authority,
  allowInsecure = false,
  onWarning,
  sessionId,
  maxMessages = 50,
  assistantStream = true,
  throughSeq = null,
  signal,
  maxPayload,
  maxInbox,
  pingIntervalMs,
}) {
  const stream = openStream({
    base,
    cookie,
    authority,
    allowInsecure,
    onWarning,
    endpoint: 'session/follow',
    signal,
    maxPayload,
    maxInbox,
    pingIntervalMs,
    args: { request: {
      address: { kind: 'session', sessionId },
      activate: true,
      assistantStream: true,
      throughSeq,
      maxMessages,
    } },
  })
  if (assistantStream !== false) {
    yield* stream
    return
  }
  for await (const frame of stream) {
    if (frame?.type === 'assistant-stream') continue
    yield frame
  }
}
