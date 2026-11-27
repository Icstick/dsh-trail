// Reads the Host's client-connection secret and mints a cookie offline.
// The secret never leaves this process: no logging, no files, no args.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, createHmac } from 'node:crypto'

const b64url = input => Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unurl = text => Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

export function homeDir() {
  return process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
}

/** Where the Host keeps the secret this client signs cookies with. */
export function credentialsFile() {
  return path.join(homeDir(), '.credentials.yaml')
}

export function signCookie(authority, days = 1) {
  const file = credentialsFile()
  const text = fs.readFileSync(file, 'utf8')
  const match = text.match(/browser-session:[\s\S]*?secret:\s*([A-Za-z0-9_-]+)/)
  if (!match) throw new Error('no client-connection/browser-session secret in ' + file)
  const secret = unurl(match[1])
  const now = Date.now()
  const body = b64url(JSON.stringify({
    version: 1, authority, issuedAt: now, expiresAt: now + days * 86_400_000,
  }))
  const signature = b64url(createHmac('sha256', secret).update(body).digest())
  const name = 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
  return name + '=v1.' + body + '.' + signature
}

export function signCookieFromFile(file) {
  return fs.readFileSync(file, 'utf8').trim()
}
