import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
const BASE = 'http://127.0.0.1:2830'
const cookie = signCookie(new URL(BASE).host)
const controller = new AbortController()
setTimeout(() => controller.abort(), 6000)
const wanted = new Set(['tool/result', 'turn/error', 'agent/error', 'attachment', 'subagent/started', 'subagent/settled', 'subagent/message'])
const samples = new Map()
try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId: 'session-c947cc25-3476-412d-a202-215d8f844d91', maxMessages: 60, signal: controller.signal })) {
    if (frame.type !== 'snapshot') continue
    for (const rec of frame.records ?? []) {
      const e = rec.event ?? rec
      if (wanted.has(e.type) && !samples.has(e.type)) samples.set(e.type, JSON.stringify(e).slice(0, 420))
    }
  }
} catch (error) { if (error?.name !== 'AbortError') throw error }
for (const [type, sample] of samples) console.log(type + ': ' + sample + '\n')
if (samples.size === 0) console.log('none of the wanted types in this window')
