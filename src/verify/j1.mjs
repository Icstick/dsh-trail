#!/usr/bin/env node
// J1 evidence: two independent Clients following the same Session must see the
// same journal — same seq order, same types, same bytes.
import process from 'node:process'
import { createHash } from 'node:crypto'
import { createSessionState } from '../session/store.mjs'
import { followSession } from '../connect/stream.mjs'
import { signCookie, signCookieFromFile } from '../connect/credentials.mjs'

const BASE = process.env.DSH_TRAIL_BASE ?? process.env.DSH_TUI_BASE ?? 'http://127.0.0.1:2830'
const authority = new URL(BASE).host
const cookie = process.env.DSH_TRAIL_COOKIE_FILE ?? process.env.DSH_TUI_COOKIE_FILE
  ? signCookieFromFile(process.env.DSH_TUI_COOKIE_FILE)
  : signCookie(authority)

const sessionId = process.argv[2]
const seconds = Number(process.argv[3] ?? 15)
if (!sessionId) { console.error('usage: node src/verify/j1.mjs <sessionId> [seconds]'); process.exit(2) }

async function watch(label, signal) {
  const state = createSessionState()
  try {
    for await (const frame of followSession({ base: BASE, cookie, sessionId, maxMessages: 200, signal })) {
      state.ingest(frame)
    }
  } catch (error) {
    if (error?.name !== 'AbortError') throw error
  }
  return { label, state }
}

const controllers = [new AbortController(), new AbortController()]
const timer = setTimeout(() => { for (const c of controllers) c.abort() }, seconds * 1000)
const [left, right] = await Promise.all([
  watch('A', controllers[0].signal),
  watch('B', controllers[1].signal),
])
clearTimeout(timer)

const digest = events => createHash('sha256').update(JSON.stringify(events)).digest('hex').slice(0, 16)
const seqs = events => events.map(event => event.seq)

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

for (const item of checks) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.label + (item.detail === undefined ? '' : ' :: ' + JSON.stringify(item.detail)))
console.log('event types seen:', JSON.stringify([...types].sort((x, y) => y[1] - x[1]).slice(0, 12)))
const failed = checks.filter(item => !item.ok)
console.log(failed.length === 0 ? 'J1 OK' : 'J1 FAILED (' + failed.length + ')')
process.exit(failed.length === 0 ? 0 : 1)