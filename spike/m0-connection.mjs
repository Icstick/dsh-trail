// M0 spike: can the official client runtime talk to a running Host from plain Node?
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { installConnection } from '@deepseek-ai/dsh-client-connection/client'

const BASE = process.env.DSH_TUI_BASE ?? 'http://127.0.0.1:2830'
const HOME = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const url = new URL(BASE)
const AUTHORITY = url.host
const b64url = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unurl = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

function signCookie(days = 1) {
  const file = path.join(HOME, '.credentials.yaml')
  const text = fs.readFileSync(file, 'utf8')
  const m = text.match(/browser-session:[\s\S]*?secret:\s*([A-Za-z0-9_\-]+)/)
  if (!m) throw new Error('no browser-session secret in ' + file)
  const secret = unurl(m[1])
  const now = Date.now()
  const body = b64url(JSON.stringify({ version: 1, authority: AUTHORITY, issuedAt: now, expiresAt: now + days * 86400 * 1000 }))
  const sig = b64url(createHmac('sha256', secret).update(body).digest())
  return 'dsh-auth-' + b64url(createHash('sha256').update(AUTHORITY).digest()) + '=v1.' + body + '.' + sig
}

const cookie = signCookie()

// A ClientConnectionRpc implemented over node:http, so Host stays a real header
// (needed the moment the target is reached through an SSH tunnel).
function call(channel, endpoint, payload) {
  return new Promise((resolve, reject) => {
    const route = channel.replace(/\/+$/, '') + '/' + endpoint
    const body = JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload })
    const req = http.request({
      host: url.hostname,
      port: Number(url.port || 80),
      path: route,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        host: AUTHORITY,
        cookie,
        origin: 'http://' + AUTHORITY,
      },
    }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode + ' ' + data.slice(0, 200)))
        let parsed
        try { parsed = JSON.parse(data) } catch { return reject(new Error('bad JSON: ' + data.slice(0, 200))) }
        if (parsed.type !== 'server-response') return reject(new Error('unexpected envelope'))
        resolve(parsed.result)
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}

const ctx = new Context()
installConnection(ctx, { transport: { rpc: { call } } })
console.log('connection installed:', typeof ctx.connection, '| rpc:', typeof ctx.connection?.rpc?.call)

const result = await ctx.connection.rpc.call('/api', 'session/list', { args: { _request: {} } })
if (!result.ok) {
  console.log('RPC FAILED:', JSON.stringify(result.error).slice(0, 400))
  process.exit(1)
}
const value = result.value
const items = Array.isArray(value) ? value : (value?.sessions ?? value?.items ?? [])
console.log('session/list ok | entries:', items.length)
for (const entry of items.slice(0, 5)) {
  const id = entry?.id ?? entry?.sessionId ?? '(no id)'
  console.log('  -', String(id).slice(0, 12), '| keys:', Object.keys(entry ?? {}).slice(0, 8).join(','))
}
console.log('RAW SHAPE:', JSON.stringify(value).slice(0, 300))
