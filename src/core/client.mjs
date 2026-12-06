// The headless client: connection lifecycle, RPC, streams, pending resolution and
// turn execution, with no CLI or TTY globals. This is what `dsh-trail/core` bundles.
// The import list is exactly what the client uses — no app layer, no barrel.
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import { createConnectionManager } from '../connect/attach.mjs'
import { openStream, followSession } from '../connect/stream.mjs'
import { createEventStream } from '../event-stream.mjs'
import { createSessionState, blocksOf } from '../session/store.mjs'
import { frameToSnapshot, frameToEvent, frameToAssistantStream, frameToUnknown } from '../session/frames.mjs'
import { normalizePromptOptions, matchEventRequestId } from '../session/prompt.mjs'
import { turnVerdictOf } from '../session/turn-events.mjs'
import { createTurnRecorder } from '../session/turn-recorder.mjs'
import { isPlainObject, isFiniteNumber, isPromiseLike } from '../predicates.mjs'
import { isApproval, isQuestion } from '../session/pending.mjs'
import { formatSessionMarkdown } from '../ui/export-md.mjs'

function makeAbortError(reason) {
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  if (reason !== undefined) err.cause = reason
  return err
}

function makeTaggedError(message, code, extra) {
  const err = new Error(message)
  err.code = code
  if (extra && typeof extra === 'object') Object.assign(err, extra)
  return err
}

function firstNonEmptyString(candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return ''
}

function normalizePendingItem(raw, source) {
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

function validatePendingResponse(response) {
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
 * Create a headless programmatic client wrapping connection lifecycle, RPC,
 * streaming follow/watch, pending resolution, turn execution, and Markdown export
 * without touching CLI/TTY globals.
 */
export function createClient(options = {}) {
  const { connectionManager = null, ...attachOpts } = options ?? {}
  const resolvedAttachOpts =
    attachOpts.base !== undefined && !attachOpts.explicitProbe && attachOpts.env?.DSH_TRAIL_AUTO_PROBE === undefined
      ? { ...attachOpts, env: { ...(attachOpts.env ?? process.env), DSH_TRAIL_AUTO_PROBE: '0' } }
      : attachOpts
  const conn = connectionManager ?? createConnectionManager(resolvedAttachOpts)

  let closed = false
  let closePromise = null
  const closeController = new AbortController()
  const activeControllers = new Set()
  const activeTimers = new Set()

  const makeClosedError = () => makeTaggedError('client is closed', 'ERR_CLIENT_CLOSED')
  const assertOpen = () => { if (closed) throw makeClosedError() }
  const assertNonEmptyString = (value, label) => {
    if (typeof value !== 'string' || !value.trim()) {
      throw new TypeError(label + ' must be a non-empty string')
    }
  }

  const trackTimer = timer => {
    activeTimers.add(timer)
    return timer
  }
  const untrackTimer = timer => {
    if (timer != null) {
      clearTimeout(timer)
      activeTimers.delete(timer)
    }
  }

  const createLinkedController = userSignal => {
    const controller = new AbortController()
    activeControllers.add(controller)

    const onCloseAbort = () => {
      try { controller.abort(closeController.signal.reason ?? makeClosedError()) } catch {}
    }
    const onUserAbort = () => {
      try { controller.abort(userSignal?.reason ?? makeAbortError()) } catch {}
    }

    if (closeController.signal.aborted) {
      onCloseAbort()
    } else if (userSignal?.aborted) {
      onUserAbort()
    } else {
      closeController.signal.addEventListener('abort', onCloseAbort, { once: true })
      userSignal?.addEventListener('abort', onUserAbort, { once: true })
    }

    const cleanup = () => {
      closeController.signal.removeEventListener('abort', onCloseAbort)
      userSignal?.removeEventListener('abort', onUserAbort)
      activeControllers.delete(controller)
    }
    return { controller, cleanup }
  }

  // Client-scoped $events tracking for pending approvals/questions
  // The $events stream — its websocket, its pending map and its listeners — lives
  // in its own module. The names below are the same ones the rest of the closure
  // used before, so this extraction moved one seam and nothing else.
  const events = createEventStream({
    conn,
    isClosed: () => closed,
    closeSignal: closeController.signal,
    assertOpen,
    makeClosedError,
    makeAbortError,
    trackTimer,
    untrackTimer,
    isPlainObject,
    normalizePendingItem,
  })
  const eventListeners = events.listeners
  const pendingById = events.pending
  const ensureEvents = events.ensure
  const stopEventsStream = events.stop
  const startEventsLoop = events.start

  const connect = async signal => {
    assertOpen()
    if (signal?.aborted) throw makeAbortError(signal.reason)
    await conn.init()
    assertOpen()
    return conn.checkStatus()
  }

  const status = () => {
    assertOpen()
    return conn.checkStatus()
  }

  const rpc = (method, args, signal) => {
    if (typeof method !== 'string' || !method.trim()) {
      return Promise.reject(new TypeError('rpc needs a non-empty method'))
    }
    if (closed) return Promise.reject(makeClosedError())
    if (signal?.aborted) return Promise.reject(makeAbortError(signal.reason))

    const combinedSignal = signal
      ? AbortSignal.any([signal, closeController.signal])
      : closeController.signal

    let rawPromise
    try {
      if (typeof conn.rpc !== 'function') {
        return Promise.reject(makeTaggedError('connection does not support rpc', 'ERR_NO_RPC'))
      }
      rawPromise = Promise.resolve(conn.rpc(method, args, combinedSignal))
    } catch (err) {
      return Promise.reject(err)
    }

    return new Promise((resolve, reject) => {
      let settled = false
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        if (closed || closeController.signal.aborted) reject(makeClosedError())
        else reject(makeAbortError(signal?.reason))
      }
      const cleanup = () => {
        combinedSignal.removeEventListener('abort', onAbort)
      }
      combinedSignal.addEventListener('abort', onAbort, { once: true })
      rawPromise.then(
        val => {
          if (settled) return
          settled = true
          cleanup()
          resolve(val)
        },
        err => {
          if (settled) return
          settled = true
          cleanup()
          reject(err)
        },
      )
    })
  }

  const listSessions = async ({ includeSubagents = false, signal } = {}) => {
    const res = await rpc('session/list', { _request: {} }, signal)
    const items = Array.isArray(res?.items) ? res.items : []
    return includeSubagents ? items : items.filter(item => item?.origin !== 'subagent')
  }

  const createSession = ({ cwd = process.cwd(), workspaceId = null, signal } = {}) => {
    assertOpen()
    const request = workspaceId ? { workspaceId } : { cwd }
    return rpc('session/create', { request }, signal)
  }

  const sendPrompt = (sessionId, text, { mode = 'queue', requestId = randomUUID(), signal } = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'sendPrompt sessionId')
    const contentText = String(text ?? '')
    if (!contentText.trim()) throw new TypeError('sendPrompt needs non-empty text')
    return rpc('session/prompt', {
      request: {
        sessionId,
        requestId,
        mode,
        content: [{ type: 'text', text: contentText }],
      },
    }, signal)
  }

  const cancelSession = (sessionId, options) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'cancelSession sessionId')
    const signal = options instanceof AbortSignal ? options : options?.signal
    return rpc('session/cancel', { request: { sessionId } }, signal)
  }

  // `replay` is for readers that want the history they missed. A caller that is
  // about to ask a question must opt out: withReplay hands back the last cached
  // snapshot and every event after it, and those frames are a turn that already
  // ended, not an answer to a prompt nobody has written yet.
  //
  // replay:false is a requirement, not a preference. The cache replay is exactly
  // what has to be skipped, so a connection that only offers replayFollow cannot
  // honour it; falling back would hand a one-shot reader the cached snapshot it
  // asked not to see, and do it silently. It throws ERR_REPLAY_UNAVAILABLE
  // instead. Every connection manager this package ships exposes followSession,
  // so the error only fires for a hand-rolled connectionManager.
  const follow = (sessionId, { maxMessages = 200, throughSeq = null, assistantStream = true, replay = true, signal } = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'followSession sessionId')
    const followFn = replay === false ? conn.followSession : (conn.replayFollow ?? conn.followSession)
    if (typeof followFn !== 'function') {
      if (replay === false) {
        throw makeTaggedError(
          'connection cannot stream live frames: replay:false needs followSession',
          'ERR_REPLAY_UNAVAILABLE',
        )
      }
      throw makeTaggedError('connection does not support followSession', 'ERR_NO_STREAM')
    }
    const rawStream = followFn({
      base: conn.base,
      cookie: conn.cookie,
      ...(conn.authority === undefined ? {} : { authority: conn.authority }),
      sessionId,
      maxMessages,
      assistantStream: true,
      ...(throughSeq != null ? { throughSeq } : {}),
      signal,
    })
    if (assistantStream !== false) return rawStream
    return (async function* () {
      for await (const frame of rawStream) {
        if (frame?.type === 'assistant-stream') continue
        yield frame
      }
    })()
  }

  const watchSession = (sessionId, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'watchSession sessionId')
    const {
      maxMessages = 200,
      throughSeq = null,
      assistantStream = true,
      includeSnapshot = true,
      replay = true,
      signal,
    } = options ?? {}
    if (!Number.isInteger(maxMessages) || maxMessages < 0) {
      throw new RangeError('watchSession maxMessages must be a non-negative integer')
    }
    if (throughSeq != null && (!Number.isInteger(throughSeq) || throughSeq < 0)) {
      throw new RangeError('watchSession throughSeq must be null or a non-negative integer')
    }

    const { controller: internalController, cleanup: cleanupLink } = createLinkedController(signal)
    const seenSeqs = new Set()

    const innerGen = (async function* () {
      try {
        if (internalController.signal.aborted) return
        const stream = follow(sessionId, {
          maxMessages,
          throughSeq,
          assistantStream,
          replay,
          signal: internalController.signal,
        })
        for await (const frame of stream) {
          if (internalController.signal.aborted) break
          if (!isPlainObject(frame)) continue
          if (frame.type === 'snapshot') {
            const snapshot = frameToSnapshot(frame, sessionId)
            for (const seq of snapshot.seqs) seenSeqs.add(seq)
            if (includeSnapshot !== false) yield snapshot.value
            continue
          }
          if (frame.type === 'event') {
            const { value, seq } = frameToEvent(frame, sessionId)
            if (!value) continue
            if (seq !== null) {
              if (throughSeq != null && seq <= throughSeq) continue
              if (seenSeqs.has(seq)) continue
              seenSeqs.add(seq)
            }
            yield value
            continue
          }
          if (frame.type === 'assistant-stream') {
            if (assistantStream === false) continue
            yield frameToAssistantStream(frame, sessionId)
            continue
          }
          yield frameToUnknown(frame, sessionId)
        }
      } finally {
        try { internalController.abort() } catch {}
        cleanupLink()
      }
    })()

    const origReturn = innerGen.return.bind(innerGen)
    innerGen.return = value => {
      try { internalController.abort() } catch {}
      cleanupLink()
      return origReturn(value)
    }
    const origThrow = innerGen.throw.bind(innerGen)
    innerGen.throw = err => {
      try { internalController.abort() } catch {}
      cleanupLink()
      return origThrow(err)
    }
    return innerGen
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

    let stateRes = null
    const sid = String(sessionId)
    const stateItems = []
    const stateIds = new Set()
    if (includeState) {
      stateRes = await rpc('session/state', { request: { sessionId } }, signal)
      const statePending = Array.isArray(stateRes?.pendingInput) ? stateRes.pendingInput : []
      for (const entry of statePending) {
        const normalized = normalizePendingItem(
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

    const { outcome, expectedKind } = validatePendingResponse(response)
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

    let resolvedClientId = explicitClientId != null ? String(explicitClientId) : events.clientId()
    if (!resolvedClientId && typeof conn.openStream === 'function') {
      const { clientId: ensuredClientId } = await ensureEvents({ signal, settleMs: 0 })
      resolvedClientId = events.clientId() ?? ensuredClientId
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

  const promptAndWait = async (sessionId, text, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'promptAndWait sessionId')
    const contentText = String(text ?? '')
    if (!contentText.trim()) throw new TypeError('promptAndWait needs non-empty text')

    const {
      mode,
      requestId,
      timeoutMs,
      signal,
      maxMessages,
      assistantStream,
      snapshotFallbackMs,
      pendingBehavior,
      onPending,
      cancelOnTimeout,
      cancelOnAbort,
    } = normalizePromptOptions(options)

    const startedAt = Date.now()
    const recorder = createTurnRecorder()
    // One shape for the counters on every exit path, including the one that never
    // starts: a cancelled prompt still returns what its callers destructure.
    const statsOf = recorded => ({ ...recorded.stats, durationMs: Math.max(0, Date.now() - startedAt) })
    if (signal?.aborted) {
      return {
        sessionId: String(sessionId),
        requestId: String(requestId),
        status: 'cancelled',
        text: '',
        reasoning: '',
        turn: null,
        seq: null,
        stats: statsOf(recorder.snapshot()),
      }
    }

    const { controller: opController, cleanup: cleanupLink } = createLinkedController(signal)
    const seenSeqs = new Set()
    let baselineSeq = null
    let preCursor = null
    let wasRunning = false
    let preTurn = null
    let initialQueueRemaining = 0
    let promptSent = false
    let sawTurnActivityAfterPrompt = false
    let matchedOwnRequest = false
    let priorTurnEnded = false
    let activeTurnNum = null
    let activeExcludedTurn = null
    let pendingOtherTurns = 0
    const excludedTurns = new Set()
    let currentTurn = null
    let lastSeq = null
    let streamText = ''
    let streamReasoning = ''
    // Turn ownership for the case where preCursor is missing. A turn number is
    // the only evidence left once the seq floor cannot be trusted: ours is a
    // turn past the one the session was on, and every other number is history.
    let ownTurnConfirmed = false
    let ownedTurnNum = null
    let foreignTurnFloor = null
    let outcome = null

    let timeoutTimer = null
    let snapshotFallbackTimer = null
    let pendingListener = null
    let onExternalAbort = null
    let onClientClose = null

    const makeResult = (status, extra = {}) => {
      const recorded = recorder.snapshot()
      return {
        sessionId: String(sessionId),
        requestId: String(requestId),
        status,
        text: recorded.text || streamText,
        reasoning: recorded.reasoning || streamReasoning,
        turn: currentTurn,
        seq: lastSeq,
        stats: statsOf(recorded),
        ...extra,
      }
    }

    const settleResolve = res => {
      if (outcome) return
      outcome = { kind: 'resolve', result: res }
      try { opController.abort() } catch {}
    }

    const settleReject = err => {
      if (outcome) return
      outcome = { kind: 'reject', error: err }
      try { opController.abort() } catch {}
    }

    try {
      onClientClose = () => settleReject(makeClosedError())
      closeController.signal.addEventListener('abort', onClientClose, { once: true })

      if (signal) {
        onExternalAbort = () => {
          if (cancelOnAbort) {
            // cancelSession() calls assertOpen() synchronously, so a close()
            // racing this abort throws before Promise.resolve() ever sees a
            // value and the catch below misses it. Defer the call itself.
            Promise.resolve().then(() => cancelSession(sessionId)).catch(() => {})
          }
          settleResolve(makeResult('cancelled'))
        }
        signal.addEventListener('abort', onExternalAbort, { once: true })
      }

      if (timeoutMs != null && Number.isFinite(timeoutMs)) {
        timeoutTimer = trackTimer(setTimeout(() => {
          untrackTimer(timeoutTimer)
          timeoutTimer = null
          if (outcome) return
          if (cancelOnTimeout) {
            Promise.resolve().then(() => cancelSession(sessionId)).catch(() => {})
          }
          settleResolve(makeResult('timed_out'))
        }, timeoutMs))
      }

      let prePendingItems = []
      try {
        const preState = await rpc('session/state', { request: { sessionId } }, opController.signal)
        if (isPlainObject(preState)) {
          if (isFiniteNumber(preState.cursor)) preCursor = preState.cursor
          wasRunning = Boolean(preState.running)
          if (isFiniteNumber(preState.turn)) preTurn = preState.turn
          if (Array.isArray(preState.queue)) initialQueueRemaining = preState.queue.length
          if (Array.isArray(preState.pendingInput) && preState.pendingInput.length > 0) {
            prePendingItems = preState.pendingInput
              .map(entry => normalizePendingItem(
                isPlainObject(entry) ? { ...entry, sessionId: entry.sessionId ?? entry.agentId ?? String(sessionId) } : entry,
                'state',
              ))
              .filter(Boolean)
          }
        }
      } catch (err) {
        if (closed || closeController.signal.aborted) throw makeClosedError()
        if (signal?.aborted) return makeResult('cancelled')
      }
      if (outcome) {
        if (outcome.kind === 'reject') throw outcome.error
        return outcome.result
      }

      const handledPendingIds = new Set()
      let pendingQueuePromise = Promise.resolve()
      const handlePendingItem = item => {
        if (!item || outcome || opController.signal.aborted) return
        if (handledPendingIds.has(item.requestId)) return
        handledPendingIds.add(item.requestId)
        if (pendingBehavior === 'reject') {
          settleReject(makeTaggedError('pending input required: ' + item.requestId, 'ERR_PENDING_INPUT', { pending: item }))
          return
        }
        if (pendingBehavior === 'return') {
          settleResolve(makeResult('pending', { pending: item }))
          return
        }
        pendingQueuePromise = pendingQueuePromise.then(async () => {
          if (outcome || opController.signal.aborted) return
          try {
            const returned = await onPending(item, {
              respond: resp => respondPending(sessionId, item.requestId, resp, { signal: opController.signal }),
              cancel: () => cancelSession(sessionId),
              signal: opController.signal,
            })
            if (returned !== undefined && !outcome && !opController.signal.aborted) {
              await respondPending(sessionId, item.requestId, returned, { signal: opController.signal })
            }
          } catch (err) {
            if (!outcome && !opController.signal.aborted) settleReject(err)
          }
        })
      }

      if (typeof conn.openStream === 'function') {
        pendingListener = {
          sessionId: String(sessionId),
          onWaterfall: handlePendingItem,
        }
        eventListeners.add(pendingListener)
        void startEventsLoop().catch(() => {})
      }
      for (const item of prePendingItems) {
        if (!pendingById.has(item.requestId)) pendingById.set(item.requestId, item)
        handlePendingItem(item)
        if (outcome) break
      }
      if (outcome) {
        await pendingQueuePromise.catch(() => {})
        if (outcome.kind === 'reject') throw outcome.error
        return outcome.result
      }

      let snapshotReady = false
      let resolveSnapshotReady
      const snapshotReadyPromise = new Promise(resolve => { resolveSnapshotReady = resolve })
      const markSnapshotReady = () => {
        if (!snapshotReady) {
          snapshotReady = true
          untrackTimer(snapshotFallbackTimer)
          snapshotFallbackTimer = null
          resolveSnapshotReady()
        }
      }

      // Live only: everything this method reports has to be produced after
      // requestId was sent, so the cache has nothing it may contribute.
      const stream = follow(sessionId, {
        maxMessages,
        assistantStream,
        replay: false,
        signal: opController.signal,
      })

      const resetTurnAccumulation = () => {
        sawTurnActivityAfterPrompt = false
        activeTurnNum = null
        currentTurn = null
        lastSeq = null
        streamText = ''
        streamReasoning = ''
        recorder.reset()
      }

      // The seq an event has to clear to belong to this prompt: what the session
      // had already applied when it was asked (preCursor), plus any snapshot
      // cursor seen since. preCursor is the load-bearing half -- a replayed or
      // lagging snapshot can sit behind it, and that snapshot's cursor alone
      // would let the previous turn's events through as this turn's answer.
      //
      // Without preCursor there is no trustworthy floor at all: the first
      // snapshot a lagging stream hands over can carry cursor 100 while the
      // events after it are 101/102 from a turn that ended before the prompt was
      // written. Returning that snapshot's cursor as the floor is what let the
      // previous turn settle this wait, so the floor goes away and ownership
      // takes over (claimsOwnTurn).
      const eventFloor = () => {
        if (preCursor == null) return null
        if (baselineSeq == null) return preCursor
        return Math.max(preCursor, baselineSeq)
      }

      const strictOwnership = () => preCursor == null

      const noteForeignTurn = turnNum => {
        if (turnNum === null) return
        if (foreignTurnFloor == null || turnNum > foreignTurnFloor) foreignTurnFloor = turnNum
      }

      // Whether an event may count as part of the turn this prompt started.
      //   requestId match -> ours, whatever the turn number says
      //   turn number past the floor -> ours, and that number is now the anchor
      //   anything else -> still history; remember its number and drop it
      // A turn/end only ever settles after this returns true, so a lagging
      // snapshot can no longer hand back the previous turn's answer.
      const claimsOwnTurn = (evTurn, reqMatch, isTurnStart = false) => {
        if (reqMatch === 'match') {
          ownTurnConfirmed = true
          if (evTurn !== null) ownedTurnNum = evTurn
          return true
        }
        if (ownTurnConfirmed) {
          if (evTurn === null || ownedTurnNum === null) return true
          return evTurn === ownedTurnNum
        }
        if (evTurn === null) return false
        // A brand-new session has no baseline at all: no snapshot cursor, no
        // server-side turn number, nothing foreign seen yet. With no floor to
        // compare against, every turn event falls through to noteForeignTurn()
        // and the first turn of a fresh session is dropped -- promptAndWait then
        // waits for a verdict that can never arrive. The first turn-bearing
        // event here is ours by construction: nothing else has had a chance to
        // write one.
        if (isTurnStart && preCursor == null && preTurn == null && foreignTurnFloor == null) {
          ownTurnConfirmed = true
          ownedTurnNum = evTurn
          return true
        }
        const turnFloor = preTurn != null ? preTurn : foreignTurnFloor
        if (turnFloor != null && evTurn > turnFloor) {
          ownTurnConfirmed = true
          ownedTurnNum = evTurn
          return true
        }
        noteForeignTurn(evTurn)
        return false
      }

      const processEvent = ev => {
        if (!isPlainObject(ev)) return
        const seq = isFiniteNumber(ev.seq) ? ev.seq : null
        if (seq !== null) {
          if (seenSeqs.has(seq)) return
          seenSeqs.add(seq)
          const floor = eventFloor()
          if (floor != null && seq <= floor) return
        }
        if (!promptSent) return

        const reqMatch = matchEventRequestId(ev, requestId)
        const evTurn = isFiniteNumber(ev.data?.turn) ? ev.data.turn : null
        const isTurnStart = ev.type === 'turn/start' || ev.type === 'turn/started'
        const isTurnTerminal = ev.type === 'turn/end'
          || ev.type === 'turn/completed'
          || ev.type === 'turn/error'
          || ev.type === 'agent/error'
          || ev.type === 'assistant/error'
          || ev.type === 'turn/cancelled'
          || ev.type === 'turn/canceled'
        const isSamePreTurn = preTurn != null && evTurn !== null && evTurn === preTurn

        if (wasRunning && mode === 'queue') {
          if (reqMatch === 'match') {
            matchedOwnRequest = true
            initialQueueRemaining = 0
            pendingOtherTurns = 0
            activeExcludedTurn = null
            if (evTurn !== null) {
              excludedTurns.delete(evTurn)
              activeTurnNum = evTurn
            }
            sawTurnActivityAfterPrompt = true
          } else if (!matchedOwnRequest) {
            if (isSamePreTurn) {
              if (isTurnTerminal) priorTurnEnded = true
              return
            }

            if (activeExcludedTurn !== null) {
              if (isTurnStart && evTurn !== null && activeExcludedTurn !== 'anon' && evTurn !== activeExcludedTurn) {
                activeExcludedTurn = null
              } else if (evTurn === null || evTurn === activeExcludedTurn || activeExcludedTurn === 'anon') {
                if (activeExcludedTurn === 'anon' && evTurn !== null) {
                  excludedTurns.add(evTurn)
                  activeExcludedTurn = isTurnTerminal ? null : evTurn
                } else if (isTurnTerminal) {
                  activeExcludedTurn = null
                }
                return
              }
            }

            if (evTurn !== null && excludedTurns.has(evTurn)) {
              if (isTurnTerminal && activeExcludedTurn === evTurn) activeExcludedTurn = null
              return
            }

            if (reqMatch === 'other') {
              if (sawTurnActivityAfterPrompt) {
                const turnToExclude = evTurn ?? activeTurnNum ?? currentTurn
                if (turnToExclude !== null) {
                  excludedTurns.add(turnToExclude)
                  activeExcludedTurn = isTurnTerminal ? null : turnToExclude
                } else {
                  activeExcludedTurn = isTurnTerminal ? null : 'anon'
                }
                resetTurnAccumulation()
                return
              }
              if (evTurn !== null) {
                excludedTurns.add(evTurn)
                activeExcludedTurn = isTurnTerminal ? null : evTurn
                return
              }
              if (priorTurnEnded) {
                if (isTurnStart) {
                  activeExcludedTurn = 'anon'
                } else if (!isTurnTerminal) {
                  pendingOtherTurns += 1
                }
              }
              return
            }

            if (!sawTurnActivityAfterPrompt) {
              const wouldFlip = (isTurnStart && !isSamePreTurn)
                || (preTurn != null && evTurn !== null && evTurn !== preTurn)
              if (wouldFlip) {
                if (pendingOtherTurns > 0 || initialQueueRemaining > 0) {
                  if (pendingOtherTurns > 0) pendingOtherTurns -= 1
                  if (initialQueueRemaining > 0) initialQueueRemaining -= 1
                  if (evTurn !== null) excludedTurns.add(evTurn)
                  activeExcludedTurn = isTurnTerminal ? null : (evTurn ?? 'anon')
                  return
                }
                activeExcludedTurn = null
                sawTurnActivityAfterPrompt = true
                activeTurnNum = evTurn
              } else {
                if (isTurnTerminal) {
                  priorTurnEnded = true
                  if (pendingOtherTurns > 0 && activeExcludedTurn === null) {
                    pendingOtherTurns -= 1
                  }
                }
                return
              }
            }
          }

          if (!sawTurnActivityAfterPrompt) {
            return
          }
        }

        // No trustworthy seq floor (session/state never said where the session
        // was), so the event has to prove the turn is ours before it can touch
        // the result. This is what keeps a lagging snapshot's turn/end from
        // settling with the previous turn's text; a wait that never gets proof
        // times out instead of answering with history.
        if (strictOwnership() && !claimsOwnTurn(evTurn, reqMatch, isTurnStart)) return

        if (seq !== null) lastSeq = seq
        recorder.noteEvent()
        if (evTurn !== null) {
          currentTurn = evTurn
          if (activeTurnNum == null) activeTurnNum = evTurn
        }

        if (ev.type === 'assistant/message') {
          recorder.noteAssistant(ev)
          return
        }

        if (ev.type === 'tool/call' || ev.type === 'tool/ptc-dispatch') {
          recorder.noteToolCall()
          return
        }

        if (ev.type === 'turn/start' || ev.type === 'turn/started') {
          recorder.noteStep()
          return
        }

        const verdict = turnVerdictOf(ev)
        if (verdict) {
          settleResolve(verdict.status === 'error'
            ? makeResult('error', { error: verdict.error })
            : makeResult(verdict.status))
        }
      }

      let streamEnded = false
      const streamTask = (async () => {
        try {
          for await (const frame of stream) {
            if (outcome || opController.signal.aborted) break
            if (!isPlainObject(frame)) continue
            if (frame.type === 'snapshot') {
              const cursor = isFiniteNumber(frame.cursor) ? frame.cursor : -1
              const records = Array.isArray(frame.records) ? frame.records : []
              if (!promptSent) {
                for (const rec of records) {
                  const ev = isPlainObject(rec) && 'event' in rec ? rec.event : rec
                  if (isFiniteNumber(ev?.seq)) seenSeqs.add(ev.seq)
                  // Everything a snapshot hands over before the prompt went out
                  // is history; its turn numbers anchor what "a newer turn"
                  // means when session/state never gave us one.
                  noteForeignTurn(isFiniteNumber(ev?.data?.turn) ? ev.data.turn : null)
                }
                if (cursor >= 0) baselineSeq = baselineSeq == null ? cursor : Math.max(baselineSeq, cursor)
                markSnapshotReady()
              } else {
                markSnapshotReady()
                const effectiveBaseline = eventFloor()
                let matchedPromptInSnapshot = false
                for (const rec of records) {
                  const ev = isPlainObject(rec) && 'event' in rec ? rec.event : rec
                  if (!isPlainObject(ev)) continue
                  if (matchEventRequestId(ev, requestId) === 'match') {
                    matchedPromptInSnapshot = true
                  }
                  if (effectiveBaseline != null) {
                    if (isFiniteNumber(ev.seq)) {
                      if (ev.seq <= effectiveBaseline) {
                        seenSeqs.add(ev.seq)
                        noteForeignTurn(isFiniteNumber(ev.data?.turn) ? ev.data.turn : null)
                        continue
                      }
                      processEvent(ev)
                    } else if (matchedPromptInSnapshot) {
                      processEvent(ev)
                    }
                  } else if (matchedPromptInSnapshot || (cursor >= 0 && isFiniteNumber(ev.seq) && ev.seq > cursor)) {
                    processEvent(ev)
                  } else if (isFiniteNumber(ev.seq)) {
                    seenSeqs.add(ev.seq)
                    noteForeignTurn(isFiniteNumber(ev.data?.turn) ? ev.data.turn : null)
                  }
                  if (outcome) break
                }
                if (cursor >= 0) baselineSeq = baselineSeq == null ? cursor : Math.max(baselineSeq, cursor)
              }
              continue
            }
            if (frame.type === 'event') {
              processEvent(frame.event)
              continue
            }
            if (frame.type === 'assistant-stream' && promptSent && assistantStream !== false) {
              const inner = isPlainObject(frame.frame) ? frame.frame : {}
              const innerTurn = isFiniteNumber(inner.turn) ? inner.turn : null
              if (wasRunning && mode === 'queue') {
                if (!matchedOwnRequest) {
                  if (innerTurn !== null && preTurn != null && innerTurn === preTurn) {
                    continue
                  }
                  if (innerTurn !== null && excludedTurns.has(innerTurn)) {
                    continue
                  }
                  if (activeExcludedTurn !== null && (innerTurn === null || innerTurn === activeExcludedTurn || activeExcludedTurn === 'anon')) {
                    continue
                  }
                  if (!sawTurnActivityAfterPrompt && preTurn != null && innerTurn !== null && innerTurn !== preTurn) {
                    if (pendingOtherTurns > 0 || initialQueueRemaining > 0) {
                      if (pendingOtherTurns > 0) pendingOtherTurns -= 1
                      if (initialQueueRemaining > 0) initialQueueRemaining -= 1
                      excludedTurns.add(innerTurn)
                      activeExcludedTurn = innerTurn
                      continue
                    }
                    activeExcludedTurn = null
                    sawTurnActivityAfterPrompt = true
                    activeTurnNum = innerTurn
                  }
                }
                if (!sawTurnActivityAfterPrompt) {
                  continue
                }
              }
              // Deltas are content too: same ownership gate as events, so a
              // lagging stream cannot paint the previous turn into this result.
              if (strictOwnership() && !claimsOwnTurn(innerTurn, 'none')) continue
              if (inner.type === 'start') {
                recorder.noteStep()
                if (innerTurn !== null) {
                  currentTurn = innerTurn
                  activeTurnNum = innerTurn
                }
              } else if (inner.type === 'chunk') {
                recorder.noteDelta()
                if (innerTurn !== null && activeTurnNum == null) activeTurnNum = innerTurn
                if (inner.chunk?.type === 'text-delta' && typeof inner.chunk.text === 'string') {
                  streamText += inner.chunk.text
                } else if (inner.chunk?.type === 'reasoning-delta' && typeof inner.chunk.text === 'string') {
                  streamReasoning += inner.chunk.text
                }
              }
            }
          }
        } finally {
          streamEnded = true
          markSnapshotReady()
        }
      })()

      // Prevent unhandled rejection if streamTask errors after outcome is already decided
      streamTask.catch(err => {
        if (!outcome && !opController.signal.aborted) settleReject(err)
        markSnapshotReady()
      })

      if (snapshotFallbackMs > 0) {
        snapshotFallbackTimer = trackTimer(setTimeout(() => {
          untrackTimer(snapshotFallbackTimer)
          snapshotFallbackTimer = null
          markSnapshotReady()
        }, snapshotFallbackMs))
      } else {
        markSnapshotReady()
      }

      const onOpAbortWake = () => markSnapshotReady()
      opController.signal.addEventListener('abort', onOpAbortWake, { once: true })
      await snapshotReadyPromise
      opController.signal.removeEventListener('abort', onOpAbortWake)

      if (outcome) {
        await streamTask.catch(() => {})
        await pendingQueuePromise.catch(() => {})
        if (outcome.kind === 'reject') throw outcome.error
        return outcome.result
      }

      if (streamEnded) {
        await streamTask.catch(() => {})
        await pendingQueuePromise.catch(() => {})
        if (outcome) {
          if (outcome.kind === 'reject') throw outcome.error
          return outcome.result
        }
        if (closed || closeController.signal.aborted) throw makeClosedError()
        if (signal?.aborted) return makeResult('cancelled')
        throw makeTaggedError('session stream ended before turn completion for ' + sessionId, 'ERR_STREAM_ENDED')
      }

      promptSent = true
      const promptPromise = rpc('session/prompt', {
        request: {
          sessionId,
          requestId,
          mode,
          content: [{ type: 'text', text: contentText }],
        },
      }, opController.signal)

      promptPromise.then(
        receipt => {
          if (isPlainObject(receipt) && receipt.accepted === false) {
            settleReject(makeTaggedError('prompt rejected by host', 'ERR_PROMPT_REJECTED', { receipt }))
          }
        },
        err => {
          if (!outcome && !opController.signal.aborted) settleReject(err)
        },
      )

      // streamTask can reject after the outcome was already settled (client
      // closed, signal aborted, fallback result). A bare await would rethrow
      // past the settled result and drop the pending queue with it.
      await streamTask.catch(() => {})
      await pendingQueuePromise.catch(() => {})

      if (!outcome) {
        try {
          await promptPromise
        } catch (err) {
          if (!outcome && !opController.signal.aborted) settleReject(err)
        }
      }

      if (outcome) {
        if (outcome.kind === 'reject') throw outcome.error
        return outcome.result
      }

      if (closed || closeController.signal.aborted) throw makeClosedError()
      if (signal?.aborted) return makeResult('cancelled')
      throw makeTaggedError('session stream ended before turn completion for ' + sessionId, 'ERR_STREAM_ENDED')
    } finally {
      untrackTimer(timeoutTimer)
      untrackTimer(snapshotFallbackTimer)
      if (pendingListener) eventListeners.delete(pendingListener)
      if (onClientClose) closeController.signal.removeEventListener('abort', onClientClose)
      if (onExternalAbort && signal) signal.removeEventListener('abort', onExternalAbort)
      try { opController.abort() } catch {}
      cleanupLink()
    }
  }

  const exportMarkdown = async (sessionId, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'exportMarkdown sessionId')
    const { includeTools = false, maxMessages = 2000, exportedAt, signal } = options ?? {}
    if (signal?.aborted) throw makeAbortError(signal.reason)

    const state = createSessionState()
    const { controller, cleanup } = createLinkedController(signal)
    let sawSnapshot = false
    try {
      // One-shot read: the daemon cache would answer with the snapshot it
      // happened to write last, which is not what "export this session" means.
      for await (const frame of follow(sessionId, { maxMessages, replay: false, signal: controller.signal })) {
        state.ingest(frame)
        if (frame?.type === 'snapshot') {
          sawSnapshot = true
          break
        }
      }
    } finally {
      try { controller.abort() } catch {}
      cleanup()
    }
    if (closed || closeController.signal.aborted) throw makeClosedError()
    if (signal?.aborted) throw makeAbortError(signal.reason)
    if (!sawSnapshot) {
      throw makeTaggedError('no snapshot received for ' + sessionId, 'ERR_NO_SNAPSHOT')
    }
    return formatSessionMarkdown(state, {
      sessionId,
      includeTools,
      ...(exportedAt !== undefined ? { exportedAt } : {}),
    })
  }

  const close = () => {
    if (closePromise) return closePromise
    closed = true
    const closedErr = makeClosedError()
    try { closeController.abort(closedErr) } catch {}
    for (const ctrl of [...activeControllers]) {
      try { ctrl.abort(closedErr) } catch {}
    }
    activeControllers.clear()
    for (const timer of [...activeTimers]) {
      clearTimeout(timer)
    }
    activeTimers.clear()
    stopEventsStream()

    const closeRes = typeof conn.close === 'function' ? conn.close() : undefined
    const cleanupRes = typeof conn.cleanup === 'function' && conn.cleanup !== conn.close
      ? conn.cleanup()
      : undefined
    closePromise = (isPromiseLike(closeRes) || isPromiseLike(cleanupRes))
      ? Promise.all([closeRes, cleanupRes]).then(() => undefined)
      : Promise.resolve()
    return closePromise
  }

  return {
    get base() { return conn.base },
    get authority() { return conn.authority },
    connect,
    status,
    rpc,
    listSessions,
    createSession,
    sendPrompt,
    cancelSession,
    followSession: follow,
    watchSession,
    listPending,
    respondPending,
    promptAndWait,
    exportMarkdown,
    close,
  }
}
