import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { openSession } from '../src/ui/session-view.mjs'
import { stripAnsi } from '../src/ui/width.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createTheme } from '../src/ui/theme.mjs'

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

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

test('layer stack integration: completion Esc does not re-open completions or close list/pending, and Esc cascades cleanly', async () => {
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

  // Esc 2: settles pending with { kind: 'next' } while list stays open
  stream.clear()
  input.emit('data', '\u001b')
  await flush()
  const settleCall = mocks.calls.rpc.find(c => c.method === '$events/result')
  assert.deepEqual(settleCall.args.outcome, { kind: 'next' })
  assert.ok(stripAnsi(stream.text).includes('详细程度'), 'list still open after pending settled')

  // Esc 3: closes list
  stream.clear()
  input.emit('data', '\u001b')
  await flush()
  assert.equal(stripAnsi(stream.text).includes('详细程度'), false)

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
  assert.ok(/[\u25dc\u25e0\u25dd\u25de\u25e1\u25df]/u.test(stripAnsi(stream.text)), 'background pane spinner continues animating')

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
