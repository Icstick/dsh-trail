// Probe the Remote stream mux directly over WebSocket: what does open/endpoint look like?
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
  if (!m) throw new Error('no browser-session secret')
  const secret = unurl(m[1])
  const now = Date.now()
  const body = b64url(JSON.stringify({ version: 1, authority: AUTHORITY, issuedAt: now, expiresAt: now + days * 86400 * 1000 }))
  const sig = b64url(createHmac('sha256', secret).update(body).digest())
  return 'dsh-auth-' + b64url(createHash('sha256').update(AUTHORITY).digest()) + '=v1.' + body + '.' + sig
}

const cookie = signCookie()
const wsUrl = BASE.replace(/^http/, 'ws') + '/api/remote.mux'
const sessionId = process.argv[2] ?? ''
console.log('connecting', wsUrl, '| session:', sessionId.slice(0, 14) || '(none)')

const ws = new WebSocket(wsUrl, { headers: { cookie, origin: BASE, host: AUTHORITY } })
const streamId = randomUUID()
const frames = []
const done = new Promise(resolve => {
  const timer = setTimeout(resolve, 6000)
  ws.on('open', () => {
    console.log('WS OPEN')
    const payload = { args: { request: {
      address: { kind: 'session', sessionId },
      activate: true,
      assistantStream: true,
      throughSeq: null,
      maxMessages: 20,
    } } }
    ws.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow', payload }))
    console.log('sent open', JSON.stringify(payload).slice(0, 200))
  })
  ws.on('message', data => {
    const text = String(data)
    frames.push(text)
    console.log('FRAME:', text.slice(0, 500))
    if (frames.length >= 4) { clearTimeout(timer); resolve() }
  })
  ws.on('error', e => { console.log('WS ERROR', String(e.message).slice(0, 200)); clearTimeout(timer); resolve() })
  ws.on('close', (code, reason) => { console.log('WS CLOSE', code, String(reason).slice(0, 120)); clearTimeout(timer); resolve() })
})
await done
console.log('frames:', frames.length)
try { ws.send(JSON.stringify({ type: 'cancel', streamId })) } catch {}
ws.close()
