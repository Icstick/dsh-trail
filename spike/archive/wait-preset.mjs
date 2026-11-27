import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
const BASE = 'http://127.0.0.1:2830'
const rpc = createRpc({ base: BASE, cookie: signCookie(new URL(BASE).host) })
const sessionId = 'session-55f301a8-701b-41f8-b1a1-edcbcf370925'
const deadline = Date.now() + 90000
let last = null
while (Date.now() < deadline) {
  const p = await rpc('session/projections', { request: { sessionId } })
  const preset = (p?.values ?? p)?.permissions?.currentValue
  if (preset !== last) { console.log('preset now:', preset); last = preset }
  if (preset && preset !== 'danger-full-access') { console.log('READY:', preset); process.exit(0) }
  await new Promise(r => setTimeout(r, 2000))
}
console.log('timed out waiting; still', last)
process.exit(1)
