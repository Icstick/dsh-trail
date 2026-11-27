import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { createSessionState } from '../src/session/store.mjs'
const BASE = 'http://127.0.0.1:7624'
const cookie = signCookie(new URL(BASE).host)
const st = createSessionState()
for await (const frame of followSession({ base: BASE, cookie, sessionId: 'session-8cb202ef-1329-4acf-bbfc-6e23dcc00e84', maxMessages: 60 })) {
  st.ingest(frame)
  if (frame.type === 'snapshot') break
}
const decided = st.events.filter(e => e.type === 'approval/decided')
const asked = st.events.filter(e => e.type === 'approval/asked')
console.log('asked:', asked.length, '| decided:', decided.length)
for (const e of decided) console.log(' ', e.data?.outcome)
