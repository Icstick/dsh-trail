#!/usr/bin/env node
// J1 evidence: two independent Clients following the same Session must see the
// same journal — same seq order, same types, same bytes.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createSessionState } from '../session/store.mjs'
import { followSession } from '../connect/stream.mjs'
import { signCookie, signCookieFromFile } from '../connect/credentials.mjs'

function isMain(metaUrl) {
  const entry = process.argv[1]
  if (!entry) return false
  const selfPath = path.resolve(fileURLToPath(metaUrl))
  const entryPath = path.resolve(entry)
  if (process.platform === 'win32') {
    return selfPath.toLowerCase() === entryPath.toLowerCase()
  }
  try {
    return fs.realpathSync(selfPath) === fs.realpathSync(entryPath)
  } catch {
    return selfPath === entryPath
  }
}

export function resolveConfig(env = process.env) {
  const base = env.DSH_TRAIL_BASE ?? env.DSH_TUI_BASE ?? 'http://127.0.0.1:3080'
  const authority = (env.DSH_TRAIL_AUTHORITY ?? env.DSH_TUI_AUTHORITY) || new URL(base).host
  const cookieFile = (env.DSH_TRAIL_COOKIE_FILE ?? env.DSH_TUI_COOKIE_FILE) || undefined
  const allowInsecure = env.DSH_TRAIL_ALLOW_INSECURE === '1' || env.DSH_TRAIL_ALLOW_INSECURE === 'true'
  const cookie = cookieFile ? signCookieFromFile(cookieFile) : signCookie(authority)
  return { base, authority, cookieFile, allowInsecure, cookie }
}

const digest = events => createHash('sha256').update(JSON.stringify(events)).digest('hex').slice(0, 16)
const seqs = events => events.map(event => event.seq)

export async function runJ1({
  base,
  cookie,
  authority,
  allowInsecure = false,
  sessionId,
  seconds = 15,
  maxMessages = 200,
  followSessionImpl = followSession,
} = {}) {
  async function watch(label, signal) {
    const state = createSessionState()
    try {
      for await (const frame of followSessionImpl({
        base,
        cookie,
        authority,
        allowInsecure,
        sessionId,
        maxMessages,
        signal,
      })) {
        state.ingest(frame)
      }
    } catch (error) {
      if (error?.name !== 'AbortError') throw error
    }
    return { label, state }
  }

  const controllers = [new AbortController(), new AbortController()]
  const timer = setTimeout(() => { for (const c of controllers) c.abort() }, seconds * 1000)
  timer.unref?.()
  let left, right
  try {
    [left, right] = await Promise.all([
      watch('A', controllers[0].signal),
      watch('B', controllers[1].signal),
    ])
  } finally {
    clearTimeout(timer)
    for (const c of controllers) c.abort()
  }

  const a = left.state, b = right.state
  const aEvents = a.events, bEvents = b.events
  const checks = []
  const check = (ok, label, detail) => { checks.push({ ok, label, detail }) }

  check(seqs(aEvents).every((seq, i) => i === 0 || seq > seqs(aEvents)[i - 1]), 'A: seq strictly increasing', seqs(aEvents).length)
  check(seqs(bEvents).every((seq, i) => i === 0 || seq > seqs(bEvents)[i - 1]), 'B: seq strictly increasing', seqs(bEvents).length)
  check(JSON.stringify(seqs(aEvents)) === JSON.stringify(seqs(bEvents)), 'same seq sequence on both Clients',
    { a: seqs(aEvents).length, b: seqs(bEvents).length })
  check(digest(aEvents) === digest(bEvents), 'identical event payloads (sha256)',
    { a: digest(aEvents), b: digest(bEvents) })
  check(a.cursor === b.cursor, 'same opening cursor', { a: a.cursor, b: b.cursor })
  check((a.header?.id ?? null) === (b.header?.id ?? null), 'same session header id', a.header?.id)

  const types = new Map()
  for (const event of aEvents) types.set(event.type, (types.get(event.type) ?? 0) + 1)

  const failed = checks.filter(item => !item.ok)
  return { ok: failed.length === 0, checks, types, left, right }
}

if (isMain(import.meta.url)) {
  const sessionId = process.argv[2]
  const seconds = Number(process.argv[3] ?? 15)
  if (!sessionId) { console.error('usage: node src/verify/j1.mjs <sessionId> [seconds]'); process.exit(2) }

  const config = resolveConfig(process.env)
  const result = await runJ1({ ...config, sessionId, seconds })

  for (const item of result.checks) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.label + (item.detail === undefined ? '' : ' :: ' + JSON.stringify(item.detail)))
  console.log('event types seen:', JSON.stringify([...result.types].sort((x, y) => y[1] - x[1]).slice(0, 12)))
  const failed = result.checks.filter(item => !item.ok)
  console.log(result.ok ? 'J1 OK' : 'J1 FAILED (' + failed.length + ')')
  process.exit(result.ok ? 0 : 1)
}