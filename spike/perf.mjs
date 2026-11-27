import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { buildLines } from '../src/ui/view.mjs'
import { createDetails } from '../src/ui/detail.mjs'
const BASE = process.env.DSH_TRAIL_BASE ?? 'http://127.0.0.1:7624'
const cookie = signCookie(new URL(BASE).host)
const rpc = createRpc({ base: BASE, cookie })
const listed = await rpc('session/list', { _request: {} })
const items = (listed.items ?? []).sort((a, b) => (b.events ?? 0) - (a.events ?? 0))
console.log('sessions:', items.length)
for (const item of items.slice(0, 4)) {
  const state = createSessionState()
  const t0 = Date.now()
  for await (const frame of followSession({ base: BASE, cookie, sessionId: item.sessionId, maxMessages: 400 })) {
    state.ingest(frame)
    if (frame.type === 'snapshot') break
  }
  const tLoad = Date.now() - t0
  const details = createDetails({}).values
  const t1 = Date.now()
  const lines = buildLines(state, { width: 160, details, theme: null })
  const tRender = Date.now() - t1
  console.log(item.sessionId.slice(0, 18), 'events=' + state.events.length, 'load=' + tLoad + 'ms', 'render=' + tRender + 'ms', 'lines=' + lines.length)
}