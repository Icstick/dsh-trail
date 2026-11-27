import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { randomUUID } from 'node:crypto'
const BASE = 'http://127.0.0.1:2830'
const rpc = createRpc({ base: BASE, cookie: signCookie(new URL(BASE).host) })
const sessionId = 'session-55f301a8-701b-41f8-b1a1-edcbcf370925'
const text = 'Use the pwsh tool with sandbox_permissions set to danger-full-access to write the file C:/Windows/Temp/dsh-tui-approval.txt containing the word probe. Do it now, nothing else.'
const sent = await rpc('session/prompt', { request: { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] } })
console.log('prompt:', JSON.stringify(sent).slice(0, 60))
