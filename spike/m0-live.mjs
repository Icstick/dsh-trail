// Does a live Session push incremental frames? Subscribe to the running session and watch types only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import WebSocket from 'ws'

const BASE = process.env.DSH_TUI_BASE ?? 'http://127.0.0.1:2830'
const HOME = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const url = new URL(BASE)
const AUTHORITY = url.host
const b64url = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unurl = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

function signCookie(days = 1) {
  const text = fs.readFileSync(path.join(HOME, '.credentials.yaml'), 'utf8')
  const m = text.match(/browser-session:[\s\S]*?secret:\s*([A-Za-z0-9_\-]+)/)
  const secret = unurl(m[1])
  const now = Date.now()
  const body = b64url(JSON.stringify({ version: 1, authority: AUTHORITY, issuedAt: now, expiresAt: now + days * 86400 * 1000 }))
  const sig = b64url(createHmac('sha256', secret).update(body).digest())
  return 'dsh-auth-' + b64url(createHash('sha256').update(AUTHORITY).digest()) + '=v1.' + body + '.' + sig
}

const sessionId = process.argv[2]
const seconds = Number(process.argv[3] ?? 12)
const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/api/remote.mux', {
  headers: { cookie: signCookie(), origin: BASE, host: AUTHORITY },
})
const streamId = randomUUID()
const counts = new Map()
let assistantDeltas = 0
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow', payload: { args: { request: {
    address: { kind: 'session', sessionId }, activate: true, assistantStream: true, throughSeq: null, maxMessages: 20,
  } } } }))
})
ws.on('message', data => {
  let frame
  try { frame = JSON.parse(String(data)) } catch { return }
  const kind = frame.type === 'item' ? (frame.value?.type ?? 'item?') : frame.type
  counts.set(kind, (counts.get(kind) ?? 0) + 1)
  if (frame.value?.type === 'assistant-stream') {
    assistantDeltas += 1
    const f = frame.value.frame ?? {}
    if (assistantDeltas <= 3) console.log('assistant-stream frame:', JSON.stringify(f).slice(0, 300))
  }
  if (frame.type === 'error') console.log('ERROR FRAME:', JSON.stringify(frame.error).slice(0, 300))
})
ws.on('error', e => console.log('WS ERROR', String(e.message).slice(0, 160)))
ws.on('close', (c, r) => console.log('WS CLOSE', c, String(r).slice(0, 100)))

await new Promise(r => setTimeout(r, seconds * 1000))
console.log('watched', seconds, 's | frame types:', JSON.stringify([...counts]))
ws.send(JSON.stringify({ type: 'cancel', streamId }))
ws.close()
