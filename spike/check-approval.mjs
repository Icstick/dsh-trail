import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
const BASE = 'http://127.0.0.1:2830'
const cookie = signCookie(new URL(BASE).host)
const controller = new AbortController()
setTimeout(() => controller.abort(), 5000)
const seen = []
try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId: 'session-55f301a8-701b-41f8-b1a1-edcbcf370925', maxMessages: 40, signal: controller.signal })) {
    if (frame.type === 'snapshot') {
      for (const rec of frame.records ?? []) {
        const e = rec.event ?? rec
        if (/approval/.test(e.type ?? '')) seen.push({ seq: e.seq, type: e.type, data: e.data })
      }
    }
  }
} catch (error) { if (error?.name !== 'AbortError') throw error }
console.log('approval events in history:', seen.length)
for (const item of seen.slice(-6)) console.log(' ', item.seq, item.type, JSON.stringify(item.data).slice(0, 200))
