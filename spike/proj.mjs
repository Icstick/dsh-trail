import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
const BASE = process.env.DSH_TRAIL_BASE ?? 'http://127.0.0.1:7624'
const cookie = signCookie(new URL(BASE).host)
const rpc = createRpc({ base: BASE, cookie })
const listed = await rpc('session/list', { _request: {} })
const items = listed.items ?? []
console.log('items:', items.length)
console.log('item keys:', Object.keys(items[0] ?? {}).join(', '))
console.log('sample:', JSON.stringify(items[0]).slice(0, 300))
const target = items.find(i => String(i.sessionId).includes('8cb202ef'))
const p = await rpc('session/projections', { request: { sessionId: target.sessionId } })
console.log('projection keys:', Object.keys(p?.values ?? {}).join(', '))