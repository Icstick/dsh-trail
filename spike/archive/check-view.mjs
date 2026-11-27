import { createSessionState } from '../src/session/store.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { buildLines } from '../src/ui/view.mjs'
const BASE = 'http://127.0.0.1:2830'
const cookie = signCookie(new URL(BASE).host)
const state = createSessionState()
const controller = new AbortController()
setTimeout(() => controller.abort(), 5000)
try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId: 'session-381ebea3-c4cc-4059-a3bb-71697d90f20d', maxMessages: 30, signal: controller.signal })) {
    state.ingest(frame)
  }
} catch (error) { if (error?.name !== 'AbortError') throw error }
console.log('events:', state.events.length)
const types = new Map()
for (const e of state.events) types.set(e.type, (types.get(e.type) ?? 0) + 1)
console.log('types:', JSON.stringify([...types].slice(0, 10)))
const lines = buildLines(state, { width: 80 })
console.log('lines:', lines.length)
for (const line of lines.slice(0, 6)) console.log('  |' + line.replace(/\x1b\[[0-9;]*m/g, '') + '|')