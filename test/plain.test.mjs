// Offline unit tests for src/cli/plain.mjs: stdout injection, UT-SEC-03 split-chunk
// control stripping, DSH_TRAIL_SECONDS precedence & timer cleanup, background folding, copy.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlain } from '../src/cli/plain.mjs'
import { visibleWidth } from '../src/ui/width.mjs'

function makeStdout() {
  const chunks = []
  return {
    chunks,
    text: () => chunks.join(''),
    write(chunk) { chunks.push(String(chunk)); return true },
  }
}

test('plain.list writes through stdout, sanitizes BASE and sessionId, and aligns CJK columns', async () => {
  const stdout = makeStdout()
  const plain = createPlain({
    rpc: async () => ({
      items: [
        { sessionId: '测试会话\u001b[31m-1', running: true, projections: { values: { title: '任务\u001b]0;evil\u0007A' } } },
        { sessionId: 'ascii-session-2', running: false, projections: { values: { title: 'Task B' } } },
      ],
    }),
    BASE: 'http://127.0.0.1:3080\u001b[2J',
    cookie: 'c',
    followSession: async function* () {},
    stdout,
  })
  await plain.list()
  const out = stdout.text()
  assert.equal(out.includes('\u001b'), false)
  assert.equal(out.includes('\u0007'), false)
  const lines = out.trimEnd().split('\n')
  assert.match(lines[0], /2 sessions on http:\/\/127\.0\.0\.1:3080/)
  assert.equal(visibleWidth(lines[1].split('●')[0]), visibleWidth(lines[2].split('  ')[1] ? '  ' + lines[2].trimStart().slice(0, 46) : ''))
  // Both rows have 2-space indent + 46-col id column before running indicator
  assert.equal(visibleWidth(lines[1].slice(0, lines[1].indexOf('●'))), 48)
})

test('plain.list hides subagent Sessions, says how many, and --all lists them', async () => {
  const items = [
    { sessionId: 'session-real', running: true, cwd: 'D:/a', projections: { values: { title: 'Real task' } } },
    {
      sessionId: 'abc123', origin: 'subagent', parentSessionId: 'session-real', cwd: 'D:/a',
      projections: { values: { title: 'Child task' } },
    },
  ]
  const make = () => {
    const stdout = makeStdout()
    const plain = createPlain({
      rpc: async () => ({ items }),
      BASE: 'http://127.0.0.1:3080',
      cookie: 'c',
      followSession: async function* () {},
      stdout,
    })
    return { plain, stdout }
  }

  // Default view: subagents out, plus a line saying where they went.
  const hidden = make()
  await hidden.plain.list()
  const hiddenOut = hidden.stdout.text()
  const hiddenLines = hiddenOut.trimEnd().split('\n')
  assert.match(hiddenLines[0], /1 sessions on/)
  assert.equal(hiddenOut.includes('Child task'), false)
  assert.ok(hiddenOut.includes('另有 1 条子代理会话（--all 查看）'), hiddenOut)
  // No workspace stream in this fixture: the archived set is unknown, and the
  // list says so instead of quietly printing archived rows as live ones.
  assert.ok(hiddenOut.includes('归档状态未知'), hiddenOut)

  // --all as an argv array (what argv parsing hands over) ...
  const shown = make()
  await shown.plain.list(['--all'])
  assert.match(shown.stdout.text(), /2 sessions on/)
  assert.ok(shown.stdout.text().includes('Child task'))
  assert.equal(shown.stdout.text().includes('另有'), false)

  // ... and as an options object (what main passes once hasFlag has read it).
  const viaFlag = make()
  await viaFlag.plain.list({ all: true })
  assert.match(viaFlag.stdout.text(), /2 sessions on/)
  assert.ok(viaFlag.stdout.text().includes('Child task'))
})

test('plain.list drops archived Sessions when the workspace stream names them', async () => {
  const stdout = makeStdout()
  const items = [
    { sessionId: 's-live', running: true, cwd: 'D:/a', projections: { values: { title: 'Live task' } } },
    { sessionId: 's-archived', running: false, cwd: 'D:/a', projections: { values: { title: 'Archived task' } } },
  ]
  const plain = createPlain({
    rpc: async () => ({ items }),
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c',
    followSession: async function* () {},
    openStream: async function* () {
      yield { type: 'baseline', value: { items: [], archivedSessionIds: ['s-archived'], pinnedSessionIds: [] } }
    },
    stdout,
  })
  await plain.list()
  const out = stdout.text()
  assert.equal(out.includes('Archived task'), false, out)
  assert.ok(out.includes('Live task'), out)
  assert.ok(out.includes('另有 1 条归档会话'), out)
  assert.equal(out.includes('归档状态未知'), false, out)
})

test('plain.tail strips split-chunk OSC/CSI sequences across assistant-stream text-delta (UT-SEC-03)', async () => {
  const stdout = makeStdout()
  const plain = createPlain({
    rpc: async () => ({}),
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c',
    authority: 'host.local:3080',
    stdout,
    followSession: async function* ({ authority }) {
      assert.equal(authority, 'host.local:3080')
      yield { type: 'snapshot', cursor: 1, hasMore: false, records: [] }
      yield { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1' } }
      // Split OSC (\x1b]0;bad\x07) and CSI (\x1b[2J) across chunk boundaries
      yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: '前\x1b' } } }
      yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: ']0;title\x07中\x1b[' } } }
      yield { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: '2J后' } } }
      yield { type: 'assistant-stream', frame: { type: 'end', attemptId: 'a1' } }
    },
  })
  await plain.tail(['session-1'])
  const out = stdout.text()
  assert.equal(out.includes('\u001b'), false)
  assert.equal(out.includes('\u0007'), false)
  assert.ok(out.includes('前中后\n'))
})

test('plain.tail folds [work-state] and [acp:observation] without ❯ while keeping real user turns', async () => {
  const stdout = makeStdout()
  const plain = createPlain({
    rpc: async () => ({}),
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c',
    stdout,
    followSession: async function* () {
      yield {
        type: 'snapshot',
        cursor: 3,
        hasMore: false,
        records: [
          {
            event: {
              seq: 1,
              type: 'user/message',
              data: { role: 'user', content: [{ type: 'text', text: '真实用户输入' }] },
            },
          },
          {
            event: {
              seq: 2,
              type: 'agent/inbox/spliced',
              data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 完成任务' }] }] },
            },
          },
        ],
      }
      yield {
        type: 'event',
        event: {
          seq: 4,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ content: [{ type: 'text', text: '[acp:observation | id=obs_123456] 观察内容' }] }] },
        },
      }
      yield {
        type: 'event',
        event: {
          seq: 5,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ content: [{ type: 'text', text: '插话内容' }] }] },
        },
      }
    },
  })
  await plain.tail(['s1'])
  const out = stdout.text()
  // Real user turn printed once (no double print)
  assert.equal(out.match(/❯ 真实用户输入/g)?.length, 1)
  assert.equal(out.match(/❯ 插话内容/g)?.length, 1)
  // Background events folded without ❯
  assert.ok(out.includes('└ 状态快照'))
  assert.ok(out.includes('└ 观测'))
  assert.equal(out.includes('❯ [work-state]'), false)
  assert.equal(out.includes('❯ [acp:observation'), false)
})

test('plain.tail honours DSH_TRAIL_SECONDS over DSH_TUI_SECONDS and aborts on timer', async () => {
  const stdout = makeStdout()
  let aborted = false
  const plain = createPlain({
    rpc: async () => ({}),
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c',
    stdout,
    env: { DSH_TRAIL_SECONDS: '0.02', DSH_TUI_SECONDS: '60' },
    followSession: async function* ({ signal }) {
      await new Promise(resolve => {
        signal.addEventListener('abort', () => { aborted = true; resolve() }, { once: true })
      })
    },
  })
  await plain.tail(['s1'])
  assert.equal(aborted, true)
})

test('plain.copy forwards authority, selects seq/latest, sanitizes output, and reports cleanly when missing', async () => {
  const stdout = makeStdout()
  let abortedInCopy = false
  let seenAuth = null
  const plain = createPlain({
    rpc: async () => ({}),
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c',
    authority: 'auth.example:3080',
    stdout,
    followSession: async function* ({ authority, signal }) {
      seenAuth = authority
      signal.addEventListener('abort', () => { abortedInCopy = true }, { once: true })
      yield {
        type: 'snapshot',
        cursor: 2,
        hasMore: false,
        records: [
          { event: { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '第一条\u001b[31m红字\u001b[0m' }] } } } },
          { event: { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '最新一条\u001b]0;bad\u0007' }] } } } },
        ],
      }
    },
  })

  await plain.copy(['s1', '1'])
  assert.equal(seenAuth, 'auth.example:3080')
  assert.equal(abortedInCopy, true)
  assert.equal(stdout.text(), '第一条红字\n')

  // Missing seq reports cleanly to stdout instead of throwing
  stdout.chunks.length = 0
  await plain.copy(['s1', '999'])
  assert.match(stdout.text(), /no event with seq 999/)

  // Empty stream (no snapshot) reports cleanly to stdout
  const emptyStdout = makeStdout()
  const emptyPlain = createPlain({
    rpc: async () => ({}),
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c',
    stdout: emptyStdout,
    followSession: async function* () {},
  })
  await emptyPlain.copy(['s-empty'])
  assert.match(emptyStdout.text(), /no snapshot received/)
})

test('plain supports list --json, tail --json, exportSession (stdout & file), and send (--steer / --json)', async () => {
  const stdout = makeStdout()
  const prompts = []
  const written = []
  const plain = createPlain({
    rpc: async (method, args) => {
      if (method === 'session/list') {
        return {
          items: [
            { sessionId: 's1', running: true, cwd: 'D:/proj', updatedAt: 1000, projections: { values: { title: 'Task 1' } } },
          ],
        }
      }
      if (method === 'session/prompt') {
        prompts.push(args)
        return { accepted: true }
      }
      return {}
    },
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c',
    stdout,
    followSession: async function* () {
      yield {
        type: 'snapshot',
        header: { id: 's1', cwd: 'D:/proj', title: '导出测试' },
        cursor: 2,
        hasMore: false,
        records: [
          { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hello' }] } } },
          { event: { seq: 2, type: 'tool/call', data: { name: 'run', arguments: '{}' } } },
          { event: { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'world' }] } } } },
        ],
      }
    },
  })

  await plain.list({ json: true })
  const listObj = JSON.parse(stdout.text())
  assert.equal(listObj.count, 1)
  assert.equal(listObj.items[0].sessionId, 's1')

  stdout.chunks.length = 0
  await plain.tail(['s1'], { json: true })
  const ndjson = JSON.parse(stdout.text().trim())
  assert.equal(ndjson.type, 'snapshot')

  stdout.chunks.length = 0
  await plain.exportSession(['s1'], { includeTools: true })
  assert.match(stdout.text(), /# 导出测试/)
  assert.match(stdout.text(), /工具调用 `run`/)

  stdout.chunks.length = 0
  await plain.exportSession(['s1'], { out: 'out.md', writeFile: (p, md) => written.push({ p, md }) })
  assert.equal(written.length, 1)
  assert.match(stdout.text(), /exported .*out\.md/)

  stdout.chunks.length = 0
  await plain.exportSession(['s1'], { format: 'json', includeTools: true })
  const exportedJson = JSON.parse(stdout.text())
  assert.equal(exportedJson.sessionId, 's1')
  assert.equal(exportedJson.counts.toolCalls, 1)

  stdout.chunks.length = 0
  await plain.exportSession(['s1'], { out: 'out.html', writeFile: (p, html) => written.push({ p, html }) })
  assert.ok(written[1].html.startsWith('<!DOCTYPE html>'))

  stdout.chunks.length = 0
  await plain.send(['s1', 'check', 'status'], { steer: true, json: true })
  assert.equal(prompts[0].request.mode, 'steer')
  assert.equal(prompts[0].request.content[0].text, 'check status')
  assert.equal(JSON.parse(stdout.text()).mode, 'steer')
})
