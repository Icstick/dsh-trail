import { createSessionState } from '../src/session/store.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { buildLines } from '../src/ui/view.mjs'
import { wrap } from '../src/ui/width.mjs'
const BASE = process.env.TRAIL_BASE ?? 'http://127.0.0.1:13975'
const id = process.argv[2]
const columns = Number(process.argv[3] ?? 120)
const cookie = signCookie(new URL(BASE).host)
const state = createSessionState()
const controller = new AbortController()
const timer = setTimeout(() => controller.abort(), 2500)
try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId: id, maxMessages: 60, signal: controller.signal })) {
    const outcome = state.ingest(frame)
    if (outcome.kind === 'snapshot' && !outcome.added) break
  }
} catch (error) { if (error?.name !== 'AbortError') throw error } finally { clearTimeout(timer) }
const strip = text => String(text).replace(/\x1b\[[0-9;]*m/g, '')
const lines = buildLines(state, { width: columns })
console.log('events=' + state.events.length + ' lines=' + lines.length)
lines.forEach((line, index) => {
  const pieces = wrap(line, columns)
  console.log(String(index).padStart(2) + ' w=' + String(pieces.length) + ' |' + strip(line).slice(0, 70) + '|')
})
console.log('event types: ' + JSON.stringify(Object.fromEntries([...state.events.reduce((map, e) => map.set(e.type, (map.get(e.type) ?? 0) + 1), new Map())])))
