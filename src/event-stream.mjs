// The $events stream: the Host-wide websocket carrying pending approvals and
// questions (`waterfall` / `cancel`), encapsulating the pending request map,
// subscriber set, stale clientId cleanup, and subscriber-driven reconnects.
import { isPlainObject } from './predicates.mjs'
import { abortableSleep } from './connect/sleep.mjs'
import { isApproval, isQuestion } from './session/pending.mjs'

const INITIAL_BACKOFF_MS = 250
const MAX_BACKOFF_MS = 10_000

const makeClosedError = () => {
  const err = new Error('client is closed')
  err.code = 'ERR_CLIENT_CLOSED'
  return err
}

const makeAbortError = reason => {
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  if (reason !== undefined) err.cause = reason
  return err
}

const firstNonEmptyString = candidates => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return ''
}

/**
 * Normalize a raw pending item from either `$events` waterfall frames or
 * `session/state.pendingInput` into the public PendingRequest shape.
 */
export function normalizePendingItem(raw, source) {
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

const createDeferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  const deferred = {
    promise,
    settled: false,
    resolve(value) {
      if (deferred.settled) return
      deferred.settled = true
      resolve(value)
    },
  }
  return deferred
}

/**
 * Create an encapsulated `$events` stream controller.
 * Keeps `pending` and `listeners` private, clears stale `clientId`-bound
 * pending requests on disconnect/reconnect, and only runs the exponential-backoff
 * reconnect loop while at least one active subscriber is registered.
 */
export function createEventStream({
  conn,
  closeSignal = null,
  wait = abortableSleep,
} = {}) {
  const pending = new Map()
  const pendingClientIds = new Map()
  const listeners = new Set()
  const doneWaiters = new Set()
  const activeTimers = new Set()

  let clientId = null
  let ctrl = null
  let backoffCtrl = null
  let readyDeferred = null
  let active = false
  let stopped = false

  const isClosed = () => stopped || Boolean(closeSignal?.aborted)

  const notifyDone = () => {
    for (const wake of [...doneWaiters]) {
      try { wake() } catch {}
    }
    doneWaiters.clear()
  }

  const clearPendingFor = targetClientId => {
    const matchAllEvents = targetClientId === undefined
    const target = targetClientId == null ? null : String(targetClientId)
    let removed = 0
    for (const [id, item] of pending.entries()) {
      if (item?.source !== 'events') continue
      if (matchAllEvents || pendingClientIds.get(id) === target) {
        pending.delete(id)
        pendingClientIds.delete(id)
        removed += 1
      }
    }
    return removed
  }

  const stop = () => {
    if (stopped && !active && activeTimers.size === 0) return
    stopped = true
    active = false
    if (ctrl) {
      try { ctrl.abort() } catch {}
      ctrl = null
    }
    if (backoffCtrl) {
      try { backoffCtrl.abort() } catch {}
      backoffCtrl = null
    }
    for (const timer of [...activeTimers]) {
      clearTimeout(timer)
    }
    activeTimers.clear()
    if (readyDeferred) {
      readyDeferred.resolve(null)
      readyDeferred = null
    }
    clientId = null
    pending.clear()
    pendingClientIds.clear()
    listeners.clear()
    notifyDone()
  }

  if (closeSignal) {
    if (closeSignal.aborted) stop()
    else closeSignal.addEventListener('abort', stop, { once: true })
  }

  const start = () => {
    if (isClosed() || typeof conn?.openStream !== 'function') return Promise.resolve(null)
    if (active && readyDeferred) return readyDeferred.promise

    active = true
    clientId = null
    readyDeferred = createDeferred()
    const initialReady = readyDeferred.promise

    void (async () => {
      let backoff = INITIAL_BACKOFF_MS
      while (!isClosed() && typeof conn.openStream === 'function') {
        const streamCtrl = new AbortController()
        ctrl = streamCtrl
        let attemptClientId = null
        clientId = null

        try {
          const stream = conn.openStream({
            base: conn.base,
            cookie: conn.cookie ?? '',
            ...(conn.authority === undefined ? {} : { authority: conn.authority }),
            endpoint: '$events',
            args: {},
            signal: streamCtrl.signal,
          })
          for await (const frame of stream) {
            if (isClosed() || streamCtrl.signal.aborted) break
            backoff = INITIAL_BACKOFF_MS
            if (!isPlainObject(frame)) continue
            if (frame.type === 'ready') {
              // A ready frame opens a new connection: requests from any prior
              // connection can no longer be routed via $events/result.
              clearPendingFor()
              attemptClientId = frame.clientId != null ? String(frame.clientId) : null
              clientId = attemptClientId
              readyDeferred?.resolve(ctrl === streamCtrl ? clientId : null)
            } else if (frame.type === 'waterfall') {
              const item = normalizePendingItem(frame, 'events')
              if (!item) continue
              pending.set(item.requestId, item)
              pendingClientIds.set(item.requestId, attemptClientId)
              for (const listener of [...listeners]) {
                if (listener.sessionId == null || listener.sessionId === item.sessionId) {
                  try { listener.onWaterfall?.(item) } catch {}
                }
              }
            } else if (frame.type === 'cancel') {
              const id = frame.eventId != null ? String(frame.eventId) : ''
              if (id) {
                pending.delete(id)
                pendingClientIds.delete(id)
                for (const listener of [...listeners]) {
                  try { listener.onCancel?.(id) } catch {}
                }
              }
            }
          }
        } catch {
          // Handled in finally / reconnect check below
        } finally {
          if (ctrl === streamCtrl) {
            ctrl = null
            clientId = null
          }
          notifyDone()
        }

        // Only auto-reconnect while at least one active subscriber exists.
        if (isClosed() || listeners.size === 0) break

        // Immediately drop stale PendingRequests associated with the dead clientId.
        clearPendingFor(attemptClientId)
        if (readyDeferred?.settled) {
          readyDeferred = createDeferred()
        }

        const sleepCtrl = new AbortController()
        backoffCtrl = sleepCtrl
        try {
          await wait(backoff, sleepCtrl.signal)
        } catch {
          // Aborted via unsubscribe or stop()
        } finally {
          if (backoffCtrl === sleepCtrl) backoffCtrl = null
        }

        if (isClosed() || listeners.size === 0) break
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
      }

      active = false
      ctrl = null
      backoffCtrl = null
      clientId = null
      readyDeferred?.resolve(null)
      readyDeferred = null
      notifyDone()
    })()

    return initialReady
  }

  const waitForSignalOrPromise = (promise, signal) => {
    if (isClosed()) return Promise.reject(makeClosedError())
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
        closeSignal?.removeEventListener('abort', onClose)
        signal?.removeEventListener('abort', onAbort)
      }
      closeSignal?.addEventListener('abort', onClose, { once: true })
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

  const ensure = async ({ signal, settleMs = 50 } = {}) => {
    if (isClosed()) throw makeClosedError()
    if (signal?.aborted) throw makeAbortError(signal.reason)
    if (typeof conn?.openStream !== 'function') return { clientId: null }

    const ready = start()
    const readyClientId = await waitForSignalOrPromise(ready, signal)

    if (settleMs > 0 && active && !isClosed() && !signal?.aborted) {
      await new Promise((resolve, reject) => {
        let settled = false
        let timer = null
        const finish = (err = null) => {
          if (settled) return
          settled = true
          if (timer !== null) {
            clearTimeout(timer)
            activeTimers.delete(timer)
            timer = null
          }
          doneWaiters.delete(onStreamDone)
          closeSignal?.removeEventListener('abort', onClose)
          signal?.removeEventListener('abort', onAbort)
          if (err) reject(err)
          else resolve()
        }
        const onStreamDone = () => finish(isClosed() ? makeClosedError() : null)
        const onClose = () => finish(makeClosedError())
        const onAbort = () => finish(makeAbortError(signal?.reason))

        doneWaiters.add(onStreamDone)
        closeSignal?.addEventListener('abort', onClose, { once: true })
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(() => finish(), settleMs)
        activeTimers.add(timer)
      })
    }

    return { clientId: clientId ?? readyClientId ?? null }
  }

  const listPending = sessionId => {
    if (sessionId == null) return Array.from(pending.values())
    const sid = String(sessionId)
    const out = []
    for (const item of pending.values()) {
      if (item.sessionId === sid) out.push(item)
    }
    return out
  }

  const getPending = requestId => pending.get(String(requestId))

  const deletePending = requestId => {
    const key = String(requestId)
    pendingClientIds.delete(key)
    return pending.delete(key)
  }

  const syncStatePending = (sessionId, stateItems, { prune = true } = {}) => {
    const sid = String(sessionId)
    const items = Array.isArray(stateItems) ? stateItems : []
    if (prune) {
      const stateIds = new Set(items.map(item => item.requestId))
      for (const [id, cached] of pending.entries()) {
        if (cached.sessionId === sid && cached.source === 'state' && !stateIds.has(id)) {
          pending.delete(id)
          pendingClientIds.delete(id)
        }
      }
    }
    for (const item of items) {
      if (item && !pending.has(item.requestId)) {
        pending.set(item.requestId, item)
      }
    }
  }

  const subscribe = listener => {
    if (isClosed() || !isPlainObject(listener)) return () => {}
    listeners.add(listener)
    if (typeof conn?.openStream === 'function') {
      void start().catch(() => {})
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0 && backoffCtrl) {
        try { backoffCtrl.abort() } catch {}
      }
    }
  }

  return {
    listPending,
    getPending,
    deletePending,
    syncStatePending,
    clearPendingFor,
    subscribe,
    ensure,
    start,
    stop,
    clientId: () => clientId,
    isActive: () => active,
    subscriberCount: () => listeners.size,
  }
}
