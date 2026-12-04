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
import { createSessionState } from './session/store.mjs'
import { createPending } from './session/pending.mjs'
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
import { createWatchHelpers } from './api-watch.mjs'
import { createPendingHelpers } from './api-pending.mjs'
import { createTurnHelpers } from './api-turn.mjs'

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

  const sharedCtx = {
    conn,
    isClosed: () => closed,
    closeSignal: closeController.signal,
    makeClosedError,
    makeAbortError,
    makeTaggedError,
    assertOpen,
    assertNonEmptyString,
    isPlainObject,
    isFiniteNumber,
    trackTimer,
    untrackTimer,
    createLinkedController,
    waitForSignalOrPromise,
    rpc,
    cancelSession,
  }

  const watch = createWatchHelpers(sharedCtx)
  const pending = createPendingHelpers(sharedCtx)
  const turn = createTurnHelpers({
    ...sharedCtx,
    followSession: watch.followSession,
    pending,
  })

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
    pending.stopEventsStream()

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
    followSession: watch.followSession,
    watchSession: watch.watchSession,
    listPending: pending.listPending,
    respondPending: pending.respondPending,
    promptAndWait: turn.promptAndWait,
    exportMarkdown: turn.exportMarkdown,
    close,
  }
}
