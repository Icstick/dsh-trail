import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { createMcpServer } from '../src/mcp/server.mjs'
import { buildWriteSummary } from '../src/mcp/confirm.mjs'

function createMockClient(overrides = {}) {
  const calls = []
  let closed = false
  return {
    calls,
    get closed() { return closed },
    base: 'http://127.0.0.1:3080',
    async connect() {
      calls.push({ method: 'connect' })
      if (overrides.connect) return overrides.connect()
    },
    async listSessions(opts) {
      calls.push({ method: 'listSessions', opts })
      if (overrides.listSessions) return overrides.listSessions(opts)
      return [
        {
          sessionId: 's-1',
          running: false,
          cwd: 'D:/repo',
          origin: 'user',
          updatedAt: 1700000000000,
          projections: { values: { title: 'Session One' } },
        },
      ]
    },
    watchSession(sessionId, opts) {
      calls.push({ method: 'watchSession', sessionId, opts })
      if (overrides.watchSession) return overrides.watchSession(sessionId, opts)
      return (async function* () {
        yield {
          kind: 'snapshot',
          type: 'snapshot',
          sessionId,
          cursor: 3,
          hasMore: false,
          header: { id: sessionId, cwd: 'D:/repo' },
          projections: { title: 'Snapshot Title' },
          events: [
            { seq: 1, type: 'user/message', data: { text: 'hello' } },
            { seq: 2, type: 'tool/call', data: { name: 'read_file' } },
            { seq: 3, type: 'assistant/message', data: { text: 'done' } },
          ],
        }
        yield { kind: 'event', type: 'turn/end', seq: 4, data: {} }
      })()
    },
    async rpc(method, args, signal) {
      calls.push({ method: 'rpc', rpcMethod: method, args })
      if (overrides.rpc) return overrides.rpc(method, args, signal)
      if (method === 'session/state') {
        return { running: false, queue: [], pendingInput: [] }
      }
      if (method === 'session/page') {
        return {
          records: [
            { event: { seq: 1, type: 'user/message', data: { text: 'older' } } },
            { event: { seq: 2, type: 'tool/error', data: { error: 'boom' } } },
          ],
          hasMore: true,
        }
      }
      throw new Error('Unexpected rpc: ' + method)
    },
    async listPending(sessionId, opts) {
      calls.push({ method: 'listPending', sessionId, opts })
      if (overrides.listPending) return overrides.listPending(sessionId, opts)
      return [{ id: 'ev-1', kind: 'approval', sessionId, title: 'Run tool' }]
    },
    async exportMarkdown(sessionId, opts) {
      calls.push({ method: 'exportMarkdown', sessionId, opts })
      if (overrides.exportMarkdown) return overrides.exportMarkdown(sessionId, opts)
      return '# Exported ' + sessionId + '\n'
    },
    async createSession(opts) {
      calls.push({ method: 'createSession', opts })
      if (overrides.createSession) return overrides.createSession(opts)
      return { sessionId: 's-new', cwd: opts?.cwd ?? 'D:/default' }
    },
    async sendPrompt(sessionId, text, opts) {
      calls.push({ method: 'sendPrompt', sessionId, text, opts })
      if (overrides.sendPrompt) return overrides.sendPrompt(sessionId, text, opts)
      return { accepted: true, requestId: 'req-1' }
    },
    async promptAndWait(sessionId, text, opts) {
      calls.push({ method: 'promptAndWait', sessionId, text, opts })
      if (overrides.promptAndWait) return overrides.promptAndWait(sessionId, text, opts)
      return { sessionId, requestId: 'req-2', status: 'completed', text: 'Final reply', turn: 1 }
    },
    async respondPending(sessionId, requestId, payload, opts) {
      calls.push({ method: 'respondPending', sessionId, requestId, payload, opts })
      if (overrides.respondPending) return overrides.respondPending(sessionId, requestId, payload, opts)
      return { ok: true, sessionId, requestId, clientId: 'c-1', outcome: { kind: 'result' }, result: { settled: true } }
    },
    async close() {
      closed = true
      calls.push({ method: 'close' })
    },
  }
}

function createServerHarness(options = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const frames = []
  const pending = new Map()
  let nextId = 1
  let buf = ''
  let serverRequestHandler = options.onServerRequest ?? null

  output.setEncoding('utf8')
  output.on('data', chunk => {
    buf += chunk
    let nl = buf.indexOf('\n')
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) {
        nl = buf.indexOf('\n')
        continue
      }
      const msg = JSON.parse(line)
      frames.push(msg)
      if (msg.id !== undefined && msg.id !== null && (Object.hasOwn(msg, 'result') || Object.hasOwn(msg, 'error'))) {
        const p = pending.get(msg.id)
        if (p) {
          pending.delete(msg.id)
          p.resolve(msg)
        }
      } else if (msg.id !== undefined && typeof msg.method === 'string' && serverRequestHandler) {
        Promise.resolve(serverRequestHandler(msg)).then(reply => {
          if (!reply || reply.noReply) return
          if ('error' in reply) {
            input.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: reply.error }) + '\n')
          } else {
            input.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: reply.result }) + '\n')
          }
        })
      }
      nl = buf.indexOf('\n')
    }
  })

  const server = createMcpServer({
    input,
    output,
    config: options.config ?? { mcpPermission: 'read-only' },
    client: options.client,
    createClient: options.createClient,
    doctorDeps: options.doctorDeps,
    runDoctor: options.runDoctor,
    confirmWrite: options.confirmWrite,
    elicitationTimeoutMs: options.elicitationTimeoutMs ?? 5000,
  })

  const rpcRaw = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('Timed out waiting for response to ' + method))
    }, 3000)
    timer.unref?.()
    pending.set(id, {
      resolve: msg => { clearTimeout(timer); resolve(msg) },
    })
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }) + '\n')
  })

  const notify = (method, params) => {
    input.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }) + '\n')
  }

  const init = async ({ capabilities = {}, protocolVersion = '2025-06-18' } = {}) => {
    const res = await rpcRaw('initialize', {
      protocolVersion,
      capabilities,
      clientInfo: { name: 'unit-test', version: '1.0.0' },
    })
    assert.ok(res.result, 'initialize must succeed')
    notify('notifications/initialized')
    return res.result
  }

  const setServerRequestHandler = fn => {
    serverRequestHandler = fn
  }

  return { server, input, output, frames, rpcRaw, notify, init, setServerRequestHandler }
}

test('server enforces initialize lifecycle, ping, version negotiation, and error codes', async () => {
  const client = createMockClient()
  const h = createServerHarness({ client })

  // ping works before initialize
  const pingPre = await h.rpcRaw('ping')
  assert.deepEqual(pingPre.result, {})

  // tools/list and tools/call fail with -32002 before initialize
  const preList = await h.rpcRaw('tools/list')
  assert.equal(preList.error.code, -32002)
  const preCall = await h.rpcRaw('tools/call', { name: 'doctor', arguments: {} })
  assert.equal(preCall.error.code, -32002)

  // Unsupported protocol version falls back to 2025-06-18
  const initRes = await h.init({ protocolVersion: '1999-01-01' })
  assert.equal(initRes.protocolVersion, '2025-06-18')
  assert.equal(initRes.serverInfo.name, 'dsh-trail')
  assert.deepEqual(initRes.capabilities, { tools: { listChanged: false } })

  // Unknown method -> -32601
  const unknownMethod = await h.rpcRaw('resources/list')
  assert.equal(unknownMethod.error.code, -32601)

  // Malformed tools/call -> -32602
  const badToolCall = await h.rpcRaw('tools/call', { name: 'list_sessions', arguments: 'bad' })
  assert.equal(badToolCall.error.code, -32602)
  const unknownTool = await h.rpcRaw('tools/call', { name: 'nope', arguments: {} })
  assert.equal(unknownTool.error.code, -32602)

  // tools/list returns all 8 tools with strict additionalProperties: false schemas
  const listRes = await h.rpcRaw('tools/list')
  const names = listRes.result.tools.map(t => t.name)
  assert.deepEqual(names, [
    'list_sessions',
    'read_session',
    'list_pending',
    'export_markdown',
    'doctor',
    'create_session',
    'send_prompt',
    'answer_pending',
  ])
  for (const tool of listRes.result.tools) {
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name)
    assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', `${tool.name} needs readOnlyHint`)
    assert.equal(typeof tool.annotations?.destructiveHint, 'boolean', `${tool.name} needs destructiveHint`)
  }
  const byName = new Map(listRes.result.tools.map(t => [t.name, t]))
  for (const ro of ['list_sessions', 'read_session', 'list_pending', 'export_markdown', 'doctor']) {
    assert.deepEqual(byName.get(ro).annotations, { readOnlyHint: true, destructiveHint: false }, ro)
  }
  for (const rw of ['create_session', 'send_prompt', 'answer_pending']) {
    assert.deepEqual(byName.get(rw).annotations, { readOnlyHint: false, destructiveHint: true }, rw)
  }

  await h.server.close()
  assert.equal(client.closed, true)
})

test('read-only tools execute cleanly, validate args, and handle snapshot break/page/timeout/offline doctor', async () => {
  let streamCleanedUp = false
  let doctorCalls = []
  let watchOpts = []
  const client = createMockClient({
    watchSession(sessionId, opts) {
      watchOpts.push({ sessionId, assistantStream: opts?.assistantStream })
      if (sessionId === 's-empty') {
        return (async function* () {})()
      }
      if (sessionId === 's-hang') {
        return {
          [Symbol.asyncIterator]() {
            return {
              next() {
                return new Promise((_, reject) => {
                  const sig = opts?.signal
                  if (!sig) return
                  if (sig.aborted) {
                    streamCleanedUp = true
                    reject(sig.reason)
                    return
                  }
                  sig.addEventListener('abort', () => {
                    streamCleanedUp = true
                    reject(sig.reason)
                  }, { once: true })
                })
              },
              return() { streamCleanedUp = true; return Promise.resolve({ done: true }) },
            }
          },
        }
      }
      return (async function* () {
        try {
          yield {
            kind: 'snapshot',
            type: 'snapshot',
            sessionId,
            cursor: 3,
            hasMore: false,
            header: { id: sessionId, cwd: 'D:/repo' },
            projections: { title: 'Snap Title' },
            events: [
              { seq: 1, type: 'user/message', data: { text: 'hi' } },
              { seq: 2, type: 'tool/call', data: { name: 'exec' } },
              { seq: 3, type: 'tool/error', data: { error: 'err' } },
            ],
          }
          yield { kind: 'event', type: 'turn/end', seq: 4, data: {} }
        } finally {
          streamCleanedUp = true
        }
      })()
    },
  })

  const h = createServerHarness({
    client,
    doctorDeps: { hostName: 'local', cacheDirFlag: '/tmp/cache' },
    runDoctor: async (argv, deps) => {
      doctorCalls.push({ argv, deps })
      // Verify doctor stdout sink never leaks to MCP transport output
      deps.stdout.write('IGNORED_BY_MEM_SINK\n')
      return { exitCode: 0, report: { summary: { ok: 3, warn: 0, fail: 0 }, checks: [] } }
    },
  })
  await h.init()

  // 1. doctor runs offline BEFORE any connect()
  const docRes = await h.rpcRaw('tools/call', {
    name: 'doctor',
    arguments: { verbose: true },
  })
  assert.equal(docRes.result.isError, undefined)
  const docJson = JSON.parse(docRes.result.content[0].text)
  assert.equal(docJson.exitCode, 0)
  assert.equal(client.calls.some(c => c.method === 'connect'), false)
  assert.ok(doctorCalls[0].argv.includes('--json'))
  assert.ok(doctorCalls[0].argv.includes('--verbose'))
  assert.ok(doctorCalls[0].argv.includes('--host'))

  // 2. list_sessions
  const lsRes = await h.rpcRaw('tools/call', { name: 'list_sessions', arguments: { includeSubagents: true } })
  const lsJson = JSON.parse(lsRes.result.content[0].text)
  assert.equal(lsJson.count, 1)
  assert.equal(lsJson.sessions[0].title, 'Session One')

  // 3. read_session snapshot + break cleanup + tool filtering
  streamCleanedUp = false
  const rsRes = await h.rpcRaw('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-1', includeTools: false },
  })
  const rsJson = JSON.parse(rsRes.result.content[0].text)
  assert.equal(rsJson.mode, 'snapshot')
  assert.equal(rsJson.events.length, 1)
  assert.equal(rsJson.events[0].type, 'user/message')
  assert.equal(streamCleanedUp, true, 'watchSession generator must be closed on break')
  assert.equal(watchOpts[0].assistantStream, true, 'read_session must pass assistantStream: true for DSH Host wire compatibility')

  // 4. read_session beforeSeq uses session/page
  const pageRes = await h.rpcRaw('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-1', beforeSeq: 10, includeTools: false },
  })
  const pageJson = JSON.parse(pageRes.result.content[0].text)
  assert.equal(pageJson.mode, 'page')
  assert.equal(pageJson.hasMore, true)
  assert.equal(pageJson.events.length, 1)

  // 5. read_session empty snapshot -> ERR_NO_SNAPSHOT
  const noSnapRes = await h.rpcRaw('tools/call', { name: 'read_session', arguments: { sessionId: 's-empty' } })
  assert.equal(noSnapRes.result.isError, true)
  assert.equal(JSON.parse(noSnapRes.result.content[0].text).code, 'ERR_NO_SNAPSHOT')

  // 6. read_session timeout on hung stream -> ERR_READ_TIMEOUT
  const timeoutRes = await h.rpcRaw('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-hang', timeoutMs: 100 },
  })
  assert.equal(timeoutRes.result.isError, true)
  assert.equal(JSON.parse(timeoutRes.result.content[0].text).code, 'ERR_READ_TIMEOUT')

  // 7. list_pending + export_markdown
  const lpRes = await h.rpcRaw('tools/call', { name: 'list_pending', arguments: { sessionId: 's-1' } })
  assert.equal(JSON.parse(lpRes.result.content[0].text).count, 1)

  const expRes = await h.rpcRaw('tools/call', {
    name: 'export_markdown',
    arguments: { sessionId: 's-1', includeTools: true },
  })
  assert.equal(expRes.result.content[0].text, '# Exported s-1\n')

  // 7b. export_markdown must clear its 15s timeout timer; a leaked ref'd
  // Timeout keeps the process (and this test file) alive long after the call.
  const countTimeouts = () => process.getActiveResourcesInfo().filter(kind => kind === 'Timeout').length
  const timeoutsBefore = countTimeouts()
  const sw = process.hrtime.bigint()
  const expFast = await h.rpcRaw('tools/call', { name: 'export_markdown', arguments: { sessionId: 's-1' } })
  const expElapsedMs = Number(process.hrtime.bigint() - sw) / 1e6
  assert.equal(expFast.result.content[0].text, '# Exported s-1\n')
  assert.equal(countTimeouts(), timeoutsBefore, 'export_markdown leaked a ref\'d Timeout handle')
  assert.ok(expElapsedMs < 5000, `export_markdown call took ${expElapsedMs.toFixed(0)}ms`)

  // 8. Validation errors return isError: true
  const badArgRes = await h.rpcRaw('tools/call', {
    name: 'read_session',
    arguments: { sessionId: '   ', extraField: 1 },
  })
  assert.equal(badArgRes.result.isError, true)
  assert.equal(JSON.parse(badArgRes.result.content[0].text).code, 'ERR_INVALID_ARGUMENTS')

  await h.server.close()
})

test('write tools in read-only mode enforce validation before elicitation and elicitation before connect', async () => {
  const client = createMockClient()
  let elicitationCount = 0
  const h = createServerHarness({
    client,
    config: { mcpPermission: 'read-only' },
    elicitationTimeoutMs: 60,
  })
  await h.init({ capabilities: {} }) // NO elicitation capability

  // 1. Invalid args fail BEFORE authorization or connect
  const invalidPrompt = await h.rpcRaw('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-1', text: '   ' },
  })
  assert.equal(invalidPrompt.result.isError, true)
  assert.equal(JSON.parse(invalidPrompt.result.content[0].text).code, 'ERR_INVALID_ARGUMENTS')
  assert.equal(client.calls.length, 0)

  // 2. Missing elicitation capability rejects BEFORE connect with allow-prompt-and-readwrite hint
  const noElicit = await h.rpcRaw('tools/call', {
    name: 'create_session',
    arguments: { cwd: 'D:/proj' },
  })
  assert.equal(noElicit.result.isError, true)
  const noElicitBody = JSON.parse(noElicit.result.content[0].text)
  assert.equal(noElicitBody.code, 'ERR_WRITE_DENIED_NO_ELICITATION')
  assert.match(noElicitBody.error, /allow-prompt-and-readwrite/)
  assert.equal(client.calls.length, 0)

  await h.server.close()

  // Now initialize WITH elicitation capability and test all elicitation outcomes
  const client2 = createMockClient()
  const h2 = createServerHarness({
    client: client2,
    config: { mcpPermission: 'read-only' },
    elicitationTimeoutMs: 60,
  })
  await h2.init({ capabilities: { elicitation: { form: {} } } })

  // Decline
  h2.setServerRequestHandler(() => {
    elicitationCount += 1
    return { result: { action: 'decline' } }
  })
  const declined = await h2.rpcRaw('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-1', text: 'hi' },
  })
  assert.equal(declined.result.isError, true)
  assert.equal(JSON.parse(declined.result.content[0].text).code, 'ERR_WRITE_DENIED_DECLINED')
  assert.equal(client2.calls.length, 0)

  // Cancel
  h2.setServerRequestHandler(() => ({ result: { action: 'cancel' } }))
  const cancelled = await h2.rpcRaw('tools/call', {
    name: 'create_session',
    arguments: {},
  })
  assert.equal(JSON.parse(cancelled.result.content[0].text).code, 'ERR_WRITE_DENIED_CANCELLED')
  assert.equal(client2.calls.length, 0)

  // Accept but approved=false (unchecked checkbox)
  h2.setServerRequestHandler(() => ({ result: { action: 'accept', content: { approved: false } } }))
  const unchecked = await h2.rpcRaw('tools/call', {
    name: 'answer_pending',
    arguments: { sessionId: 's-1', requestId: 'ev-1', decision: 'allowed-once' },
  })
  assert.equal(JSON.parse(unchecked.result.content[0].text).code, 'ERR_WRITE_DENIED_UNCHECKED')
  assert.equal(client2.calls.length, 0)

  // Client -32601 unsupported
  h2.setServerRequestHandler(() => ({ error: { code: -32601, message: 'Method not found' } }))
  const rpcUnsupported = await h2.rpcRaw('tools/call', {
    name: 'create_session',
    arguments: {},
  })
  assert.equal(JSON.parse(rpcUnsupported.result.content[0].text).code, 'ERR_WRITE_DENIED_NO_ELICITATION')

  // Timeout
  h2.setServerRequestHandler(() => ({ noReply: true }))
  const timedOut = await h2.rpcRaw('tools/call', {
    name: 'create_session',
    arguments: {},
  })
  assert.equal(JSON.parse(timedOut.result.content[0].text).code, 'ERR_WRITE_DENIED_TIMEOUT')

  // Accept with approved: true -> executes!
  h2.setServerRequestHandler(req => {
    assert.equal(req.method, 'elicitation/create')
    assert.equal(req.params.requestedSchema.properties.approved.type, 'boolean')
    return { result: { action: 'accept', content: { approved: true } } }
  })
  const approvedCreate = await h2.rpcRaw('tools/call', {
    name: 'create_session',
    arguments: { workspaceId: 'ws-1' },
  })
  assert.equal(approvedCreate.result.isError, undefined)
  assert.equal(JSON.parse(approvedCreate.result.content[0].text).sessionId, 's-new')

  const approvedPromptWait = await h2.rpcRaw('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-new', text: 'run', wait: true, mode: 'steer' },
  })
  assert.equal(approvedPromptWait.result.isError, undefined)
  const promptBody = JSON.parse(approvedPromptWait.result.content[0].text)
  assert.equal(promptBody.waited, true)
  assert.equal(promptBody.status, 'completed')

  const approvedAnswer = await h2.rpcRaw('tools/call', {
    name: 'answer_pending',
    arguments: {
      sessionId: 's-new',
      requestId: 'q-1',
      answers: [{ id: 'q1', selected: ['yes'] }],
    },
  })
  assert.equal(approvedAnswer.result.isError, undefined)
  assert.ok(elicitationCount >= 1)

  await h2.server.close()
})

test('allow-prompt-and-readwrite bypasses elicitation, confirmWrite hook works, and summary strips controls', async () => {
  const cleanSummary = buildWriteSummary('send_prompt', {
    sessionId: 's\x1b[31m-1',
    text: 'hello\x1b]2;evil\x07world',
    mode: 'queue',
  })
  assert.equal(cleanSummary.includes('\x1b'), false)
  assert.equal(cleanSummary.includes('\x07'), false)

  // allow-prompt-and-readwrite skips elicitation even when capabilities are empty
  const client = createMockClient()
  let sawServerReq = false
  const h = createServerHarness({
    client,
    config: { mcpPermission: 'allow-prompt-and-readwrite' },
    onServerRequest: () => { sawServerReq = true; return { noReply: true } },
  })
  await h.init({ capabilities: {} })
  const res = await h.rpcRaw('tools/call', {
    name: 'create_session',
    arguments: { cwd: 'D:/ok' },
  })
  assert.equal(res.result.isError, undefined)
  assert.equal(sawServerReq, false)

  // answer_pending mutual exclusion
  const badAnswer = await h.rpcRaw('tools/call', {
    name: 'answer_pending',
    arguments: { sessionId: 's-1', requestId: 'r-1', decision: 'rejected', kind: 'next' },
  })
  assert.equal(badAnswer.result.isError, true)
  assert.equal(JSON.parse(badAnswer.result.content[0].text).code, 'ERR_INVALID_ARGUMENTS')

  // create_session mutual exclusion
  const badCreate = await h.rpcRaw('tools/call', {
    name: 'create_session',
    arguments: { cwd: 'a', workspaceId: 'b' },
  })
  assert.equal(badCreate.result.isError, true)
  assert.equal(JSON.parse(badCreate.result.content[0].text).code, 'ERR_INVALID_ARGUMENTS')

  await h.server.close()

  // confirmWrite test hook
  const clientHook = createMockClient()
  const hHook = createServerHarness({
    client: clientHook,
    config: { mcpPermission: 'read-only' },
    confirmWrite: async ({ toolName }) => toolName === 'create_session',
  })
  await hHook.init()
  const hookOk = await hHook.rpcRaw('tools/call', { name: 'create_session', arguments: {} })
  assert.equal(hookOk.result.isError, undefined)
  const hookDenied = await hHook.rpcRaw('tools/call', {
    name: 'send_prompt',
    arguments: { sessionId: 's-1', text: 'hi' },
  })
  assert.equal(hookDenied.result.isError, true)
  assert.equal(JSON.parse(hookDenied.result.content[0].text).code, 'ERR_WRITE_DENIED_DECLINED')
  await hHook.server.close()
})

test('lazy single-flight connect recovers after offline error and notifications/cancelled aborts tool call', async () => {
  let connectAttempts = 0
  let shouldFailConnect = true
  const client = createMockClient({
    async connect() {
      connectAttempts += 1
      if (shouldFailConnect) {
        const err = new Error('Host unreachable')
        err.code = 'ERR_HOST_OFFLINE'
        throw err
      }
    },
    async listSessions({ signal }) {
      if (connectAttempts === 1) return []
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    },
  })

  const h = createServerHarness({ client })
  await h.init()

  // Connect fails -> tool returns isError: true, server stays healthy
  const failRes = await h.rpcRaw('tools/call', { name: 'list_sessions', arguments: {} })
  assert.equal(failRes.result.isError, true)
  assert.equal(JSON.parse(failRes.result.content[0].text).code, 'ERR_HOST_OFFLINE')

  const pingStillOk = await h.rpcRaw('ping')
  assert.deepEqual(pingStillOk.result, {})

  // Subsequent connect succeeds -> retry works!
  shouldFailConnect = false
  const pendingCancelCall = h.rpcRaw('tools/call', { name: 'list_sessions', arguments: {} })
  await new Promise(resolve => setTimeout(resolve, 25))
  // Request ID of pendingCancelCall is 3 (1=init, 2=failRes, 3=ping, 4=pendingCancelCall)
  h.notify('notifications/cancelled', { requestId: 4, reason: 'user aborted' })
  const cancelledRes = await pendingCancelCall
  assert.equal(cancelledRes.result.isError, true)
  assert.match(JSON.parse(cancelledRes.result.content[0].text).error, /user aborted/)
  assert.equal(connectAttempts, 2)

  await h.server.close()
})

test('stdin EOF aborts hung in-flight read_session and closes server + client promptly', async () => {
  let watchAborted = false
  let watchStarted = false
  const client = createMockClient({
    watchSession(_sessionId, opts) {
      watchStarted = true
      return {
        [Symbol.asyncIterator]() {
          return {
            next() {
              return new Promise((_, reject) => {
                const sig = opts?.signal
                if (!sig) return
                if (sig.aborted) {
                  watchAborted = true
                  reject(sig.reason)
                  return
                }
                sig.addEventListener('abort', () => {
                  watchAborted = true
                  reject(sig.reason)
                }, { once: true })
              })
            },
            return() { return Promise.resolve({ done: true }) },
          }
        },
      }
    },
  })

  const h = createServerHarness({ client })
  await h.init()

  // Dispatch long-running read_session without awaiting reply
  h.input.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 50,
    method: 'tools/call',
    params: { name: 'read_session', arguments: { sessionId: 's-hang', timeoutMs: 30000 } },
  }) + '\n')

  const startWait = Date.now()
  while (!watchStarted) {
    if (Date.now() - startWait > 1000) throw new Error('watchSession did not start')
    await new Promise(resolve => setTimeout(resolve, 10))
  }

  const eofAt = Date.now()
  h.input.end()

  while (!h.server.closed || !client.closed || !watchAborted) {
    if (Date.now() - eofAt > 900) {
      throw new Error(`Expected prompt EOF close/abort (closed=${h.server.closed}, clientClosed=${client.closed}, watchAborted=${watchAborted})`)
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(h.server.closed, true)
  assert.equal(client.closed, true)
  assert.equal(watchAborted, true)
})

test('notifications/cancelled unblocks tools/call during pending ensureConnectedClient without breaking concurrent caller', async () => {
  let connectCalls = 0
  let resolveConnect
  const client = createMockClient({
    connect() {
      connectCalls += 1
      return new Promise(resolve => {
        resolveConnect = resolve
      })
    },
  })

  const h = createServerHarness({ client })
  await h.init() // id = 1

  // Start two concurrent tools/call requests while connect() is pending
  const req2Promise = h.rpcRaw('tools/call', { name: 'list_sessions', arguments: {} }) // id = 2
  const req3Promise = h.rpcRaw('tools/call', { name: 'list_sessions', arguments: {} }) // id = 3

  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(connectCalls, 1)

  // Cancel only #2 while connect() is still pending
  h.notify('notifications/cancelled', { requestId: 2, reason: 'abort pending connect' })

  const res2 = await Promise.race([
    req2Promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('#2 stayed hung during pending connect()')), 500)),
  ])
  assert.equal(res2.result.isError, true)
  const err2 = JSON.parse(res2.result.content[0].text)
  assert.equal(err2.code, 'ABORT_ERR')
  assert.match(err2.error, /abort pending connect/)
  assert.equal(client.calls.filter(c => c.method === 'listSessions').length, 0)

  // Now resolve the shared connect() -> #3 must still complete cleanly
  resolveConnect()
  const res3 = await req3Promise
  assert.equal(res3.result.isError, undefined)
  assert.equal(JSON.parse(res3.result.content[0].text).count, 1)
  assert.equal(connectCalls, 1)

  await h.server.close()
})

test('Tier5 Finding 6: read_session with beforeSeq maps timeoutMs expiration to ERR_READ_TIMEOUT', async () => {
  const client = createMockClient({
    rpc(method, _args, signal) {
      if (method === 'session/page') {
        return new Promise((_resolve, reject) => {
          const abortErr = () => {
            const e = new Error('The operation was aborted')
            e.name = 'AbortError'
            e.code = 'ABORT_ERR'
            reject(e)
          }
          if (signal?.aborted) {
            abortErr()
            return
          }
          signal?.addEventListener('abort', abortErr, { once: true })
        })
      }
      return {}
    },
  })

  const h = createServerHarness({ client })
  await h.init()

  const res = await h.rpcRaw('tools/call', {
    name: 'read_session',
    arguments: { sessionId: 's-1', beforeSeq: 5, timeoutMs: 100 },
  })
  assert.equal(res.result.isError, true)
  const payload = JSON.parse(res.result.content[0].text)
  assert.equal(payload.code, 'ERR_READ_TIMEOUT')
  assert.match(payload.error, /Timed out reading page/)

  await h.server.close()
})

test('MCP server resets connection state on transport disconnect and auto-reconnects on next call', async () => {
  let connectCount = 0
  let dropNextList = true
  const client = createMockClient({
    async connect() {
      connectCount += 1
    },
    async listSessions() {
      if (dropNextList) {
        dropNextList = false
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      }
      return [{ sessionId: 's-reconnected', running: false, projections: { values: { title: 'Back Online' } } }]
    },
  })

  const h = createServerHarness({ client })
  await h.init()

  const first = await h.rpcRaw('tools/call', { name: 'list_sessions', arguments: {} })
  assert.equal(first.result.isError, true)
  assert.equal(JSON.parse(first.result.content[0].text).code, 'ECONNRESET')
  assert.equal(connectCount, 1)

  // Next tool call detects reset connection state and automatically reconnects!
  const second = await h.rpcRaw('tools/call', { name: 'list_sessions', arguments: {} })
  assert.equal(second.result.isError, undefined)
  const secondJson = JSON.parse(second.result.content[0].text)
  assert.equal(secondJson.sessions[0].sessionId, 's-reconnected')
  assert.equal(connectCount, 2)

  await h.server.close()
})
