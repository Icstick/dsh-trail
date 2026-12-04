// Client-scoped $events tracking, pending input merging/pruning, and response dispatch.
import { isApproval, isQuestion } from './session/pending.mjs'

function firstNonEmptyString(candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return ''
}

function normalizePendingItem(raw, source, isPlainObject) {
  if (!isPlainObject(raw)) return null
  const requestId = raw.eventId != null
    ? String(raw.eventId)
    : (raw.requestId != null ? String(raw.requestId) : (raw.id != null ? String(raw.id) : ''))
  if (!requestId) return null

  const request = isPlainObject(raw.request) ? raw.request : raw
  const eventName = typeof raw.event === 'string'
    ? raw.event
    : (typeof raw.type === 'string' ? raw.type : '')

  let kind = null
  if (isApproval(eventName) || raw.kind === 'approval') kind = 'approval'
  else if (isQuestion(eventName) || raw.kind === 'question') kind = 'question'
  else if (Array.isArray(request.questions) || Array.isArray(raw.questions)) kind = 'question'
  else if (request.toolName !== undefined || raw.toolName !== undefined) kind = 'approval'
  if (!kind) return null

  const toolName = typeof request.toolName === 'string'
    ? request.toolName
    : (typeof raw.toolName === 'string' ? raw.toolName : undefined)
  const callId = request.callId != null
    ? String(request.callId)
    : (raw.callId != null ? String(raw.callId) : undefined)
  const reason = firstNonEmptyString([
    request.displayReason?.zh,
    request.displayReason?.en,
    request.reason,
    raw.reason,
  ]) || undefined
  const questions = Array.isArray(request.questions)
    ? request.questions
    : (Array.isArray(raw.questions) ? raw.questions : (kind === 'question' ? [] : undefined))

  return {
    requestId,
    eventId: requestId,
    sessionId: String(raw.agentId ?? raw.sessionId ?? ''),
    kind,
    event: eventName || (kind === 'approval' ? 'approval/request' : 'user-questions/request'),
    ...(toolName !== undefined ? { toolName } : {}),
    ...(callId !== undefined ? { callId } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(questions !== undefined ? { questions } : {}),
    request,
    source,
  }
}

function validatePendingResponse(response, { isPlainObject, makeTaggedError }) {
  if (response === 'allowed-once' || response === 'rejected') {
    return { outcome: { kind: 'result', value: response }, expectedKind: 'approval' }
  }
  if (!isPlainObject(response)) {
    throw makeTaggedError(
      'respondPending response must be "allowed-once", "rejected", { decision }, { answers }, or { kind: "next" }',
      'ERR_INVALID_RESPONSE',
    )
  }
  if (Object.hasOwn(response, 'kind') && response.kind === 'next') {
    if (Object.hasOwn(response, 'decision') || Object.hasOwn(response, 'answers')) {
      throw makeTaggedError('respondPending { kind: "next" } cannot include decision or answers', 'ERR_INVALID_RESPONSE')
    }
    return { outcome: { kind: 'next' }, expectedKind: null }
  }
  if (Object.hasOwn(response, 'decision')) {
    if (response.decision !== 'allowed-once' && response.decision !== 'rejected') {
      throw makeTaggedError('respondPending decision must be "allowed-once" or "rejected"', 'ERR_INVALID_RESPONSE')
    }
    return { outcome: { kind: 'result', value: response.decision }, expectedKind: 'approval' }
  }
  if (Object.hasOwn(response, 'answers')) {
    if (!Array.isArray(response.answers) || response.answers.length === 0) {
      throw makeTaggedError('respondPending answers must be a non-empty array', 'ERR_INVALID_RESPONSE')
    }
    const normalizedAnswers = response.answers.map((entry, idx) => {
      if (!isPlainObject(entry)) {
        throw makeTaggedError(`respondPending answers[${idx}] must be an object`, 'ERR_INVALID_RESPONSE')
      }
      if (typeof entry.id !== 'string' || !entry.id.trim()) {
        throw makeTaggedError(`respondPending answers[${idx}].id must be a non-empty string`, 'ERR_INVALID_RESPONSE')
      }
      if (!Array.isArray(entry.selected) || entry.selected.length === 0 || !entry.selected.every(v => typeof v === 'string')) {
        throw makeTaggedError(`respondPending answers[${idx}].selected must be a non-empty string[]`, 'ERR_INVALID_RESPONSE')
      }
      return { id: entry.id, selected: [...entry.selected] }
    })
    return { outcome: { kind: 'result', value: { answers: normalizedAnswers } }, expectedKind: 'question' }
  }
  throw makeTaggedError(
    'respondPending response must be "allowed-once", "rejected", { decision }, { answers }, or { kind: "next" }',
    'ERR_INVALID_RESPONSE',
  )
}

/**
 * Create client-scoped pending input tracker (`$events` stream + `listPending` + `respondPending`).
 */
export function createPendingHelpers(ctx) {
  const {
    conn,
    isClosed,
    closeSignal,
    makeClosedError,
    makeAbortError,
    makeTaggedError,
    assertOpen,
    assertNonEmptyString,
    isPlainObject,
    trackTimer,
    untrackTimer,
    waitForSignalOrPromise,
    rpc,
  } = ctx

  let eventsClientId = null
  const pendingById = new Map()
  const eventListeners = new Set()
  let eventsStreamCtrl = null
  let eventsReadyPromise = null
  let eventsStreamActive = false
  const eventsStreamDoneWaiters = new Set()

  const normalizeItem = (raw, source) => normalizePendingItem(raw, source, isPlainObject)

  const notifyEventsStreamDone = () => {
    for (const wake of [...eventsStreamDoneWaiters]) {
      try { wake() } catch {}
    }
    eventsStreamDoneWaiters.clear()
  }

  const stopEventsStream = () => {
    eventsStreamActive = false
    if (eventsStreamCtrl) {
      try { eventsStreamCtrl.abort() } catch {}
      eventsStreamCtrl = null
    }
    eventsReadyPromise = null
    eventsClientId = null
    pendingById.clear()
    eventListeners.clear()
    notifyEventsStreamDone()
  }

  const startEventsLoop = () => {
    if (typeof conn.openStream !== 'function') return Promise.resolve(null)
    if (eventsStreamActive && eventsReadyPromise) return eventsReadyPromise

    const ctrl = new AbortController()
    eventsStreamCtrl = ctrl
    eventsStreamActive = true
    eventsClientId = null

    let resolvedReady = false
    let resolveReady
    const readyPromise = new Promise(resolve => { resolveReady = resolve })
    eventsReadyPromise = readyPromise

    const finishReady = () => {
      if (!resolvedReady) {
        resolvedReady = true
        resolveReady(eventsStreamCtrl === ctrl ? eventsClientId : null)
      }
    }

    void (async () => {
      try {
        const stream = conn.openStream({
          base: conn.base,
          cookie: conn.cookie ?? '',
          ...(conn.authority === undefined ? {} : { authority: conn.authority }),
          endpoint: '$events',
          args: {},
          signal: ctrl.signal,
        })
        for await (const frame of stream) {
          if (isClosed() || ctrl.signal.aborted) break
          if (!isPlainObject(frame)) continue
          if (frame.type === 'ready') {
            eventsClientId = frame.clientId != null ? String(frame.clientId) : null
            finishReady()
          } else if (frame.type === 'waterfall') {
            const item = normalizeItem(frame, 'events')
            if (!item) continue
            pendingById.set(item.requestId, item)
            for (const listener of [...eventListeners]) {
              if (listener.sessionId == null || listener.sessionId === item.sessionId) {
                try { listener.onWaterfall?.(item) } catch {}
              }
            }
          } else if (frame.type === 'cancel') {
            const id = frame.eventId != null ? String(frame.eventId) : ''
            if (id) {
              pendingById.delete(id)
              for (const listener of [...eventListeners]) {
                try { listener.onCancel?.(id) } catch {}
              }
            }
          }
        }
      } catch {
        // Handled in finally for the active controller
      } finally {
        if (eventsStreamCtrl === ctrl) {
          eventsStreamActive = false
          eventsStreamCtrl = null
          if (eventsReadyPromise === readyPromise) eventsReadyPromise = null
          eventsClientId = null
        }
        finishReady()
        notifyEventsStreamDone()
      }
    })()

    return readyPromise
  }

  const ensureEvents = async ({ signal, settleMs = 50 } = {}) => {
    assertOpen()
    if (signal?.aborted) throw makeAbortError(signal.reason)
    if (typeof conn.openStream !== 'function') return { clientId: null }

    const readyPromise = startEventsLoop()
    const readyClientId = await waitForSignalOrPromise(readyPromise, signal)

    if (settleMs > 0 && eventsStreamActive && !isClosed() && !signal?.aborted) {
      await new Promise((resolve, reject) => {
        let settled = false
        let timer = null
        const finish = (err = null) => {
          if (settled) return
          settled = true
          untrackTimer(timer)
          eventsStreamDoneWaiters.delete(onStreamDone)
          closeSignal.removeEventListener('abort', onClose)
          signal?.removeEventListener('abort', onAbort)
          if (err) reject(err)
          else resolve()
        }
        const onStreamDone = () => finish()
        const onClose = () => finish(makeClosedError())
        const onAbort = () => finish(makeAbortError(signal?.reason))

        eventsStreamDoneWaiters.add(onStreamDone)
        closeSignal.addEventListener('abort', onClose, { once: true })
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = trackTimer(setTimeout(() => finish(), settleMs))
      })
    }

    return { clientId: eventsClientId ?? readyClientId ?? null }
  }

  const listPending = async (sessionId, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'listPending sessionId')
    const {
      includeState = true,
      includeStream = true,
      settleMs = 50,
      watchMs,
      signal,
    } = options ?? {}
    if (signal?.aborted) throw makeAbortError(signal.reason)

    const waitMs = watchMs ?? settleMs
    if (includeStream && typeof conn.openStream === 'function') {
      await ensureEvents({ signal, settleMs: waitMs })
    }

    const sid = String(sessionId)
    const stateItems = []
    const stateIds = new Set()
    if (includeState) {
      const stateRes = await rpc('session/state', { request: { sessionId } }, signal)
      const statePending = Array.isArray(stateRes?.pendingInput) ? stateRes.pendingInput : []
      for (const entry of statePending) {
        const normalized = normalizeItem(
          isPlainObject(entry) ? { ...entry, sessionId: entry.sessionId ?? entry.agentId ?? sid } : entry,
          'state',
        )
        if (!normalized) continue
        stateItems.push(normalized)
        stateIds.add(normalized.requestId)
      }
      for (const [id, cached] of pendingById.entries()) {
        if (cached.sessionId === sid && cached.source === 'state' && !stateIds.has(id)) {
          pendingById.delete(id)
        }
      }
    }

    const merged = new Map()
    for (const item of pendingById.values()) {
      if (item.sessionId === sid) merged.set(item.requestId, item)
    }

    for (const normalized of stateItems) {
      if (!merged.has(normalized.requestId)) {
        merged.set(normalized.requestId, normalized)
      }
      if (!pendingById.has(normalized.requestId)) {
        pendingById.set(normalized.requestId, normalized)
      }
    }

    return Array.from(merged.values())
  }

  const respondPending = async (sessionId, requestId, response, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'respondPending sessionId')
    assertNonEmptyString(requestId, 'respondPending requestId')
    const { clientId: explicitClientId, signal } = options ?? {}
    if (signal?.aborted) throw makeAbortError(signal.reason)

    const { outcome, expectedKind } = validatePendingResponse(response, { isPlainObject, makeTaggedError })
    const cached = pendingById.get(String(requestId))
    if (cached) {
      if (cached.sessionId && cached.sessionId !== String(sessionId)) {
        throw makeTaggedError(
          `pending request ${requestId} belongs to session ${cached.sessionId}, not ${sessionId}`,
          'ERR_SESSION_MISMATCH',
        )
      }
      if (expectedKind && cached.kind !== expectedKind) {
        throw makeTaggedError(
          `respondPending expected ${cached.kind} response for ${requestId}`,
          'ERR_INVALID_RESPONSE',
        )
      }
    }

    let resolvedClientId = explicitClientId != null ? String(explicitClientId) : eventsClientId
    if (!resolvedClientId && typeof conn.openStream === 'function') {
      const { clientId: ensuredClientId } = await ensureEvents({ signal, settleMs: 0 })
      resolvedClientId = eventsClientId ?? ensuredClientId
    }
    if (!resolvedClientId) {
      throw makeTaggedError('no active $events clientId available for respondPending', 'ERR_NO_EVENTS_CLIENT')
    }

    const result = await rpc('$events/result', {
      clientId: resolvedClientId,
      eventId: String(requestId),
      outcome,
    }, signal)
    pendingById.delete(String(requestId))
    return {
      ok: true,
      sessionId: String(sessionId),
      requestId: String(requestId),
      clientId: resolvedClientId,
      outcome,
      result,
    }
  }

  const addPendingIfMissing = item => {
    if (item && !pendingById.has(item.requestId)) {
      pendingById.set(item.requestId, item)
    }
  }

  return {
    startEventsLoop,
    stopEventsStream,
    ensureEvents,
    listPending,
    respondPending,
    normalizeItem,
    addPendingIfMissing,
    eventListeners,
  }
}
