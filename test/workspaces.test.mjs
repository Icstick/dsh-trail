// The workspace registry arrives as a stream: a baseline, then increments. The
// archived set rides on the same frames, which is the only place it exists.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceState, startWorkspaces, readWorkspaces } from '../src/session/workspaces.mjs'

async function waitUntil(pred, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!pred()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

const baseline = (archived = []) => ({
  type: 'baseline',
  value: {
    items: [
      { workspaceId: 'w1', path: 'D:/a', title: 'A', sessionIds: ['s1', 's2'] },
      { workspaceId: 'w2', path: 'D:/b', title: 'B', sessionIds: [] },
    ],
    archivedSessionIds: archived,
    pinnedSessionIds: ['s2'],
  },
})

test('a baseline fills the workspaces and both global sets', () => {
  const state = createWorkspaceState()
  assert.equal(state.ingest(baseline(['s1'])), true)
  assert.equal(state.items.length, 2)
  assert.equal(state.isArchived('s1'), true)
  assert.equal(state.isArchived('s2'), false)
  assert.deepEqual(state.pinned, ['s2'])
})

test('a replace replaces the whole state, archived set included', () => {
  const state = createWorkspaceState()
  state.ingest(baseline(['s1']))
  state.ingest({ type: 'replace', value: { items: [{ workspaceId: 'w3', path: 'D:/c', title: 'C', sessionIds: [] }], archivedSessionIds: [] } })
  assert.deepEqual(state.items.map(item => item.workspaceId), ['w3'])
  assert.equal(state.isArchived('s1'), false)
})

test('an upsert adds one workspace and replaces the one with the same id', () => {
  const state = createWorkspaceState()
  state.ingest(baseline())
  state.ingest({ type: 'upsert', workspace: { workspaceId: 'w1', path: 'D:/a', title: 'A renamed', sessionIds: ['s1'] } })
  assert.equal(state.items.length, 2)
  assert.equal(state.items.find(item => item.workspaceId === 'w1').title, 'A renamed')
  state.ingest({ type: 'upsert', workspace: { workspaceId: 'w3', path: 'D:/c', title: 'C', sessionIds: [] } })
  assert.equal(state.items.length, 3)
})

test('a remove drops one workspace', () => {
  const state = createWorkspaceState()
  state.ingest(baseline())
  assert.equal(state.ingest({ type: 'remove', workspaceId: 'w1' }), true)
  assert.deepEqual(state.items.map(item => item.workspaceId), ['w2'])
})

test('unknown frames are ignored rather than throwing', () => {
  const state = createWorkspaceState()
  assert.equal(state.ingest({ type: 'something-new' }), false)
  assert.equal(state.ingest(null), false)
  assert.equal(state.ingest({}), false)
})

test('the follower reports every frame that changed something', async () => {
  const frames = [baseline(['s9']), { type: 'upsert', workspace: { workspaceId: 'w3', path: 'D:/c', title: 'C', sessionIds: [] } }]
  let changes = 0
  const handle = startWorkspaces({
    BASE: 'http://x', cookie: 'c=1',
    // Stays open like a live stream: ending would count as a drop and add a
    // change of its own, which the reconnect test covers separately.
    openStream: async function* (options) {
      for (const frame of frames) yield frame
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
    },
    onChange: () => { changes += 1 },
  })
  await waitUntil(() => changes === 2 && handle.state.items.length === 3)
  assert.equal(changes, 2)
  assert.equal(handle.state.items.length, 3)
  handle.stop()
})

test('a dropped workspace stream reconnects instead of leaving the registry empty', async () => {
  const calls = []
  let attempt = 0
  const openStream = async function* (options) {
    calls.push(options)
    attempt += 1
    if (attempt === 1) throw new Error('ECONNRESET')
    yield baseline(['s1'])
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  let changes = 0
  const handle = startWorkspaces({ BASE: 'http://x', cookie: 'c=1', openStream, wait: async () => {}, onChange: () => { changes += 1 } })
  await waitUntil(() => calls.length >= 2 && handle.state.items.length === 2 && changes >= 1)
  assert.equal(calls.length, 2, 'one failed attempt, one retry')
  assert.equal(handle.state.items.length, 2)
  assert.ok(changes >= 1, 'the view is told to redraw')
  handle.stop()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2, 'stop ends the loop')
})

test('startWorkspaces forwards authority and wakes sleep immediately on stop()', async () => {
  const seen = []
  let attempts = 0
  const handle = startWorkspaces({
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    authority: '127.0.0.1:3080',
    openStream: async function* (options) {
      seen.push(options)
      attempts += 1
      throw new Error('ECONNRESET')
    },
  })
  await waitUntil(() => attempts >= 1)
  assert.equal(attempts, 1)
  assert.equal(seen[0].authority, '127.0.0.1:3080')
  assert.equal(seen[0].base, 'http://127.0.0.1:2830')

  const t0 = Date.now()
  handle.stop()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(Date.now() - t0 < 500)
  assert.equal(attempts, 1)
})

test('readWorkspaces forwards authority, returns baseline state, and handles timeout/errors', async () => {
  const seen = []
  const state = await readWorkspaces({
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    authority: '127.0.0.1:3080',
    openStream: async function* (options) {
      seen.push(options)
      yield baseline(['s1'])
    },
  })
  assert.equal(seen[0].authority, '127.0.0.1:3080')
  assert.equal(state.items.length, 2)
  assert.equal(state.isArchived('s1'), true)

  const timedOut = await readWorkspaces({
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    timeoutMs: 50,
    openStream: async function* (options) {
      await new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })
    },
  })
  assert.deepEqual(timedOut.items, [])

  await assert.rejects(
    () => readWorkspaces({
      BASE: 'http://127.0.0.1:2830',
      cookie: 'c=1',
      openStream: async function* () { throw new Error('boom') },
    }),
    /boom/,
  )
})
