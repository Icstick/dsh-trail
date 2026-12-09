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

const defaultWarning = msg => {
  if (msg) process.stderr.write('dsh-trail: ' + msg + '\n')
}

function warnIfPermissive(
  file,
  { onWarning = defaultWarning, platform = process.platform, statSync = fs.statSync } = {},
) {
  if (platform === 'win32') return
  try {
    const stat = statSync(file)
    if (stat && typeof stat.mode === 'number' && (stat.mode & 0o077) !== 0) {
      const modeStr = (stat.mode & 0o777).toString(8).padStart(3, '0')
      onWarning?.(`凭据文件 ${file} 权限过于宽松（${modeStr}），建议收紧为 0600。`)
    }
  } catch {}
}

function parseSecretToken(rawValue) {
  const value = rawValue.trim()
  if (!value) return null
  let token = null
  if (value.startsWith('"')) {
    const match = /^"([^"]*)"\s*(?:#.*)?$/.exec(value)
    token = match ? match[1] : null
  } else if (value.startsWith("'")) {
    const match = /^'([^']*)'\s*(?:#.*)?$/.exec(value)
    token = match ? match[1] : null
  } else {
    token = value.replace(/\s+#.*$/, '').trim()
  }
  if (!token || !/^[A-Za-z0-9+/_=-]+$/.test(token)) return null
  return token
}

const SECTION_HEADER_RE = /^(?:"client-connection\/browser-session"|'client-connection\/browser-session'|client-connection\/browser-session|browser-session)\s*:\s*(.*)$/

function extractSecretFromBlockLines(sectionLines) {
  const joined = sectionLines.join('\n')
  const payloadFlow = /\bpayload\s*:\s*\{([^}]*)\}/.exec(joined)
  if (payloadFlow) {
    const flowSecret = /\bsecret\s*:\s*("[^"]*"|'[^']*'|[^,}\s#]+)/.exec(payloadFlow[1])
    if (flowSecret) {
      const token = parseSecretToken(flowSecret[1])
      if (token) return token
    }
  }
  let childIndent = null
  let inPayload = false
  let payloadIndent = -1
  let payloadChildIndent = null
  for (const line of sectionLines) {
    if (/^\s*(?:#.*)?$/.test(line)) continue
    const indent = line.match(/^ */)[0].length
    const trimmed = line.slice(indent)
    if (trimmed.startsWith('{') || trimmed.startsWith('}')) continue
    if (inPayload) {
      if (indent <= payloadIndent) {
        inPayload = false
        payloadChildIndent = null
      } else {
        if (payloadChildIndent === null) payloadChildIndent = indent
        if (indent === payloadChildIndent) {
          const match = /^secret\s*:\s*(.+)$/.exec(trimmed)
          if (match) {
            const token = parseSecretToken(match[1])
            if (token) return token
          }
        }
        continue
      }
    }
    if (childIndent === null) childIndent = indent
    if (indent !== childIndent) continue
    if (/^payload\s*:\s*(?:#.*)?$/.test(trimmed)) {
      inPayload = true
      payloadIndent = indent
      payloadChildIndent = null
      continue
    }
    const match = /^secret\s*:\s*(.+)$/.exec(trimmed)
    if (!match) continue
    const token = parseSecretToken(match[1])
    if (token) return token
  }
  return null
}

export function extractBrowserSessionSecret(text, file) {
  const lines = String(text ?? '').split(/\r?\n/)
  let active = null
  const sections = []
  for (const line of lines) {
    if (/^\s*(?:#.*)?$/.test(line)) {
      if (active) active.lines.push(line)
      continue
    }
    const indent = line.match(/^ */)[0].length
    const trimmed = line.slice(indent)
    if (active && indent <= active.indent) {
      sections.push(active)
      active = null
    }
    if (!active) {
      const header = SECTION_HEADER_RE.exec(trimmed)
      if (header) {
        active = {
          exactClient: trimmed.includes('client-connection/browser-session'),
          indent,
          lines: header[1] && !header[1].trim().startsWith('#') ? [' '.repeat(indent + 2) + header[1].trim()] : [],
        }
      }
      continue
    }
    active.lines.push(line)
  }
  if (active) sections.push(active)

  const ordered = [
    ...sections.filter(s => s.exactClient),
    ...sections.filter(s => !s.exactClient),
  ]
  for (const section of ordered) {
    const token = extractSecretFromBlockLines(section.lines)
    if (token) return token
  }
  throw new Error('no client-connection/browser-session secret in ' + file)
}

export function mintCookieFromSecret(token, authority, days = 1, source = null) {
  const secret = unurl(token)
  try {
    if (secret.length < 16) {
      throw new Error('client-connection/browser-session secret too short' + (source ? ' in ' + source : ''))
    }
    const now = Date.now()
    const body = b64url(JSON.stringify({
      version: 1, authority, issuedAt: now, expiresAt: now + days * 86_400_000,
    }))
    const signature = b64url(createHmac('sha256', secret).update(body).digest())
    const name = 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
    return name + '=v1.' + body + '.' + signature
  } finally {
    secret.fill(0)
  }
}

export function signCookie(
  authority,
  days = 1,
  { onWarning = defaultWarning, platform = process.platform, statSync = fs.statSync } = {},
) {
  const file = credentialsFile()
  warnIfPermissive(file, { onWarning, platform, statSync })
  const text = fs.readFileSync(file, 'utf8')
  const token = extractBrowserSessionSecret(text, file)
  return mintCookieFromSecret(token, authority, days, file)
}

export function signCookieFromFile(
  file,
  { onWarning = defaultWarning, platform = process.platform, statSync = fs.statSync } = {},
) {
  warnIfPermissive(file, { onWarning, platform, statSync })
  const cookie = fs.readFileSync(file, 'utf8').trim()
  if (!cookie) {
    throw new Error('cookie file is empty: ' + file)
  }
  if (/[\x00-\x1f\x7f]/.test(cookie)) {
    throw new Error('cookie file contains invalid control characters: ' + file)
  }
  return cookie
}
