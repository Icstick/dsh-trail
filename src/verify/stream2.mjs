#!/usr/bin/env node
// Streaming evidence on a fresh Session: text assembled from chunks must equal
// the committed assistant/message. Mirrors the M0 e2e that first proved frames flow.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createRpc } from '../connect/rpc.mjs'
import { createSessionState } from '../session/store.mjs'
import { followSession } from '../connect/stream.mjs'
import { signCookie, signCookieFromFile } from '../connect/credentials.mjs'

function isMain(metaUrl) {
  const entry = process.argv[1]
  if (!entry) return false
  const selfPath = path.resolve(fileURLToPath(metaUrl))
  const entryPath = path.resolve(entry)
  if (process.platform === 'win32') {
    return selfPath.toLowerCase() === entryPath.toLowerCase()
  }
  try {
    return fs.realpathSync(selfPath) === fs.realpathSync(entryPath)
  } catch {
    return selfPath === entryPath
  }
}

export function resolveConfig(env = process.env) {
  const base = env.DSH_TRAIL_BASE ?? env.DSH_TUI_BASE ?? 'http://127.0.0.1:3080'
  const authority = (env.DSH_TRAIL_AUTHORITY ?? env.DSH_TUI_AUTHORITY) || new URL(base).host
  const cookieFile = (env.DSH_TRAIL_COOKIE_FILE ?? env.DSH_TUI_COOKIE_FILE) || undefined
  const allowInsecure = env.DSH_TRAIL_ALLOW_INSECURE === '1' || env.DSH_TRAIL_ALLOW_INSECURE === 'true'
  const cookie = cookieFile ? signCookieFromFile(cookieFile) : signCookie(authority)
  const cwd = env.DSH_TRAIL_CWD || process.cwd()
  return { base, authority, cookieFile, allowInsecure, cookie, cwd }
}

const norm = text => String(text ?? '').replace(/\s+/g, ' ').trim()

export async function runStream2({
  base,
  cookie,
  authority,
  allowInsecure = false,
  cwd = process.env.DSH_TRAIL_CWD || process.cwd(),
  prompt = '用三句话说明什么是 session journal，每句一行，不要列表符号。',
  timeoutMs = 90_000,
  promptDelayMs = 700,
  maxMessages = 5,
  createRpcImpl = createRpc,
  followSessionImpl = followSession,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const rpc = createRpcImpl({ base, cookie, authority, allowInsecure })
  const state = createSessionState()
  const controller = new AbortController()
  const chunks = []
  let committed = null
  let ended = false
  const kinds = new Map()
  let sessionId = null
  let stop = null
  let promptTimer = null

  try {
    stop = setTimeout(() => controller.abort(), timeoutMs)
    stop.unref?.()

    const created = await rpc('session/create', { request: { cwd } }, controller.signal)
    sessionId = created?.sessionId ?? created?.id ?? created
    log('session:', String(sessionId).slice(0, 18))

    promptTimer = setTimeout(() => {
      rpc('session/prompt', { request: {
        sessionId, requestId: randomUUID(), mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      } }, controller.signal)
        .then(() => {})
        .catch(error => {
          if (error?.name !== 'AbortError' && !controller.signal.aborted) {
            errorLog('prompt failed:', error.message)
          }
        })
    }, promptDelayMs)
    promptTimer.unref?.()

    try {
      for await (const frame of followSessionImpl({
        base,
        cookie,
        authority,
        allowInsecure,
        sessionId,
        maxMessages,
        signal: controller.signal,
      })) {
        const outcome = state.ingest(frame)
        const tag = outcome.kind === 'event' ? 'event:' + outcome.event.type
          : outcome.kind === 'assistant-stream'
            ? 'stream:' + outcome.inner.type + (outcome.inner.chunk?.type ? ':' + outcome.inner.chunk.type : '')
            : frame.type
        kinds.set(tag, (kinds.get(tag) ?? 0) + 1)
        if (outcome.kind === 'assistant-stream') {
          if (outcome.inner.type === 'chunk' && outcome.inner.chunk?.type === 'text-delta') chunks.push(outcome.inner.chunk.text ?? '')
          if (outcome.inner.type === 'end') ended = true
        }
        if (outcome.kind === 'event' && outcome.event.type === 'assistant/message'
          && outcome.event.data?.message?.role === 'assistant') {
          const text = (outcome.event.data.message.content ?? []).filter(b => b?.type === 'text').map(b => b.text).join('')
          if (text.trim()) { committed = text; if (ended) break }
        }
      }
    } catch (error) {
      if (error?.name !== 'AbortError') throw error
    }
  } finally {
    clearTimeout(stop)
    clearTimeout(promptTimer)
    controller.abort()
  }

  const streamed = chunks.join('')
  const checks = [
    { ok: chunks.length > 1, label: 'multiple text deltas', detail: chunks.length },
    { ok: ended, label: 'attempt end frame' },
    { ok: committed !== null, label: 'committed message' },
    { ok: norm(streamed) === norm(committed), label: 'streamed == committed', detail: { streamed: norm(streamed).slice(0, 80), committed: norm(committed).slice(0, 80) } },
  ]
  const failed = checks.filter(item => !item.ok)
  return { ok: failed.length === 0, sessionId, checks, kinds, chunks, ended, committed, state }
}

if (isMain(import.meta.url)) {
  const config = resolveConfig(process.env)
  const result = await runStream2(config)

  console.log('frames:', JSON.stringify([...result.kinds].sort((x, y) => y[1] - x[1]).slice(0, 14)))
  for (const item of result.checks) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.label + (item.detail === undefined ? '' : ' :: ' + JSON.stringify(item.detail)))
  console.log('session id:', result.sessionId)
  const failed = result.checks.filter(item => !item.ok)
  console.log(result.ok ? 'STREAM OK' : 'STREAM FAILED (' + failed.length + ')')
  process.exit(result.ok ? 0 : 1)
}