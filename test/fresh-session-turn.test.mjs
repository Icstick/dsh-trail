// The first turn of a brand-new session has no baseline to prove itself against:
// session/state reports no cursor and no turn number, and nothing foreign has
// been seen yet. promptAndWait has to claim that turn from the events alone;
// otherwise every event is filed as history, nothing ever settles the wait, and
// the caller gets a timeout for a turn that completed perfectly well.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from '../src/core/client.mjs'

const SESSION = 's-fresh'
const TURN = 1
const TEXT = 'first answer of a brand-new session'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const waitForAbort = signal => new Promise(resolve => {
  if (!signal || signal.aborted) { resolve(); return }
  signal.addEventListener('abort', () => resolve(), { once: true })
})

/** A Host that reports no state at all: the session was created moments ago. */
const createFreshSessionConn = () => {
  let promptSent = false

  async function* live({ signal }) {
    // Nothing may arrive before the prompt does; a real Host has nothing to say
    // until it has been asked.
    while (!promptSent) {
      await sleep(2)
      if (signal?.aborted) return
    }
    yield { type: 'event', seq: 1, event: { seq: 1, type: 'turn/start', data: { turn: TURN } } }
    await sleep(5)
    if (signal?.aborted) return
    yield {
      type: 'event',
      seq: 2,
      event: { seq: 2, type: 'assistant/message', data: { turn: TURN, content: [{ type: 'text', text: TEXT }] } },
    }
    yield { type: 'event', seq: 3, event: { seq: 3, type: 'turn/end', data: { turn: TURN, reason: { kind: 'completed' } } } }
    await waitForAbort(signal)
  }

  return {
    base: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') return {}
      if (method === 'session/prompt') { promptSent = true; return { accepted: true } }
      if (method === 'session/cancel') return { cancelled: true }
      if (method === '$events/result') return { ok: true }
      return {}
    },
    followSession: options => live(options),
  }
}

test('a brand-new session settles on its first turn instead of timing out', async () => {
  const client = createClient({ connectionManager: createFreshSessionConn() })
  try {
    const res = await client.promptAndWait(SESSION, 'hello', { timeoutMs: 2000 })
    assert.equal(res.status, 'completed')
    assert.equal(res.text, TEXT)
    assert.equal(res.turn, TURN)
  } finally {
    await client.close()
  }
})
