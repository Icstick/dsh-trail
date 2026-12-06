// Protocol and streaming boundaries: split escape sequences, oversized chunks,
// transport policy shapes, torn cache lines, and frames that repeat or go back.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createControlStripper, stripTerminalControls } from '../src/render/sanitize.mjs'
import { assertTransportPolicy, createRpc, isLoopbackHost } from '../src/connect/rpc.mjs'
import { MAX_LINE_BYTES, appendFrame, compact, encodeFrame, readCache } from '../src/daemon/cache.mjs'
import { createSessionState } from '../src/session/store.mjs'

// Scratch files go to the OS temp dir; a killed run leaves nothing in the tree.
async function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-boundary-'))
  try {
    return await fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
}

// --- src/render/sanitize.mjs -------------------------------------------------

const SPLIT_CASES = [
  ['OSC window title', '\u001b]0;window title\u0007', ''],
  ['CSI colour', 'a\u001b[31mred\u001b[0mz', 'aredz'],
  ['surrogate pair', 'a\u{1F600}b', 'a\u{1F600}b'],
]

const allCuts = length => Array.from({ length: length - 1 }, (_, index) => index + 1)

function feedAt(text, cuts, options) {
  const stripper = createControlStripper({ preserveNewlines: true, ...options })
  const bounds = [0, ...cuts, text.length]
  let out = ''
  for (let index = 0; index < bounds.length - 1; index += 1) {
    out += stripper.push(text.slice(bounds[index], bounds[index + 1]))
  }
  return out + stripper.flush()
}

test('a sequence split anywhere sanitizes like one push', () => {
  for (const [name, text, expected] of SPLIT_CASES) {
    const reference = stripTerminalControls(text, { preserveNewlines: true })
    assert.equal(reference, expected, name)

    // One cut: every position, so both halves of a surrogate pair get separated.
    for (const cut of allCuts(text.length)) {
      assert.equal(feedAt(text, [cut]), reference, name + ' split at ' + cut)
    }
    // Two cuts: three pieces, all combinations.
    const cuts = allCuts(text.length)
    for (const first of cuts) {
      for (const second of cuts) {
        if (second <= first) continue
        assert.equal(feedAt(text, [first, second]), reference, name + ' split at ' + first + ',' + second)
      }
    }
    // One code unit per chunk.
    assert.equal(feedAt(text, cuts), reference, name + ' char by char')
  }
})

test('an unclosed sequence past maxBuffer resets the stripper', () => {
  const stripper = createControlStripper({ maxBuffer: 16 })
  const leaked = stripper.push('\u001b]0;' + 'z'.repeat(40))
  assert.equal(leaked.includes('\u001b'), false)
  assert.match(leaked, /^z+$/)
  assert.ok(leaked.length > 0 && leaked.length < 40, 'reset must land mid-sequence, got ' + leaked.length)
  assert.equal(stripper.push('after the reset'), 'after the reset')
})

test('text pushed after a maxBuffer reset is not dropped', () => {
  const stripper = createControlStripper({ maxBuffer: 8 })
  const noise = '\u001b]0;' + 'q'.repeat(200)
  let out = ''
  for (let index = 0; index < noise.length; index += 7) {
    out += stripper.push(noise.slice(index, index + 7))
  }
  out += stripper.push('TAIL-INTACT')
  assert.ok(out.endsWith('TAIL-INTACT'), 'tail lost after reset: ' + JSON.stringify(out.slice(-40)))
  assert.equal(out.includes('\u001b'), false)
})

// --- src/connect/rpc.mjs -----------------------------------------------------

const POLICY_MATRIX = [
  ['http://127.0.0.1:3080', { loopback: true, secure: false, refused: false }],
  ['http://127.255.255.254:3080', { loopback: true, secure: false, refused: false }],
  ['http://[::1]:3080', { loopback: true, secure: false, refused: false }],
  ['http://localhost:3080', { loopback: true, secure: false, refused: false }],
  ['http://10.0.0.1:3080', { loopback: false, secure: false, refused: true }],
  ['http://192.168.1.1:3080', { loopback: false, secure: false, refused: true }],
  // Current behaviour: an IPv4-mapped IPv6 loopback is not folded back to 127.0.0.1.
  ['http://[::ffff:127.0.0.1]:3080', { loopback: false, secure: false, refused: true }],
  ['https://remote.example:8443', { loopback: false, secure: true, refused: false }],
  ['https://127.0.0.1:8443', { loopback: true, secure: true, refused: false }],
]

test('the transport policy matrix holds for every endpoint shape', () => {
  for (const [base, want] of POLICY_MATRIX) {
    if (want.refused) {
      assert.throws(
        () => assertTransportPolicy(base),
        error => error.code === 'ERR_INSECURE_TRANSPORT' && /allow_insecure/.test(error.message),
        base,
      )
      const relaxed = assertTransportPolicy(base, { allowInsecure: true })
      assert.equal(relaxed.loopback, false, base)
      assert.equal(relaxed.insecureAllowed, true, base)
      assert.match(relaxed.warning, /allow_insecure = true/, base)
      continue
    }
    const policy = assertTransportPolicy(base)
    assert.equal(policy.loopback, want.loopback, base)
    assert.equal(policy.secure, want.secure, base)
    assert.equal(policy.insecureAllowed, false, base)
    assert.equal(policy.warning, null, base)
  }
  assert.equal(isLoopbackHost('[::ffff:127.0.0.1]'), false)
  assert.equal(isLoopbackHost('[::1]'), true)
})

test('an unsupported protocol is refused before the transport decision', () => {
  assert.throws(
    () => assertTransportPolicy('ftp://127.0.0.1:3080'),
    error => error.code === 'ERR_UNSUPPORTED_PROTOCOL' && /ftp:/.test(error.message),
  )
  assert.throws(
    () => assertTransportPolicy('ws://127.0.0.1:3080', { protocols: ['http:', 'https:'] }),
    error => error.code === 'ERR_UNSUPPORTED_PROTOCOL',
  )
})

const JSON_HEADERS = { 'content-type': 'application/json' }

async function withHost(handler, fn) {
  const server = http.createServer((req, res) => {
    req.on('error', () => {})
    res.on('error', () => {})
    handler(req, res)
  })
  server.on('clientError', (error, socket) => socket.destroy())
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve) })
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    return await fn(base)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => { server.close(() => resolve()) })
  }
}

const sendBody = (res, text, status = 200) => {
  res.writeHead(status, { ...JSON_HEADERS, 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

const okEnvelope = value => JSON.stringify({ type: 'server-response', result: { ok: true, value } })

test('a well-formed response resolves to its value', async () => {
  await withHost(
    (req, res) => sendBody(res, okEnvelope({ items: [1, 2] })),
    async base => {
      const call = createRpc({ base, timeoutMs: 5000 })
      assert.deepEqual(await call('listSessions', { limit: 2 }), { items: [1, 2] })
    },
  )
})

test('a body that is not JSON reports the status and a snippet', async () => {
  await withHost(
    (req, res) => sendBody(res, '<html>bad gateway</html>', 502),
    async base => {
      const call = createRpc({ base, timeoutMs: 5000 })
      await assert.rejects(call('listSessions', {}), error => {
        assert.match(error.message, /^listSessions: HTTP 502 /)
        assert.match(error.message, /<html>bad gateway<\/html>/)
        return true
      })
    },
  )
})

test('an envelope of the wrong shape is rejected', async () => {
  await withHost(
    (req, res) => sendBody(res, JSON.stringify({ type: 'event', result: { ok: true, value: 1 } })),
    async base => {
      const call = createRpc({ base, timeoutMs: 5000 })
      await assert.rejects(call('listSessions', {}), /unexpected envelope/)
    },
  )
  await withHost(
    (req, res) => sendBody(res, '[]'),
    async base => {
      const call = createRpc({ base, timeoutMs: 5000 })
      await assert.rejects(call('listSessions', {}), /unexpected envelope/)
    },
  )
})

test('a failed result surfaces the server error code and details', async () => {
  const body = JSON.stringify({
    type: 'server-response',
    result: { ok: false, error: { code: 'E_NO_SESSION', message: '会话不存在', details: { sessionId: 'x' } } },
  })
  await withHost(
    (req, res) => sendBody(res, body),
    async base => {
      const call = createRpc({ base, timeoutMs: 5000 })
      await assert.rejects(call('getSession', {}), error => {
        assert.equal(error.code, 'E_NO_SESSION')
        assert.match(error.message, /^getSession: E_NO_SESSION — 会话不存在$/)
        assert.deepEqual(error.details, { sessionId: 'x' })
        return true
      })
    },
  )
})

test('a response past maxResponseBytes is refused, not buffered', async () => {
  const chunk = 'x'.repeat(128)
  await withHost(
    (req, res) => {
      res.writeHead(200, JSON_HEADERS)
      const timer = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) res.write(chunk)
      }, 2)
      const stop = () => clearInterval(timer)
      res.on('close', stop)
      res.on('error', stop)
      setTimeout(() => { stop(); if (!res.writableEnded) res.end() }, 200).unref()
    },
    async base => {
      const call = createRpc({ base, timeoutMs: 5000, maxResponseBytes: 256 })
      await assert.rejects(call('stream', {}), error => {
        assert.equal(error.code, 'ERR_RESPONSE_TOO_LARGE')
        assert.match(error.message, /stream: response exceeds 256 bytes/)
        return true
      })
    },
  )
})

// --- src/daemon/cache.mjs ----------------------------------------------------

const frameOf = seq => ({ type: 'event', event: { seq, type: 'user/message' } })

test('a truncated tail line is counted bad, earlier frames survive', async () => {
  await withTmp(dir => {
    const file = path.join(dir, 'a.ndjson')
    fs.writeFileSync(file, encodeFrame(frameOf(1), 1) + '\n' + '{"v":1,"type":"event","frame":{"ev')
    const { frames, bad, missing } = readCache(file)
    assert.equal(missing, false)
    assert.equal(bad, 1)
    assert.deepEqual(frames.map(entry => entry.frame.event.seq), [1])
  })
})

test('a line past MAX_LINE_BYTES is skipped, the next line still parses', async () => {
  await withTmp(dir => {
    const file = path.join(dir, 'big.ndjson')
    fs.writeFileSync(file, '')
    fs.appendFileSync(file, Buffer.alloc(MAX_LINE_BYTES + 4, 0x61))
    fs.appendFileSync(file, '\n')
    appendFrame(file, frameOf(7), 7)
    const { frames, bad, missing } = readCache(file)
    assert.equal(missing, false)
    assert.equal(bad, 1)
    assert.deepEqual(frames.map(entry => entry.frame.event.seq), [7])
  })
})

test('an empty cache file reads and compacts as empty', async () => {
  await withTmp(dir => {
    const file = path.join(dir, 'empty.ndjson')
    fs.writeFileSync(file, '')
    assert.deepEqual(readCache(file), { frames: [], bad: 0, missing: false })
    assert.deepEqual(compact(file), { kept: 0, dropped: 0, missing: false })
    assert.equal(fs.statSync(file).size, 0)
  })
})

test('a cache file of only newlines yields nothing', async () => {
  await withTmp(dir => {
    const file = path.join(dir, 'blank.ndjson')
    fs.writeFileSync(file, '\n\n\n')
    assert.deepEqual(readCache(file), { frames: [], bad: 0, missing: false })
    assert.deepEqual(compact(file), { kept: 0, dropped: 0, missing: false })
  })
})

test('CRLF and LF lines decode the same', async () => {
  await withTmp(dir => {
    const file = path.join(dir, 'crlf.ndjson')
    fs.writeFileSync(
      file,
      encodeFrame(frameOf(1), 1) + '\r\n' +
      encodeFrame(frameOf(2), 2) + '\n' +
      encodeFrame(frameOf(3), 3) + '\r\n',
    )
    const { frames, bad } = readCache(file)
    assert.equal(bad, 0)
    assert.deepEqual(frames.map(entry => entry.frame.event.seq), [1, 2, 3])
  })
})

test('compaction keeps the last snapshot and what follows it', async () => {
  await withTmp(dir => {
    const file = path.join(dir, 'compact.ndjson')
    appendFrame(file, frameOf(1), 1)
    appendFrame(file, frameOf(2), 2)
    appendFrame(file, { type: 'snapshot', cursor: 2, records: [] }, 3)
    appendFrame(file, frameOf(3), 4)
    appendFrame(file, frameOf(4), 5)
    assert.equal(readCache(file).frames.length, 5)

    assert.deepEqual(compact(file), { kept: 3, dropped: 2, missing: false })
    const after = readCache(file)
    assert.deepEqual(after.frames.map(entry => entry.type), ['snapshot', 'event', 'event'])
    assert.deepEqual(after.frames.slice(1).map(entry => entry.frame.event.seq), [3, 4])
    assert.equal(after.bad, 0)
  })
})

// --- src/session/store.mjs ---------------------------------------------------

test('out-of-order events are kept and the cursor keeps the highest seq', () => {
  const state = createSessionState()
  for (const seq of [3, 1, 2]) assert.equal(state.ingest({ type: 'event', event: { seq } }).kind, 'event')
  assert.deepEqual(state.events.map(event => event.seq), [3, 1, 2])
  assert.equal(state.cursor, 3)
})

test('a repeated seq is a duplicate and is not appended', () => {
  const state = createSessionState()
  state.ingest({ type: 'event', event: { seq: 4 } })
  assert.equal(state.ingest({ type: 'event', event: { seq: 4 } }).kind, 'duplicate')
  assert.equal(state.events.length, 1)
})

test('a seq below the cursor neither rewinds nor duplicates', () => {
  const state = createSessionState()
  state.ingest({ type: 'event', event: { seq: 5 } })
  assert.equal(state.ingest({ type: 'event', event: { seq: 2 } }).kind, 'event')
  assert.equal(state.cursor, 5, 'cursor must not move backwards')
  assert.deepEqual(state.events.map(event => event.seq), [5, 2])
})

test('an event under the trim watermark is refused as duplicate', () => {
  const state = createSessionState()
  for (let seq = 1; seq <= 10; seq += 1) {
    state.ingest({ type: 'event', event: { seq } }, { canTrim: true, maxEvents: 4 })
  }
  assert.deepEqual(state.events.map(event => event.seq), [7, 8, 9, 10])
  assert.equal(state.ingest({ type: 'event', event: { seq: 3 } }, { canTrim: true, maxEvents: 4 }).kind, 'duplicate')
  assert.deepEqual(state.events.map(event => event.seq), [7, 8, 9, 10])
})

test('a snapshot behind the trim watermark does not append older records', () => {
  const state = createSessionState()
  for (let seq = 1; seq <= 10; seq += 1) {
    state.ingest({ type: 'event', event: { seq } }, { canTrim: true, maxEvents: 4 })
  }
  assert.deepEqual(state.events.map(event => event.seq), [7, 8, 9, 10])

  // A late snapshot replays from the start. Letting it reset the watermark appends
  // seq 1..3 after seq 10: the window is intact but the order is a lie.
  const result = state.ingest({
    type: 'snapshot',
    cursor: 3,
    records: [{ event: { seq: 1 } }, { event: { seq: 2 } }, { event: { seq: 3 } }],
  })
  assert.equal(result.added, 0)
  assert.deepEqual(state.events.map(event => event.seq), [7, 8, 9, 10])
})

test('a cancelled or failed turn closes the streaming bar', () => {
  const state = createSessionState()
  state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1', turn: 1, step: 1 } })
  assert.equal([...state.streaming.values()].every(entry => entry.done === false), true)

  state.ingest({ type: 'event', event: { seq: 9, type: 'turn/cancelled', data: { turn: 1 } } })
  assert.equal(
    [...state.streaming.values()].every(entry => entry.done === true),
    true,
    'a cancelled turn must not leave the streaming bar running',
  )
})

test('an agent error closes the streaming bar too', () => {
  const state = createSessionState()
  state.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a2', turn: 2, step: 1 } })
  state.ingest({ type: 'event', event: { seq: 11, type: 'agent/error', data: { turn: 2 } } })
  assert.equal([...state.streaming.values()].every(entry => entry.done === true), true)
})

test('a snapshot replaces header, projections, and cursor', () => {
  const state = createSessionState()
  state.ingest({ type: 'snapshot', cursor: 9, header: { version: 3 }, projections: { values: { title: 'old' } }, records: [] })
  state.ingest({ type: 'event', event: { seq: 5, type: 'user/message' } })

  const result = state.ingest({
    type: 'snapshot',
    cursor: 2,
    hasMore: true,
    header: { version: 4 },
    projections: { values: { title: 'fresh' } },
    records: [
      { event: { seq: 1, type: 'user/message' } },
      { event: { seq: 5, type: 'user/message' } },
      null,
      undefined,
      { event: null },
    ],
  })
  assert.equal(result.kind, 'snapshot')
  assert.equal(result.added, 1, 'only seq 1 is new; seq 5 is a duplicate and the nulls are skipped')
  assert.equal(result.total, 2)
  assert.equal(state.cursor, 2)
  assert.equal(state.openCursor, 2)
  assert.equal(state.hasMore, true)
  assert.deepEqual(state.header, { version: 4 })
  assert.deepEqual(state.projections, { title: 'fresh' })
  assert.deepEqual(state.events.map(event => event.seq), [5, 1])
})

test('a snapshot clears in-flight assistant streams', () => {
  const state = createSessionState()
  state.ingest({ type: 'assistant-stream', frame: { attemptId: 'a1', type: 'start', turn: 1, step: 1 } })
  state.ingest({ type: 'assistant-stream', frame: { attemptId: 'a1', type: 'chunk', chunk: { type: 'text-delta', text: 'hi' } } })
  assert.equal(state.streaming.size, 1)
  state.ingest({ type: 'snapshot', records: [] })
  assert.equal(state.streaming.size, 0)
})

test('null, undefined, and primitive frames are ignored', () => {
  const state = createSessionState()
  for (const frame of [null, undefined, 'snapshot', 42, [], () => {}]) {
    assert.equal(state.ingest(frame).kind, 'unknown')
  }
  assert.equal(state.ingest({ type: 'event', event: null }).kind, 'duplicate')
  assert.equal(state.ingest({ type: 'assistant-stream', frame: null }).kind, 'assistant-stream')
  assert.equal(state.events.length, 0)
  assert.equal(state.cursor, -1)
  assert.deepEqual([...state.streaming.keys()], ['unknown'])
})
