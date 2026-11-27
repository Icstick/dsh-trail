#!/usr/bin/env node
// Streaming evidence: the text assembled from assistant-stream chunks must equal
// the assistant/message that the Host finally commits.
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

const sessionId = process.argv[2]
const prompt = process.argv[3] ?? '用三句话解释 session journal，每句一行，不要列表符号。'
if (!sessionId) { console.error('usage: node src/verify/stream.mjs <sessionId> [prompt]'); process.exit(2) }

const state = createSessionState()
const controller = new AbortController()
const chunks = []
let committedText = null
let sawEnd = false

const deadline = setTimeout(() => controller.abort(), 90_000)
const frameTypes = new Map()
setTimeout(() => {
  rpc('session/prompt', { request: {
    sessionId, requestId: randomUUID(), mode: 'queue',
    content: [{ type: 'text', text: prompt }],
  } }).then(value => console.log('prompt accepted:', JSON.stringify(value).slice(0, 120)))
    .catch(error => console.error('prompt failed:', error.code ?? '', error.message))
}, 800)

try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId, maxMessages: 5, signal: controller.signal })) {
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
  controller.abort()
}

const streamed = chunks.join('')
const checks = []
const check = (ok, label, detail) => checks.push({ ok, label, detail })
check(chunks.length > 1, 'more than one text delta arrived', chunks.length)
check(sawEnd, 'the attempt reported an end frame')
check(committedText !== null, 'a settled assistant/message was observed')
const normalize = text => String(text ?? '').replace(/\s+/g, ' ').trim()
check(normalize(streamed) === normalize(committedText), 'streamed text equals the committed message', {
  streamed: normalize(streamed).slice(0, 90), committed: normalize(committedText).slice(0, 90),
})
console.log('frames seen:', JSON.stringify([...frameTypes].slice(0, 14)))
for (const item of checks) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.label + (item.detail === undefined ? '' : ' :: ' + JSON.stringify(item.detail)))
const failed = checks.filter(item => !item.ok)
console.log(failed.length === 0 ? 'STREAM OK' : 'STREAM FAILED (' + failed.length + ')')
process.exit(failed.length === 0 ? 0 : 1)