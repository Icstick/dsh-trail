// The headless client: connection lifecycle, RPC, streams, pending resolution and
// turn execution, with no CLI or TTY globals. This is what `dsh-trail/core` bundles.
// The import list is exactly what the client uses — no app layer, no barrel.
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import { createConnectionManager } from '../connect/attach.mjs'
import { makeAbortError } from '../connect/rpc.mjs'
import { openStream, followSession } from '../connect/stream.mjs'
import { createEventStream, normalizePendingItem } from '../event-stream.mjs'
import { createSessionState } from '../session/store.mjs'
import { frameToSnapshot, frameToEvent, frameToAssistantStream, frameToUnknown } from '../session/frames.mjs'
import { createTurnTracker, normalizePromptOptions } from '../session/turn-tracker.mjs'
import { isPlainObject, isPromiseLike } from '../predicates.mjs'
import { formatSessionMarkdown } from '../ui/export-md.mjs'

function makeTaggedError(message, code, extra) {
  const err = new Error(message)
  err.code = code
  if (extra && typeof extra === 'object') Object.assign(err, extra)
  return err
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

  const runWithSignal = (target, linkedSignal, userSignal) => new Promise((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      if (closed || closeController.signal.aborted) reject(makeClosedError())
      else reject(makeAbortError(userSignal?.reason ?? linkedSignal.reason))
    }
    const cleanup = () => linkedSignal?.removeEventListener('abort', onAbort)
    if (linkedSignal?.aborted) {
      onAbort()
      return
    }
    linkedSignal?.addEventListener('abort', onAbort, { once: true })
    let rawPromise
    try {
      rawPromise = Promise.resolve(typeof target === 'function' ? target() : target)
    } catch (err) {
      settled = true
      cleanup()
      reject(err)
      return
    }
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
        if (closed || closeController.signal.aborted) reject(makeClosedError())
        else if (userSignal?.aborted) reject(makeAbortError(userSignal.reason))
        else reject(err)
      },
    )
  })

  // Client-scoped $events tracking for pending approvals/questions.
  const events = createEventStream({
    conn,
    closeSignal: closeController.signal,
  })

  const connect = async signalOrOptions => {
    assertOpen()
    const rawSignal = signalOrOptions instanceof AbortSignal ? signalOrOptions : signalOrOptions?.signal
    if (rawSignal?.aborted) throw makeAbortError(rawSignal.reason)
    const { controller, cleanup } = createLinkedController(rawSignal)
    try {
      await runWithSignal(() => conn.init({ signal: controller.signal }), controller.signal, rawSignal)
      assertOpen()
      return await runWithSignal(() => conn.checkStatus({ signal: controller.signal }), controller.signal, rawSignal)
    } finally {
      cleanup()
    }
  }

  const status = signalOrOptions => {
    assertOpen()
    const rawSignal = signalOrOptions instanceof AbortSignal ? signalOrOptions : signalOrOptions?.signal
    if (rawSignal?.aborted) return Promise.reject(makeAbortError(rawSignal.reason))
    const { controller, cleanup } = createLinkedController(rawSignal)
    return runWithSignal(() => conn.checkStatus({ signal: controller.signal }), controller.signal, rawSignal)
      .finally(cleanup)
  }

  const rpc = (method, args, signal) => {
    if (typeof method !== 'string' || !method.trim()) {
      return Promise.reject(new TypeError('rpc needs a non-empty method'))
    }
    if (closed) return Promise.reject(makeClosedError())
    if (signal?.aborted) return Promise.reject(makeAbortError(signal.reason))
    if (typeof conn.rpc !== 'function') {
      return Promise.reject(makeTaggedError('connection does not support rpc', 'ERR_NO_RPC'))
    }

    const combinedSignal = signal
      ? AbortSignal.any([signal, closeController.signal])
      : closeController.signal

    return runWithSignal(() => conn.rpc(method, args, combinedSignal), combinedSignal, signal)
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
      await events.ensure({ signal, settleMs: waitMs })
    }

    const sid = String(sessionId)
    if (includeState) {
      const stateRes = await rpc('session/state', { request: { sessionId } }, signal)
      const statePending = Array.isArray(stateRes?.pendingInput) ? stateRes.pendingInput : []
      const stateItems = statePending
        .map(entry => normalizePendingItem(
          isPlainObject(entry) ? { ...entry, sessionId: entry.sessionId ?? entry.agentId ?? sid } : entry,
          'state',
        ))
        .filter(Boolean)
      events.syncStatePending(sid, stateItems)
    }

    return events.listPending(sid)
  }

  const respondPending = async (sessionId, requestId, response, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'respondPending sessionId')
    assertNonEmptyString(requestId, 'respondPending requestId')
    const { clientId: explicitClientId, signal } = options ?? {}
    if (signal?.aborted) throw makeAbortError(signal.reason)

    const { outcome, expectedKind } = validatePendingResponse(response)
    const cached = events.getPending(String(requestId))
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
      const { clientId: ensuredClientId } = await events.ensure({ signal, settleMs: 0 })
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
    events.deletePending(String(requestId))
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
    let tracker = createTurnTracker({ sessionId, requestId, mode, assistantStream, startedAt })
    if (signal?.aborted) {
      return tracker.result('cancelled')
    }

    const { controller: opController, cleanup: cleanupLink } = createLinkedController(signal)
    let outcome = null
    let timeoutTimer = null
    let snapshotFallbackTimer = null
    let unsubscribeEvents = null
    let onExternalAbort = null
    let onClientClose = null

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
          settleResolve(tracker.result('cancelled'))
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
          settleResolve(tracker.result('timed_out'))
        }, timeoutMs))
      }

      let preState = null
      let prePendingItems = []
      try {
        const stateRes = await rpc('session/state', { request: { sessionId } }, opController.signal)
        if (isPlainObject(stateRes)) {
          preState = stateRes
          if (Array.isArray(stateRes.pendingInput) && stateRes.pendingInput.length > 0) {
            prePendingItems = stateRes.pendingInput
              .map(entry => normalizePendingItem(
                isPlainObject(entry) ? { ...entry, sessionId: entry.sessionId ?? entry.agentId ?? String(sessionId) } : entry,
                'state',
              ))
              .filter(Boolean)
          }
        }
      } catch {
        if (closed || closeController.signal.aborted) throw makeClosedError()
        if (signal?.aborted) return tracker.result('cancelled')
      }
      if (outcome) {
        if (outcome.kind === 'reject') throw outcome.error
        return outcome.result
      }

      tracker = createTurnTracker({ sessionId, requestId, mode, assistantStream, preState, startedAt })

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
          settleResolve(tracker.result('pending', { pending: item }))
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
        unsubscribeEvents = events.subscribe({
          sessionId: String(sessionId),
          onWaterfall: handlePendingItem,
        })
      }
      if (prePendingItems.length > 0) {
        events.syncStatePending(String(sessionId), prePendingItems, { prune: false })
        for (const item of prePendingItems) {
          handlePendingItem(item)
          if (outcome) break
        }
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

      let streamEnded = false
      const streamTask = (async () => {
        try {
          for await (const frame of stream) {
            if (outcome || opController.signal.aborted) break
            const { snapshot, verdict } = tracker.feed(frame)
            if (snapshot) markSnapshotReady()
            if (verdict) {
              settleResolve(tracker.result())
              break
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
        if (signal?.aborted) return tracker.result('cancelled')
        throw makeTaggedError('session stream ended before turn completion for ' + sessionId, 'ERR_STREAM_ENDED')
      }

      tracker.notePromptSent()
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
      if (signal?.aborted) return tracker.result('cancelled')
      throw makeTaggedError('session stream ended before turn completion for ' + sessionId, 'ERR_STREAM_ENDED')
    } finally {
      untrackTimer(timeoutTimer)
      untrackTimer(snapshotFallbackTimer)
      unsubscribeEvents?.()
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
    events.stop()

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
