#!/usr/bin/env node
// Streaming evidence on a fresh Session: text assembled from chunks must equal
// the committed assistant/message. Mirrors the M0 e2e that first proved frames flow.
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import { createRpc } from '../connect/rpc.mjs'
import { createSessionState } from '../session/store.mjs'
import { followSession } from '../connect/stream.mjs'
import { signCookie, signCookieFromFile } from '../connect/credentials.mjs'

const BASE = process.env.DSH_TRAIL_BASE ?? process.env.DSH_TUI_BASE ?? 'http://127.0.0.1:2830'
const authority = new URL(BASE).host
const cookie = process.env.DSH_TRAIL_COOKIE_FILE ?? process.env.DSH_TUI_COOKIE_FILE
  ? signCookieFromFile(process.env.DSH_TUI_COOKIE_FILE)
  : signCookie(authority)
const rpc = createRpc({ base: BASE, cookie })

const created = await rpc('session/create', { request: { cwd: 'D:\\DSH_workspace' } })
const sessionId = created?.sessionId ?? created?.id ?? created
console.log('session:', String(sessionId).slice(0, 18))

const state = createSessionState()
const controller = new AbortController()
const chunks = []
let committed = null
let ended = false
const kinds = new Map()

setTimeout(() => {
  rpc('session/prompt', { request: {
    sessionId, requestId: randomUUID(), mode: 'queue',
    content: [{ type: 'text', text: '用三句话说明什么是 session journal，每句一行，不要列表符号。' }],
  } }).then(() => {}).catch(error => console.error('prompt failed:', error.message))
}, 700)

const stop = setTimeout(() => controller.abort(), 90_000)
try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId, maxMessages: 5, signal: controller.signal })) {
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
} finally { clearTimeout(stop); controller.abort() }

const streamed = chunks.join('')
const norm = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const checks = [
  { ok: chunks.length > 1, label: 'multiple text deltas', detail: chunks.length },
  { ok: ended, label: 'attempt end frame' },
  { ok: committed !== null, label: 'committed message' },
  { ok: norm(streamed) === norm(committed), label: 'streamed == committed', detail: { streamed: norm(streamed).slice(0, 80), committed: norm(committed).slice(0, 80) } },
]
console.log('frames:', JSON.stringify([...kinds].sort((x, y) => y[1] - x[1]).slice(0, 14)))
for (const item of checks) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.label + (item.detail === undefined ? '' : ' :: ' + JSON.stringify(item.detail)))
console.log('session id:', sessionId)
const failed = checks.filter(item => !item.ok)
console.log(failed.length === 0 ? 'STREAM OK' : 'STREAM FAILED (' + failed.length + ')')
process.exit(failed.length === 0 ? 0 : 1)