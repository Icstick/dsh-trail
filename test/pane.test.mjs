// A pane that loses its stream has to get it back. The loop is driven with a
// fake follow and a fake clock, so the backoff cannot slow the suite down.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createPane } from '../src/ui/pane.mjs'

const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve)) }

const snapshot = () => ({
  type: 'snapshot',
  header: { id: 'session-x' },
  cursor: 2,
  hasMore: false,
  records: [{ event: { type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
})

test('a dropped stream reconnects and resumes from the last seq', async () => {
  const calls = []
  let attempt = 0
  const follow = async function* (options) {
    calls.push(options)
    attempt += 1
    if (attempt === 1) {
      // One page arrives, then the connection dies mid-stream.
      yield snapshot()
      throw new Error('ECONNRESET')
    }
    // The Host replays from throughSeq: the same page comes back once more, so
    // this also proves the seq dedupe survives a reconnect.
    yield snapshot()
    // Behave like a live stream: stay open until the pane is stopped.
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({
    sessionId: 'session-x', follow,
    rpc: async () => ({ queue: [] }),
    wait: async () => {},
    onUpdate: () => {},
  })
  pane.start()
  await flush()
  assert.equal(calls.length, 2, 'one failed attempt, one retry')
  assert.equal(calls[0].throughSeq, null, 'the first attempt starts at the top')
  assert.equal(calls[1].throughSeq, 2, 'the retry resumes after the last seq it had')
  assert.equal(pane.state.events.length, 1)
  assert.equal(pane.extra.connected, true)
  assert.equal(pane.extra.note, '', 'the reconnect note clears once the snapshot lands')
  pane.stop()
  await flush()
})

test('stopping a pane ends the pool instead of reconnecting forever', async () => {
  let attempts = 0
  const follow = async function* (options) {
    attempts += 1
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({ sessionId: 's', follow, rpc: async () => ({}), wait: async () => {} })
  pane.start()
  await flush()
  pane.stop()
  await flush()
  assert.equal(attempts, 1, 'no new attempt after stop')
})

test('retarget drops the old stream and starts a new one', async () => {
  const seen = []
  const follow = async function* (options) {
    seen.push(options.sessionId)
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({ sessionId: 'first', follow, rpc: async () => ({}), wait: async () => {} })
  pane.start()
  await flush()
  const before = pane.state
  pane.retarget('second')
  await flush()
  assert.deepEqual(seen, ['first', 'second'])
  assert.equal(pane.sessionId, 'second')
  assert.notEqual(pane.state, before, 'a retargeted pane carries a fresh state, not the old numbers')
  assert.equal(pane.state.events.length, 0)
  pane.stop()
  await flush()
})