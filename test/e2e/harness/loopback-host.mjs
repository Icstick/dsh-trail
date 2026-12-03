// Self-contained zero-dependency loopback DSH Host for opaque-box E2E tests.
// Implements HTTP discovery/RPCs and raw RFC 6455 WebSocket /api/remote.mux
// using Node.js built-ins only.
import http from 'node:http'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const JOURNAL_VERSION = 4

const b64url = input => Buffer.from(input)
  .toString('base64')
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '')

const unurl = text => Buffer.from(
  String(text).replace(/-/g, '+').replace(/_/g, '/'),
  'base64',
)

function cloneJson(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

function encodeWsFrame(opcode, payload = Buffer.alloc(0)) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8')
  const len = buf.length
  let header
  if (len <= 125) {
    header = Buffer.allocUnsafe(2)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = len
  } else if (len <= 65535) {
    header = Buffer.allocUnsafe(4)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.allocUnsafe(10)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return len === 0 ? header : Buffer.concat([header, buf])
}

function readHttpBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function defaultProjections(title, spec = {}) {
  return {
    title: title ?? spec.title ?? 'Session',
    contextPressure: spec.contextPressure ?? { projectedTokens: 1200, contextWindow: 128000 },
    modelSelection: spec.modelSelection ?? {
      lastUsed: { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'medium' },
      next: { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'medium' },
    },
    tokenUsage: spec.tokenUsage ?? { inputTokens: 800, outputTokens: 400 },
    turnOutline: Array.isArray(spec.turnOutline) ? cloneJson(spec.turnOutline) : [],
    sessionStats: spec.sessionStats ?? { turns: 0, steps: 0, llmMs: 0, toolMs: 0 },
  }
}

export async function createLoopbackHost(options = {}) {
  const listenHost = options.host ?? '127.0.0.1'
  const listenPort = options.port ?? 0
  const authMode = options.authMode ?? 'any' // 'any' | 'hmac' | 'none'
  const secretBuf = options.secret ? unurl(options.secret) : randomBytes(32)
  const secret = b64url(secretBuf)

  const requests = []
  const activeTimers = new Set()
  const wsSockets = new Set()
  const pendingWaiters = new Map() // eventId -> { resolve, reject, sessionId }
  const activeTurns = new Map() // sessionId -> { cancel: fn }

  const state = {
    sessions: new Map(),
    workspaces: Array.isArray(options.workspaces) ? cloneJson(options.workspaces) : [],
    archivedSessionIds: Array.isArray(options.archivedSessionIds) ? [...options.archivedSessionIds] : [],
    pinnedSessionIds: Array.isArray(options.pinnedSessionIds) ? [...options.pinnedSessionIds] : [],
    clients: new Map(), // clientId -> { clientId, socket, streamId }
    pending: new Map(), // eventId -> pendingRecord
    settings: [],
    modelCatalog: cloneJson(options.modelCatalog ?? {
      groups: [
        {
          id: 'deepseek-official',
          models: [
            { id: 'deepseek-chat', name: 'DeepSeek Chat' },
            { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
          ],
        },
      ],
    }),
    behaviors: {
      autoRespond: true,
      assistantStream: true,
      followAutoEnd: false,
      allowUnknownSession: false,
      allowMissingAuth: false,
      allowUnauthGetList: false,
      rpcDelayMs: 0,
      turnDelayMs: 5,
      chunkDelayMs: 2,
      rpcErrors: {},
      chunks: null,
      reasoningChunks: null,
      toolCall: null,
      turnError: null,
      pendingOnPrompt: null,
      onRpc: null,
      ...(options.behavior ?? {}),
    },
  }

  let closed = false
  let closingPromise = null

  const trackTimer = (fn, ms) => {
    const id = setTimeout(() => {
      activeTimers.delete(id)
      fn()
    }, ms)
    id.unref?.()
    activeTimers.add(id)
    return id
  }

  const clearTrackedTimer = id => {
    if (id !== null && id !== undefined) {
      clearTimeout(id)
      activeTimers.delete(id)
    }
  }

  const sleep = ms => new Promise(resolve => {
    if (closed || ms <= 0) { resolve(); return }
    trackTimer(resolve, ms)
  })

  function mintCookie(authority, days = 1) {
    const now = Date.now()
    const body = b64url(JSON.stringify({
      version: 1,
      authority,
      issuedAt: now,
      expiresAt: now + days * 86_400_000,
    }))
    const signature = b64url(createHmac('sha256', secretBuf).update(body).digest())
    const name = 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
    return `${name}=v1.${body}.${signature}`
  }

  function verifyCookieHeader(cookieHeader) {
    if (authMode === 'none') return true
    if (!cookieHeader || typeof cookieHeader !== 'string' || !cookieHeader.trim()) return false
    if (authMode === 'any') return true
    // authMode === 'hmac'
    const parts = cookieHeader.split(';').map(p => p.trim()).filter(Boolean)
    for (const part of parts) {
      const eq = part.indexOf('=')
      if (eq === -1) continue
      const name = part.slice(0, eq)
      const val = part.slice(eq + 1)
      if (!name.startsWith('dsh-auth-') || !val.startsWith('v1.')) continue
      const segs = val.split('.')
      if (segs.length !== 3) continue
      const [, body, sig] = segs
      const expectedSig = b64url(createHmac('sha256', secretBuf).update(body).digest())
      const sigBuf = Buffer.from(sig, 'utf8')
      const expBuf = Buffer.from(expectedSig, 'utf8')
      if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) continue
      try {
        const parsed = JSON.parse(unurl(body).toString('utf8'))
        if (parsed?.version === 1 && typeof parsed.expiresAt === 'number' && parsed.expiresAt > Date.now()) {
          return true
        }
      } catch {}
    }
    return false
  }

  function sendWsJson(socket, obj) {
    if (closed || socket.destroyed || !socket.writable) return false
    try {
      socket.write(encodeWsFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')))
      return true
    } catch {
      return false
    }
  }

  function getOrCreateSessionState(sessionId) {
    return state.sessions.get(sessionId) ?? null
  }

  function seedSession(spec = {}) {
    const sessionId = spec.sessionId ?? spec.id ?? `session-${randomUUID().slice(0, 8)}`
    const existing = state.sessions.get(sessionId)
    const events = Array.isArray(spec.events)
      ? cloneJson(spec.events).map((ev, idx) => ({
        seq: ev.seq ?? idx + 1,
        type: ev.type ?? 'user/message',
        time: ev.time ?? Date.now(),
        data: ev.data ?? {},
      }))
      : (existing?.events ?? [])
    const maxSeq = events.reduce((m, e) => Math.max(m, Number(e.seq) || 0), 0)
    const now = Date.now()
    const title = spec.title ?? existing?.title ?? `Session ${sessionId}`
    const projections = {
      ...defaultProjections(title, spec.projections?.values ?? spec.projections ?? {}),
      ...(existing?.projections ?? {}),
      ...(spec.projections?.values ?? spec.projections ?? {}),
      title,
    }
    const session = {
      sessionId,
      title,
      cwd: spec.cwd ?? existing?.cwd ?? process.cwd(),
      origin: spec.origin ?? existing?.origin ?? 'loopback',
      agentPreset: spec.agentPreset ?? existing?.agentPreset ?? 'engineer',
      running: Boolean(spec.running ?? existing?.running ?? false),
      createdAt: spec.createdAt ?? existing?.createdAt ?? now,
      updatedAt: spec.updatedAt ?? now,
      cursor: spec.cursor ?? Math.max(maxSeq, existing?.cursor ?? 0),
      hasMore: Boolean(spec.hasMore ?? existing?.hasMore ?? false),
      events,
      projections,
      queue: Array.isArray(spec.queue) ? cloneJson(spec.queue) : (existing?.queue ?? []),
      pendingInput: Array.isArray(spec.pendingInput) ? cloneJson(spec.pendingInput) : (existing?.pendingInput ?? []),
      followers: existing?.followers ?? new Set(), // Set<{ socket, streamId }>
    }
    state.sessions.set(sessionId, session)
    return session
  }

  if (Array.isArray(options.sessions)) {
    for (const s of options.sessions) seedSession(s)
  }

  function emitSessionFrame(sessionId, value) {
    const session = state.sessions.get(sessionId)
    if (!session) return 0
    if (value?.type === 'event' && value.event) {
      const ev = cloneJson(value.event)
      if (typeof ev.seq !== 'number') {
        session.cursor += 1
        ev.seq = session.cursor
      } else {
        session.cursor = Math.max(session.cursor, ev.seq)
      }
      if (typeof ev.time !== 'number') ev.time = Date.now()
      session.events.push(ev)
      session.updatedAt = Date.now()
      value = { type: 'event', event: ev }
    }
    let count = 0
    for (const sub of session.followers) {
      if (sendWsJson(sub.socket, { type: 'item', streamId: sub.streamId, value })) {
        count += 1
      }
    }
    return count
  }

  function broadcastEventStream(value) {
    let count = 0
    for (const client of state.clients.values()) {
      if (sendWsJson(client.socket, { type: 'item', streamId: client.streamId, value })) {
        count += 1
      }
    }
    return count
  }

  function queuePending(spec = {}) {
    const sessionId = spec.sessionId ?? spec.agentId
    const eventId = spec.eventId ?? `ev-${randomUUID().slice(0, 8)}`
    const eventType = spec.event ?? (spec.kind === 'question' ? 'user-questions/request' : 'approval/request')
    const requestPayload = cloneJson(spec.request ?? (
      eventType.startsWith('user-questions/')
        ? { questions: [{ id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
        : { toolName: 'run_shell', callId: `call-${eventId}`, reason: 'E2E confirmation required' }
    ))
    const waterfall = {
      type: 'waterfall',
      eventId,
      agentId: sessionId,
      event: eventType,
      request: requestPayload,
    }
    const record = {
      eventId,
      id: eventId,
      sessionId,
      agentId: sessionId,
      event: eventType,
      request: requestPayload,
      createdAt: Date.now(),
    }
    state.pending.set(eventId, record)
    const session = sessionId ? state.sessions.get(sessionId) : null
    if (session) {
      session.pendingInput.push(cloneJson(record))
    }
    broadcastEventStream(waterfall)
    return cloneJson(record)
  }

  function removePendingRecord(eventId) {
    const rec = state.pending.get(eventId)
    if (!rec) return null
    state.pending.delete(eventId)
    if (rec.sessionId) {
      const session = state.sessions.get(rec.sessionId)
      if (session) {
        session.pendingInput = session.pendingInput.filter(p => p.eventId !== eventId && p.id !== eventId)
      }
    }
    return rec
  }

  function setBehavior(patchOrFn) {
    if (typeof patchOrFn === 'function') {
      const next = patchOrFn(state.behaviors)
      if (next && typeof next === 'object') state.behaviors = { ...state.behaviors, ...next }
    } else if (patchOrFn && typeof patchOrFn === 'object') {
      state.behaviors = { ...state.behaviors, ...patchOrFn }
    }
    return state.behaviors
  }

  async function runTurnSimulation(session, promptText, requestId) {
    if (activeTurns.has(session.sessionId)) {
      activeTurns.get(session.sessionId).cancel('superseded')
    }
    let cancelled = false
    let pendingRejector = null
    const ctrl = {
      cancel(reason = 'cancelled') {
        if (cancelled) return
        cancelled = true
        if (pendingRejector) {
          const fn = pendingRejector
          pendingRejector = null
          fn(reason)
        }
      },
    }
    activeTurns.set(session.sessionId, ctrl)
    session.running = true
    const startedAt = Date.now()

    try {
      emitSessionFrame(session.sessionId, {
        type: 'event',
        event: { type: 'turn/start', data: { requestId, prompt: promptText } },
      })

      if (state.behaviors.turnDelayMs > 0) {
        await sleep(state.behaviors.turnDelayMs)
      }
      if (cancelled || closed) return

      const pendingSpec = typeof state.behaviors.pendingOnPrompt === 'function'
        ? state.behaviors.pendingOnPrompt(promptText, session)
        : state.behaviors.pendingOnPrompt

      let pendingDecision = null
      if (pendingSpec) {
        const queued = queuePending({ ...pendingSpec, sessionId: session.sessionId })
        if (queued.event.startsWith('approval/')) {
          emitSessionFrame(session.sessionId, {
            type: 'event',
            event: {
              type: 'approval/asked',
              data: {
                id: queued.eventId,
                toolName: queued.request?.toolName ?? 'tool',
                reason: queued.request?.reason ?? '',
              },
            },
          })
        }
        pendingDecision = await new Promise(resolve => {
          pendingRejector = reason => resolve({ __cancelled: true, reason })
          pendingWaiters.set(queued.eventId, {
            sessionId: session.sessionId,
            resolve: value => {
              pendingWaiters.delete(queued.eventId)
              pendingRejector = null
              resolve(value)
            },
          })
        })
        if (cancelled || closed || pendingDecision?.__cancelled) {
          removePendingRecord(queued.eventId)
          broadcastEventStream({ type: 'cancel', eventId: queued.eventId })
          return
        }
        if (queued.event.startsWith('approval/')) {
          const outcome = (pendingDecision && typeof pendingDecision === 'object' && typeof pendingDecision.outcome === 'string')
            ? pendingDecision.outcome
            : (typeof pendingDecision === 'string' ? pendingDecision : (pendingDecision?.decision ?? pendingDecision))
          emitSessionFrame(session.sessionId, {
            type: 'event',
            event: {
              type: 'approval/decided',
              data: { id: queued.eventId, outcome },
            },
          })
        }
      }

      if (state.behaviors.turnError) {
        const errObj = typeof state.behaviors.turnError === 'string'
          ? { code: 'TURN_ERROR', message: state.behaviors.turnError }
          : state.behaviors.turnError
        session.running = false
        emitSessionFrame(session.sessionId, {
          type: 'event',
          event: { type: 'turn/error', data: { message: errObj.message, error: errObj } },
        })
        return
      }

      const toolSpec = typeof state.behaviors.toolCall === 'function'
        ? state.behaviors.toolCall(promptText, session)
        : state.behaviors.toolCall
      if (toolSpec) {
        const callId = toolSpec.callId ?? `call-${randomUUID().slice(0, 6)}`
        emitSessionFrame(session.sessionId, {
          type: 'event',
          event: {
            type: 'tool/call',
            data: {
              callId,
              name: toolSpec.name ?? 'read',
              arguments: typeof toolSpec.arguments === 'string'
                ? toolSpec.arguments
                : JSON.stringify(toolSpec.arguments ?? {}),
            },
          },
        })
        emitSessionFrame(session.sessionId, {
          type: 'event',
          event: {
            type: 'tool/result',
            data: {
              message: {
                toolCallId: callId,
                isError: Boolean(toolSpec.isError),
                content: [{ type: 'text', text: toolSpec.result ?? 'ok' }],
              },
            },
          },
        })
      }

      const chunks = typeof state.behaviors.chunks === 'function'
        ? state.behaviors.chunks(promptText, session, pendingDecision)
        : (Array.isArray(state.behaviors.chunks)
          ? state.behaviors.chunks
          : [`Echo: ${promptText}`])
      const reasoningChunks = Array.isArray(state.behaviors.reasoningChunks)
        ? state.behaviors.reasoningChunks
        : []

      const attemptId = `attempt-${randomUUID().slice(0, 8)}`
      const turnNumber = (session.projections?.sessionStats?.turns ?? 0) + 1

      if (state.behaviors.assistantStream !== false) {
        emitSessionFrame(session.sessionId, {
          type: 'assistant-stream',
          frame: { type: 'start', attemptId, turn: turnNumber, step: 1 },
        })
        for (const rChunk of reasoningChunks) {
          if (cancelled || closed) return
          if (state.behaviors.chunkDelayMs > 0) await sleep(state.behaviors.chunkDelayMs)
          if (cancelled || closed) return
          emitSessionFrame(session.sessionId, {
            type: 'assistant-stream',
            frame: { type: 'chunk', attemptId, chunk: { type: 'reasoning-delta', text: rChunk } },
          })
        }
        for (const tChunk of chunks) {
          if (cancelled || closed) return
          if (state.behaviors.chunkDelayMs > 0) await sleep(state.behaviors.chunkDelayMs)
          if (cancelled || closed) return
          emitSessionFrame(session.sessionId, {
            type: 'assistant-stream',
            frame: { type: 'chunk', attemptId, chunk: { type: 'text-delta', text: tChunk } },
          })
        }
        emitSessionFrame(session.sessionId, {
          type: 'assistant-stream',
          frame: { type: 'end', attemptId, turn: turnNumber, step: 1 },
        })
      }

      if (cancelled || closed) return

      const fullText = chunks.join('')
      const fullReasoning = reasoningChunks.join('')
      const content = []
      if (fullReasoning) content.push({ type: 'reasoning', text: fullReasoning })
      content.push({ type: 'text', text: fullText })

      emitSessionFrame(session.sessionId, {
        type: 'event',
        event: {
          type: 'assistant/message',
          data: { message: { role: 'assistant', content } },
        },
      })

      const elapsedMs = Math.max(1, Date.now() - startedAt)
      const outputTokens = Math.max(1, Math.ceil(fullText.length / 4))
      const inputTokens = Math.max(1, Math.ceil(promptText.length / 4))

      const prevStats = session.projections.sessionStats ?? { turns: 0, steps: 0, llmMs: 0, toolMs: 0 }
      const nextStats = {
        turns: (prevStats.turns ?? 0) + 1,
        steps: (prevStats.steps ?? 0) + 1,
        llmMs: (prevStats.llmMs ?? 0) + elapsedMs,
        toolMs: prevStats.toolMs ?? 0,
      }
      session.projections.sessionStats = nextStats
      const prevUsage = session.projections.tokenUsage ?? { inputTokens: 0, outputTokens: 0 }
      session.projections.tokenUsage = state.behaviors.tokenUsage
        ? cloneJson(state.behaviors.tokenUsage)
        : {
          inputTokens: (prevUsage.inputTokens ?? 0) + inputTokens,
          outputTokens: (prevUsage.outputTokens ?? 0) + outputTokens,
        }
      if (state.behaviors.contextPressure) {
        session.projections.contextPressure = cloneJson(state.behaviors.contextPressure)
      } else {
        const cp = session.projections.contextPressure ?? { projectedTokens: 0, contextWindow: 128000 }
        session.projections.contextPressure = {
          projectedTokens: (cp.projectedTokens ?? 0) + inputTokens + outputTokens,
          contextWindow: cp.contextWindow ?? 128000,
        }
      }
      session.projections.turnOutline = [
        ...(session.projections.turnOutline ?? []),
        { turn: turnNumber, seq: session.cursor, prompt: promptText },
      ]

      session.running = false
      emitSessionFrame(session.sessionId, {
        type: 'event',
        event: {
          type: 'turn/end',
          data: {
            requestId,
            turn: turnNumber,
            status: 'completed',
            reason: 'completed',
            durationMs: elapsedMs,
            usage: cloneJson(session.projections.tokenUsage),
            stats: cloneJson(nextStats),
            ...(pendingDecision !== null ? { pendingDecision } : {}),
          },
        },
      })
    } finally {
      if (activeTurns.get(session.sessionId) === ctrl) {
        activeTurns.delete(session.sessionId)
      }
      session.running = false
    }
  }

  function handleRpcMethod(method, args = {}, reqMeta = {}) {
    if (state.behaviors.onRpc) {
      const custom = state.behaviors.onRpc(method, args, { ...reqMeta, state })
      if (custom !== undefined) {
        if (custom && typeof custom === 'object' && 'error' in custom && !('ok' in custom)) {
          return { ok: false, error: custom.error }
        }
        return { ok: true, value: custom }
      }
    }

    const injectedErr = state.behaviors.rpcErrors?.[method]
    if (injectedErr) {
      if (typeof injectedErr === 'object' && injectedErr.httpStatus) {
        return { __httpStatus: injectedErr.httpStatus, __body: injectedErr.body ?? 'error' }
      }
      return {
        ok: false,
        error: typeof injectedErr === 'string'
          ? { code: 'INJECTED_ERROR', message: injectedErr }
          : injectedErr,
      }
    }

    switch (method) {
      case 'session/list': {
        const items = [...state.sessions.values()]
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map(s => ({
            sessionId: s.sessionId,
            running: s.running,
            cwd: s.cwd,
            origin: s.origin,
            updatedAt: s.updatedAt,
            projections: { values: cloneJson(s.projections) },
          }))
        return { ok: true, value: { items } }
      }
      case 'session/create': {
        const r = args?.request ?? args ?? {}
        const created = seedSession({
          sessionId: r.sessionId,
          title: r.title ?? 'New Session',
          cwd: r.cwd ?? process.cwd(),
          agentPreset: r.agentPreset ?? 'engineer',
        })
        return {
          ok: true,
          value: {
            sessionId: created.sessionId,
            title: created.title,
            cwd: created.cwd,
            createdAt: created.createdAt,
            updatedAt: created.updatedAt,
          },
        }
      }
      case 'session/state': {
        const sessionId = args?.request?.sessionId ?? args?.sessionId
        const session = getOrCreateSessionState(sessionId)
        if (!session) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${sessionId}` } }
        }
        return {
          ok: true,
          value: {
            sessionId: session.sessionId,
            running: session.running,
            cursor: session.cursor,
            turn: session.projections?.sessionStats?.turns ?? 0,
            queue: cloneJson(session.queue),
            pendingInput: cloneJson(session.pendingInput),
          },
        }
      }
      case 'session/prompt': {
        const reqObj = args?.request ?? args ?? {}
        const sessionId = reqObj.sessionId
        const session = getOrCreateSessionState(sessionId)
        if (!session) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${sessionId}` } }
        }
        const requestId = reqObj.requestId ?? randomUUID()
        const content = Array.isArray(reqObj.content) ? reqObj.content : [{ type: 'text', text: String(reqObj.text ?? '') }]
        const promptText = content.filter(c => c?.type === 'text').map(c => c.text ?? '').join('')
        emitSessionFrame(sessionId, {
          type: 'event',
          event: {
            type: 'user/message',
            data: { role: 'user', content: cloneJson(content), requestId },
          },
        })
        if (state.behaviors.autoRespond !== false) {
          void runTurnSimulation(session, promptText, requestId)
        }
        return { ok: true, value: { accepted: true, requestId, sessionId } }
      }
      case 'session/cancel': {
        const sessionId = args?.request?.sessionId ?? args?.sessionId
        const session = getOrCreateSessionState(sessionId)
        if (!session) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${sessionId}` } }
        }
        const active = activeTurns.get(sessionId)
        if (active) active.cancel('session/cancel')
        session.running = false
        emitSessionFrame(sessionId, {
          type: 'event',
          event: { type: 'turn/end', data: { status: 'cancelled', reason: 'cancelled' } },
        })
        return { ok: true, value: { cancelled: true } }
      }
      case 'session/page': {
        const reqObj = args?.request ?? args ?? {}
        const sessionId = reqObj.address?.sessionId ?? reqObj.sessionId
        const session = getOrCreateSessionState(sessionId)
        if (!session) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${sessionId}` } }
        }
        const beforeSeq = reqObj.beforeSeq ?? Infinity
        const maxMessages = Math.max(1, Number(reqObj.maxMessages ?? 50))
        const filtered = session.events.filter(e => e.seq < beforeSeq)
        const sliced = filtered.slice(-maxMessages).map(e => ({ event: cloneJson(e) }))
        return {
          ok: true,
          value: {
            records: sliced,
            hasMore: filtered.length > sliced.length,
          },
        }
      }
      case 'session/rename': {
        const reqObj = args?.request ?? args ?? {}
        const session = getOrCreateSessionState(reqObj.sessionId)
        if (!session) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${reqObj.sessionId}` } }
        }
        session.title = String(reqObj.title ?? session.title)
        session.projections.title = session.title
        session.updatedAt = Date.now()
        return { ok: true, value: { title: session.title } }
      }
      case 'session/fork': {
        const reqObj = args?.request ?? args ?? {}
        const source = getOrCreateSessionState(reqObj.sessionId)
        if (!source) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${reqObj.sessionId}` } }
        }
        const atSeq = reqObj.atSeq ?? Infinity
        const forked = seedSession({
          title: `${source.title} (fork)`,
          cwd: source.cwd,
          agentPreset: source.agentPreset,
          events: source.events.filter(e => e.seq <= atSeq),
          projections: cloneJson(source.projections),
        })
        return { ok: true, value: { sessionId: forked.sessionId } }
      }
      case 'session/updateQueue': {
        const reqObj = args?.request ?? args ?? {}
        const session = getOrCreateSessionState(reqObj.sessionId)
        if (!session) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${reqObj.sessionId}` } }
        }
        const { itemId, action } = reqObj
        if (action?.kind === 'remove') {
          session.queue = session.queue.filter(q => q.id !== itemId)
        } else if (action?.kind === 'steer') {
          const item = session.queue.find(q => q.id === itemId)
          if (item) item.placement = 'steering'
        } else if (action?.kind === 'edit') {
          const item = session.queue.find(q => q.id === itemId)
          if (item && action.content) item.content = cloneJson(action.content)
        }
        return { ok: true, value: { queue: cloneJson(session.queue) } }
      }
      case 'session/modelCatalog': {
        return { ok: true, value: cloneJson(state.modelCatalog) }
      }
      case 'session/selectModel': {
        const reqObj = args?.request ?? args ?? {}
        const session = getOrCreateSessionState(reqObj.sessionId)
        if (!session) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${reqObj.sessionId}` } }
        }
        const selected = {
          provider: reqObj.provider,
          model: reqObj.model,
          ...(reqObj.reasoningEffort ? { reasoningEffort: reqObj.reasoningEffort } : {}),
        }
        session.projections.modelSelection = {
          ...(session.projections.modelSelection ?? {}),
          next: selected,
        }
        return { ok: true, value: { selected } }
      }
      case 'session/projections': {
        const sessionId = args?.request?.sessionId ?? args?.sessionId
        const session = getOrCreateSessionState(sessionId)
        if (!session) {
          return { ok: false, error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${sessionId}` } }
        }
        return { ok: true, value: cloneJson(session.projections) }
      }
      case '$events/result': {
        const { clientId, eventId, outcome } = args ?? {}
        if (!clientId || !state.clients.has(clientId)) {
          return { ok: false, error: { code: 'INVALID_CLIENT', message: `unknown clientId: ${clientId}` } }
        }
        if (!eventId || !state.pending.has(eventId)) {
          return { ok: false, error: { code: 'PENDING_NOT_FOUND', message: `unknown eventId: ${eventId}` } }
        }
        if (outcome?.kind === 'result') {
          removePendingRecord(eventId)
          const waiter = pendingWaiters.get(eventId)
          if (waiter) waiter.resolve(outcome.value)
          broadcastEventStream({ type: 'cancel', eventId })
          return { ok: true, value: { ok: true, settled: true } }
        }
        if (outcome?.kind === 'next') {
          return { ok: true, value: { ok: true, deferred: true } }
        }
        return { ok: false, error: { code: 'INVALID_OUTCOME', message: 'outcome.kind must be result or next' } }
      }
      case 'workspace/list': {
        return {
          ok: true,
          value: {
            items: cloneJson(state.workspaces),
            archivedSessionIds: [...state.archivedSessionIds],
            pinnedSessionIds: [...state.pinnedSessionIds],
          },
        }
      }
      case 'settings/mutate': {
        state.settings.push(cloneJson(args))
        return { ok: true, value: {} }
      }
      default:
        return { __httpStatus: 404, __body: 'not found' }
    }
  }

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', `http://${listenHost}`)
    const pathname = parsedUrl.pathname

    if (req.method === 'GET' && pathname === '/health') {
      requests.push({ kind: 'http', method: 'GET', path: pathname, headers: { ...req.headers }, timestamp: Date.now() })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }

    if (req.method === 'GET' && pathname === '/api/session/list') {
      requests.push({ kind: 'http', method: 'GET', path: pathname, headers: { ...req.headers }, timestamp: Date.now() })
      const hasCookie = Boolean(req.headers.cookie && req.headers.cookie.trim())
      if (!state.behaviors.allowUnauthGetList && (!hasCookie || !verifyCookieHeader(req.headers.cookie))) {
        res.writeHead(401, { 'content-type': 'text/plain', 'content-length': '12' })
        res.end('unauthorized')
        return
      }
      const listRes = handleRpcMethod('session/list', {}, { req })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(listRes.value))
      return
    }

    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      const rpcMethod = pathname.slice('/api/'.length)
      let rawBody = ''
      try {
        rawBody = await readHttpBody(req)
      } catch {
        res.writeHead(400, { 'content-type': 'text/plain' })
        res.end('bad request')
        return
      }
      let envelope = null
      try {
        envelope = rawBody ? JSON.parse(rawBody) : null
      } catch {
        res.writeHead(400, { 'content-type': 'text/plain' })
        res.end('invalid json')
        return
      }

      requests.push({
        kind: 'http',
        method: 'POST',
        path: pathname,
        rpcMethod,
        headers: { ...req.headers },
        body: envelope,
        args: envelope?.payload?.args,
        timestamp: Date.now(),
      })

      if (!state.behaviors.allowMissingAuth && !verifyCookieHeader(req.headers.cookie)) {
        res.writeHead(401, { 'content-type': 'text/plain', 'content-length': '12' })
        res.end('unauthorized')
        return
      }

      if (state.behaviors.rpcDelayMs > 0) {
        await sleep(state.behaviors.rpcDelayMs)
      }
      if (closed || res.destroyed) return

      const methodName = envelope?.method ?? rpcMethod
      const args = envelope?.payload?.args ?? {}
      const outcome = handleRpcMethod(methodName, args, { req, envelope })

      if (outcome && typeof outcome === 'object' && '__httpStatus' in outcome) {
        const bodyText = String(outcome.__body ?? '')
        res.writeHead(outcome.__httpStatus, { 'content-type': 'text/plain' })
        res.end(bodyText)
        return
      }

      const payload = {
        type: 'server-response',
        rpcId: envelope?.rpcId ?? null,
        result: outcome,
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
      return
    }

    requests.push({ kind: 'http', method: req.method, path: pathname, headers: { ...req.headers }, timestamp: Date.now() })
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {})
    const parsedUrl = new URL(req.url ?? '/', `http://${listenHost}`)
    if (parsedUrl.pathname !== '/api/remote.mux') {
      socket.write('HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\n\r\nnot found')
      socket.destroy()
      return
    }
    if (!state.behaviors.allowMissingAuth && !verifyCookieHeader(req.headers.cookie)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 12\r\n\r\nunauthorized')
      socket.destroy()
      return
    }
    const wsKey = req.headers['sec-websocket-key']
    if (!wsKey || typeof wsKey !== 'string') {
      socket.write('HTTP/1.1 400 Bad Request\r\nContent-Length: 11\r\n\r\nbad request')
      socket.destroy()
      return
    }

    const accept = createHash('sha1').update(wsKey + WS_GUID).digest('base64')
    socket.setNoDelay?.(true)
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n`
      + '\r\n',
    )

    if (socket.destroyed) return
    wsSockets.add(socket)
    const connStreams = new Map() // streamId -> { endpoint, sessionId?, clientId? }
    let recvBuf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0)
    let fragChunks = []
    let fragOpcode = null
    let closeSent = false

    const cleanupStreams = () => {
      for (const [streamId, meta] of connStreams) {
        if (meta.sessionId) {
          const s = state.sessions.get(meta.sessionId)
          if (s) {
            for (const f of s.followers) {
              if (f.socket === socket && f.streamId === streamId) s.followers.delete(f)
            }
          }
        }
        if (meta.clientId) {
          state.clients.delete(meta.clientId)
        }
      }
      connStreams.clear()
    }

    const sendCloseOnce = (codeBuf = Buffer.alloc(0)) => {
      if (closeSent || socket.destroyed) return
      closeSent = true
      try {
        socket.write(encodeWsFrame(0x8, codeBuf))
        socket.end()
      } catch {}
    }

    const handleTextMessage = text => {
      let msg
      try {
        msg = JSON.parse(text)
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'open') {
        const { streamId, endpoint, payload } = msg
        const args = payload?.args ?? {}
        requests.push({
          kind: 'ws-open',
          endpoint,
          streamId,
          args: cloneJson(args),
          headers: { ...req.headers },
          timestamp: Date.now(),
        })

        if (endpoint === 'session/follow') {
          const reqObj = args?.request ?? {}
          const sessionId = reqObj.address?.sessionId ?? reqObj.sessionId
          const throughSeq = reqObj.throughSeq ?? null
          const maxMessages = Math.max(1, Number(reqObj.maxMessages ?? 50))
          const session = getOrCreateSessionState(sessionId)
          if (!session && !state.behaviors.allowUnknownSession) {
            sendWsJson(socket, {
              type: 'error',
              streamId,
              error: { code: 'SESSION_NOT_FOUND', message: `unknown session: ${sessionId}` },
            })
            return
          }
          const sub = { socket, streamId }
          if (session) session.followers.add(sub)
          connStreams.set(streamId, { endpoint, sessionId })

          if (session) {
            if (throughSeq === null || throughSeq === undefined) {
              const sliced = session.events.slice(-maxMessages).map(e => ({ event: cloneJson(e) }))
              sendWsJson(socket, {
                type: 'item',
                streamId,
                value: {
                  type: 'snapshot',
                  header: {
                    id: session.sessionId,
                    version: JOURNAL_VERSION,
                    title: session.title,
                    cwd: session.cwd,
                    agentPreset: session.agentPreset,
                  },
                  projections: { values: cloneJson(session.projections) },
                  cursor: session.cursor,
                  hasMore: session.hasMore || session.events.length > sliced.length,
                  records: sliced,
                },
              })
            } else {
              const replay = session.events.filter(e => e.seq > throughSeq)
              for (const ev of replay) {
                sendWsJson(socket, {
                  type: 'item',
                  streamId,
                  value: { type: 'event', event: cloneJson(ev) },
                })
              }
            }
          }
          if (state.behaviors.followAutoEnd) {
            sendWsJson(socket, { type: 'end', streamId })
          }
          return
        }

        if (endpoint === '$events') {
          const clientId = randomUUID()
          const client = { clientId, socket, streamId }
          state.clients.set(clientId, client)
          connStreams.set(streamId, { endpoint, clientId })
          sendWsJson(socket, { type: 'item', streamId, value: { type: 'ready', clientId } })
          for (const rec of state.pending.values()) {
            sendWsJson(socket, {
              type: 'item',
              streamId,
              value: {
                type: 'waterfall',
                eventId: rec.eventId,
                agentId: rec.agentId,
                event: rec.event,
                request: cloneJson(rec.request),
              },
            })
          }
          return
        }

        if (endpoint === 'workspace/follow') {
          connStreams.set(streamId, { endpoint })
          sendWsJson(socket, {
            type: 'item',
            streamId,
            value: {
              type: 'baseline',
              value: {
                items: cloneJson(state.workspaces),
                archivedSessionIds: [...state.archivedSessionIds],
                pinnedSessionIds: [...state.pinnedSessionIds],
              },
            },
          })
          return
        }

        sendWsJson(socket, {
          type: 'error',
          streamId,
          error: { code: 'UNKNOWN_ENDPOINT', message: `unknown stream endpoint: ${endpoint}` },
        })
        return
      }

      if (msg.type === 'cancel') {
        const { streamId } = msg
        const meta = connStreams.get(streamId)
        requests.push({
          kind: 'ws-cancel',
          endpoint: meta?.endpoint ?? null,
          streamId,
          timestamp: Date.now(),
        })
        if (meta?.sessionId) {
          const s = state.sessions.get(meta.sessionId)
          if (s) {
            for (const f of s.followers) {
              if (f.socket === socket && f.streamId === streamId) s.followers.delete(f)
            }
          }
        }
        if (meta?.clientId) {
          state.clients.delete(meta.clientId)
        }
        connStreams.delete(streamId)
      }
    }

    const processFrames = () => {
      while (recvBuf.length >= 2) {
        const b0 = recvBuf[0]
        const b1 = recvBuf[1]
        const fin = (b0 & 0x80) !== 0
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let payloadLen = b1 & 0x7f
        let offset = 2

        if (payloadLen === 126) {
          if (recvBuf.length < offset + 2) return
          payloadLen = recvBuf.readUInt16BE(offset)
          offset += 2
        } else if (payloadLen === 127) {
          if (recvBuf.length < offset + 8) return
          const big = recvBuf.readBigUInt64BE(offset)
          if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
            socket.destroy()
            return
          }
          payloadLen = Number(big)
          offset += 8
        }

        const maskLen = masked ? 4 : 0
        if (recvBuf.length < offset + maskLen + payloadLen) return

        const maskKey = masked ? recvBuf.subarray(offset, offset + 4) : null
        offset += maskLen
        const rawPayload = Buffer.from(recvBuf.subarray(offset, offset + payloadLen))
        recvBuf = recvBuf.subarray(offset + payloadLen)

        if (masked && maskKey) {
          for (let i = 0; i < rawPayload.length; i += 1) {
            rawPayload[i] ^= maskKey[i & 3]
          }
        }

        // Control frames (0x8..0xF) may appear mid-fragmentation.
        if (opcode === 0x8) {
          sendCloseOnce(rawPayload.subarray(0, 2))
          cleanupStreams()
          return
        }
        if (opcode === 0x9) {
          if (!socket.destroyed && socket.writable) {
            try { socket.write(encodeWsFrame(0xA, rawPayload)) } catch {}
          }
          continue
        }
        if (opcode === 0xA) {
          continue
        }

        if (opcode === 0x0) {
          if (fragOpcode === null) continue
          fragChunks.push(rawPayload)
          if (fin) {
            const full = Buffer.concat(fragChunks)
            const op = fragOpcode
            fragChunks = []
            fragOpcode = null
            if (op === 0x1) handleTextMessage(full.toString('utf8'))
          }
          continue
        }

        if (!fin) {
          fragOpcode = opcode
          fragChunks = [rawPayload]
          continue
        }

        if (opcode === 0x1) {
          handleTextMessage(rawPayload.toString('utf8'))
        }
      }
    }

    socket.on('data', chunk => {
      if (chunk && chunk.length > 0) {
        recvBuf = recvBuf.length === 0 ? Buffer.from(chunk) : Buffer.concat([recvBuf, chunk])
        processFrames()
      }
    })
    socket.on('close', () => {
      wsSockets.delete(socket)
      cleanupStreams()
    })
    socket.on('end', () => {
      cleanupStreams()
      if (!socket.destroyed) socket.destroy()
    })

    if (recvBuf.length > 0) processFrames()
  })

  await new Promise((resolve, reject) => {
    const onErr = err => reject(err)
    server.once('error', onErr)
    server.listen(listenPort, listenHost, () => {
      server.removeListener('error', onErr)
      resolve()
    })
  })

  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : listenPort
  const authority = `${listenHost}:${port}`
  const url = `http://${authority}`
  const cookie = mintCookie(authority)

  async function close() {
    if (closingPromise) return closingPromise
    closingPromise = (async () => {
      closed = true
      for (const timer of activeTimers) clearTimeout(timer)
      activeTimers.clear()
      for (const ctrl of activeTurns.values()) ctrl.cancel('host_closed')
      activeTurns.clear()
      for (const waiter of pendingWaiters.values()) {
        waiter.resolve({ __cancelled: true, reason: 'host_closed' })
      }
      pendingWaiters.clear()
      const serverClosed = new Promise(resolve => server.close(() => resolve()))
      for (const sock of wsSockets) {
        try {
          if (!sock.destroyed && sock.writable) sock.write(encodeWsFrame(0x8, Buffer.alloc(0)))
        } catch {}
        try { sock.destroy() } catch {}
      }
      wsSockets.clear()
      state.clients.clear()
      try { server.closeAllConnections?.() } catch {}
      await serverClosed
    })()
    return closingPromise
  }

  return {
    url,
    host: listenHost,
    port,
    cookie,
    secret,
    mintCookie,
    state,
    setBehavior,
    seedSession,
    queuePending,
    emitSessionFrame,
    getRequests: () => cloneJson(requests),
    close,
  }
}
