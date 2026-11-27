import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
const BASE = 'http://127.0.0.1:2830'
const rpc = createRpc({ base: BASE, cookie: signCookie(new URL(BASE).host) })
const list = await rpc('session/list', { _request: {} })
const busy = list.items.filter(item => item.running || item.blank === false)
console.log('sessions:', list.items.length)
for (const item of list.items.filter(i => i.running)) {
  const sid = item.sessionId
  let state = null
  try { state = await rpc('session/state', { request: { sessionId: sid } }) } catch (error) {
    console.log(sid.slice(0, 18), 'state ERR', String(error.message).slice(0, 80)); continue
  }
  const uq = item.projections?.values?.userQuestions
  console.log(sid.slice(0, 18), '| running:', item.running,
    '| pendingInput:', JSON.stringify(state?.pendingInput)?.slice(0, 120),
    '| uq.active:', uq?.active?.length ?? 'n/a')
}
