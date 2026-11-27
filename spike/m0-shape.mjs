// What do snapshot records and journal events actually look like? Shapes only, truncated.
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

const sessionId = process.argv[2]
const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/api/remote.mux', { headers: { cookie, origin: BASE, host: AUTHORITY } })
const streamId = randomUUID()
const eventTypes = new Map()
let snapshotSeen = false
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow', payload: { args: { request: {
    address: { kind: 'session', sessionId }, activate: true, assistantStream: true, throughSeq: null, maxMessages: 12,
  } } } }))
})
ws.on('message', data => {
  const frame = JSON.parse(String(data))
  if (frame.type !== 'item') { console.log('FRAME', frame.type, JSON.stringify(frame).slice(0, 200)); return }
  const value = frame.value
  if (value.type === 'snapshot' && !snapshotSeen) {
    snapshotSeen = true
    console.log('HEADER keys:', Object.keys(value.header ?? {}).join(','))
    console.log('SNAPSHOT keys:', Object.keys(value).join(','))
    const records = value.records ?? []
    console.log('records:', records.length, '| hasMore:', value.hasMore)
    for (const rec of records.slice(0, 8)) {
      const ev = rec.event ?? rec
      console.log('  rec keys:', Object.keys(rec).join(','), '| event.type:', ev?.type, '| seq:', ev?.seq)
      const data = ev?.data
      if (data) console.log('     data keys:', Object.keys(data).slice(0, 8).join(','), '|', JSON.stringify(data).slice(0, 150))
    }
    if (value.projections) console.log('projections keys:', Object.keys(value.projections.values ?? value.projections).join(','))
  } else if (value.type === 'event') {
    const t = value.event?.type ?? '?'
    eventTypes.set(t, (eventTypes.get(t) ?? 0) + 1)
  } else if (value.type === 'assistant-stream') {
    const f = value.frame ?? {}
    console.log('assistant-stream:', JSON.stringify(f).slice(0, 260))
  }
})
ws.on('error', e => console.log('WS ERROR', String(e.message).slice(0, 160)))
await new Promise(r => setTimeout(r, 9000))
console.log('event types:', JSON.stringify([...eventTypes]))
ws.send(JSON.stringify({ type: 'cancel', streamId }))
ws.close()
