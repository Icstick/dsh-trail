// One Remote stream (and shared multiplexed stream pool) over /api/remote.mux,
// exposed as an async iterable of frames.
import WebSocket from 'ws'
import { randomUUID } from 'node:crypto'
import { assertTransportPolicy, isLoopbackHost } from './rpc.mjs'

export { assertTransportPolicy, isLoopbackHost }

const STREAM_PROTOCOLS = ['http:', 'https:', 'ws:', 'wss:']
const defaultWarning = msg => {
  if (msg) process.stderr.write('dsh-trail: ' + msg + '\n')
}

function buildMuxTarget({ base, cookie, authority: claimed, allowInsecure = false }) {
  const policy = assertTransportPolicy(base, { allowInsecure, protocols: STREAM_PROTOCOLS })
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
  return { policy, wsUrl, headers }
}

function closeWsSocket(socket) {
  if (!socket) return
  try {
    if (socket.readyState === WebSocket.OPEN) socket.close()
    else if (socket.readyState === WebSocket.CONNECTING) socket.terminate()
  } catch {}
}

function sendFrame(socket, payload) {
  try {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload))
      return true
    }
  } catch {}
  return false
}

function createHeartbeat({ socket, pingIntervalMs, isPaused = () => false, onTimeout }) {
  let timer = null
  let alive = true
  const clear = () => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }
  const touch = () => { alive = true }
  const start = () => {
    alive = true
    if (!Number.isFinite(pingIntervalMs) || pingIntervalMs <= 0) return
    clear()
    timer = setInterval(() => {
      if (isPaused()) {
        alive = true
        return
      }
      if (!alive) {
        clear()
        onTimeout()
        return
      }
      alive = false
      try {
        if (socket.readyState === WebSocket.OPEN) socket.ping()
      } catch {}
    }, pingIntervalMs)
    timer.unref?.()
  }
  return { start, clear, touch }
}

function createStreamChannel({
  endpoint,
  maxInbox,
  signal,
  onOverflow,
  onHighWater,
  onLowWater,
  onCleanup,
}) {
  if (!Number.isInteger(maxInbox) || maxInbox <= 0) {
    throw new RangeError('maxInbox must be a positive integer: ' + maxInbox)
  }

  let inbox = []
  let head = 0
  let wake = null
  let closed = false
  let failure = null
  let remoteEnded = false

  const queued = () => inbox.length - head
  const highWater = Math.max(1, Math.floor(maxInbox * 0.75))
  const lowWater = maxInbox <= 1 ? 0 : Math.min(highWater - 1, Math.floor(maxInbox * 0.25))

  const pump = () => {
    if (wake) {
      const resume = wake
      wake = null
      resume()
    }
  }

  const pushFrame = frame => {
    if (failure || closed) return false
    if (queued() >= maxInbox) {
      failure = Object.assign(
        new Error('stream ' + endpoint + ': inbox overflow (' + maxInbox + ')'),
        { code: 'ERR_STREAM_OVERFLOW' },
      )
      onOverflow?.()
      pump()
      return false
    }
    inbox.push(frame)
    onHighWater?.(queued(), highWater)
    pump()
    return true
  }

  const fail = error => {
    if (!failure) failure = error
    pump()
  }

  const close = () => {
    closed = true
    pump()
  }

  async function* consume() {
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
          onLowWater?.(queued(), lowWater)
          if (frame.type === 'error') {
            remoteEnded = true
            const code = frame.error?.code ?? 'UNKNOWN'
            const message = frame.error?.message ?? 'unknown error'
            const error = new Error('stream ' + endpoint + ': ' + code + ' — ' + message)
            error.code = code
            throw error
          }
          if (frame.type === 'end') {
            remoteEnded = true
            return
          }
          if (frame.type === 'item') {
            yield frame.value
            continue
          }
          // Newer Host, older client: skipping one frame beats dropping a live
          // stream over a kind this build has never heard of.
          continue
        }
        if (failure) throw failure
        if (closed) return
        await new Promise(resolve => { wake = resolve })
      }
    } finally {
      onCleanup?.({ remoteEnded })
      inbox.length = 0
      head = 0
    }
  }

  return {
    pushFrame,
    fail,
    close,
    consume,
  }
}

/**
 * Multiplex multiple logical streams over a single `/api/remote.mux` WebSocket.
 * Backpressure and overflow (`maxInbox`) are enforced per logical stream so a slow
 * consumer never pauses the shared TCP socket or starves heartbeat pongs.
 */
export function createStreamMux({
  base,
  cookie,
  authority: claimed,
  allowInsecure = false,
  onWarning = defaultWarning,
  maxPayload = 16 * 1024 * 1024,
  pingIntervalMs = 20_000,
  WebSocketImpl = WebSocket,
} = {}) {
  if (!Number.isFinite(maxPayload) || maxPayload <= 0) {
    throw new RangeError('maxPayload must be a positive finite number: ' + maxPayload)
  }

  let socket = null
  let socketEpoch = 0
  let heartbeat = null
  let warned = false
  const streams = new Map()

  const detachSocket = target => {
    if (socket !== target) return
    heartbeat?.clear()
    heartbeat = null
    socket = null
    socketEpoch += 1
  }

  const closeIfIdle = () => {
    if (streams.size > 0 || !socket) return
    const active = socket
    detachSocket(active)
    closeWsSocket(active)
  }

  const failAllAndClose = (target, error) => {
    if (socket !== target) return
    const entries = [...streams.values()]
    streams.clear()
    detachSocket(target)
    for (const entry of entries) entry.channel.fail(error)
    try { target.terminate?.() } catch { closeWsSocket(target) }
  }

  const ensureSocket = target => {
    if (socket && (socket.readyState === WebSocketImpl.CONNECTING || socket.readyState === WebSocketImpl.OPEN)) {
      return socket
    }
    const ws = new WebSocketImpl(target.wsUrl.href, { headers: target.headers, maxPayload })
    const epoch = ++socketEpoch
    socket = ws
    const hb = createHeartbeat({
      socket: ws,
      pingIntervalMs,
      onTimeout: () => {
        if (epoch !== socketEpoch) return
        const err = Object.assign(
          new Error('stream mux: heartbeat timeout'),
          { code: 'ERR_HEARTBEAT_TIMEOUT' },
        )
        failAllAndClose(ws, err)
      },
    })
    heartbeat = hb

    ws.on('open', () => {
      if (epoch !== socketEpoch) return
      for (const entry of streams.values()) {
        if (!entry.openSent) {
          if (sendFrame(ws, { type: 'open', streamId: entry.streamId, endpoint: entry.endpoint, payload: { args: entry.args } })) {
            entry.openSent = true
          }
        }
      }
      hb.start()
    })
    ws.on('pong', () => {
      if (epoch === socketEpoch) hb.touch()
    })
    ws.on('message', data => {
      if (epoch !== socketEpoch) return
      hb.touch()
      let frame
      try { frame = JSON.parse(String(data)) } catch { return }
      if (!frame || typeof frame !== 'object' || typeof frame.streamId !== 'string') return
      const entry = streams.get(frame.streamId)
      if (!entry) return
      entry.channel.pushFrame(frame)
    })
    ws.on('error', error => {
      if (epoch !== socketEpoch) return
      failAllAndClose(ws, error)
    })
    ws.on('close', () => {
      if (epoch !== socketEpoch) return
      const entries = [...streams.values()]
      streams.clear()
      detachSocket(ws)
      for (const entry of entries) entry.channel.close()
    })

    return ws
  }

  async function* openMuxStream({
    endpoint,
    args,
    signal,
    maxInbox = 4096,
    maxPayload: streamMaxPayload,
    onWarning: streamOnWarning,
  } = {}) {
    if (streamMaxPayload !== undefined && (!Number.isFinite(streamMaxPayload) || streamMaxPayload <= 0)) {
      throw new RangeError('maxPayload must be a positive finite number: ' + streamMaxPayload)
    }
    if (!Number.isInteger(maxInbox) || maxInbox <= 0) {
      throw new RangeError('maxInbox must be a positive integer: ' + maxInbox)
    }
    const target = buildMuxTarget({ base, cookie, authority: claimed, allowInsecure })
    if (target.policy.warning && !warned) {
      warned = true
      ;(streamOnWarning ?? onWarning)?.(target.policy.warning)
    }
    if (signal?.aborted) return

    const streamId = randomUUID()
    const entry = {
      streamId,
      endpoint,
      args,
      openSent: false,
      channel: null,
    }

    const cancelOnWire = () => {
      if (entry.openSent && socket?.readyState === WebSocketImpl.OPEN) {
        sendFrame(socket, { type: 'cancel', streamId })
      }
    }

    const onAbort = () => {
      const removed = streams.delete(streamId)
      if (removed) cancelOnWire()
      entry.channel.close()
      closeIfIdle()
    }

    const channel = createStreamChannel({
      endpoint,
      maxInbox,
      signal,
      onOverflow: () => {
        const removed = streams.delete(streamId)
        if (removed) cancelOnWire()
        closeIfIdle()
      },
      onCleanup: ({ remoteEnded }) => {
        signal?.removeEventListener('abort', onAbort)
        const removed = streams.delete(streamId)
        if (removed && !remoteEnded) cancelOnWire()
        closeIfIdle()
      },
    })
    entry.channel = channel

    streams.set(streamId, entry)
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const ws = ensureSocket(target)
      if (ws.readyState === WebSocketImpl.OPEN && !entry.openSent) {
        if (sendFrame(ws, { type: 'open', streamId, endpoint, payload: { args } })) {
          entry.openSent = true
        }
      }
      yield* channel.consume()
    } catch (error) {
      if (!signal?.aborted) throw error
    }
  }

  const close = () => {
    const active = socket
    const entries = [...streams.values()]
    streams.clear()
    detachSocket(active)
    for (const entry of entries) {
      if (entry.openSent && active?.readyState === WebSocketImpl.OPEN) {
        sendFrame(active, { type: 'cancel', streamId: entry.streamId })
      }
      entry.channel.close()
    }
    closeWsSocket(active)
  }

  return {
    openStream: openMuxStream,
    followSession: options => followSession({
      base,
      cookie,
      authority: claimed,
      allowInsecure,
      onWarning,
      openStream: openMuxStream,
      ...options,
    }),
    close,
    get streamCount() { return streams.size },
    get readyState() { return socket ? socket.readyState : WebSocketImpl.CLOSED },
  }
}

export async function* openStream({
  mux,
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
  if (mux && typeof mux.openStream === 'function') {
    yield* mux.openStream({ endpoint, args, signal, maxPayload, maxInbox, onWarning })
    return
  }
  if (!Number.isFinite(maxPayload) || maxPayload <= 0) {
    throw new RangeError('maxPayload must be a positive finite number: ' + maxPayload)
  }
  if (!Number.isInteger(maxInbox) || maxInbox <= 0) {
    throw new RangeError('maxInbox must be a positive integer: ' + maxInbox)
  }
  const target = buildMuxTarget({ base, cookie, authority: claimed, allowInsecure })
  if (target.policy.warning) onWarning?.(target.policy.warning)
  if (signal?.aborted) return

  const socket = new WebSocket(target.wsUrl.href, { headers: target.headers, maxPayload })
  const streamId = randomUUID()
  let paused = false
  let abortedLocally = false

  const heartbeat = createHeartbeat({
    socket,
    pingIntervalMs,
    isPaused: () => paused,
    onTimeout: () => {
      const err = Object.assign(
        new Error('stream ' + endpoint + ': heartbeat timeout'),
        { code: 'ERR_HEARTBEAT_TIMEOUT' },
      )
      channel.fail(err)
      try { socket.terminate() } catch {}
    },
  })

  const channel = createStreamChannel({
    endpoint,
    maxInbox,
    signal,
    onOverflow: () => {
      heartbeat.clear()
      try {
        if (socket.readyState === WebSocket.OPEN) socket.close(1008, 'inbox overflow')
        else socket.terminate()
      } catch {}
    },
    onHighWater: (q, highWater) => {
      if (!paused && q >= highWater) {
        paused = true
        try { socket._socket?.pause?.() } catch {}
      }
    },
    onLowWater: (q, lowWater) => {
      if (paused && q <= lowWater) {
        paused = false
        // Pings sent while paused went unanswered by construction, so start the
        // countdown over here instead of failing on the first tick after resume.
        heartbeat.touch()
        try { socket._socket?.resume?.() } catch {}
      }
    },
    onCleanup: () => {
      heartbeat.clear()
      signal?.removeEventListener('abort', abort)
      closeWsSocket(socket)
    },
  })

  socket.on('open', () => {
    // A send that throws inside this ws listener would escape as a process-level
    // exception. A failed open frame is the heartbeat's call, not the socket's.
    sendFrame(socket, { type: 'open', streamId, endpoint, payload: { args } })
    heartbeat.start()
  })
  socket.on('pong', () => { heartbeat.touch() })
  socket.on('message', data => {
    heartbeat.touch()
    let frame
    try { frame = JSON.parse(String(data)) } catch { return }
    if (!frame || typeof frame !== 'object' || frame.streamId !== streamId) return
    channel.pushFrame(frame)
  })
  socket.on('error', error => {
    if (abortedLocally || signal?.aborted) return
    channel.fail(error)
  })
  socket.on('close', () => {
    heartbeat.clear()
    channel.close()
  })

  const abort = () => {
    abortedLocally = true
    heartbeat.clear()
    sendFrame(socket, { type: 'cancel', streamId })
    closeWsSocket(socket)
    channel.close()
  }
  signal?.addEventListener('abort', abort, { once: true })

  yield* channel.consume()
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
  openStream: openStreamImpl = openStream,
  mux,
}) {
  const stream = openStreamImpl({
    mux,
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
