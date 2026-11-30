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

/**
 * Create a headless programmatic client wrapping connection lifecycle, RPC,
 * streaming follow, and Markdown export without touching CLI/TTY globals.
 */
export function createClient(options = {}) {
  const { connectionManager = null, ...attachOpts } = options ?? {}
  const conn = connectionManager ?? createConnectionManager(attachOpts)

  const connect = async () => {
    await conn.init()
    return conn.checkStatus()
  }

  const status = () => conn.checkStatus()

  const rpc = (method, args) => conn.rpc(method, args)

  const listSessions = async ({ includeSubagents = false } = {}) => {
    const res = await conn.rpc('session/list', { _request: {} })
    const items = Array.isArray(res?.items) ? res.items : []
    return includeSubagents ? items : items.filter(item => item?.origin !== 'subagent')
  }

  const createSession = ({ cwd = process.cwd(), workspaceId = null } = {}) => {
    const request = workspaceId ? { workspaceId } : { cwd }
    return conn.rpc('session/create', { request })
  }

  const sendPrompt = (sessionId, text, { mode = 'queue', requestId = randomUUID() } = {}) => {
    if (!sessionId) throw new Error('sendPrompt needs a sessionId')
    const contentText = String(text ?? '')
    if (!contentText.trim()) throw new Error('sendPrompt needs non-empty text')
    return conn.rpc('session/prompt', {
      request: {
        sessionId,
        requestId,
        mode,
        content: [{ type: 'text', text: contentText }],
      },
    })
  }

  const cancelSession = sessionId => {
    if (!sessionId) throw new Error('cancelSession needs a sessionId')
    return conn.rpc('session/cancel', { request: { sessionId } })
  }

  const follow = (sessionId, { maxMessages = 200, throughSeq = null, signal } = {}) => {
    if (!sessionId) throw new Error('followSession needs a sessionId')
    const followFn = conn.replayFollow ?? conn.followSession
    return followFn({
      base: conn.base,
      cookie: conn.cookie,
      ...(conn.authority === undefined ? {} : { authority: conn.authority }),
      sessionId,
      maxMessages,
      ...(throughSeq !== null ? { throughSeq } : {}),
      signal,
    })
  }

  const exportMarkdown = async (sessionId, { includeTools = false, maxMessages = 2000 } = {}) => {
    const state = createSessionState()
    const controller = new AbortController()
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
      controller.abort()
    }
    if (!sawSnapshot && state.events.length === 0) {
      throw new Error('no snapshot received for ' + sessionId)
    }
    return formatSessionMarkdown(state, { sessionId, includeTools })
  }

  const close = () => conn.close?.()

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
    exportMarkdown,
    close,
  }
}
