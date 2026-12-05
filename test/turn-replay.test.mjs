// promptAndWait asks exactly one question: what did *this* prompt produce?
//
// A reader that reattaches through the daemon cache is handed history first --
// withReplay yields the last snapshot plus every event after it. For a TUI that
// is the point; for promptAndWait it is the previous turn's answer arriving as
// this turn's result. So the live stream is the only one this method may read,
// and the seq floor has to come from the pre-prompt state rather than from
// whichever snapshot happens to land first.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '../src/core/client.mjs'
import { createConnectionManager } from '../src/connect/attach.mjs'
import { appendFrame, cachePath } from '../src/daemon/cache.mjs'
import { readReplayFrames, withReplay } from '../src/daemon/replay.mjs'
import { getTool, validateToolArgs } from '../src/mcp/tools.mjs'
import { createPlain } from '../src/cli/plain.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SESSION = 's-turn-replay'
const STALE_TEXT = 'STALE ANSWER FROM THE PREVIOUS TURN'
const FRESH_TEXT = 'the answer this prompt produced'
// What session/state reports before the prompt is written: the previous turn
// (seq 101/102) has already been applied.
const PRE_CURSOR = 102

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const waitForAbort = signal => new Promise(resolve => {
  if (!signal || signal.aborted) { resolve(); return }
  signal.addEventListener('abort', () => resolve(), { once: true })
})

const collect = async iterable => {
  const out = []
  for await (const frame of iterable) out.push(frame)
  return out
}

const staleAssistant = seq => ({
  type: 'event',
  seq,
  event: { seq, type: 'assistant/message', data: { turn: 7, content: [{ type: 'text', text: STALE_TEXT }] } },
})
const staleTurnEnd = seq => ({
  type: 'event',
  seq,
  event: { seq, type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } },
})
const freshTurn = seq => seq === 103
  ? { type: 'event', seq, event: { seq, type: 'assistant/message', data: { turn: 8, content: [{ type: 'text', text: FRESH_TEXT }] } } }
  : { type: 'event', seq, event: { seq, type: 'turn/end', data: { turn: 8, reason: { kind: 'completed' } } } }

/** A real cache file: snapshot(cursor=100) + the whole previous turn behind it. */
const writeStaleCache = cacheRoot => {
  const file = cachePath(cacheRoot, SESSION)
  appendFrame(file, { type: 'snapshot', cursor: 100, records: [] })
  appendFrame(file, staleAssistant(101))
  appendFrame(file, staleTurnEnd(102))
  return file
}

/**
 * A connection whose replayFollow is a genuine withReplay over that cache.
 * `state: 'throws'` is the fixture for a session/state that cannot say where the
 * session stood when the prompt was written.
 */
const makeHarness = ({ cacheRoot, live, state = null }) => {
  const calls = { prompt: 0, cancel: 0 }
  const followSession = options => live(options)
  const conn = {
    base: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    async init() {},
    async checkStatus() { return { status: 'connected' } },
    async rpc(method) {
      if (method === 'session/state') {
        if (state === 'throws') throw new Error('session/state unavailable')
        return state ?? { cursor: PRE_CURSOR, running: false, pendingInput: [] }
      }
      if (method === 'session/prompt') { calls.prompt += 1; return { accepted: true } }
      if (method === 'session/cancel') { calls.cancel += 1; return { cancelled: true } }
      if (method === '$events/result') return { ok: true }
      return {}
    },
    followSession,
    replayFollow: withReplay({ follow: followSession, cacheRoot }),
  }
  return { conn, calls }
}

/** Live stream for the turn this prompt starts: snapshot, then 103 / 104. */
async function* freshTurnLive({ signal }) {
  yield { type: 'snapshot', cursor: PRE_CURSOR, records: [] }
  await sleep(10)
  if (signal?.aborted) return
  yield freshTurn(103)
  yield freshTurn(104)
  await waitForAbort(signal)
}

test('promptAndWait() never answers with the turn a daemon replay hands it first', async () => {
  const cacheRoot = fs.mkdtempSync(path.join(HERE, '.tmp-turn-replay-'))
  let client = null
  try {
    const file = writeStaleCache(cacheRoot)

    // The fixture is the shape the bug needs: a real cache whose tail is a
    // complete turn, starting with a snapshot *behind* the live state cursor.
    const { frames } = readReplayFrames(file)
    assert.deepEqual(frames.map(entry => entry.frame.type), ['snapshot', 'event', 'event'])
    assert.equal(frames[1].frame.event.seq, 101)
    assert.equal(frames[1].frame.event.data.content[0].text, STALE_TEXT)
    const probe = await collect(withReplay({ follow: async function* () {}, cacheRoot })({
      sessionId: SESSION,
      maxMessages: 20,
      throughSeq: null,
    }))
    assert.deepEqual(probe.map(frame => frame.type), ['snapshot', 'event', 'event'],
      'the cache really does replay the previous turn')

    const { conn, calls } = makeHarness({ cacheRoot, live: freshTurnLive })
    client = createClient({ connectionManager: conn })
    const res = await client.promptAndWait(SESSION, 'hello again', { timeoutMs: 2000 })

    assert.equal(calls.prompt, 1, 'the prompt must still be sent')
    assert.equal(res.status, 'completed')
    assert.equal(res.text, FRESH_TEXT)
    assert.equal(res.turn, 8)
    assert.equal(res.seq, 104)
  } finally {
    if (client) await client.close()
    fs.rmSync(cacheRoot, { recursive: true, force: true })
  }
})

test('a snapshot behind the pre-prompt cursor never lets an older turn settle the wait', async () => {
  // Same floor, without the cache in the way: the Host hands out a snapshot
  // whose cursor is stale, then the events that snapshot implies. Those events
  // were already applied before the prompt, so they cannot be this turn.
  const cacheRoot = fs.mkdtempSync(path.join(HERE, '.tmp-turn-replay-'))
  let client = null
  try {
    const staleSnapshotLive = async function* ({ signal }) {
      yield { type: 'snapshot', cursor: 100, records: [] }
      await sleep(10)
      if (signal?.aborted) return
      yield staleAssistant(101)
      yield staleTurnEnd(102)
      await sleep(10)
      if (signal?.aborted) return
      yield freshTurn(103)
      yield freshTurn(104)
      await waitForAbort(signal)
    }
    const { conn, calls } = makeHarness({ cacheRoot, live: staleSnapshotLive })
    client = createClient({ connectionManager: conn })
    const res = await client.promptAndWait(SESSION, 'hello again', { timeoutMs: 2000 })

    assert.equal(calls.prompt, 1)
    assert.equal(res.status, 'completed')
    assert.equal(res.text, FRESH_TEXT)
    assert.equal(res.seq, 104)
  } finally {
    if (client) await client.close()
    fs.rmSync(cacheRoot, { recursive: true, force: true })
  }
})

test('with no new turn, promptAndWait() times out instead of reporting the cached one', async () => {
  const cacheRoot = fs.mkdtempSync(path.join(HERE, '.tmp-turn-replay-'))
  let client = null
  try {
    writeStaleCache(cacheRoot)
    const quietLive = async function* ({ signal }) {
      yield { type: 'snapshot', cursor: PRE_CURSOR, records: [] }
      await waitForAbort(signal)
    }
    const { conn, calls } = makeHarness({ cacheRoot, live: quietLive })
    client = createClient({ connectionManager: conn })
    const res = await client.promptAndWait(SESSION, 'hello again', { timeoutMs: 200 })

    assert.equal(calls.prompt, 1)
    assert.equal(res.status, 'timed_out')
    assert.equal(res.text, '')
    assert.equal(res.turn, null)
    assert.equal(res.seq, null)
    assert.equal(res.stats.events, 0)
  } finally {
    if (client) await client.close()
    fs.rmSync(cacheRoot, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Where session/state failed, the seq floor is gone and the turn number is the
// only ownership evidence. A lagging snapshot followed by the previous turn's
// events must not settle this wait.
// ---------------------------------------------------------------------------

/** Live stream: a lagging snapshot, the old turn, then the turn this prompt starts. */
async function* staleSnapshotThenFreshLive({ signal }) {
  yield { type: 'snapshot', cursor: 100, records: [] }
  await sleep(10)
  if (signal?.aborted) return
  yield staleAssistant(101)
  yield staleTurnEnd(102)
  await sleep(10)
  if (signal?.aborted) return
  yield freshTurn(103)
  yield freshTurn(104)
  await waitForAbort(signal)
}

/** Live stream that only ever produces the previous turn. */
async function* staleOnlyLive({ signal }) {
  yield { type: 'snapshot', cursor: 100, records: [] }
  await sleep(10)
  if (signal?.aborted) return
  yield staleAssistant(101)
  yield staleTurnEnd(102)
  await waitForAbort(signal)
}

test('a failed session/state plus a lagging snapshot cannot settle with the previous turn', async () => {
  const cacheRoot = fs.mkdtempSync(path.join(HERE, '.tmp-turn-replay-'))
  let client = null
  try {
    writeStaleCache(cacheRoot)
    const { conn, calls } = makeHarness({ cacheRoot, live: staleSnapshotThenFreshLive, state: 'throws' })
    client = createClient({ connectionManager: conn })
    const res = await client.promptAndWait(SESSION, 'hello again', { timeoutMs: 2000 })

    assert.equal(calls.prompt, 1)
    assert.equal(res.status, 'completed')
    assert.equal(res.text, FRESH_TEXT)
    assert.notEqual(res.text, STALE_TEXT)
    assert.equal(res.turn, 8)
    assert.equal(res.seq, 104)
  } finally {
    if (client) await client.close()
    fs.rmSync(cacheRoot, { recursive: true, force: true })
  }
})

test('with no turn of its own, a failed session/state times out instead of answering with history', async () => {
  const cacheRoot = fs.mkdtempSync(path.join(HERE, '.tmp-turn-replay-'))
  let client = null
  try {
    writeStaleCache(cacheRoot)
    const { conn, calls } = makeHarness({ cacheRoot, live: staleOnlyLive, state: 'throws' })
    client = createClient({ connectionManager: conn })
    const res = await client.promptAndWait(SESSION, 'hello again', { timeoutMs: 250 })

    assert.equal(calls.prompt, 1)
    assert.equal(res.status, 'timed_out')
    assert.equal(res.text, '')
    assert.equal(res.turn, null)
    assert.equal(res.seq, null)
    assert.equal(res.stats.events, 0)
  } finally {
    if (client) await client.close()
    fs.rmSync(cacheRoot, { recursive: true, force: true })
  }
})

/**
 * The stock connection manager, with no cacheRoot: replayFollow and followSession
 * are the same live follow, so there is no daemon replay to blame. Only the
 * session/state failure and a lagging stream produce the fixture.
 */
const createStockHarness = ({ live }) => createConnectionManager({
  base: 'http://127.0.0.1:3080',
  env: {},
  allowUnauthenticated: true,
  deps: {
    looksLikeHost: async () => false,
    probeHost: async () => null,
    signCookie: () => 'dsh-auth=test',
    createRpc: () => async method => {
      if (method === 'session/state') throw new Error('session/state unavailable')
      if (method === 'session/prompt') return { accepted: true }
      if (method === 'session/cancel') return { cancelled: true }
      if (method === '$events/result') return { ok: true }
      return {}
    },
    followSession: options => live(options),
    openStream: async function* ({ signal }) { await waitForAbort(signal) },
  },
})

test('the stock connection manager with no cache and a failed session/state still refuses the stale turn', async () => {
  const conn = createStockHarness({ live: staleSnapshotThenFreshLive })
  await conn.init()
  // No cacheRoot, so attach.mjs never wraps the follow in withReplay: there is
  // no replay for the reader to blame, only the lagging live stream.
  const client = createClient({ connectionManager: conn })
  try {
    const res = await client.promptAndWait(SESSION, 'hello again', { timeoutMs: 2000 })
    assert.equal(res.status, 'completed')
    assert.equal(res.text, FRESH_TEXT)
    assert.equal(res.turn, 8)
    assert.equal(res.seq, 104)
  } finally {
    await client.close()
  }
})

// ---------------------------------------------------------------------------
// One-shot reads (exportMarkdown, MCP read_session, plain copy/export) ask
// about the session as it is now. Through the daemon cache the first snapshot
// is whatever was last written there -- often a header with no records -- so
// they have to read the live stream.
// ---------------------------------------------------------------------------

const CACHED_TEXT = 'CACHED SNAPSHOT FROM THE DAEMON'
const LIVE_TEXT = 'LIVE ANSWER FROM THE HOST'

/** snapshot(cursor=100) carrying two messages, then the event that closed it. */
const writeCachedTurnCache = cacheRoot => {
  const file = cachePath(cacheRoot, SESSION)
  appendFrame(file, {
    type: 'snapshot',
    cursor: 100,
    header: { id: SESSION, title: 'cached title' },
    records: [
      { event: { seq: 99, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'cached question' }] } } },
      { event: { seq: 100, type: 'assistant/message', data: { turn: 7, content: [{ type: 'text', text: CACHED_TEXT }] } } },
    ],
  })
  appendFrame(file, { type: 'event', seq: 101, event: { seq: 101, type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } } })
  return file
}

/** What the Host answers right now: its own snapshot, two messages, cursor 110. */
async function* liveNow({ signal } = {}) {
  if (signal?.aborted) return
  yield {
    type: 'snapshot',
    cursor: 110,
    header: { id: SESSION, cwd: 'D:/live', title: 'live title' },
    projections: { values: { title: 'live title' } },
    records: [
      { event: { seq: 109, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'live question' }] } } },
      { event: { seq: 110, type: 'assistant/message', data: { turn: 8, content: [{ type: 'text', text: LIVE_TEXT }] } } },
    ],
  }
}

const makePlain = ({ cacheRoot, sink }) => createPlain({
  rpc: async () => ({}),
  BASE: 'http://127.0.0.1:3080',
  cookie: 'c=1',
  followSession: options => withReplay({ follow: liveNow, cacheRoot })(options),
  followLiveSession: options => liveNow(options),
  stdout: { write: chunk => { sink.text += String(chunk); return true } },
})

test('one-shot reads answer from the live stream, not from the daemon cache', async () => {
  const cacheRoot = fs.mkdtempSync(path.join(HERE, '.tmp-turn-replay-'))
  let client = null
  try {
    const file = writeCachedTurnCache(cacheRoot)
    const replay = readReplayFrames(file)
    assert.equal(replay.cursor, 100)
    assert.equal(replay.frames[0].frame.records[1].event.data.content[0].text, CACHED_TEXT,
      'the cache really holds a complete old turn')

    const { conn } = makeHarness({ cacheRoot, live: liveNow })
    client = createClient({ connectionManager: conn })

    const md = await client.exportMarkdown(SESSION)
    assert.match(md, new RegExp(LIVE_TEXT))
    assert.doesNotMatch(md, new RegExp(CACHED_TEXT))

    const read = await getTool('read_session').execute(
      validateToolArgs('read_session', { sessionId: SESSION }),
      { client },
    )
    const payload = JSON.parse(read.content[0].text)
    assert.equal(payload.mode, 'snapshot')
    assert.equal(payload.cursor, 110)
    assert.ok(payload.events.some(ev => ev.type === 'assistant/message' && ev.data?.content?.[0]?.text === LIVE_TEXT))
    assert.equal(JSON.stringify(payload.events).includes(CACHED_TEXT), false)

    const copied = { text: '' }
    await makePlain({ cacheRoot, sink: copied }).copy([SESSION])
    assert.match(copied.text, new RegExp(LIVE_TEXT))
    assert.doesNotMatch(copied.text, new RegExp(CACHED_TEXT))

    const exported = { text: '' }
    await makePlain({ cacheRoot, sink: exported }).exportSession([SESSION])
    assert.match(exported.text, new RegExp(LIVE_TEXT))
    assert.doesNotMatch(exported.text, new RegExp(CACHED_TEXT))
  } finally {
    if (client) await client.close()
    fs.rmSync(cacheRoot, { recursive: true, force: true })
  }
})

test('replay:false is a requirement: a connection without followSession reports it', async () => {
  const cacheRoot = fs.mkdtempSync(path.join(HERE, '.tmp-turn-replay-'))
  let client = null
  try {
    writeCachedTurnCache(cacheRoot)
    const calls = { replay: 0 }
    const conn = {
      base: 'http://127.0.0.1:3080',
      cookie: 'c=1',
      async init() {},
      async checkStatus() { return { status: 'connected' } },
      async rpc() { return {} },
      // Only the replaying follow. Handing this back for replay:false would be
      // the silent degradation the error exists to prevent.
      replayFollow: options => {
        calls.replay += 1
        return liveNow(options)
      },
    }
    client = createClient({ connectionManager: conn })

    await assert.rejects(
      client.exportMarkdown(SESSION),
      err => err.code === 'ERR_REPLAY_UNAVAILABLE',
    )
    await assert.rejects(
      (async () => {
        for await (const frame of client.watchSession(SESSION, { replay: false })) {
          if (frame) break
        }
      })(),
      err => err.code === 'ERR_REPLAY_UNAVAILABLE',
    )
    assert.equal(calls.replay, 0, 'a live-only read must not fall back to the replay follow')

    // The default is still the replaying follow.
    const watched = []
    for await (const frame of client.watchSession(SESSION)) {
      watched.push(frame)
      break
    }
    assert.equal(watched[0].kind, 'snapshot')
    assert.equal(calls.replay, 1)
  } finally {
    if (client) await client.close()
    fs.rmSync(cacheRoot, { recursive: true, force: true })
  }
})
