// End-to-end stream proof: create a Session, prompt it, and count the frames that arrive.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import WebSocket from 'ws'

const BASE = process.env.DSH_TUI_BASE ?? 'http://127.0.0.1:2830'
const HOME = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const url = new URL(BASE), AUTHORITY = url.host
const b64 = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const un = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
const secret = un(fs.readFileSync(path.join(HOME, '.credentials.yaml'), 'utf8')
  .match(/browser-session:[\s\S]*?secret:\s*([A-Za-z0-9_\-]+)/)[1])
const now = Date.now()
const body = b64(JSON.stringify({ version: 1, authority: AUTHORITY, issuedAt: now, expiresAt: now + 86400000 }))
const cookie = 'dsh-auth-' + b64(createHash('sha256').update(AUTHORITY).digest())
  + '=v1.' + body + '.' + b64(createHmac('sha256', secret).update(body).digest())

function rpc(method, args) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } })
    const req = http.request({ host: url.hostname, port: Number(url.port), path: '/api/' + method, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), host: AUTHORITY, cookie, origin: BASE } },
      res => { let d = ''; res.on('data', c => { d += c }); res.on('end', () => { try { resolve(JSON.parse(d)) } catch { reject(new Error(d.slice(0, 200))) } }) })
    req.on('error', reject)
    req.end(payload)
  })
}

const created = await rpc('session/create', { request: { cwd: 'D:\\DSH_workspace' } })
if (!created?.result?.ok) { console.log('create failed:', JSON.stringify(created?.result?.error).slice(0, 300)); process.exit(1) }
const sessionId = created.result.value?.sessionId ?? created.result.value?.id ?? created.result.value
console.log('created session:', String(sessionId).slice(0, 16))

const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/api/remote.mux', { headers: { cookie, origin: BASE, host: AUTHORITY } })
const streamId = randomUUID()
const counts = new Map()
const sample = {}
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow', payload: { args: { request: {
    address: { kind: 'session', sessionId }, activate: true, assistantStream: true, throughSeq: null, maxMessages: 50,
  } } } }))
  setTimeout(async () => {
    const sent = await rpc('session/prompt', { request: {
      sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: '只回答两个字：好的。' }],
    } })
    console.log('prompt ok:', Boolean(sent?.result?.ok), JSON.stringify(sent?.result?.error ?? {}).slice(0, 160))
  }, 500)
})
ws.on('message', data => {
  let frame
  try { frame = JSON.parse(String(data)) } catch { return }
  const kind = frame.type === 'item' ? (frame.value?.type ?? 'item?') : frame.type
  counts.set(kind, (counts.get(kind) ?? 0) + 1)
  if (!sample[kind]) sample[kind] = JSON.stringify(frame.value ?? frame).slice(0, 220)
})
ws.on('error', e => console.log('WS ERROR', String(e.message).slice(0, 160)))

await new Promise(r => setTimeout(r, 25000))
console.log('frame types:', JSON.stringify([...counts]))
for (const [kind, snippet] of Object.entries(sample)) console.log('  sample', kind, ':', snippet)
ws.send(JSON.stringify({ type: 'cancel', streamId }))
ws.close()
