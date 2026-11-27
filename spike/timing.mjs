import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { buildLines } from '../src/ui/view.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { stripAnsi } from '../src/ui/width.mjs'
const BASE = process.env.DSH_TRAIL_BASE ?? 'http://127.0.0.1:7624'
const cookie = signCookie(new URL(BASE).host)
for (const id of ['session-8cb202ef-1329-4acf-bbfc-6e23dcc00e84', 'session-c947cc25-3476-412d-a202-215d8f844d91']) {
  const st = createSessionState()
  for await (const frame of followSession({ base: BASE, cookie, sessionId: id, maxMessages: 400 })) {
    st.ingest(frame)
    if (frame.type === 'snapshot') break
  }
  const lines = buildLines(st, { width: 120, details: createDetails({}).values, theme: null }).map(stripAnsi)
  const withTime = lines.filter(l => /\d+(\.\d)?s$|\d+ms$/.test(l))
  console.log('---', id.slice(0, 16), 'lines=' + lines.length, 'timed=' + withTime.length)
  for (const line of withTime.slice(0, 4)) console.log('  ' + line.trim().slice(0, 100))
}