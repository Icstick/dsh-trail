import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
const BASE = 'http://127.0.0.1:2830'
const rpc = createRpc({ base: BASE, cookie: signCookie(new URL(BASE).host) })
const targets = [
  ['session-623904a1-d222-49d6-9b7c-30a715cac5d2', 'dsh-tui spike（可删）'],
  ['session-55f301a8-701b-41f8-b1a1-edcbcf370925', 'dsh-tui spike（可删）'],
  ['session-381ebea3-c4cc-4059-a3bb-71697d90f20d', 'dsh-tui spike（可删）'],
]
for (const [sessionId, title] of targets) {
  try {
    const r = await rpc('session/rename', { request: { sessionId, title } })
    console.log(sessionId.slice(0, 18), '->', JSON.stringify(r).slice(0, 80))
  } catch (error) { console.log(sessionId.slice(0, 18), 'FAILED', error.message.slice(0, 120)) }
}
