import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { randomUUID } from 'node:crypto'
const BASE = 'http://127.0.0.1:7624'
const cookie = signCookie(new URL(BASE).host)
const rpc = createRpc({ base: BASE, cookie })
const id = 'session-8cb202ef-1329-4acf-bbfc-6e23dcc00e84'
const out = await rpc('session/prompt', { request: {
  sessionId: id, requestId: randomUUID(), mode: 'queue',
  content: [{ type: 'text', text: '用 pwsh 跑 echo hello，只需要把输出告诉我，不要做别的。' }],
} })
console.log('prompt accepted:', JSON.stringify(out).slice(0, 120))
