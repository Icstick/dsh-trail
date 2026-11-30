import test from 'node:test'
import assert from 'node:assert/strict'
import * as api from '../src/api.mjs'
import { parseArgs, formatUsage, KNOWN_COMMANDS } from '../src/cli/args.mjs'
import { createPromptHistory } from '../src/ui/prompt-history.mjs'
import { abortableSleep } from '../src/connect/sleep.mjs'
import { cleanInline, normPath } from '../src/render/text-utils.mjs'

test('src/api.mjs exposes clean headless client and public module surfaces', async () => {
  for (const sym of [
    'createClient',
    'loadConfig',
    'saveUserPreferences',
    'createConnectionManager',
    'createRpc',
    'openStream',
    'followSession',
    'abortableSleep',
    'createSessionState',
    'createPending',
    'formatSessionMarkdown',
    'serve',
    'inspectServeStatus',
    'stopServeProcess',
    'openSession',
    'createTheme',
    'createKeymap',
    'createDetails',
    'createPromptHistory',
    'runDoctor',
  ]) {
    assert.equal(typeof api[sym], 'function', 'missing export: ' + sym)
  }

  let closed = false
  let inited = false
  const rpcCalls = []
  const mockConn = {
    base: 'http://127.0.0.1:3080',
    authority: '127.0.0.1:3080',
    cookie: 'c=1',
    async init() { inited = true },
    async checkStatus() { return { status: 'connected', base: this.base } },
    async rpc(method, args) {
      rpcCalls.push({ method, args })
      if (method === 'session/list') {
        return {
          items: [
            { sessionId: 's1', origin: 'user' },
            { sessionId: 'sub1', origin: 'subagent' },
          ],
        }
      }
      if (method === 'session/create') return { sessionId: 's-new' }
      if (method === 'session/prompt') return { accepted: true }
      return {}
    },
    async *replayFollow({ signal }) {
      yield {
        type: 'snapshot',
        header: { id: 's1', cwd: 'D:/proj' },
        projections: { values: { title: 'API 导出测试' } },
        cursor: 1,
        hasMore: false,
        records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
      }
      if (signal?.aborted) return
    },
    close() { closed = true },
  }

  const client = api.createClient({ connectionManager: mockConn })
  const st = await client.connect()
  assert.equal(inited, true)
  assert.equal(st.status, 'connected')

  const sessions = await client.listSessions()
  assert.deepEqual(sessions.map(s => s.sessionId), ['s1'])
  const allSessions = await client.listSessions({ includeSubagents: true })
  assert.equal(allSessions.length, 2)

  const created = await client.createSession({ cwd: 'D:/ws' })
  assert.equal(created.sessionId, 's-new')

  await client.sendPrompt('s1', 'hello world', { mode: 'steer' })
  const promptCall = rpcCalls.find(c => c.method === 'session/prompt')
  assert.equal(promptCall.args.request.mode, 'steer')
  assert.equal(promptCall.args.request.content[0].text, 'hello world')

  const md = await client.exportMarkdown('s1')
  assert.match(md, /# API 导出测试/)
  assert.match(md, /## 用户/)

  client.close()
  assert.equal(closed, true)
})

test('cli/args.mjs parses flags, positional commands, -- separator, and formats usage', () => {
  const parsed = parseArgs(['send', 's1', 'hi', '--steer', '--out=out.md', '--', '--literal'])
  assert.deepEqual(parsed.positional, ['send', 's1', 'hi', '--literal'])
  assert.equal(parsed.hasFlag('--steer'), true)
  assert.equal(parsed.flag('--out'), 'out.md')
  assert.ok(KNOWN_COMMANDS.has('export') && KNOWN_COMMANDS.has('send'))

  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
  assert.throws(() => parseArgs(['--json=1']), /布尔参数/)
  assert.throws(() => parseArgs(['--host']), /缺少值/)

  const lines = formatUsage('0.2.0', 'http://127.0.0.1:3080\x1b[31m')
  assert.ok(lines.some(l => l.includes('dsh-trail 0.2.0')))
  assert.ok(lines.some(l => l.includes('当前 Host：http://127.0.0.1:3080') && !l.includes('\x1b[')))
})

test('createPromptHistory deduplicates consecutive items, preserves draft, and respects max limit', () => {
  const hist = createPromptHistory({ max: 2 })
  assert.equal(hist.prev('draft'), null)
  hist.record('   ')
  hist.record('first')
  hist.record('first')
  hist.record('second')
  hist.record('third')
  assert.deepEqual(hist.entries(), ['second', 'third'])

  assert.equal(hist.prev('my draft'), 'third')
  assert.equal(hist.prev('third'), 'second')
  assert.equal(hist.prev('second'), null)
  assert.equal(hist.next(), 'third')
  assert.equal(hist.next(), 'my draft')
  assert.equal(hist.next(), null)
})

test('abortableSleep resolves immediately on aborted signal and wakes early on abort()', async () => {
  const preAborted = new AbortController()
  preAborted.abort()
  await abortableSleep(5000, preAborted.signal)

  const ac = new AbortController()
  const t0 = Date.now()
  setTimeout(() => ac.abort(), 15)
  await abortableSleep(5000, ac.signal)
  assert.ok(Date.now() - t0 < 1000)

  await abortableSleep(5)
})

test('text-utils cleanInline and normPath normalize control sequences and paths', () => {
  assert.equal(cleanInline('  hi\x1b[31m\r\n  world  '), 'hi world')
  assert.equal(cleanInline('', 'fallback'), 'fallback')
  assert.equal(normPath('D:\\Work\\Proj///'), 'd:\\work\\proj')
})
