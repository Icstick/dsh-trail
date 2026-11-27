import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { randomUUID } from 'node:crypto'
const BASE = 'http://127.0.0.1:2830'
const rpc = createRpc({ base: BASE, cookie: signCookie(new URL(BASE).host) })
const sessionId = process.argv[2]
const text = process.argv[3] ?? 'Call ask_user_question now and ask exactly: "M3 check: continue?" with options 继续 and 停下. Nothing else.'
const sent = await rpc('session/prompt', { request: { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] } })
console.log('prompt:', JSON.stringify(sent).slice(0, 60))
