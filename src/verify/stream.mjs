#!/usr/bin/env node
// Streaming evidence: the text assembled from assistant-stream chunks must equal
// the assistant/message that the Host finally commits.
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
  return { base, authority, cookieFile, allowInsecure, cookie }
}

const normalize = text => String(text ?? '').replace(/\s+/g, ' ').trim()

export async function runStream({
  base,
  cookie,
  authority,
  allowInsecure = false,
  sessionId,
  prompt = '用三句话解释 session journal，每句一行，不要列表符号。',
  timeoutMs = 90_000,
  promptDelayMs = 800,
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
  let committedText = null
  let sawEnd = false

  const deadline = setTimeout(() => controller.abort(), timeoutMs)
  deadline.unref?.()
  const frameTypes = new Map()
  const promptTimer = setTimeout(() => {
    rpc('session/prompt', { request: {
      sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: prompt }],
    } }, controller.signal)
      .then(value => log('prompt accepted:', JSON.stringify(value).slice(0, 120)))
      .catch(error => {
        if (error?.name !== 'AbortError' && !controller.signal.aborted) {
          errorLog('prompt failed:', error.code ?? '', error.message)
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
      const tag = outcome.kind === 'event' ? 'event:' + outcome.event.type : frame.type + (outcome.inner?.type ? ':' + outcome.inner.type : '')
      frameTypes.set(tag, (frameTypes.get(tag) ?? 0) + 1)
      if (outcome.kind === 'assistant-stream') {
        if (outcome.inner.type === 'chunk' && outcome.inner.chunk?.type === 'text-delta') {
          chunks.push(outcome.inner.chunk.text ?? '')
        }
        if (outcome.inner.type === 'end') sawEnd = true
      }
      if (outcome.kind === 'event') {
        const event = outcome.event
        if (event.type === 'assistant/message' && event.data?.message?.role === 'assistant') {
          const text = (event.data.message.content ?? []).filter(b => b?.type === 'text').map(b => b.text).join('')
          if (text.trim()) committedText = text
          if (committedText && sawEnd) break
        }
      }
    }
  } catch (error) {
    if (error?.name !== 'AbortError') throw error
  } finally {
    clearTimeout(deadline)
    clearTimeout(promptTimer)
    controller.abort()
  }

  const streamed = chunks.join('')
  const checks = []
  const check = (ok, label, detail) => checks.push({ ok, label, detail })
  check(chunks.length > 1, 'more than one text delta arrived', chunks.length)
  check(sawEnd, 'the attempt reported an end frame')
  check(committedText !== null, 'a settled assistant/message was observed')
  check(normalize(streamed) === normalize(committedText), 'streamed text equals the committed message', {
    streamed: normalize(streamed).slice(0, 90), committed: normalize(committedText).slice(0, 90),
  })
  const failed = checks.filter(item => !item.ok)
  return { ok: failed.length === 0, checks, frameTypes, chunks, sawEnd, committedText, state }
}

if (isMain(import.meta.url)) {
  const sessionId = process.argv[2]
  const prompt = process.argv[3] ?? '用三句话解释 session journal，每句一行，不要列表符号。'
  if (!sessionId) { console.error('usage: node src/verify/stream.mjs <sessionId> [prompt]'); process.exit(2) }

  const config = resolveConfig(process.env)
  const result = await runStream({ ...config, sessionId, prompt })

  console.log('frames seen:', JSON.stringify([...result.frameTypes].slice(0, 14)))
  for (const item of result.checks) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.label + (item.detail === undefined ? '' : ' :: ' + JSON.stringify(item.detail)))
  const failed = result.checks.filter(item => !item.ok)
  console.log(result.ok ? 'STREAM OK' : 'STREAM FAILED (' + failed.length + ')')
  process.exit(result.ok ? 0 : 1)
}