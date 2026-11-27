// Integration tests against a running Host. Skipped unless DSH_TRAIL_BASE is set,
// so the unit suite stays runnable on a machine with nothing running.
//
//   DSH_TRAIL_BASE=http://127.0.0.1:7624 npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRpc } from '../../src/connect/rpc.mjs'
import { followSession, openStream } from '../../src/connect/stream.mjs'
import { signCookie } from '../../src/connect/credentials.mjs'
import { createSessionState } from '../../src/session/store.mjs'

const BASE = process.env.DSH_TRAIL_BASE
const skip = BASE ? false : 'set DSH_TRAIL_BASE to run against a live Host'

const rpcFor = () => {
  const cookie = signCookie(new URL(BASE).host)
  return { cookie, rpc: createRpc({ base: BASE, cookie }) }
}

const firstSession = async rpc => {
  const listed = await rpc('session/list', { _request: {} })
  // A subagent Session cannot be followed by bare id: it answers session/agent-busy
  // and wants its parent's durable address. They sort first, so filter them out.
  const items = (listed?.items ?? []).filter(item => item.origin !== 'subagent')
  assert.ok(items.length > 0, 'Host reports no top-level sessions')
  // Prefer an idle Session: a running one can be slow to hand over a snapshot,
  // which made this suite fail whenever the machine happened to be busy.
  const chosen = items.find(item => item.running === false) ?? items[0]
  return chosen.sessionId
}

test('session/list answers with an items array', { skip }, async () => {
  const { rpc } = rpcFor()
  const listed = await rpc('session/list', { _request: {} })
  assert.ok(Array.isArray(listed.items))
})

test('an unknown method is a 404, not a hang', { skip }, async () => {
  const { rpc } = rpcFor()
  await assert.rejects(rpc('no/such/method', {}), /404/)
})

test('session/follow delivers a snapshot for a real session', { skip }, async () => {
  const { rpc, cookie } = rpcFor()
  const sessionId = await firstSession(rpc)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  const state = createSessionState()
  try {
    for await (const frame of followSession({ base: BASE, cookie, sessionId, maxMessages: 20, signal: controller.signal })) {
      state.ingest(frame)
      if (frame.type === 'snapshot') break
    }
  } finally {
    clearTimeout(timer)
  }
  assert.ok(state.events.length > 0, 'snapshot carried no events')
  assert.ok(state.header?.id, 'snapshot carried no header id')
})

test('the events stream reports ready with a clientId', { skip }, async () => {
  const { cookie } = rpcFor()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  let clientId = null
  try {
    for await (const frame of openStream({ base: BASE, cookie, endpoint: '$events', args: {}, signal: controller.signal })) {
      if (frame.type === 'ready') { clientId = frame.clientId; break }
    }
  } finally {
    clearTimeout(timer)
  }
  assert.ok(typeof clientId === 'string' && clientId.length > 0, 'no clientId on ready')
})

test('an empty cookie is rejected', { skip }, async () => {
  const bad = createRpc({ base: BASE, cookie: '' })
  await assert.rejects(bad('session/list', { _request: {} }))
})

test('projections answer for a real session', { skip }, async () => {
  const { rpc } = rpcFor()
  const sessionId = await firstSession(rpc)
  const out = await rpc('session/projections', { request: { sessionId } })
  assert.ok(out && typeof out === 'object')
})
