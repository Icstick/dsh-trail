import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createStdioTransport } from '../src/mcp/transport.mjs'

function makeHarness(options = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const sentLines = []
  let outBuf = ''
  output.setEncoding('utf8')
  output.on('data', chunk => {
    outBuf += chunk
    let nl = outBuf.indexOf('\n')
    while (nl !== -1) {
      const line = outBuf.slice(0, nl)
      outBuf = outBuf.slice(nl + 1)
      if (line.length > 0) sentLines.push(line)
      nl = outBuf.indexOf('\n')
    }
  })

  const received = []
  const errors = []
  const closes = []

  const transport = createStdioTransport({
    input,
    output,
    onMessage: options.onMessage ?? (async msg => {
      received.push(msg)
      return { result: { echo: msg.method } }
    }),
    onError: err => errors.push(err),
    onClose: reason => closes.push(reason),
  })

  const waitForFrames = async (count, timeoutMs = 2000) => {
    const start = Date.now()
    while (sentLines.length < count) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for ${count} frame(s), got ${sentLines.length}`)
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    return sentLines.map(l => JSON.parse(l))
  }

  return { input, output, transport, sentLines, received, errors, closes, waitForFrames }
}

test('transport handles NDJSON framing, CRLF, blank lines, split chunks, and EOF tail', async () => {
  const h = makeHarness()

  // Split a frame across chunks + CRLF + blank lines
  h.input.write('\n   \r\n{"jsonrpc":"2.0","id":1,')
  h.input.write('"method":"ping"}\r\n')
  // Trailing frame without newline flushed on EOF
  h.input.end('{"jsonrpc":"2.0","id":2,"method":"tools/list"}')

  const frames = await h.waitForFrames(2)
  assert.deepEqual(frames, [
    { jsonrpc: '2.0', id: 1, result: { echo: 'ping' } },
    { jsonrpc: '2.0', id: 2, result: { echo: 'tools/list' } },
  ])
  assert.equal(h.received.length, 2)
  assert.ok(h.closes.includes('eof'))
})

test('transport returns JSON-RPC error frames for malformed inputs and never replies to notifications', async () => {
  const h = makeHarness({
    onMessage: async (msg, { isRequest }) => {
      if (!isRequest && msg.method === 'notif/fail') {
        throw new Error('notification exploded')
      }
      return { result: { ok: true } }
    },
  })

  // 1. Parse error (-32700)
  h.input.write('{bad json\n')
  // 2. Batch array (-32600)
  h.input.write('[{"jsonrpc":"2.0","id":1,"method":"ping"}]\n')
  // 3. Missing jsonrpc (-32600)
  h.input.write('{"id":2,"method":"ping"}\n')
  // 4. Invalid id type (-32600)
  h.input.write('{"jsonrpc":"2.0","id":{"bad":1},"method":"ping"}\n')
  // 5. Missing method on request (-32600)
  h.input.write('{"jsonrpc":"2.0","id":3}\n')
  // 6. Primitive params on request (-32602)
  h.input.write('{"jsonrpc":"2.0","id":4,"method":"ping","params":"bad"}\n')
  // 7. Notifications (must produce ZERO replies even if invalid params or handler throws)
  h.input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  h.input.write('{"jsonrpc":"2.0","method":"notif/fail"}\n')
  h.input.write('{"jsonrpc":"2.0","method":"bad/notif","params":123}\n')
  // 8. Valid final sentinel request
  h.input.write('{"jsonrpc":"2.0","id":5,"method":"ping"}\n')

  const frames = await h.waitForFrames(7)
  assert.equal(frames.length, 7)
  assert.deepEqual(frames.map(f => [f.id, f.error?.code ?? 'ok']), [
    [null, -32700],
    [null, -32600],
    [2, -32600],
    [null, -32600],
    [3, -32600],
    [4, -32602],
    [5, 'ok'],
  ])
  h.transport.close('test-done')
})

test('transport supports bidirectional sendRequest concurrent with in-flight incoming request', async () => {
  let elicitationResult = null
  const h = makeHarness({
    onMessage: async msg => {
      if (msg.method === 'tools/call') {
        elicitationResult = await h.transport.sendRequest('elicitation/create', {
          message: 'Approve?',
        }, { timeoutMs: 2000 })
        return { result: { approved: elicitationResult?.content?.approved === true } }
      }
      return { result: {} }
    },
  })

  // Send tools/call request; server will pause awaiting elicitation/create response
  h.input.write(JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: {} }) + '\n')

  const [serverReq] = await h.waitForFrames(1)
  assert.equal(serverReq.method, 'elicitation/create')
  assert.ok(typeof serverReq.id === 'string')

  // Reply to server->client request while tools/call is still suspended
  h.input.write(JSON.stringify({
    jsonrpc: '2.0',
    id: serverReq.id,
    result: { action: 'accept', content: { approved: true } },
  }) + '\n')

  const frames = await h.waitForFrames(2)
  assert.deepEqual(frames[1], {
    jsonrpc: '2.0',
    id: 10,
    result: { approved: true },
  })
  assert.equal(elicitationResult.action, 'accept')
  h.transport.close('test-done')
})

test('transport sendRequest handles timeout, abort, client RPC error, and closed transport', async () => {
  const h = makeHarness()

  // 1. Timeout (generic ERR_REQUEST_TIMEOUT by default, or caller-supplied timeoutCode)
  const timeoutPromise = h.transport.sendRequest('elicitation/create', { message: 't' }, { timeoutMs: 30 })
  await h.waitForFrames(1)
  await assert.rejects(timeoutPromise, err => err.code === 'ERR_REQUEST_TIMEOUT')

  const customTimeoutPromise = h.transport.sendRequest(
    'custom/method',
    { message: 't2' },
    { timeoutMs: 30, timeoutCode: 'ERR_CUSTOM_TIMEOUT' },
  )
  await h.waitForFrames(2)
  await assert.rejects(customTimeoutPromise, err => err.code === 'ERR_CUSTOM_TIMEOUT')

  // 2. AbortSignal
  const ac = new AbortController()
  const abortPromise = h.transport.sendRequest('elicitation/create', { message: 'a' }, { signal: ac.signal })
  await h.waitForFrames(3)
  ac.abort('cancelled')
  await assert.rejects(abortPromise, err => err.code === 'ABORT_ERR')

  // 3. Client RPC error
  const rpcErrPromise = h.transport.sendRequest('elicitation/create', { message: 'e' }, { timeoutMs: 2000 })
  const framesAfter3 = await h.waitForFrames(4)
  const req3 = framesAfter3[3]
  h.input.write(JSON.stringify({
    jsonrpc: '2.0',
    id: req3.id,
    error: { code: -32601, message: 'Unsupported' },
  }) + '\n')
  await assert.rejects(rpcErrPromise, err => err.code === -32601 && err.rpcError.code === -32601)

  // 4. In-flight server request rejects on EOF/close, and subsequent sendRequest fails immediately
  const eofPromise = h.transport.sendRequest('elicitation/create', { message: 'eof' }, { timeoutMs: 2000 })
  await h.waitForFrames(5)
  h.input.end()
  await assert.rejects(eofPromise, err => err.code === 'ERR_TRANSPORT_CLOSED')
  await assert.rejects(
    h.transport.sendRequest('elicitation/create', { message: 'after' }),
    err => err.code === 'ERR_TRANSPORT_CLOSED',
  )
})

test('transport handles EPIPE on output and pre-ended input cleanly', async () => {
  const h = makeHarness()
  const err = new Error('broken pipe')
  err.code = 'EPIPE'
  h.output.emit('error', err)
  assert.equal(h.transport.closed, true)
  assert.deepEqual(h.closes, ['epipe'])
  assert.equal(h.errors.length, 0)

  const preEnded = new PassThrough()
  preEnded.end()
  const closes = []
  createStdioTransport({
    input: preEnded,
    output: new PassThrough(),
    onClose: reason => closes.push(reason),
  })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(closes, ['eof'])
})

test('transport decodes split multi-byte UTF-8 Buffer chunks when input lacks setEncoding', async () => {
  const input = new EventEmitter()
  const output = new PassThrough()
  const received = []
  const closes = []

  createStdioTransport({
    input,
    output,
    onMessage: async msg => {
      received.push(msg)
      return { result: { text: msg.params.text } }
    },
    onClose: reason => closes.push(reason),
  })

  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'echo',
    params: { text: '鲸🐳' },
  }) + '\n'
  const fullBuf = Buffer.from(payload, 'utf8')
  const whaleEmojiOffset = fullBuf.indexOf(Buffer.from('🐳', 'utf8'))
  const whaleCharOffset = fullBuf.indexOf(Buffer.from('鲸', 'utf8'))
  assert.ok(whaleCharOffset >= 0 && whaleEmojiOffset > whaleCharOffset)

  // Split right inside 3-byte '鲸' and right inside 4-byte '🐳'
  const c1 = fullBuf.subarray(0, whaleCharOffset + 1)
  const c2 = fullBuf.subarray(whaleCharOffset + 1, whaleEmojiOffset + 2)
  const c3 = fullBuf.subarray(whaleEmojiOffset + 2)

  input.emit('data', c1)
  input.emit('data', c2)
  input.emit('data', c3)

  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(received.length, 1)
  assert.equal(received[0].params.text, '鲸🐳')
  assert.equal(received[0].params.text.includes('\uFFFD'), false)

  input.emit('end')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(closes, ['eof'])
})

test('transport enforces bounded eofGraceMs on both onInputEnd and abrupt onInputClose', async () => {
  // 1. Fast in-flight request finishes within eofGraceMs and flushes reply before close
  const fastInput = new PassThrough()
  const fastOutput = new PassThrough()
  const fastFrames = []
  const fastCloses = []
  let fastBuf = ''
  fastOutput.setEncoding('utf8')
  fastOutput.on('data', c => {
    fastBuf += c
    let nl = fastBuf.indexOf('\n')
    while (nl !== -1) {
      const line = fastBuf.slice(0, nl).trim()
      fastBuf = fastBuf.slice(nl + 1)
      if (line) fastFrames.push(JSON.parse(line))
      nl = fastBuf.indexOf('\n')
    }
  })

  createStdioTransport({
    input: fastInput,
    output: fastOutput,
    eofGraceMs: 500,
    onMessage: async () => {
      await new Promise(resolve => setTimeout(resolve, 15))
      return { result: { fast: true } }
    },
    onClose: reason => fastCloses.push(reason),
  })
  const tFast = Date.now()
  fastInput.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n')
  while (fastCloses.length === 0) {
    if (Date.now() - tFast > 1000) throw new Error('fast transport did not close')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(fastFrames.length, 1)
  assert.deepEqual(fastFrames[0].result, { fast: true })
  assert.deepEqual(fastCloses, ['eof'])
  assert.ok(Date.now() - tFast < 350, 'should close immediately once fast request drains')

  // 2. Hung request on onInputEnd closes after eofGraceMs
  const hungInput = new PassThrough()
  const hungCloses = []
  const hungTransport = createStdioTransport({
    input: hungInput,
    output: new PassThrough(),
    eofGraceMs: 60,
    onMessage: () => new Promise(() => {}),
    onClose: reason => hungCloses.push(reason),
  })
  const tHung = Date.now()
  hungInput.end(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'hang' }) + '\n')
  while (hungCloses.length === 0) {
    if (Date.now() - tHung > 1000) throw new Error('hung transport did not close on EOF')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(hungTransport.closed, true)
  assert.deepEqual(hungCloses, ['eof'])

  // 3. Abrupt input.destroy() (onInputClose without end) while request is in-flight also triggers bounded close
  const destroyInput = new PassThrough()
  const destroyCloses = []
  let started = false
  const destroyTransport = createStdioTransport({
    input: destroyInput,
    output: new PassThrough(),
    eofGraceMs: 60,
    onMessage: () => {
      started = true
      return new Promise(() => {})
    },
    onClose: reason => destroyCloses.push(reason),
  })
  destroyInput.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'hang' }) + '\n')
  while (!started) await new Promise(resolve => setTimeout(resolve, 5))
  const tDestroy = Date.now()
  destroyInput.destroy()
  while (destroyCloses.length === 0) {
    if (Date.now() - tDestroy > 1000) throw new Error('destroyed transport did not close')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(destroyTransport.closed, true)
  assert.deepEqual(destroyCloses, ['eof'])
})
