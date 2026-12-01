// Programmatic headless API facade & clean module entry points for dsh-trail.
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import {
  loadConfig,
  parseConfigText,
  validateConfig,
  resolveHost,
  saveUserPreferences,
  probeHost,
  sampleConfig,
} from './config.mjs'
import { createConnectionManager } from './connect/attach.mjs'
import { createRpc } from './connect/rpc.mjs'
import { openStream, followSession } from './connect/stream.mjs'
import { abortableSleep } from './connect/sleep.mjs'
import { createSessionState, blocksOf } from './session/store.mjs'
import { createPending, isApproval, isQuestion } from './session/pending.mjs'
import { formatSessionMarkdown } from './ui/export-md.mjs'
import { serve } from './daemon/serve.mjs'
import { readCache } from './daemon/cache.mjs'
import { cacheDigest, digestLine } from './daemon/digest.mjs'
import { withReplay, readReplayFrames } from './daemon/replay.mjs'
import { inspectServeStatus, stopServeProcess } from './daemon/control.mjs'
import { openSession } from './ui/session-view.mjs'
import { createTheme } from './ui/theme.mjs'
import { createKeymap } from './ui/keymap.mjs'
import { createDetails } from './ui/detail.mjs'
import { createPromptHistory } from './ui/prompt-history.mjs'
import { runDoctor } from './cli/doctor.mjs'

export {
  loadConfig,
  parseConfigText,
  validateConfig,
  resolveHost,
  saveUserPreferences,
  probeHost,
  sampleConfig,
  createConnectionManager,
  createRpc,
  openStream,
  followSession,
  abortableSleep,
  createSessionState,
  createPending,
  formatSessionMarkdown,
  serve,
  readCache,
  cacheDigest,
  digestLine,
  withReplay,
  readReplayFrames,
  inspectServeStatus,
  stopServeProcess,
  openSession,
  createTheme,
  createKeymap,
  createDetails,
  createPromptHistory,
  runDoctor,
}

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)
const isPromiseLike = value => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function'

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
  let eventsClientId = null
  const pendingById = new Map()
  const eventListeners = new Set()
  let eventsStreamCtrl = null
  let eventsReadyPromise = null
  let eventsStreamActive = false
  let eventsStreamDoneWaiters = new Set()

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
          if (closed || ctrl.signal.aborted) break
          if (!isPlainObject(frame)) continue
          if (frame.type === 'ready') {
            eventsClientId = frame.clientId != null ? String(frame.clientId) : null
            finishReady()
          } else if (frame.type === 'waterfall') {
            const item = normalizePendingItem(frame, 'events')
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

  const waitForSignalOrPromise = (promise, signal) => {
    if (closed) return Promise.reject(makeClosedError())
    if (signal?.aborted) return Promise.reject(makeAbortError(signal.reason))
    return new Promise((resolve, reject) => {
      let settled = false
      const onClose = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(makeClosedError())
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(makeAbortError(signal?.reason))
      }
      const cleanup = () => {
        closeController.signal.removeEventListener('abort', onClose)
        signal?.removeEventListener('abort', onAbort)
      }
      closeController.signal.addEventListener('abort', onClose, { once: true })
      signal?.addEventListener('abort', onAbort, { once: true })
      Promise.resolve(promise).then(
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

  const ensureEvents = async ({ signal, settleMs = 50 } = {}) => {
    assertOpen()
    if (signal?.aborted) throw makeAbortError(signal.reason)
    if (typeof conn.openStream !== 'function') return { clientId: null }

    const readyPromise = startEventsLoop()
    const readyClientId = await waitForSignalOrPromise(readyPromise, signal)

    if (settleMs > 0 && eventsStreamActive && !closed && !signal?.aborted) {
      await new Promise((resolve, reject) => {
        let settled = false
        let timer = null
        const finish = (err = null) => {
          if (settled) return
          settled = true
          untrackTimer(timer)
          eventsStreamDoneWaiters.delete(onStreamDone)
          closeController.signal.removeEventListener('abort', onClose)
          signal?.removeEventListener('abort', onAbort)
          if (err) reject(err)
          else resolve()
        }
        const onStreamDone = () => finish()
        const onClose = () => finish(makeClosedError())
        const onAbort = () => finish(makeAbortError(signal?.reason))

        eventsStreamDoneWaiters.add(onStreamDone)
        closeController.signal.addEventListener('abort', onClose, { once: true })
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = trackTimer(setTimeout(() => finish(), settleMs))
      })
    }

    return { clientId: eventsClientId ?? readyClientId ?? null }
  }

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

  const follow = (sessionId, { maxMessages = 200, throughSeq = null, assistantStream = true, signal } = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'followSession sessionId')
    const followFn = conn.replayFollow ?? conn.followSession
    if (typeof followFn !== 'function') {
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
          signal: internalController.signal,
        })
        for await (const frame of stream) {
          if (internalController.signal.aborted) break
          if (!isPlainObject(frame)) continue
          if (frame.type === 'snapshot') {
            const cursor = isFiniteNumber(frame.cursor) ? frame.cursor : -1
            const records = Array.isArray(frame.records) ? frame.records : []
            const events = []
            for (const rec of records) {
              const ev = isPlainObject(rec) && 'event' in rec ? rec.event : rec
              if (!isPlainObject(ev)) continue
              events.push(ev)
              if (isFiniteNumber(ev.seq)) seenSeqs.add(ev.seq)
            }
            if (includeSnapshot !== false) {
              yield {
                kind: 'snapshot',
                type: 'snapshot',
                sessionId,
                seq: cursor >= 0 ? cursor : null,
                cursor,
                hasMore: Boolean(frame.hasMore),
                header: frame.header ?? null,
                projections: frame.projections?.values ?? frame.projections ?? null,
                events,
                raw: frame,
              }
            }
            continue
          }
          if (frame.type === 'event') {
            const ev = isPlainObject(frame.event) ? frame.event : null
            if (!ev) continue
            const seq = isFiniteNumber(ev.seq)
              ? ev.seq
              : (isFiniteNumber(frame.seq) ? frame.seq : null)
            if (seq !== null) {
              if (throughSeq != null && seq <= throughSeq) continue
              if (seenSeqs.has(seq)) continue
              seenSeqs.add(seq)
            }
            yield {
              kind: 'event',
              type: typeof ev.type === 'string' && ev.type ? ev.type : 'unknown',
              sessionId,
              seq,
              time: isFiniteNumber(ev.time) ? ev.time : null,
              data: isPlainObject(ev.data) ? ev.data : {},
              event: ev,
              raw: frame,
            }
            continue
          }
          if (frame.type === 'assistant-stream') {
            if (assistantStream === false) continue
            const inner = isPlainObject(frame.frame) ? frame.frame : {}
            const chunk = isPlainObject(inner.chunk) ? inner.chunk : null
            const textDelta = inner.type === 'chunk' && chunk?.type === 'text-delta' && typeof chunk.text === 'string'
              ? chunk.text
              : ''
            const reasoningDelta = inner.type === 'chunk' && chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string'
              ? chunk.text
              : ''
            const seq = isFiniteNumber(frame.seq) ? frame.seq : null
            yield {
              kind: 'assistant-stream',
              type: typeof inner.type === 'string' && inner.type ? 'assistant-stream/' + inner.type : 'assistant-stream',
              sessionId,
              seq,
              attemptId: inner.attemptId != null ? String(inner.attemptId) : null,
              turn: isFiniteNumber(inner.turn) ? inner.turn : null,
              step: isFiniteNumber(inner.step) ? inner.step : null,
              streamType: typeof inner.type === 'string' ? inner.type : null,
              chunk,
              textDelta,
              reasoningDelta,
              frame: inner,
              raw: frame,
            }
            continue
          }
          const seq = isFiniteNumber(frame.seq) ? frame.seq : null
          yield {
            kind: 'unknown',
            type: typeof frame.type === 'string' && frame.type ? frame.type : 'unknown',
            sessionId,
            seq,
            raw: frame,
          }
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

  const promptAndWait = async (sessionId, text, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'promptAndWait sessionId')
    const contentText = String(text ?? '')
    if (!contentText.trim()) throw new TypeError('promptAndWait needs non-empty text')

    const {
      mode = 'queue',
      requestId = randomUUID(),
      timeoutMs = null,
      signal,
      maxMessages = 200,
      assistantStream = true,
      snapshotFallbackMs = 150,
      pendingBehavior: rawPendingBehavior,
      onPending,
      cancelOnTimeout = false,
      cancelOnAbort = false,
    } = options ?? {}

    if (mode !== 'queue' && mode !== 'steer') {
      throw new TypeError('promptAndWait mode must be "queue" or "steer"')
    }
    assertNonEmptyString(requestId, 'promptAndWait requestId')
    if (timeoutMs != null && timeoutMs !== Infinity && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new RangeError('promptAndWait timeoutMs must be a positive finite number or null')
    }

    const pendingBehavior = rawPendingBehavior ?? (typeof onPending === 'function' ? 'callback' : 'return')
    if (pendingBehavior !== 'reject' && pendingBehavior !== 'return' && pendingBehavior !== 'callback') {
      throw new TypeError('promptAndWait pendingBehavior must be "reject", "return", or "callback"')
    }
    if (pendingBehavior === 'callback' && typeof onPending !== 'function') {
      throw new TypeError('promptAndWait pendingBehavior="callback" requires an onPending function')
    }

    const startedAt = Date.now()
    const stats = { events: 0, toolCalls: 0, steps: 0, deltas: 0, durationMs: 0 }
    if (signal?.aborted) {
      return {
        sessionId: String(sessionId),
        requestId: String(requestId),
        status: 'cancelled',
        text: '',
        reasoning: '',
        turn: null,
        seq: null,
        stats,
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
    let committedText = ''
    let committedReasoning = ''
    let streamText = ''
    let streamReasoning = ''
    let outcome = null

    let timeoutTimer = null
    let snapshotFallbackTimer = null
    let pendingListener = null
    let onExternalAbort = null
    let onClientClose = null

    const makeResult = (status, extra = {}) => ({
      sessionId: String(sessionId),
      requestId: String(requestId),
      status,
      text: committedText || streamText,
      reasoning: committedReasoning || streamReasoning,
      turn: currentTurn,
      seq: lastSeq,
      stats: { ...stats, durationMs: Math.max(0, Date.now() - startedAt) },
      ...extra,
    })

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
            Promise.resolve(cancelSession(sessionId)).catch(() => {})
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
            Promise.resolve(cancelSession(sessionId)).catch(() => {})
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

      const stream = follow(sessionId, {
        maxMessages,
        assistantStream,
        signal: opController.signal,
      })

      const matchEventRequestId = (ev, targetId) => {
        if (!isPlainObject(ev)) return 'none'
        const target = String(targetId)
        let sawAny = false
        const check = val => {
          if (val == null) return false
          const s = String(val)
          if (s.length === 0) return false
          sawAny = true
          return s === target
        }
        if (check(ev.data?.requestId)) return 'match'
        if (check(ev.requestId)) return 'match'
        if (Array.isArray(ev.data?.inserted)) {
          for (const entry of ev.data.inserted) {
            if (check(entry?.requestId)) return 'match'
          }
        }
        return sawAny ? 'other' : 'none'
      }

      const resetTurnAccumulation = () => {
        sawTurnActivityAfterPrompt = false
        activeTurnNum = null
        currentTurn = null
        lastSeq = null
        committedText = ''
        committedReasoning = ''
        streamText = ''
        streamReasoning = ''
        stats.events = 0
        stats.toolCalls = 0
        stats.steps = 0
        stats.deltas = 0
      }

      const processEvent = ev => {
        if (!isPlainObject(ev)) return
        const seq = isFiniteNumber(ev.seq) ? ev.seq : null
        if (seq !== null) {
          if (seenSeqs.has(seq)) return
          seenSeqs.add(seq)
          if (baselineSeq != null && seq <= baselineSeq) return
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

        if (seq !== null) lastSeq = seq
        stats.events += 1
        if (evTurn !== null) {
          currentTurn = evTurn
          if (activeTurnNum == null) activeTurnNum = evTurn
        }

        if (ev.type === 'assistant/message') {
          const textParts = []
          const reasonParts = []
          for (const block of blocksOf(ev)) {
            if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
              textParts.push(block.text)
            } else if (block?.type === 'reasoning' && typeof block.text === 'string' && block.text.length > 0) {
              reasonParts.push(block.text)
            }
          }
          if (textParts.length > 0) {
            const msgText = textParts.join('\n')
            committedText = committedText ? committedText + '\n\n' + msgText : msgText
          }
          if (reasonParts.length > 0) {
            const msgReason = reasonParts.join('\n')
            committedReasoning = committedReasoning ? committedReasoning + '\n\n' + msgReason : msgReason
          }
          return
        }

        if (ev.type === 'tool/call' || ev.type === 'tool/ptc-dispatch') {
          stats.toolCalls += 1
          return
        }

        if (ev.type === 'turn/start' || ev.type === 'turn/started') {
          stats.steps += 1
          return
        }

        if (ev.type === 'turn/end' || ev.type === 'turn/completed') {
          const reason = ev.data?.reason
          const kind = typeof reason === 'string' ? reason : reason?.kind
          if (kind === 'error') {
            const errInfo = reason?.error ?? ev.data?.error
            const msg = typeof errInfo === 'string' ? errInfo : (errInfo?.message ?? 'turn failed')
            settleResolve(makeResult('error', { error: String(msg) }))
          } else if (kind === 'cancelled' || kind === 'canceled' || kind === 'aborted' || kind === 'interrupted') {
            settleResolve(makeResult('cancelled'))
          } else {
            settleResolve(makeResult('completed'))
          }
          return
        }

        if (ev.type === 'turn/error' || ev.type === 'agent/error' || ev.type === 'assistant/error') {
          const errInfo = ev.data?.error ?? ev.data?.message
          const msg = typeof errInfo === 'string' ? errInfo : (errInfo?.message ?? 'turn error')
          settleResolve(makeResult('error', { error: String(msg) }))
          return
        }

        if (ev.type === 'turn/cancelled' || ev.type === 'turn/canceled') {
          settleResolve(makeResult('cancelled'))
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
                }
                if (cursor >= 0) baselineSeq = baselineSeq == null ? cursor : Math.max(baselineSeq, cursor)
                markSnapshotReady()
              } else {
                markSnapshotReady()
                const effectiveBaseline = preCursor != null
                  ? (baselineSeq != null ? Math.max(preCursor, baselineSeq) : preCursor)
                  : baselineSeq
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
              if (inner.type === 'start') {
                stats.steps += 1
                if (innerTurn !== null) {
                  currentTurn = innerTurn
                  activeTurnNum = innerTurn
                }
              } else if (inner.type === 'chunk') {
                stats.deltas += 1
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

      await streamTask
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
      for await (const frame of follow(sessionId, { maxMessages, signal: controller.signal })) {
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
