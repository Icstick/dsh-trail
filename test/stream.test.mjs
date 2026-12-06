// Defensive transport policy, authority/origin consistency, backpressure,
// payload bounds, heartbeat, and cancellation tests for stream.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { openStream, followSession, assertTransportPolicy } from '../src/connect/stream.mjs'

async function startWsServer(onConnection) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise(resolve => wss.once('listening', resolve))
  const { port } = wss.address()
  wss.on('connection', onConnection)
  return {
    port,
    base: 'http://127.0.0.1:' + port,
    close: async () => {
      for (const client of wss.clients) client.terminate()
      await new Promise(resolve => wss.close(resolve))
    },
  }
}

test('stream.mjs re-exports assertTransportPolicy and blocks non-loopback cleartext before connecting', async () => {
  assert.equal(typeof assertTransportPolicy, 'function')
  await assert.rejects(
    async () => { for await (const _ of openStream({ base: 'ftp://127.0.0.1:21', cookie: 'dsh=secret', endpoint: 'session/follow', args: {} })) {} },
    err => err.code === 'ERR_UNSUPPORTED_PROTOCOL',
  )
  for (const bad of ['http://192.0.2.10:3080', 'http://192.168.1.10:3080', 'http://100.64.0.5:3080', 'ws://192.168.1.10:3080', 'ws://100.64.0.5:3080']) {
    await assert.rejects(
      async () => { for await (const _ of openStream({ base: bad, cookie: 'dsh=secret', endpoint: 'session/follow', args: {} })) {} },
      err => err.code === 'ERR_INSECURE_TRANSPORT'
        && err.message.includes('~/.dsh-trail/config.toml')
        && err.message.includes('[[hosts]]')
        && err.message.includes('allow_insecure = true')
        && err.message.includes('ssh')
        && err.message.includes('https:'),
      bad,
    )
    await assert.rejects(
      async () => { for await (const _ of followSession({ base: bad, cookie: 'dsh=secret', sessionId: 's1' })) {} },
      err => err.code === 'ERR_INSECURE_TRANSPORT',
      bad,
    )
  }

  const warnings = []
  const preAborted = new AbortController()
  preAborted.abort()
  for await (const _ of openStream({
    base: 'http://192.0.2.10:3080',
    cookie: 'dsh=secret',
    allowInsecure: true,
    onWarning: msg => warnings.push(msg),
    endpoint: 'session/follow',
    args: {},
    signal: preAborted.signal,
  })) {}
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /allow_insecure = true/)
})

test('UT-SEC-08: openStream and followSession forward authority, origin, and cookie consistently', async () => {
  const seen = []
  const srv = await startWsServer((ws, req) => {
    seen.push({
      host: req.headers.host,
      origin: req.headers.origin,
      cookie: req.headers.cookie,
    })
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw))
      if (msg.type === 'open') {
        ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: { ok: msg.endpoint } }))
        ws.send(JSON.stringify({ type: 'end', streamId: msg.streamId }))
      }
    })
  })
  try {
    const items1 = []
    for await (const item of openStream({
      base: srv.base,
      cookie: 'dsh-auth=test',
      authority: '127.0.0.1:3080',
      endpoint: 'workspaces/watch',
      args: {},
    })) {
      items1.push(item)
    }
    assert.deepEqual(items1, [{ ok: 'workspaces/watch' }])

    const items2 = []
    for await (const item of followSession({
      base: srv.base,
      cookie: 'dsh-auth=test',
      authority: '127.0.0.1:3080',
      sessionId: 'sess-1',
    })) {
      items2.push(item)
    }
    assert.deepEqual(items2, [{ ok: 'session/follow' }])

    assert.equal(seen.length, 2)
    for (const headers of seen) {
      assert.equal(headers.host, '127.0.0.1:3080')
      assert.equal(headers.origin, 'http://127.0.0.1:3080')
      assert.equal(headers.cookie, 'dsh-auth=test')
    }
  } finally {
    await srv.close()
  }
})

test('UT-SEC-09: openStream enforces maxPayload limit', async () => {
  const srv = await startWsServer(ws => {
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw))
      if (msg.type === 'open') {
        ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: 'x'.repeat(1024) }))
      }
    })
  })
  try {
    await assert.rejects(
      async () => {
        for await (const _ of openStream({
          base: srv.base,
          cookie: 'dsh=x',
          endpoint: 'session/follow',
          args: {},
          maxPayload: 512,
        })) {}
      },
      err => /Max payload size exceeded/i.test(err.message) || err.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH',
    )
  } finally {
    await srv.close()
  }
})

test('UT-SEC-09: openStream delivers 3000 ordered items with double-pointer compaction and rejects on maxInbox overflow', async () => {
  let mode = 'burst'
  const srv = await startWsServer(ws => {
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw))
      if (msg.type !== 'open') return
      if (mode === 'burst') {
        for (let i = 0; i < 3000; i += 1) {
          ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: i }))
        }
        ws.send(JSON.stringify({ type: 'end', streamId: msg.streamId }))
      } else if (mode === 'overflow') {
        for (let i = 0; i < 10; i += 1) {
          ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: i }))
        }
      }
    })
  })
  try {
    const received = []
    for await (const item of openStream({
      base: srv.base,
      cookie: 'dsh=x',
      endpoint: 'session/follow',
      args: {},
      maxInbox: 4096,
    })) {
      received.push(item)
    }
    assert.equal(received.length, 3000)
    assert.equal(received[0], 0)
    assert.equal(received[2999], 2999)

    mode = 'overflow'
    const stream = openStream({
      base: srv.base,
      cookie: 'dsh=x',
      endpoint: 'session/follow',
      args: {},
      maxInbox: 4,
    })
    const iter = stream[Symbol.asyncIterator]()
    // Pull first item so openStream connects and starts buffering, then pause briefly so overflow fills.
    const first = await iter.next()
    assert.equal(first.done, false)
    await new Promise(resolve => setTimeout(resolve, 60))
    await assert.rejects(
      async () => {
        while (true) {
          const step = await iter.next()
          if (step.done) break
        }
      },
      err => err.code === 'ERR_STREAM_OVERFLOW',
    )
  } finally {
    await srv.close()
  }
})

test('UT-SEC-09: openStream heartbeat times out unresponsive peer and cleans up on abort', async () => {
  const srv = await startWsServer(ws => {
    // Pause underlying socket so ws server does not auto-reply to ping frames.
    ws._socket?.pause?.()
  })
  try {
    await assert.rejects(
      async () => {
        for await (const _ of openStream({
          base: srv.base,
          cookie: 'dsh=x',
          endpoint: 'session/follow',
          args: {},
          pingIntervalMs: 40,
        })) {}
      },
      err => err.code === 'ERR_HEARTBEAT_TIMEOUT',
    )
  } finally {
    await srv.close()
  }

  const controller = new AbortController()
  const srv2 = await startWsServer(() => { /* stays open */ })
  try {
    setTimeout(() => controller.abort(), 30)
    const items = []
    for await (const item of openStream({
      base: srv2.base,
      cookie: 'dsh=x',
      endpoint: 'session/follow',
      args: {},
      pingIntervalMs: 50,
      signal: controller.signal,
    })) {
      items.push(item)
    }
    assert.deepEqual(items, [])
  } finally {
    await srv2.close()
  }
})

test('UT-SEC-09: openStream exercises highWater/lowWater backpressure and aborts cleanly during CONNECTING', async () => {
  const srv = await startWsServer(ws => {
    ws.on('message', async raw => {
      const msg = JSON.parse(String(raw))
      if (msg.type !== 'open') return
      // Yield a real tick between batches, not setImmediate. Backpressure here
      // works by pausing the underlying socket, which only stops the NEXT read:
      // anything the ws layer already buffered still arrives as a message. With
      // setImmediate the 100-item burst lands inside the 32-item window and the
      // stream overflows before the pause can take effect.
      //
      // Batches are 5 with 5ms between them, not 10 with 1ms: a 1ms timer is not
      // a reliable slice on every runner (macOS CI collapsed it and overflowed
      // at 30 queued), while 5 keeps the worst case at 5 batches = 25, under the
      // 32 window. The window is what this test measures — the pacing should not
      // decide whether it passes.
      for (let batch = 0; batch < 20; batch += 1) {
        for (let j = 0; j < 5; j += 1) {
          ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: batch * 5 + j }))
        }
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      ws.send(JSON.stringify({ type: 'end', streamId: msg.streamId }))
    })
  })
  try {
    const items = []
    for await (const item of openStream({
      base: srv.base,
      cookie: 'dsh=x',
      endpoint: 'session/follow',
      args: {},
      maxInbox: 32,
    })) {
      items.push(item)
      if (items.length === 1) await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.equal(items.length, 100)
    assert.equal(items[0], 0)
    assert.equal(items[99], 99)
  } finally {
    await srv.close()
  }

  // Abort immediately while socket is still CONNECTING (before handshake completes).
  const srvSlow = await startWsServer(() => {})
  try {
    const controller = new AbortController()
    const stream = openStream({
      base: srvSlow.base,
      cookie: 'dsh=x',
      endpoint: 'session/follow',
      args: {},
      signal: controller.signal,
    })
    const iter = stream[Symbol.asyncIterator]()
    const pending = iter.next()
    controller.abort()
    const step = await pending
    assert.equal(step.done, true)
  } finally {
    await srvSlow.close()
  }
})

test('Tier5 Finding 1: followSession always sends assistantStream: true on wire and filters assistant-stream frames when false', async () => {
  const wireOpenRequests = []
  const srv = await startWsServer(ws => {
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw))
      if (msg.type !== 'open') return
      wireOpenRequests.push(msg.payload?.args?.request)
      if (msg.payload?.args?.request?.assistantStream !== true) {
        ws.send(JSON.stringify({
          type: 'error',
          streamId: msg.streamId,
          error: {
            code: 'gateway/input-invalid',
            message: 'typert gateway: session/follow: wire field "request" failed boundary validation',
          },
        }))
        return
      }
      ws.send(JSON.stringify({
        type: 'item',
        streamId: msg.streamId,
        value: { type: 'snapshot', cursor: 1, records: [] },
      }))
      ws.send(JSON.stringify({
        type: 'item',
        streamId: msg.streamId,
        value: { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'SHOULD_FILTER' } } },
      }))
      ws.send(JSON.stringify({
        type: 'item',
        streamId: msg.streamId,
        value: { type: 'event', event: { seq: 2, type: 'assistant/message', data: { content: [{ type: 'text', text: 'FINAL' }] } } },
      }))
      ws.send(JSON.stringify({ type: 'end', streamId: msg.streamId }))
    })
  })
  try {
    const frames = []
    for await (const frame of followSession({
      base: srv.base,
      cookie: 'dsh=x',
      sessionId: 'sess-wire-1',
      assistantStream: false,
    })) {
      frames.push(frame)
    }
    assert.equal(wireOpenRequests.length, 1)
    assert.equal(wireOpenRequests[0].assistantStream, true)
    assert.deepEqual(frames.map(f => f.type), ['snapshot', 'event'])
    assert.equal(frames.some(f => f.type === 'assistant-stream'), false)

    // Direct openStream check confirming the strict mock rejects assistantStream: false on wire
    await assert.rejects(
      async () => {
        for await (const _ of openStream({
          base: srv.base,
          cookie: 'dsh=x',
          endpoint: 'session/follow',
          args: { request: { address: { kind: 'session', sessionId: 'sess-wire-1' }, activate: true, assistantStream: false } },
        })) {}
      },
      err => err.code === 'gateway/input-invalid',
    )
  } finally {
    await srv.close()
  }
})

test('P1-8: openStream survives a heartbeat window spent paused by backpressure', async () => {
  // 7 items against maxInbox 8 push the inbox past its 75% high-water mark, so the
  // client pauses the underlying socket. A paused socket cannot deliver the pong for
  // the next ping: before P1-8 the heartbeat read that silence as a dead peer and
  // killed a stream that was merely waiting on its reader.
  const srv = await startWsServer(ws => {
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw))
      if (msg.type !== 'open') return
      for (let i = 0; i < 7; i += 1) {
        ws.send(JSON.stringify({ type: 'item', streamId: msg.streamId, value: i }))
      }
      setTimeout(() => {
        try { ws.send(JSON.stringify({ type: 'end', streamId: msg.streamId })) } catch {}
      }, 220)
    })
  })
  try {
    const received = []
    for await (const item of openStream({
      base: srv.base,
      cookie: 'dsh=x',
      endpoint: 'session/follow',
      args: {},
      maxInbox: 8,
      pingIntervalMs: 40,
    })) {
      received.push(item)
      // Stay quiet across several ping intervals while the stream is paused.
      if (received.length === 1) await new Promise(resolve => setTimeout(resolve, 220))
    }
    assert.deepEqual(received, [0, 1, 2, 3, 4, 5, 6])
  } finally {
    await srv.close()
  }
})
