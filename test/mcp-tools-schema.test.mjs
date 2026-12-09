// Direct unit tests for src/mcp/tools.mjs: TOOL_SPECS/TOOL_DEFINITIONS + annotations,
// schema-driven validator, create_session / answer_pending hooks, write summaries, and
// linkTimeoutSignal timer cleanup without leaked handles.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  TOOL_DEFINITIONS,
  WRITE_TOOLS,
  isWriteTool,
  buildWriteSummary,
  getTool,
  validateToolArgs,
  jsonContent,
  textContent,
  toolErrorResult,
} from '../src/mcp/tools.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const TOOLS_URL = pathToFileURL(path.join(ROOT, 'src', 'mcp', 'tools.mjs')).href

test('TOOL_DEFINITIONS exposes all 8 tools with accurate readOnlyHint / destructiveHint annotations', () => {
  const names = TOOL_DEFINITIONS.map(d => d.name)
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

  const readOnlyExpected = ['list_sessions', 'read_session', 'list_pending', 'export_markdown', 'doctor']
  const writeExpected = ['create_session', 'send_prompt', 'answer_pending']
  assert.deepEqual([...WRITE_TOOLS].sort(), [...writeExpected].sort())

  for (const def of TOOL_DEFINITIONS) {
    assert.equal(typeof def.description, 'string')
    assert.equal(def.inputSchema?.type, 'object')
    assert.equal(typeof def.annotations?.readOnlyHint, 'boolean')
    assert.equal(typeof def.annotations?.destructiveHint, 'boolean')
    if (readOnlyExpected.includes(def.name)) {
      assert.equal(def.annotations.readOnlyHint, true, def.name)
      assert.equal(def.annotations.destructiveHint, false, def.name)
      assert.equal(isWriteTool(def.name), false, def.name)
    } else {
      assert.equal(def.annotations.readOnlyHint, false, def.name)
      assert.equal(def.annotations.destructiveHint, true, def.name)
      assert.equal(isWriteTool(def.name), true, def.name)
    }
    assert.ok(getTool(def.name))
  }
  assert.equal(getTool('does_not_exist'), undefined)
})

test('validateToolArgs enforces types, defaults, ranges, enums, additionalProperties, and required fields', () => {
  assert.throws(() => validateToolArgs('no_such_tool', {}), err => err.code === 'ERR_UNKNOWN_TOOL')
  assert.throws(() => validateToolArgs('list_sessions', null), err => err.code === 'ERR_INVALID_ARGUMENTS')
  assert.throws(() => validateToolArgs('list_sessions', []), err => err.code === 'ERR_INVALID_ARGUMENTS')
  assert.throws(() => validateToolArgs('list_sessions', 'str'), err => err.code === 'ERR_INVALID_ARGUMENTS')

  // Defaults and additionalProperties
  assert.deepEqual(validateToolArgs('list_sessions', {}), { includeSubagents: false })
  assert.throws(
    () => validateToolArgs('list_sessions', { extra: 1 }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /unexpected argument "extra"/.test(err.message),
  )
  assert.throws(
    () => validateToolArgs('list_sessions', { includeSubagents: 'yes' }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /boolean/.test(err.message),
  )

  // Required, minLength, integer range
  assert.throws(
    () => validateToolArgs('read_session', {}),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /sessionId is required/.test(err.message),
  )
  assert.throws(
    () => validateToolArgs('read_session', { sessionId: '   ' }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /non-empty string/.test(err.message),
  )
  assert.throws(
    () => validateToolArgs('read_session', { sessionId: 's1', maxMessages: 1.5 }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /integer/.test(err.message),
  )
  assert.throws(
    () => validateToolArgs('read_session', { sessionId: 's1', maxMessages: 0 }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && />= 1/.test(err.message),
  )
  assert.throws(
    () => validateToolArgs('read_session', { sessionId: 's1', timeoutMs: 99999 }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /<= 60000/.test(err.message),
  )
  assert.deepEqual(validateToolArgs('read_session', { sessionId: 's1' }), {
    sessionId: 's1',
    maxMessages: 50,
    includeTools: true,
    timeoutMs: 10000,
  })

  // Enum validation
  assert.throws(
    () => validateToolArgs('send_prompt', { sessionId: 's1', text: 'hi', mode: 'invalid' }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /must be one of: queue, steer/.test(err.message),
  )
  assert.deepEqual(validateToolArgs('send_prompt', { sessionId: 's1', text: 'hi' }), {
    sessionId: 's1',
    text: 'hi',
    mode: 'queue',
    wait: false,
    cancelOnTimeout: false,
    pendingBehavior: 'return',
  })
})

test('create_session and answer_pending enforce mutual exclusion / oneOf hooks', () => {
  assert.deepEqual(validateToolArgs('create_session', {}), {})
  assert.deepEqual(validateToolArgs('create_session', { cwd: '/repo' }), { cwd: '/repo' })
  assert.deepEqual(validateToolArgs('create_session', { workspaceId: 'ws-1' }), { workspaceId: 'ws-1' })
  assert.throws(
    () => validateToolArgs('create_session', { cwd: '/repo', workspaceId: 'ws-1' }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /both cwd and workspaceId/.test(err.message),
  )

  // answer_pending requires exactly one of decision, answers, kind
  assert.throws(
    () => validateToolArgs('answer_pending', { sessionId: 's1', requestId: 'r1' }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /exactly one of/.test(err.message),
  )
  assert.throws(
    () => validateToolArgs('answer_pending', { sessionId: 's1', requestId: 'r1', decision: 'rejected', kind: 'next' }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /exactly one of/.test(err.message),
  )
  assert.throws(
    () => validateToolArgs('answer_pending', {
      sessionId: 's1',
      requestId: 'r1',
      answers: [],
    }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /at least 1/.test(err.message),
  )
  assert.throws(
    () => validateToolArgs('answer_pending', {
      sessionId: 's1',
      requestId: 'r1',
      answers: [{ id: 'q1', selected: [] }],
    }),
    err => err.code === 'ERR_INVALID_ARGUMENTS' && /at least 1/.test(err.message),
  )
  assert.deepEqual(
    validateToolArgs('answer_pending', {
      sessionId: 's1',
      requestId: 'r1',
      answers: [{ id: 'q1', selected: ['yes'] }],
    }),
    {
      sessionId: 's1',
      requestId: 'r1',
      answers: [{ id: 'q1', selected: ['yes'] }],
    },
  )
  assert.deepEqual(
    validateToolArgs('answer_pending', { sessionId: 's1', requestId: 'r1', kind: 'next' }),
    { sessionId: 's1', requestId: 'r1', kind: 'next' },
  )
})

test('buildWriteSummary and content helpers format outputs and strip terminal controls', () => {
  const s1 = buildWriteSummary('send_prompt', {
    sessionId: 's1\x1b[31m',
    mode: 'steer',
    text: 'line1\x1b]2;evil\x07\nline2',
    wait: true,
  })
  assert.equal(s1.includes('\x1b'), false)
  assert.equal(s1.includes('\x07'), false)
  assert.equal(s1.includes('\n'), false)
  assert.match(s1, /\[wait=true\]/)

  assert.match(buildWriteSummary('create_session', { workspaceId: 'w1' }), /workspace "w1"/)
  assert.match(buildWriteSummary('answer_pending', { sessionId: 's1', requestId: 'r1', decision: 'allowed-once' }), /allowed-once/)
  assert.match(buildWriteSummary('custom_tool', {}), /Execute write tool "custom_tool"/)

  assert.deepEqual(jsonContent({ ok: true }), { content: [{ type: 'text', text: '{\n  "ok": true\n}' }] })
  assert.deepEqual(textContent('hi'), { content: [{ type: 'text', text: 'hi' }] })
  const errRes = toolErrorResult('boom', 'ERR_BOOM', 'read_session', { extra: 1 })
  assert.equal(errRes.isError, true)
  assert.equal(JSON.parse(errRes.content[0].text).code, 'ERR_BOOM')
})

test('read_session and export_markdown clear linkTimeoutSignal timers on both success and failure without leaking', async () => {
  // Verify timeout error mapping for read_session
  const readTool = getTool('read_session')
  await assert.rejects(
    () => readTool.execute(
      { sessionId: 's-timeout', maxMessages: 10, includeTools: true, timeoutMs: 100 },
      {
        client: {
          async *watchSession(id, opts) {
            await new Promise((_, reject) => {
              opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true })
            })
          },
        },
      },
    ),
    err => err.code === 'ERR_READ_TIMEOUT',
  )

  // Spawn an isolated Node process that runs export_markdown (15s timer) and read_session (10s timer)
  // on both success and error paths and then lets the event loop drain naturally without process.exit().
  // If any ref'd timer leaked, the child process would stay alive for 10-15s instead of exiting immediately.
  const childScript = `
    import assert from 'node:assert/strict'
    import { getTool } from ${JSON.stringify(TOOLS_URL)}

    const mockClient = {
      async exportMarkdown() { return '# ok' },
      async *watchSession() {
        yield { kind: 'snapshot', cursor: 1, hasMore: false, header: {}, events: [] }
      },
      async rpc(method) {
        if (method === 'session/page') return { records: [], hasMore: false }
        return { running: false, queue: [], pendingInput: [] }
      },
    }
    const failClient = {
      async exportMarkdown() { throw new Error('export boom') },
      async *watchSession() { throw new Error('watch boom') },
    }

    await getTool('export_markdown').execute({ sessionId: 's1', includeTools: false, maxMessages: 100 }, { client: mockClient })
    await assert.rejects(() => getTool('export_markdown').execute({ sessionId: 's1', includeTools: false, maxMessages: 100 }, { client: failClient }), /export boom/)
    await getTool('read_session').execute({ sessionId: 's1', maxMessages: 10, includeTools: true, timeoutMs: 10000 }, { client: mockClient })
    await getTool('read_session').execute({ sessionId: 's1', beforeSeq: 5, maxMessages: 10, includeTools: true, timeoutMs: 10000 }, { client: mockClient })
    await assert.rejects(() => getTool('read_session').execute({ sessionId: 's1', maxMessages: 10, includeTools: true, timeoutMs: 10000 }, { client: failClient }), /watch boom/)
  `

  const startedAt = Date.now()
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    const guard = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error('Child process hung (leaked ref timer). stderr: ' + stderr))
    }, 5000)
    child.once('error', err => { clearTimeout(guard); reject(err) })
    child.once('close', code => {
      clearTimeout(guard)
      if (code !== 0) reject(new Error(`Child exited ${code}: ${stderr}`))
      else resolve(code)
    })
  })
  assert.equal(exitCode, 0)
  assert.ok(Date.now() - startedAt < 5000)
})
