import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { createSessionState } from '../src/session/store.mjs'
const BASE = 'http://127.0.0.1:7624'
const cookie = signCookie(new URL(BASE).host)
const rpc = createRpc({ base: BASE, cookie })
const created = await rpc('session/create', { request: { cwd: process.cwd() } })
const id = created?.sessionId ?? created?.id
console.log('created:', id)
const st = createSessionState()
for await (const frame of followSession({ base: BASE, cookie, sessionId: id, maxMessages: 50 })) {
  st.ingest(frame)
  if (frame.type === 'snapshot') break
}
for (const e of st.events) {
  if (e.type === 'approval/policy' || e.type === 'permission/preset' || e.type === 'sandbox/mode') {
    console.log(e.type, JSON.stringify(e.data))
  }
}
