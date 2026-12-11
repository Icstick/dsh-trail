import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSession } from '../src/ui/session-view.mjs'
import { clearGitBranchCache, refreshGitBranch } from '../src/ui/status-bar.mjs'
import { clearGitStatusCache, refreshGitStatusSummary } from '../src/ui/session-metrics.mjs'
import { SPIN_FRAMES } from '../src/ui/spin.mjs'
import { stripAnsi } from '../src/ui/width.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createTheme } from '../src/ui/theme.mjs'

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

// Real time: a settle deadline is a timer, and setImmediate rounds never advance one.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const createFakeTty = (columns = 100, rows = 30) => {
  const chunks = []
  const stream = {
    isTTY: true,
    columns,
    rows,
    chunks,
    write(chunk) { chunks.push(String(chunk)); return true },
    get text() { return chunks.join('') },
    clear() { chunks.length = 0 },
  }
  const input = new EventEmitter()
  input.isTTY = true
  input.rawModes = []
  input.paused = 0
  input.resumed = 0
  input.encodings = []
  input.setRawMode = v => { input.rawModes.push(Boolean(v)) }
  input.resume = () => { input.resumed += 1 }
  input.pause = () => { input.paused += 1 }
  input.setEncoding = enc => { input.encodings.push(enc) }
  return { stream, input }
}

const baseMocks = ({
  eventsFrames = [{ type: 'ready', clientId: 'client-1' }],
  snapshotRecords = [],
  hasMore = false,
  rpcHandler = async () => ({}),
} = {}) => {
  const calls = { follow: [], openStream: [], rpc: [] }
  const followSession = async function* (opts) {
    calls.follow.push(opts)
    yield {
      type: 'snapshot',
      header: { id: opts.sessionId, title: '测试会话' },
      cursor: snapshotRecords.length,
      hasMore,
      records: snapshotRecords.map(e => ({ event: e })),
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  const openStream = async function* (opts) {
    calls.openStream.push(opts)
    if (opts.endpoint === '$events') {
      for (const f of eventsFrames) yield f
    } else if (opts.endpoint === 'workspace/follow') {
      yield { type: 'baseline', value: { items: [], archivedSessionIds: [], pinnedSessionIds: [] } }
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  const rpc = async (method, args) => {
    calls.rpc.push({ method, args })
    return rpcHandler(method, args)
  }
  return { calls, followSession, openStream, rpc }
}

test('openSession rejects missing sessionId or non-TTY stream', async () => {
  await assert.rejects(
    () => openSession({ sessionId: '', stream: { isTTY: true } }),
    /sessionId/,
  )
  await assert.rejects(
    () => openSession({ sessionId: 's1', stream: { isTTY: false } }),
    /real terminal/,
  )
})

test('openSession forwards authority, colorMode=none, sidepanelWorkState=false, and cleans up on Ctrl+D / SIGINT / SIGTERM / /quit', async () => {
  const sigintBefore = process.listenerCount('SIGINT')
  const sigtermBefore = process.listenerCount('SIGTERM')

  for (const exitMode of ['ctrl+d', '/quit', 'SIGINT', 'SIGTERM']) {
    const { stream, input } = createFakeTty(140, 36)
    const mocks = baseMocks({
      snapshotRecords: [
        {
          seq: 1,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: ship m-tui-5b' }] }] },
        },
        {
          seq: 2,
          type: 'user/message',
          data: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
        },
      ],
    })
    const done = openSession({
      sessionId: 'session-1',
      BASE: 'http://127.0.0.1:2830',
      cookie: 'c=1',
      authority: '127.0.0.1:3080',
      rpc: mocks.rpc,
      config: { theme: 'midnight', colorMode: 'none', sidepanelWorkState: false, details: {} },
      followSession: mocks.followSession,
      openStream: mocks.openStream,
      digest: '离线期间有 2 条新事件',
      stream,
      input,
    })

    await flush()
    // Authority forwarded to followSession, startWorkspaces, startEvents
    assert.equal(mocks.calls.follow[0].authority, '127.0.0.1:3080')
    assert.equal(mocks.calls.openStream.length, 2)
    for (const opt of mocks.calls.openStream) assert.equal(opt.authority, '127.0.0.1:3080')

    // colorMode: 'none' -> zero SGR m sequences
    assert.equal(/\x1b\[[0-9;]*m/.test(stream.text), false, `${exitMode}: colorMode none emits zero SGR`)
    // sidepanelWorkState: false -> hides 当前进展 section
    const plain = stripAnsi(stream.text)
    assert.equal(plain.includes('当前进展'), false)
    assert.ok(plain.includes('离线期间有 2 条新事件'), 'digest shown via toast')

    if (exitMode === 'ctrl+d') {
      input.emit('data', '\u0004')
    } else if (exitMode === '/quit') {
      input.emit('data', '/quit\r')
    } else {
      process.emit(exitMode)
    }

    await done
    assert.equal(process.listenerCount('SIGINT'), sigintBefore, `${exitMode}: SIGINT cleaned up`)
    assert.equal(process.listenerCount('SIGTERM'), sigtermBefore, `${exitMode}: SIGTERM cleaned up`)
    assert.equal(input.listenerCount('data'), 0, `${exitMode}: stdin data listener cleaned up`)
    assert.equal(input.rawModes[0], true)
    assert.equal(input.rawModes[input.rawModes.length - 1], false)
    assert.ok(input.paused >= 1)
    assert.ok(stream.text.includes('\x1b[?1049l'), `${exitMode}: exited alternate screen`)
  }
})

test('openSession clears initialPromptTimer on early exit without sending RPC', async () => {
  const { stream, input } = createFakeTty(80, 24)
  const mocks = baseMocks()
  const done = openSession({
    sessionId: 'session-init',
    initialPrompt: 'do not send after quit',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()
  input.emit('data', '\u0004')
  await done
  await new Promise(resolve => setTimeout(resolve, 650))
  assert.equal(mocks.calls.rpc.some(c => c.method === 'session/prompt'), false)
})

test('layer stack integration: the last thing opened takes Esc -- completion, then list, then the card', async () => {
  const { stream, input } = createFakeTty(90, 30)
  const mocks = baseMocks({
    eventsFrames: [
      { type: 'ready', clientId: 'client-99' },
      {
        type: 'waterfall',
        eventId: 'ev-ask',
        agentId: 'session-1',
        event: 'approval/request',
        request: { toolName: 'write_file', reason: 'confirm' },
      },
    ],
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // Open list via /details, then type /mod to open completion above pending + list
  input.emit('data', '/details\r')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('详细程度'))

  input.emit('data', '/mod')
  await new Promise(resolve => setTimeout(resolve, 60))
  await flush()
  assert.ok(stripAnsi(stream.text).includes('补全'))
  assert.ok(stripAnsi(stream.text).includes('[授权] write_file'))

  // Esc 1: closes completion only (not pending, not list)
  stream.clear()
  input.emit('data', '\u001b')
  await flush()
  const afterEsc1 = stripAnsi(stream.text)
  assert.equal(afterEsc1.includes('── 补全'), false, 'completion closed and not immediately refilled')
  assert.ok(afterEsc1.includes('[授权] write_file'), 'pending stays open')
  assert.ok(afterEsc1.includes('详细程度'), 'list stays open')

  // Esc 2: the list was opened *after* the card arrived, so the list is what the
  // next Esc belongs to. Fixed priority used to hand this Esc to the card and
  // transfer the approval to another client behind the reader's back.
  stream.clear()
  input.emit('data', '\u001b')
  await flush()
  assert.equal(mocks.calls.rpc.some(c => c.method === '$events/result'), false, 'list owns this Esc, not the card')
  assert.equal(stripAnsi(stream.text).includes('详细程度'), false, 'list closed')

  // Esc 3: with nothing above it, the card now takes the Esc (hand over to another client)
  stream.clear()
  input.emit('data', '\u001b')
  await flush()
  const settleCall = mocks.calls.rpc.find(c => c.method === '$events/result')
  assert.deepEqual(settleCall.args.outcome, { kind: 'next' })

  input.emit('data', '\u0004')
  await done
})

test('scroll to top triggers pane.loadOlder with wrapped measureAddedRows and clears toast on focus switch', async () => {
  const { stream, input } = createFakeTty(40, 12)
  const wideLine = '中文'.repeat(30) // 60 cols -> wraps to 2 rows at width 40
  const mocks = baseMocks({
    hasMore: true,
    snapshotRecords: [
      { seq: 10, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'recent' }] } },
    ],
    rpcHandler: async method => {
      if (method === 'session/page') {
        return {
          records: [
            { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: wideLine }] } } },
          ],
          hasMore: false,
        }
      }
      if (method === 'session/state') return { queue: [] }
      return {}
    },
  })

  const done = openSession({
    sessionId: 'session-1',
    secondId: 'session-2',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    digest: '仅属于格1的提示',
    stream,
    input,
  })
  await flush()

  // Switch focus to pane 2 -> clears pane 1's digest toast
  stream.clear()
  input.emit('data', '\u0002w')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('仅属于格1的提示'), false)

  // Switch back to pane 1 and press Home to scroll to top & trigger loadOlder
  input.emit('data', '\u0002w')
  await flush()
  input.emit('data', '\u001b[H')
  await flush()
  const pageCall = mocks.calls.rpc.find(c => c.method === 'session/page')
  assert.ok(pageCall, 'session/page called on scroll to top')
  assert.ok(stripAnsi(stream.text).includes('载入 1 条更早'))

  input.emit('data', '\u0004')
  await done
})

test('openSession executes burst-typed /details system full + Enter and /quit + Enter without stale completion clobber', async () => {
  const { stream, input } = createFakeTty(100, 30)
  const mocks = baseMocks({
    snapshotRecords: [
      {
        seq: 1,
        type: 'agent/inbox/spliced',
        data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: verify burst slash command' }] }] },
      },
      {
        seq: 2,
        type: 'user/message',
        data: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      },
    ],
  })

  const done = openSession({
    sessionId: 'session-burst',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none', details: { system: 'hidden' } },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  assert.equal(stripAnsi(stream.text).includes('verify burst slash command'), false, 'system initially hidden')

  stream.clear()
  for (const ch of '/details system full') input.emit('data', ch)
  input.emit('data', '\r')
  await flush()

  const afterDetails = stripAnsi(stream.text)
  assert.equal(afterDetails.includes('详细程度'), false, 'must NOT open /details list-layer from stale completion')
  assert.ok(afterDetails.includes('verify burst slash command'), 'details.system set to full reveals work-state')

  for (const ch of '/quit') input.emit('data', ch)
  input.emit('data', '\r')
  await done
})

test('openSession honors config.orientation = horizontal for split panes', async () => {
  const columns = 80
  const { stream, input } = createFakeTty(columns, 24)
  const mocks = baseMocks({
    snapshotRecords: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'pane msg' }] } },
    ],
  })

  const done = openSession({
    sessionId: 'session-1',
    secondId: 'session-2',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none', orientation: 'horizontal' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  const plain = stripAnsi(stream.text)
  assert.ok(plain.includes('\u2500'.repeat(columns)), 'horizontal split renders full-width horizontal rule')
  assert.equal(plain.includes(' \u2502 '), false, 'horizontal split must not render vertical pane divider')

  input.emit('data', '\u0004')
  await done
})

test('openSession supports @ directory drill-down and file insertion via Host fileReferences/list without premature submit', async () => {
  const { stream, input } = createFakeTty(100, 30)
  const prompts = []
  const fileCalls = []
  const mocks = baseMocks({
    rpcHandler: async (method, args) => {
      if (method === 'fileReferences/list') {
        fileCalls.push(args)
        if (args.query === 'src/') {
          return [{ path: 'src/app.mjs', kind: 'file' }]
        }
        return [
          { path: 'src', kind: 'directory' },
          { path: 'README.md', kind: 'file' },
        ]
      }
      if (method === 'session/prompt') {
        prompts.push(args)
        return { accepted: true }
      }
      if (method === 'session/state') return { queue: [] }
      return {}
    },
  })

  const done = openSession({
    sessionId: 'session-at',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // Type "看 @" -> opens @root completions via fileReferences/list
  input.emit('data', '看 @')
  await new Promise(resolve => setTimeout(resolve, 60))
  await flush()
  assert.ok(fileCalls.some(c => c.agentId === 'session-at' && c.query === ''))
  assert.ok(stripAnsi(stream.text).includes('src/'))

  // Enter on directory `src/` drills into `src/` WITHOUT submitting prompt!
  input.emit('data', '\r')
  await new Promise(resolve => setTimeout(resolve, 60))
  await flush()
  assert.equal(prompts.length, 0)
  assert.ok(fileCalls.some(c => c.query === 'src/'))
  assert.ok(stripAnsi(stream.text).includes('src/app.mjs'))

  // Down to `src/app.mjs` (index 1, after index 0 ./（引用此目录）), Enter inserts `@src/app.mjs ` without submitting
  input.emit('data', '\u001b[B\r')
  await flush()
  assert.equal(prompts.length, 0)
  assert.ok(stripAnsi(stream.text).includes('看 @src/app.mjs'))

  // Second Enter (completions closed) submits the completed prompt!
  input.emit('data', '\r')
  await flush()
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].request.content[0].text, '看 @src/app.mjs')

  input.emit('data', '\u0004')
  await done
})

test('openSession supports /home returning { action: "home" }, openSplitPicker, Tab chaining, /theme, prompt history, and bellOnPending', async () => {
  // 1. /home exits with { action: 'home' } and Tab chains command -> arg completion
  {
    const { stream, input } = createFakeTty(100, 30)
    const mocks = baseMocks()
    const done = openSession({
      sessionId: 'session-home-test',
      BASE: 'http://127.0.0.1:3080',
      cookie: 'c=1',
      rpc: mocks.rpc,
      config: { colorMode: 'truecolor' },
      followSession: mocks.followSession,
      openStream: mocks.openStream,
      stream,
      input,
    })
    await flush()

    // Type /th + Tab -> completes '/theme ' and shows 6 theme presets
    input.emit('data', '/th\t')
    await flush()
    assert.ok(stripAnsi(stream.text).includes('nord-mist'))

    // Pick first ('midnight') with Tab -> completes '/theme midnight', Enter executes live switch
    input.emit('data', '\t\r')
    await flush()
    assert.ok(stripAnsi(stream.text).includes('已切换主题：midnight'))

    // Send a message, then recall it with Alt+P
    input.emit('data', 'first prompt\r')
    await flush()
    input.emit('data', '\u001bp')
    await flush()
    assert.ok(stripAnsi(stream.text).includes('first prompt'))

    // Clear line and run /home
    input.emit('data', '\u0015/home\r')
    const outcome = await done
    assert.deepEqual(outcome, { action: 'home' })
  }

  // 2. Ctrl+B o opens split picker, picks 2nd session dynamically, and bellOnPending emits \x07
  {
    const { stream, input } = createFakeTty(100, 30)
    const mocks = baseMocks({
      eventsFrames: [
        { type: 'ready', clientId: 'client-1' },
        { type: 'waterfall', agentId: 'session-p1', eventId: 'ev-bell', event: 'approval/request', request: { toolName: 'run_shell', callId: 'c1' } },
      ],
      rpcHandler: async method => {
        if (method === 'session/list') {
          return {
            items: [
              { sessionId: 'session-p1', cwd: 'D:/a', updatedAt: 100, projections: { values: { title: '第一格' } } },
              { sessionId: 'session-p2', cwd: 'D:/b', updatedAt: 200, projections: { values: { title: '第二格' } } },
            ],
          }
        }
        return {}
      },
    })
    const done = openSession({
      sessionId: 'session-p1',
      BASE: 'http://127.0.0.1:3080',
      cookie: 'c=1',
      rpc: mocks.rpc,
      config: { colorMode: 'none', bellOnPending: true },
      followSession: mocks.followSession,
      openStream: mocks.openStream,
      stream,
      input,
    })
    await flush()
    assert.ok(stream.text.includes('\x07'), 'bellOnPending emits BEL on pending card')

    // Trigger Ctrl+B o to open split picker
    input.emit('data', '\u0002o')
    await flush()
    assert.ok(stripAnsi(stream.text).includes('选择分屏会话'))

    // Enter selects the top item ('第二格', sorted first before current) and opens split pane
    input.emit('data', '\r')
    await flush()
    const plain = stripAnsi(stream.text)
    assert.ok(plain.includes(' \u2502 '), 'split divider rendered after dynamic split')
    assert.ok(mocks.calls.follow.some(c => c.sessionId === 'session-p2'))

    input.emit('data', '\u0004')
    await done
  }
})

test('openSession integration: /find + F3 + session switch reset, Ctrl+B > / = / r, and /mascot mode', async () => {
  const { stream, input } = createFakeTty(110, 30)
  const mocks = baseMocks({
    snapshotRecords: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'first alpha keyword' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'second alpha match' }] } } },
    ],
    rpcHandler: async method => {
      if (method === 'session/list') {
        const baseTs = Date.now()
        return {
          items: [
            { sessionId: 'session-1', cwd: 'D:/a', updatedAt: baseTs - 2000, projections: { values: { title: '会话一' } } },
            { sessionId: 'session-2', cwd: 'D:/b', updatedAt: baseTs - 1000, projections: { values: { title: '会话二' } } },
            { sessionId: 'session-3', cwd: 'D:/c', updatedAt: baseTs + 5000, projections: { values: { title: '最近三' } } },
          ],
        }
      }
      return {}
    },
  })

  const done = openSession({
    sessionId: 'session-1',
    secondId: 'session-2',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'truecolor' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // 1. /find sets active search, Esc closes popup leaving search active, F3 jumps, second Esc clears
  input.emit('data', '/find alpha\r')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('搜索 "alpha"'))
  input.emit('data', '\u001b') // closes list popup
  await flush()
  assert.ok(stripAnsi(stream.text).includes('搜索 "alpha"'))

  stream.clear()
  input.emit('data', '\u001bOR') // F3 jumps to next match
  await flush()
  assert.ok(stripAnsi(stream.text).includes('命中'))

  // 2. Ctrl+B > adjusts split ratio and Ctrl+B = resets
  stream.clear()
  input.emit('data', '\u0002>')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('分屏比例 55% / 45%'))

  stream.clear()
  input.emit('data', '\u0002=')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('50% / 50%'))

  // 3. Ctrl+B r opens recent switcher, Enter switches focused pane and resets search
  stream.clear()
  input.emit('data', '\u0002r')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('最近会话'))
  stream.clear()
  input.emit('data', '\r')
  await flush()
  assert.ok(mocks.calls.follow.some(c => c.sessionId === 'session-3'))
  assert.equal(stripAnsi(stream.text).includes('搜索 "alpha"'), false, 'session switch resets search')

  // 4. /mascot working updates mascot mode cleanly
  stream.clear()
  input.emit('data', '/mascot working\r')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('认真干活'))

  input.emit('data', '\u0004')
  await done
})

test('regression F7-1: switching split-pane focus via Ctrl+B w clears ui.search from the previous session', async () => {
  const { stream, input } = createFakeTty(110, 30)
  const followSession = async function* (opts) {
    const text = opts.sessionId === 'session-1' ? 'needleAlpha in pane one' : 'unrelated pane two'
    yield {
      type: 'snapshot',
      header: { id: opts.sessionId, title: opts.sessionId },
      cursor: 1,
      hasMore: false,
      records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text }] } } }],
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  const mocks = baseMocks()
  const done = openSession({
    sessionId: 'session-1',
    secondId: 'session-2',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  input.emit('data', '/find needleAlpha\r')
  await flush()
  input.emit('data', '\u001b') // close list popup, search remains active on session-1
  await flush()
  assert.ok(stripAnsi(stream.text).includes('搜索 "needleAlpha"'))

  // Switch focus from session-1 to session-2 via Ctrl+B w
  stream.clear()
  input.emit('data', '\u0002w')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('搜索 "needleAlpha"'), false)

  input.emit('data', '\u0004')
  await done
})

test('regression F7-2: swapping split panes via Ctrl+B s clears ui.search and ui.selectedCodeBlock across sessions, while preserving search for same sessionId', async () => {
  // 1. Different sessions (session-1 vs session-2): Ctrl+B s clears ui.search and ui.selectedCodeBlock
  {
    const { stream, input } = createFakeTty(110, 30)
    const followSession = async function* (opts) {
      const text = opts.sessionId === 'session-1'
        ? 'needleAlpha\n\n```js\nconst s1 = 1\n```'
        : 'needleAlpha in pane two\n\n```py\nprint(2)\n```'
      yield {
        type: 'snapshot',
        header: { id: opts.sessionId, title: opts.sessionId },
        cursor: 1,
        hasMore: false,
        records: [{ event: { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } } }],
      }
      await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
    }
    const mocks = baseMocks()
    const done = openSession({
      sessionId: 'session-1',
      secondId: 'session-2',
      BASE: 'http://127.0.0.1:3080',
      cookie: 'c=1',
      rpc: mocks.rpc,
      config: { colorMode: 'none' },
      followSession,
      openStream: mocks.openStream,
      stream,
      input,
    })
    await flush()

    // Activate /find search and select a code block on session-1
    input.emit('data', '/find needleAlpha\r')
    await flush()
    input.emit('data', '\u001b') // Esc closes popup, search remains active
    await flush()
    input.emit('data', '\u001bc') // Alt+C selects code block #1 on session-1
    await flush()
    const beforePlain = stripAnsi(stream.text)
    assert.ok(beforePlain.includes('搜索 "needleAlpha"'))
    assert.ok(beforePlain.includes('[已选]'))

    // Swap panes via Ctrl+B s -> focus remains 0, now holding session-2.
    // Widening invalidates the row cache so the whole frame is repainted.
    stream.clear()
    stream.columns = 112
    input.emit('data', '\u0002s')
    await flush()
    const afterPlain = stripAnsi(stream.text)
    assert.ok(afterPlain.includes('session-2 [焦点]'))
    assert.equal(afterPlain.includes('搜索 "needleAlpha"'), false, 'Ctrl+B s clears search across sessions')
    assert.equal(afterPlain.includes('[已选]'), false, 'Ctrl+B s clears selectedCodeBlock across sessions')

    input.emit('data', '\u0004')
    await done
  }

  // 2. Same session in both panes (session-1 vs session-1): Ctrl+B s preserves ui.search
  {
    const { stream, input } = createFakeTty(110, 30)
    const followSession = async function* (opts) {
      yield {
        type: 'snapshot',
        header: { id: opts.sessionId, title: opts.sessionId },
        cursor: 1,
        hasMore: false,
        records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'needleSame' }] } } }],
      }
      await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
    }
    const mocks = baseMocks()
    const done = openSession({
      sessionId: 'session-1',
      secondId: 'session-1',
      BASE: 'http://127.0.0.1:3080',
      cookie: 'c=1',
      rpc: mocks.rpc,
      config: { colorMode: 'none' },
      followSession,
      openStream: mocks.openStream,
      stream,
      input,
    })
    await flush()

    input.emit('data', '/find needleSame\r')
    await flush()
    input.emit('data', '\u001b')
    await flush()
    assert.ok(stripAnsi(stream.text).includes('搜索 "needleSame"'))

    stream.clear()
    stream.columns = 112
    input.emit('data', '\u0002s')
    await flush()
    assert.ok(stripAnsi(stream.text).includes('搜索 "needleSame"'), 'Ctrl+B s preserves search when both panes watch same sessionId')

    input.emit('data', '\u0004')
    await done
  }
})

test('Tier5 Finding 5: openSession /mascot preview duo renders truecolor ANSI escapes within 40-col terminal width', async () => {
  const { stream, input } = createFakeTty(40, 30)
  const mocks = baseMocks()
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { theme: 'midnight', colorMode: 'truecolor' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()
  stream.clear()
  // Widening invalidates the screen's row cache, so the next frame is painted in full.
  stream.columns = 42

  input.emit('data', '/mascot preview duo\r')
  await flush()

  const rendered = stream.text
  assert.ok(stripAnsi(rendered).includes('看板娘预览'), 'preview header must render')
  assert.ok(rendered.includes('\x1b[38;2;'), 'preview sprite must include truecolor ANSI escapes')

  input.emit('data', '/quit\r')
  await done
})
test('theme = "auto" asks the terminal about its background and follows a light one', async () => {
  const { stream, input } = createFakeTty(90, 24)
  const mocks = baseMocks({
    snapshotRecords: [{
      seq: 1,
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: '背景是白色的' }] } },
    }],
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { theme: 'auto', colorMode: 'truecolor' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  // The terminal answers the OSC 11 query before the first frame is built.
  input.emit('data', '\u001b]11;rgb:ffff/ffff/ffff\u0007')
  await flush()

  const light = paletteOf(createTheme('paper-light', { capability: 'truecolor' }), 'truecolor').assistant
  const dark = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor').assistant
  assert.ok(stream.text.includes(light), 'light background picks the paper preset')
  assert.equal(stream.text.includes(dark), false)

  input.emit('data', '\u0004')
  await done
})

test('theme = "auto" keeps the dark default when the terminal says nothing', async () => {
  const { stream, input } = createFakeTty(90, 24)
  const mocks = baseMocks({
    snapshotRecords: [{
      seq: 1,
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: '沉默' }] } },
    }],
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { theme: 'auto', colorMode: 'truecolor' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  // Nothing answers; the probe has to time out before the first frame exists.
  await new Promise(resolve => setTimeout(resolve, 180))
  await flush()
  const dark = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor').assistant
  assert.ok(stream.text.includes(dark), 'no answer keeps midnight')
  input.emit('data', '\u0004')
  await done
})

test('openSession handles Kitty Esc/Alt+P and keeps split background spinner & OSC 9;4 active', async () => {
  const { stream, input } = createFakeTty(100, 26)
  let wakePane1 = null
  const pane1Queue = []
  const pushPane1 = frame => {
    pane1Queue.push(frame)
    wakePane1?.()
    wakePane1 = null
  }
  const mocks = baseMocks({
    snapshotRecords: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'pane 1 work' }] } },
    ],
  })
  const followSession = async function* (opts) {
    yield {
      type: 'snapshot',
      header: { id: opts.sessionId, title: '测试会话' },
      cursor: 1,
      hasMore: false,
      records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'pane 1 work' }] } } }],
    }
    if (opts.sessionId !== 'session-1') {
      await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
      return
    }
    while (!opts.signal.aborted) {
      if (pane1Queue.length > 0) {
        yield pane1Queue.shift()
        continue
      }
      await new Promise(resolve => {
        wakePane1 = resolve
        opts.signal.addEventListener('abort', resolve, { once: true })
      })
    }
  }

  const done = openSession({
    sessionId: 'session-1',
    secondId: 'session-2',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // Submit a prompt in pane 1 so prompt history is populated, then recall with Kitty Alt+P (112;3u)
  input.emit('data', 'first prompt\r')
  await flush()
  input.emit('data', '\u001b[112;3u')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('first prompt'), 'Kitty Alt+P recalls prompt history')
  input.emit('data', '\u0015') // Ctrl+U clear
  await flush()

  // Start pane 1 running, then switch focus to idle pane 2
  stream.clear()
  pushPane1({ type: 'event', event: { seq: 2, type: 'turn/started', data: {} } })
  await flush()
  assert.ok(stream.text.includes('\u001b]9;4;3\u0007'), 'OSC 9;4;3 emitted when pane 1 starts running')
  stream.clear()

  // Switch focus to pane 2 (idle)
  input.emit('data', '\u0002w')
  await flush()
  assert.equal(stream.text.includes('\u001b]9;4;0\u0007'), false, 'OSC 9;4 must stay active while background pane runs')

  // Wait >150ms for animation ticker to advance background pane's spinner
  stream.clear()
  await new Promise(resolve => setTimeout(resolve, 160))
  await flush()
  const plainAnim = stripAnsi(stream.text)
  assert.ok(SPIN_FRAMES.some(f => plainAnim.includes(f)), 'background pane spinner continues animating')

  // Kitty Esc (27u) clears search/steer cleanly
  input.emit('data', '/find pane\r')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('搜索 "pane"'))
  stream.clear()
  input.emit('data', '\u001b[27u')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('搜索 "pane"'), false, 'Kitty Esc clears search bar')

  input.emit('data', '\u0004')
  await done
})

test('openSession live switches /layout, /style, /events and updates config safely', async () => {
  const { stream, input } = createFakeTty(100, 26)
  const cfg = {
    colorMode: 'none',
    statusBarLayout: 'C',
    processStyle: 2,
    showSessionId: true,
    showBranch: true,
    showSparkline: true,
  }
  const mocks = baseMocks({
    snapshotRecords: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hello appearance' }] } },
    ],
  })

  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: cfg,
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  stream.clear()
  input.emit('data', '/layout B\r')
  await flush()
  assert.equal(cfg.statusBarLayout, 'B')
  assert.match(stripAnsi(stream.text), /已切换顶栏布局：B/)

  stream.clear()
  input.emit('data', '/layout id off\r')
  await flush()
  assert.equal(cfg.showSessionId, false)
  assert.match(stripAnsi(stream.text), /顶栏短 ID：关/)

  stream.clear()
  input.emit('data', '/layout branch off\r')
  await flush()
  assert.equal(cfg.showBranch, false)

  stream.clear()
  input.emit('data', '/layout spark off\r')
  await flush()
  assert.equal(cfg.showSparkline, false)

  stream.clear()
  input.emit('data', '/style 1\r')
  await flush()
  assert.equal(cfg.processStyle, 1)
  assert.match(stripAnsi(stream.text), /已切换过程风格：1/)

  stream.clear()
  input.emit('data', '/events 3\r')
  await flush()
  assert.equal(cfg.processStyle, 3)
  assert.match(stripAnsi(stream.text), /已切换过程风格：3/)

  // Invalid args do not corrupt config
  stream.clear()
  input.emit('data', '/layout invalid\r')
  await flush()
  assert.equal(cfg.statusBarLayout, 'B')
  assert.match(stripAnsi(stream.text), /用法：\/layout/)

  input.emit('data', '\u0004')
  await done
})

test('openSession initializes safeConfig.processStyle from runtime override for Ctrl+O before /style and gates local git lookup via isLocalHost/BASE', async () => {
  // 1. Runtime processStyle=1 overrides config.processStyle=2 for Ctrl+O before any /style command
  {
    const { stream, input } = createFakeTty(100, 26)
    const cfg = { colorMode: 'none', processStyle: 2 }
    const mocks = baseMocks({
      snapshotRecords: [
        { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'step thought' }, { type: 'text', text: 'done' }] } } },
        { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
        { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
      ],
    })
    const done = openSession({
      sessionId: 'session-style-override',
      BASE: 'http://127.0.0.1:3080',
      cookie: 'c=1',
      processStyle: 1,
      rpc: mocks.rpc,
      config: cfg,
      followSession: mocks.followSession,
      openStream: mocks.openStream,
      stream,
      input,
    })
    await flush()
    assert.equal(cfg.processStyle, 1)

    stream.clear()
    input.emit('data', '\x0f') // Ctrl+O before /style
    await flush()
    const plain = stripAnsi(stream.text)
    assert.ok(plain.includes('已切换思考块展开/收起'), 'Ctrl+O honored runtime processStyle=1 override')
    assert.equal(plain.includes('已切换步骤组折叠'), false)

    input.emit('data', '\u0004')
    await done
  }

  // 2. isLocalHost=false and remote BASE suppress local .git branch lookup, whereas local 127.0.0.1 shows it
  clearGitBranchCache()
  const root = mkdtempSync(join(tmpdir(), 'dsh-open-local-'))
  try {
    mkdirSync(join(root, '.git'), { recursive: true })
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/local-only-branch\n')

    const makeCwdMocks = () => ({
      followSession: async function* (opts) {
        yield {
          type: 'snapshot',
          header: { id: opts.sessionId, title: '分支检查', cwd: root },
          cursor: 0,
          hasMore: false,
          records: [],
        }
        await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
      },
      openStream: async function* (opts) {
        if (opts.endpoint === '$events') yield { type: 'ready', clientId: 'c1' }
        await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
      },
      rpc: async () => ({}),
    })

    // Pre-populate git branch cache asynchronously (render hot path is zero sync disk I/O)
    await refreshGitBranch(root)

    // Remote BASE -> suppresses local .git branch lookup even when cached
    {
      const { stream, input } = createFakeTty(120, 24)
      const mocks = makeCwdMocks()
      const done = openSession({
        sessionId: 'session-remote-base',
        BASE: 'https://remote.example:3080',
        cookie: 'c=1',
        rpc: mocks.rpc,
        config: { colorMode: 'none' },
        followSession: mocks.followSession,
        openStream: mocks.openStream,
        stream,
        input,
      })
      await flush()
      assert.equal(stripAnsi(stream.text).includes('local-only-branch'), false)
      input.emit('data', '\u0004')
      await done
    }

    // Explicit isLocalHost=false (e.g. SSH tunnel on 127.0.0.1) -> suppresses local .git branch lookup
    {
      const { stream, input } = createFakeTty(120, 24)
      const mocks = makeCwdMocks()
      const done = openSession({
        sessionId: 'session-ssh-tunnel',
        BASE: 'http://127.0.0.1:13080',
        isLocalHost: false,
        cookie: 'c=1',
        rpc: mocks.rpc,
        config: { colorMode: 'none' },
        followSession: mocks.followSession,
        openStream: mocks.openStream,
        stream,
        input,
      })
      await flush()
      assert.equal(stripAnsi(stream.text).includes('local-only-branch'), false)
      input.emit('data', '\u0004')
      await done
    }

    // Loopback BASE with default isLocalHost -> reads local .git branch
    {
      const { stream, input } = createFakeTty(120, 24)
      const mocks = makeCwdMocks()
      const done = openSession({
        sessionId: 'session-local-base',
        BASE: 'http://127.0.0.1:3080',
        cookie: 'c=1',
        rpc: mocks.rpc,
        config: { colorMode: 'none' },
        followSession: mocks.followSession,
        openStream: mocks.openStream,
        stream,
        input,
      })
      await flush()
      assert.ok(stripAnsi(stream.text).includes('local-only-branch'))
      input.emit('data', '\u0004')
      await done
    }
  } finally {
    await refreshGitStatusSummary(root).catch(() => {})
    clearGitBranchCache()
    clearGitStatusCache()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('openSession handles frozen, non-extensible, and non-writable config across all runtime appearance setters and split shortcuts', async () => {
  const runScenario = async ({ cfg, openOpts = {}, expectStyleUpdatedOnConfig = false }) => {
    const { stream, input } = createFakeTty(120, 28)
    const mocks = baseMocks({
      snapshotRecords: [
        { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'step thought' }, { type: 'text', text: 'done' }] } } },
        { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
        { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
      ],
    })

    const done = openSession({
      sessionId: 'session-1',
      secondId: 'session-2',
      BASE: 'http://127.0.0.1:3080',
      cookie: 'c=1',
      rpc: mocks.rpc,
      config: cfg,
      followSession: mocks.followSession,
      openStream: mocks.openStream,
      stream,
      input,
      ...openOpts,
    })
    await flush()

    // 1. /style 1 + Ctrl+O confirms active processStyle runtime state updates to 1
    stream.clear()
    input.emit('data', '/style 1\r')
    await flush()
    assert.match(stripAnsi(stream.text), /已切换过程风格：1/)
    assert.equal(cfg.processStyle, expectStyleUpdatedOnConfig ? 1 : 2)

    stream.clear()
    input.emit('data', '\x0f')
    await flush()
    assert.match(stripAnsi(stream.text), /已切换思考块展开\/收起/)

    // 2. /layout B
    stream.clear()
    input.emit('data', '/layout B\r')
    await flush()
    assert.match(stripAnsi(stream.text), /已切换顶栏布局：B/)
    assert.equal(cfg.statusBarLayout, undefined)

    // 3. /layout id off
    stream.clear()
    input.emit('data', '/layout id off\r')
    await flush()
    assert.match(stripAnsi(stream.text), /顶栏短 ID：关/)
    assert.equal(cfg.showSessionId, undefined)

    // 4. /layout branch off
    stream.clear()
    input.emit('data', '/layout branch off\r')
    await flush()
    assert.match(stripAnsi(stream.text), /顶栏目录\/分支：关/)
    assert.equal(cfg.showBranch, undefined)

    // 5. /layout spark off
    stream.clear()
    input.emit('data', '/layout spark off\r')
    await flush()
    assert.match(stripAnsi(stream.text), /速率微图：关/)
    assert.equal(cfg.showSparkline, undefined)

    // 6. /border on
    stream.clear()
    input.emit('data', '/border on\r')
    await flush()
    const borderPlain = stripAnsi(stream.text)
    assert.match(borderPlain, /外边框：开/)
    assert.ok(borderPlain.includes('╭'), 'outer border renders when /border on is active')
    assert.equal(cfg.outerBorder, undefined)

    // 7. /theme nord-mist
    stream.clear()
    input.emit('data', '/theme nord-mist\r')
    await flush()
    assert.match(stripAnsi(stream.text), /已切换主题：nord-mist/)
    assert.equal(cfg.theme, undefined)

    // 8. /artpack engineering
    stream.clear()
    input.emit('data', '/artpack engineering\r')
    await flush()
    assert.match(stripAnsi(stream.text), /已切换视觉风格：engineering/)
    assert.equal(cfg.artPack, undefined)

    // 9. /mascot working
    stream.clear()
    input.emit('data', '/mascot working\r')
    await flush()
    assert.match(stripAnsi(stream.text), /看板娘：认真干活/)
    assert.equal(cfg.mascotMode, undefined)

    // 10. Ctrl+B >
    stream.clear()
    input.emit('data', '\u0002>')
    await flush()
    assert.match(stripAnsi(stream.text), /分屏比例 55% \/ 45%/)
    assert.equal(cfg.splitRatio, undefined)

    // 11. Ctrl+B =
    stream.clear()
    input.emit('data', '\u0002=')
    await flush()
    assert.match(stripAnsi(stream.text), /分屏比例已重置为 50% \/ 50%/)
    assert.equal(cfg.splitRatio, undefined)

    input.emit('data', '\u0004')
    await done
  }

  // Case A: Object.freeze({ colorMode: 'none', processStyle: 2 })
  await runScenario({
    cfg: Object.freeze({ colorMode: 'none', processStyle: 2 }),
    openOpts: { processStyle: 1 },
    expectStyleUpdatedOnConfig: false,
  })

  // Case B: Object.preventExtensions({ processStyle: 2 })
  await runScenario({
    cfg: Object.preventExtensions({ processStyle: 2 }),
    openOpts: { colorMode: 'none', processStyle: 1 },
    expectStyleUpdatedOnConfig: true,
  })

  // Case C: Non-writable property descriptor on extensible config
  const nonWritableCfg = { colorMode: 'none' }
  Object.defineProperty(nonWritableCfg, 'processStyle', {
    value: 2,
    writable: false,
    enumerable: true,
    configurable: true,
  })
  const { stream, input } = createFakeTty(100, 26)
  const mocks = baseMocks()
  const done = openSession({
    sessionId: 'session-non-writable',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    processStyle: 1,
    rpc: mocks.rpc,
    config: nonWritableCfg,
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()
  stream.clear()
  input.emit('data', '/style 3\r')
  await flush()
  assert.match(stripAnsi(stream.text), /已切换过程风格：3/)
  assert.equal(nonWritableCfg.processStyle, 2)
  input.emit('data', '\u0004')
  await done
})

test('regression BUG-A2: openSession resets ui.anchor on setFocus (Ctrl+B w), swapPanes (Ctrl+B s), openInPane (Ctrl+B r), and Ctrl+B x', async () => {
  const { stream, input } = createFakeTty(110, 28)
  const followSession = async function* (opts) {
    const records = opts.sessionId === 'session-1'
      ? [
          { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'pane1-u1' }] } } },
          { event: { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'pane1-a2' }] } } } },
        ]
      : opts.sessionId === 'session-2'
        ? [
            { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'pane2-u1' }] } } },
            { event: { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'x.mjs' } } } },
            { event: { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } } },
          ]
        : [
            { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'pane3-u1' }] } } },
            { event: { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'pane3-a2' }] } } } },
          ]
    yield {
      type: 'snapshot',
      header: { id: opts.sessionId, title: opts.sessionId },
      cursor: records.length,
      hasMore: false,
      records,
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  const mocks = baseMocks({
    rpcHandler: async method => {
      if (method === 'session/list') {
        const now = Date.now()
        return {
          items: [
            { sessionId: 'session-3', cwd: 'D:/c', updatedAt: now + 5000, projections: { values: { title: '第三会话' } } },
            { sessionId: 'session-1', cwd: 'D:/a', updatedAt: now - 2000, projections: { values: { title: '第一会话' } } },
            { sessionId: 'session-2', cwd: 'D:/b', updatedAt: now - 1000, projections: { values: { title: '第二会话' } } },
          ],
        }
      }
      return {}
    },
  })

  const done = openSession({
    sessionId: 'session-1',
    secondId: 'session-2',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // Anchor e1 (user/message) in pane 1 via Ctrl+P twice (e2 -> e1)
  input.emit('data', '\u0010\u0010')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('选中 e1'))

  // Switch focus to pane 2 (Ctrl+B w): clears ui.anchor so Ctrl+O toggles pane 2's process group (e2) instead of failing on pane 2's e1 user/message
  stream.clear()
  input.emit('data', '\u0002w')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('\u25b8 \u258e'), false, 'Ctrl+B w clears ui.anchor')

  stream.clear()
  input.emit('data', '\x0f') // Ctrl+O
  await flush()
  assert.ok(stripAnsi(stream.text).includes('已切换步骤组折叠（e2）'), 'Ctrl+O targets pane 2 process group after focus change')

  // Set anchor to e1 in pane 2, then swap panes (Ctrl+B s) -> different sessionId clears ui.anchor
  input.emit('data', '\u0010\u0010')
  await flush()
  stream.clear()
  input.emit('data', '\u0002s')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('\u25b8 \u258e'), false, 'Ctrl+B s clears ui.anchor across different sessions')
  stream.clear()
  input.emit('data', '\u0010')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('选中 e2'), 'Ctrl+P after Ctrl+B s starts from newest unit e2 (anchor was null)')

  // Anchor is now e2; retarget focused pane via Ctrl+B r (openInPane) -> clears ui.anchor
  input.emit('data', '\u0002r')
  await flush()
  stream.clear()
  input.emit('data', '\r')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('\u25b8'), false, 'openInPane clears ui.anchor')
  stream.clear()
  input.emit('data', '\u0010')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('选中 e2'), 'Ctrl+P after openInPane starts from newest unit e2 (anchor was null)')

  // Anchor e1, then close focused pane (Ctrl+B x) -> clears ui.anchor
  input.emit('data', '\u0010')
  await flush()
  stream.clear()
  input.emit('data', '\u0002x')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('\u25b8 \u258e'), false, 'Ctrl+B x clears ui.anchor')
  stream.clear()
  input.emit('data', '\u0010')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('选中 e2'), 'Ctrl+P after Ctrl+B x starts from newest unit e2 (anchor was null)')

  input.emit('data', '\u0004')
  await done
})

test('regression BUG-A3: /theme and /artpack invalidate screen rowCache so full screen repaints even under colorMode=none', async () => {
  const { stream, input } = createFakeTty(100, 26)
  const mocks = baseMocks({
    snapshotRecords: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '静态正文行' }] } },
    ],
  })

  const done = openSession({
    sessionId: 'session-invalidate',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none', theme: 'midnight', artPack: 'atelier' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // Switching /theme under colorMode=none would leave row 1 cached unless screen.invalidate() runs
  stream.clear()
  input.emit('data', '/theme paper-light\r')
  await flush()
  assert.ok(stream.text.includes('\x1b[1;1H'), '/theme triggers full screen invalidation including row 1')

  stream.clear()
  input.emit('data', '/artpack engineering\r')
  await flush()
  assert.ok(stream.text.includes('\x1b[1;1H'), '/artpack triggers full screen invalidation including row 1')

  input.emit('data', '\u0004')
  await done
})

test('regression BUG-T3-2: Ctrl+B s clears ui.anchor even when both panes watch the same sessionId', async () => {
  const { stream, input } = createFakeTty(110, 26)
  const followSession = async function* (opts) {
    yield {
      type: 'snapshot',
      header: { id: opts.sessionId, title: opts.sessionId },
      cursor: 2,
      hasMore: false,
      records: [
        { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Question A' }] } } },
        { event: { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Answer B' }] } } } },
      ],
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  const mocks = baseMocks()
  const done = openSession({
    sessionId: 'same-sess',
    secondId: 'same-sess',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // Anchor Answer B via Ctrl+P
  input.emit('data', '\u0010')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('\u25b8   Answer B') || stripAnsi(stream.text).includes('\u25b8'))

  // Swap panes via Ctrl+B s while both panes watch 'same-sess' -> ui.anchor must clear
  stream.clear()
  input.emit('data', '\u0002s')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('\u25b8'), false, 'Ctrl+B s clears ui.anchor even for identical sessionId')

  // Next Ctrl+P starts from newest unit e2 (since anchor was cleared to null)
  stream.clear()
  input.emit('data', '\u0010')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('选中 e2'))

  input.emit('data', '\u0004')
  await done
})

test('regression BUG-T3-4: openSession scopes folded state per split pane across Ctrl+O, Ctrl+B w, Ctrl+B s, and /unfold', async () => {
  const { stream, input } = createFakeTty(120, 26)
  const followSession = async function* (opts) {
    const records = opts.sessionId === 's1'
      ? [
          { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'U1' }] } } },
          { event: { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'PANE1_STEP' } } } },
          { event: { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok1' }] } } } },
        ]
      : [
          { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'U2' }] } } },
          { event: { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'c2', name: 'bash', arguments: { command: 'PANE2_STEP' } } } },
          { event: { seq: 3, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: 'ok2' }] } } } },
        ]
    yield {
      type: 'snapshot',
      header: { id: opts.sessionId, title: opts.sessionId },
      cursor: records.length,
      hasMore: false,
      records,
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  const mocks = baseMocks()
  const done = openSession({
    sessionId: 's1',
    secondId: 's2',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none', processStyle: 2 },
    followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // Initially both panes have settled Style 2 groups collapsed
  const initialPlain = stripAnsi(stream.text)
  assert.equal(initialPlain.includes('PANE1_STEP'), false)
  assert.equal(initialPlain.includes('PANE2_STEP'), false)

  // Ctrl+O in focused Pane 0 expands e2 in Pane 0 ONLY
  stream.clear()
  input.emit('data', '\x0f')
  await flush()
  const afterPane0Toggle = stripAnsi(stream.text)
  assert.ok(afterPane0Toggle.includes('PANE1_STEP'), 'Pane 0 expands e2')
  assert.equal(afterPane0Toggle.includes('PANE2_STEP'), false, 'Pane 1 colliding e2 must stay collapsed')

  // Switch focus to Pane 1 (Ctrl+B w), widen slightly to force full redraw and inspect both panes
  stream.clear()
  stream.columns = 122
  input.emit('data', '\u0002w')
  await flush()
  const afterFocusSwitch = stripAnsi(stream.text)
  assert.ok(afterFocusSwitch.includes('PANE1_STEP'), 'Pane 0 keeps its expanded state after focus leaves')
  assert.equal(afterFocusSwitch.includes('PANE2_STEP'), false, 'Pane 1 stays collapsed on focus')

  // Ctrl+O in Pane 1 expands Pane 1's e2; /unfold in Pane 1 collapses Pane 1 without collapsing Pane 0
  stream.clear()
  input.emit('data', '\x0f')
  await flush()
  const bothExpanded = stripAnsi(stream.text)
  assert.ok(bothExpanded.includes('PANE1_STEP'))
  assert.ok(bothExpanded.includes('PANE2_STEP'))

  stream.clear()
  stream.columns = 124
  input.emit('data', '/unfold\r')
  await flush()
  const afterPane1Unfold = stripAnsi(stream.text)
  assert.ok(afterPane1Unfold.includes('PANE1_STEP'), 'Pane 0 stays expanded when Pane 1 runs /unfold')
  assert.equal(afterPane1Unfold.includes('PANE2_STEP'), false, 'Pane 1 /unfold collapses Pane 1')

  input.emit('data', '\u0004')
  await done
})

test('openSession forwards top-level artPack option even without config.artPack', async () => {
  const { stream, input } = createFakeTty(100, 26)
  const mocks = baseMocks({
    snapshotRecords: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'ARTPACK_TOP_LEVEL_PROBE' }] } },
    ],
  })
  const done = openSession({
    sessionId: 'session-artpack-opt',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    outerBorder: true,
    artPack: 'engineering',
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  const rendered = stripAnsi(stream.text)
  assert.ok(rendered.includes('\u250c'), 'engineering artPack uses square outer border corner')
  assert.ok(rendered.includes('\u2503 ARTPACK_TOP_LEVEL_PROBE'), 'engineering artPack uses ┃ user rail')

  stream.clear()
  input.emit('data', '/artpack\r')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('\u25cf engineering'), 'active /artpack marks engineering as selected')

  input.emit('data', '\x1b')
  await flush()
  input.emit('data', '\u0004')
  await done
})

test('openSession supports /files fullscreen, dir navigation, i mention insertion, s promote to split, /split git, and remote browse-only mode', async () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'dsh-sv-panels-'))
  try {
    mkdirSync(join(repoDir, 'nested', 'deep'), { recursive: true })
    writeFileSync(join(repoDir, 'nested', 'deep', 'sample.js'), 'export const x = 42\n', 'utf8')

    // 1. Local workspace: /files -> navigate -> i insert @mention -> /files -> s promote to split -> /split git -> Ctrl+B x
    {
      const { stream, input } = createFakeTty(110, 30)
      const mocks = baseMocks({
        rpcHandler: async method => {
          if (method === 'session/state') return { queue: [] }
          return {}
        },
      })
      const followWithCwd = async function* (opts) {
        yield {
          type: 'snapshot',
          header: { id: opts.sessionId, title: '面板集成', cwd: repoDir },
          cursor: 0,
          hasMore: false,
          records: [],
        }
        await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
      }

      const done = openSession({
        sessionId: 'session-panels',
        BASE: 'http://127.0.0.1:3080',
        cookie: 'c=1',
        rpc: mocks.rpc,
        config: { colorMode: 'none' },
        followSession: followWithCwd,
        openStream: mocks.openStream,
        isLocalHost: true,
        stream,
        input,
      })
      await flush()

      // Seed composer draft, then run /files? No, submit clears input; test draft preservation via split + Ctrl+B w!
      input.emit('data', '/files\r')
      await flush()
      assert.ok(stripAnsi(stream.text).includes('文件浏览'))
      assert.ok(stripAnsi(stream.text).includes('nested/'))

      // Drill into nested -> deep -> sample.js -> insert @mention
      input.emit('data', '\r') // into nested
      await flush()
      input.emit('data', '\r') // into deep
      await flush()
      input.emit('data', '\r') // open sample.js preview
      await flush()
      assert.ok(stripAnsi(stream.text).includes('export const x = 42'))

      stream.clear()
      input.emit('data', 'i')
      await flush()
      assert.ok(stripAnsi(stream.text).includes('@nested/deep/sample.js'))

      // Open /files again, press s to promote to split
      stream.clear()
      input.emit('data', '\u0015/files\r')
      await flush()
      stream.clear()
      input.emit('data', 's')
      await flush()
      const afterPromote = stripAnsi(stream.text)
      assert.ok(afterPromote.includes(' \u2502 '), 'promoted to vertical split')
      assert.ok(afterPromote.includes('文件浏览'))

      // Switch focus back to session pane (Ctrl+B w), type draft, switch to files pane, press i
      input.emit('data', '\u0002w')
      await flush()
      input.emit('data', 'check')
      await flush()
      input.emit('data', '\u0002w')
      await flush()
      stream.clear()
      input.emit('data', 'i')
      await flush()
      assert.ok(stripAnsi(stream.text).includes('check @nested/'))

      // /split git replaces the tool pane with Git pane; Ctrl+B x closes it cleanly
      stream.clear()
      input.emit('data', '\u0015/split git\r')
      await flush()
      assert.ok(stripAnsi(stream.text).includes('Git'))
      input.emit('data', '\u0002x')
      await flush()

      // /git fullscreen: / filters, i inserts @path into composer
      execFileSync('git', ['init'], { cwd: repoDir, windowsHide: true, stdio: 'ignore' })
      writeFileSync(join(repoDir, 'git-added.txt'), 'untracked\n', 'utf8')
      stream.clear()
      input.emit('data', '/git\r')
      for (let attempt = 0; attempt < 30 && !stripAnsi(stream.text).includes('git-added.txt'); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      assert.ok(stripAnsi(stream.text).includes('git-added.txt'))
      input.emit('data', '/git-added\r')
      await flush()
      stream.clear()
      input.emit('data', 'i')
      await flush()
      assert.ok(stripAnsi(stream.text).includes('@git-added.txt'))
      input.emit('data', '\u0015')
      await flush()

      input.emit('data', '\u0004')
      await done
    }

    // 2. Remote host (isLocalHost: false): /files shows browse-only, /git shows unavailable without crashing
    {
      const { stream, input } = createFakeTty(100, 28)
      const mocks = baseMocks({
        rpcHandler: async method => {
          if (method === 'fileReferences/list') {
            return [{ path: 'src/remote.mjs', kind: 'file' }]
          }
          return {}
        },
      })
      const done = openSession({
        sessionId: 'session-remote',
        BASE: 'https://remote.example.com:3080',
        cookie: 'c=1',
        rpc: mocks.rpc,
        config: { colorMode: 'none' },
        followSession: mocks.followSession,
        openStream: mocks.openStream,
        isLocalHost: false,
        stream,
        input,
      })
      await flush()

      input.emit('data', '/files\r')
      await flush()
      const remoteFilesPlain = stripAnsi(stream.text)
      assert.ok(remoteFilesPlain.includes('远端（只列不读）'))
      assert.ok(remoteFilesPlain.includes('src/remote.mjs'))

      // Enter refuses read with toast
      stream.clear()
      input.emit('data', '\r')
      await flush()
      assert.ok(stripAnsi(stream.text).includes('无法读取文件内容'))

      // Esc closes /files, then /git shows remote unavailable cleanly
      input.emit('data', '\u001b')
      await flush()
      stream.clear()
      input.emit('data', '/git\r')
      await flush()
      assert.ok(stripAnsi(stream.text).includes('远端（只读不可用）'))

      input.emit('data', '\u0004')
      await done
    }
  } finally {
    try { rmSync(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch {}
  }
})
test('a second y while the first $events/result is in flight is swallowed, not sent twice', async () => {
  const { stream, input } = createFakeTty(90, 30)
  let release = null
  const mocks = baseMocks({
    eventsFrames: [
      { type: 'ready', clientId: 'client-lock' },
      {
        type: 'waterfall',
        eventId: 'ev-lock',
        agentId: 'session-1',
        event: 'approval/request',
        request: { toolName: 'write_file', reason: 'confirm', callId: 'c-lock' },
      },
    ],
    rpcHandler: async method => {
      if (method === '$events/result') {
        // Hold the first answer open so the second key lands while it is in flight.
        await new Promise(resolve => { release = resolve })
      }
      return {}
    },
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()
  assert.ok(stripAnsi(stream.text).includes('[授权] write_file'))

  // Ten quick presses, not two: the lock has to hold for a burst, not just for
  // the one key that raced the first send.
  for (let press = 0; press < 10; press += 1) {
    input.emit('data', 'y')
    await flush()
  }
  const results = mocks.calls.rpc.filter(call => call.method === '$events/result')
  assert.equal(results.length, 1, 'ten quick y presses must not send the same eventId again')
  assert.deepEqual(results[0].args.outcome, { kind: 'result', value: 'allowed-once' })

  release?.()
  await flush()
  input.emit('data', '\u0004')
  await done
})

test('a settle that keeps failing counts the failures, keeps the card, and offers a local discard', async () => {
  const { stream, input } = createFakeTty(90, 30)
  const mocks = baseMocks({
    eventsFrames: [
      { type: 'ready', clientId: 'client-fail' },
      {
        type: 'waterfall',
        eventId: 'ev-fail',
        agentId: 'session-1',
        event: 'approval/request',
        request: { toolName: 'write_file', reason: 'confirm' },
      },
    ],
    rpcHandler: async method => {
      if (method === '$events/result') throw new Error('ECONNRESET')
      return {}
    },
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  for (let attempt = 0; attempt < 3; attempt += 1) {
    input.emit('data', 'n')
    await flush()
  }
  const attempts = mocks.calls.rpc.filter(call => call.method === '$events/result')
  assert.equal(attempts.length, 3, 'each failure releases the lock so the reader can retry')
  const plain = stripAnsi(stream.text)
  assert.ok(plain.includes('提交失败 3 次'), 'the card says how often it failed: ' + plain.slice(-600))
  assert.ok(plain.includes('x 本地丢弃'), 'the way out is advertised once the limit is reached')

  stream.clear()
  input.emit('data', 'x')
  await flush()
  assert.equal(
    mocks.calls.rpc.filter(call => call.method === '$events/result').length, 3,
    'a local discard talks to nobody',
  )
  assert.equal(stripAnsi(stream.text).includes('[授权] write_file'), false, 'the card is gone from the frame')

  input.emit('data', '\u0004')
  await done
})

test('a settle the Host never answers times out, releases the card, and lets the keys through', async () => {
  const { stream, input } = createFakeTty(90, 30)
  // The first $events/result never comes back: the Host is hung, or the network is
  // a black hole. Only the injected deadline below can end the attempt.
  const hang = { on: true, release: null }
  const mocks = baseMocks({
    eventsFrames: [
      { type: 'ready', clientId: 'client-timeout' },
      {
        type: 'waterfall',
        eventId: 'ev-timeout',
        agentId: 'session-1',
        event: 'approval/request',
        request: { toolName: 'write_file', reason: 'confirm', callId: 'c-timeout' },
      },
    ],
    rpcHandler: async method => {
      if (method === '$events/result' && hang.on) {
        await new Promise(resolve => { hang.release = resolve })
      }
      return {}
    },
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    settleTimeoutMs: 400,
    stream,
    input,
  })
  await flush()
  const results = () => mocks.calls.rpc.filter(call => call.method === '$events/result')

  input.emit('data', 'y')
  await flush()
  assert.equal(results().length, 1)
  assert.ok(stripAnsi(stream.text).includes('已发出 · 等待 Host 确认'), 'the card starts out waiting')

  // Inside the deadline the lock still swallows a second y: one attempt, one send.
  input.emit('data', 'y')
  await flush()
  assert.equal(results().length, 1, 'a second y inside the deadline is still swallowed')

  stream.clear()
  await sleep(600)
  await flush()
  const timedOut = stripAnsi(stream.text)
  assert.ok(timedOut.includes('提交超时（第 1 次）'), 'the reader is told the attempt timed out: ' + timedOut.slice(-400))
  assert.equal(timedOut.includes('已发出 · 等待 Host 确认'), false, 'the in-flight row is gone')
  assert.equal(timedOut.includes('事件流已重连'), false, 'a timeout is not a reconnect')

  // The lock is released: the next y is a retry, not a swallowed key.
  hang.on = false
  stream.clear()
  input.emit('data', 'y')
  await flush()
  assert.equal(results().length, 2, 'the card is answerable again after the timeout')
  assert.ok(stripAnsi(stream.text).includes('已提交'), 'the retry reports success')

  // The request the view gave up on may still land; it must not resurrect the card.
  hang.release?.()
  await flush()
  assert.equal(stripAnsi(stream.text).includes('[授权] write_file'), false, 'the settled card stays settled')

  input.emit('data', '\u0004')
  await done
})

test('a timed-out settle counts once and never marks the card stale', async () => {
  const { stream, input } = createFakeTty(90, 30)
  let attempts = 0
  let lateReject = null
  const mocks = baseMocks({
    eventsFrames: [
      { type: 'ready', clientId: 'client-timeout-count' },
      {
        type: 'waterfall',
        eventId: 'ev-timeout-count',
        agentId: 'session-1',
        event: 'approval/request',
        request: { toolName: 'write_file', reason: 'confirm' },
      },
    ],
    rpcHandler: (method) => {
      if (method !== '$events/result') return {}
      attempts += 1
      // The first attempt hangs and is abandoned at the deadline; it rejects late,
      // after the view has already given up on it.
      if (attempts === 1) return new Promise((_, reject) => { lateReject = reject })
      return Promise.reject(new Error('ECONNRESET'))
    },
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    settleTimeoutMs: 400,
    stream,
    input,
  })
  await flush()

  input.emit('data', 'n')
  await flush()
  assert.equal(attempts, 1)
  await sleep(600)
  await flush()
  let plain = stripAnsi(stream.text)
  assert.ok(plain.includes('提交超时（第 1 次）'), 'the timeout is reported as unconfirmed: ' + plain.slice(-400))
  assert.ok(plain.includes('提交失败 1 次'), 'the card counts the timeout as one failure')

  // The abandoned request rejects now. It is the same attempt, so it must not add a
  // second failure and must not turn the card into a stale one.
  lateReject?.(new Error('late ECONNRESET'))
  await flush()
  plain = stripAnsi(stream.text)
  assert.ok(plain.includes('提交失败 1 次'), 'a late reject is not a second failure')
  assert.equal(plain.includes('提交失败（第 2 次）'), false, 'no second failure toast')
  assert.equal(plain.includes('事件流已重连'), false, 'timeouts never mark the card stale')

  // A real failure on the retry is counted on its own.
  input.emit('data', 'n')
  await flush()
  assert.equal(attempts, 2, 'the card was still answerable')
  assert.ok(stripAnsi(stream.text).includes('提交失败（第 2 次）'), 'the retry failure is the second one')

  input.emit('data', '\u0004')
  await done
})

test('three timed-out settles unlock the local discard, so a hung Host cannot hold the card hostage', async () => {
  const { stream, input } = createFakeTty(90, 30)
  const mocks = baseMocks({
    eventsFrames: [
      { type: 'ready', clientId: 'client-timeout-discard' },
      {
        type: 'waterfall',
        eventId: 'ev-timeout-discard',
        agentId: 'session-1',
        event: 'approval/request',
        request: { toolName: 'write_file', reason: 'confirm' },
      },
    ],
    // Every attempt hangs: the reader has no answer to wait for, only a way out.
    rpcHandler: async method => {
      if (method === '$events/result') await new Promise(() => {})
      return {}
    },
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    settleTimeoutMs: 100,
    stream,
    input,
  })
  await flush()

  for (let attempt = 0; attempt < 3; attempt += 1) {
    input.emit('data', 'y')
    await flush()
    await sleep(300)
    await flush()
  }
  const attempts = mocks.calls.rpc.filter(call => call.method === '$events/result')
  assert.equal(attempts.length, 3, 'each timeout releases the lock so the reader can retry')
  const plain = stripAnsi(stream.text)
  assert.ok(plain.includes('提交失败 3 次'), 'three timeouts are three failures: ' + plain.slice(-600))
  assert.ok(plain.includes('x 本地丢弃'), 'the way out is advertised once the limit is reached')
  assert.equal(plain.includes('事件流已重连'), false, 'none of this was a reconnect')

  stream.clear()
  input.emit('data', 'x')
  await flush()
  assert.equal(
    mocks.calls.rpc.filter(call => call.method === '$events/result').length, 3,
    'a local discard talks to nobody',
  )
  assert.equal(stripAnsi(stream.text).includes('[授权] write_file'), false, 'the card is gone from the frame')

  input.emit('data', '\u0004')
  await done
})

test('an open reader panel keeps Esc: the approval card behind it does not hand itself off', async () => {
  const { stream, input } = createFakeTty(90, 30)
  const mocks = baseMocks({
    eventsFrames: [
      { type: 'ready', clientId: 'client-panel' },
      {
        type: 'waterfall',
        eventId: 'ev-panel',
        agentId: 'session-1',
        event: 'approval/request',
        request: { toolName: 'write_file', reason: 'confirm' },
      },
    ],
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // /trajectory with no turns opens the reader panel over the card.
  input.emit('data', '/trajectory\r')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('轨迹'))

  stream.clear()
  input.emit('data', '\u001b')
  await flush()
  assert.equal(
    mocks.calls.rpc.some(call => call.method === '$events/result'), false,
    'Esc belonged to the panel, not to the card underneath it',
  )
  assert.equal(stripAnsi(stream.text).includes('轨迹'), false, 'the panel closed')

  // The card is still there and still answerable once the panel is out of the way.
  input.emit('data', 'y')
  await flush()
  const settled = mocks.calls.rpc.find(call => call.method === '$events/result')
  assert.deepEqual(settled?.args?.outcome, { kind: 'result', value: 'allowed-once' })

  input.emit('data', '\u0004')
  await done
})

test('a digit typed into a list opened after a card never reaches the card behind it', async () => {
  const { stream, input } = createFakeTty(90, 30)
  const mocks = baseMocks({
    eventsFrames: [
      { type: 'ready', clientId: 'client-digits' },
      {
        type: 'waterfall',
        eventId: 'ev-digits',
        agentId: 'session-1',
        event: 'user-questions/request',
        request: {
          questions: [{
            id: 'q-digits',
            question: '选一个？',
            options: [{ label: '甲' }, { label: '乙' }],
          }],
        },
      },
    ],
  })
  const done = openSession({
    sessionId: 'session-1',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc: mocks.rpc,
    config: { colorMode: 'none' },
    followSession: mocks.followSession,
    openStream: mocks.openStream,
    stream,
    input,
  })
  await flush()

  // Open a list *after* the card arrived: the list is what the keys belong to now.
  input.emit('data', '/details\r')
  await flush()
  assert.ok(stripAnsi(stream.text).includes('详细程度'))

  input.emit('data', '1')
  await flush()
  // The digit may end up in the composer (typing while a panel is open still has to
  // work), but it must never reach the card: no option is toggled behind the list.
  assert.equal(stripAnsi(stream.text).includes('◉'), false, 'no option was toggled')
  stream.clear()
  input.emit('data', '\u001b')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('详细程度'), false, 'list closed on Esc')

  // Clear the composer (Ctrl+C clears the draft first), then Enter: with nothing
  // selected the card refuses instead of answering the Host.
  input.emit('data', '\u0003')
  await flush()
  stream.clear()
  input.emit('data', '\r')
  await flush()
  assert.equal(
    mocks.calls.rpc.some(call => call.method === '$events/result'), false,
    'the 1 never reached the question card, so there is nothing to answer',
  )
  assert.ok(stripAnsi(stream.text).includes('请先按数字选择'), 'the card says nothing is selected')

  input.emit('data', '\u0004')
  await done
})

