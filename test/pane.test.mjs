// A pane that loses its stream has to get it back. The loop is driven with a
// fake follow and a fake clock, so the backoff cannot slow the suite down.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPane } from '../src/ui/pane.mjs'
import { createFileBrowser } from '../src/ui/file-browser.mjs'
import { createGitPanel } from '../src/ui/git-panel.mjs'
import { runSessionCommand } from '../src/ui/cmd-session.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { Screen } from '../src/ui/screen.mjs'
import { createScreenView } from '../src/ui/session-screen.mjs'
import { createAppearanceStore } from '../src/ui/appearance-store.mjs'
import { createPaneManager } from '../src/ui/pane-manager.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createFoldState } from '../src/ui/view.mjs'

const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve)) }

const snapshot = () => ({
  type: 'snapshot',
  header: { id: 'session-x' },
  cursor: 2,
  hasMore: false,
  records: [{ event: { type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
})

test('a dropped stream reconnects and resumes from the last seq', async () => {
  const calls = []
  let attempt = 0
  const follow = async function* (options) {
    calls.push(options)
    attempt += 1
    if (attempt === 1) {
      // One page arrives, then the connection dies mid-stream.
      yield snapshot()
      throw new Error('ECONNRESET')
    }
    // The Host replays from throughSeq: the same page comes back once more, so
    // this also proves the seq dedupe survives a reconnect.
    yield snapshot()
    // Behave like a live stream: stay open until the pane is stopped.
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({
    sessionId: 'session-x', follow,
    rpc: async () => ({ queue: [] }),
    wait: async () => {},
    onUpdate: () => {},
  })
  pane.start()
  await flush()
  assert.equal(calls.length, 2, 'one failed attempt, one retry')
  assert.equal(calls[0].throughSeq, null, 'the first attempt starts at the top')
  assert.equal(calls[1].throughSeq, 2, 'the retry resumes after the last seq it had')
  assert.equal(pane.state.events.length, 1)
  assert.equal(pane.extra.connected, true)
  assert.equal(pane.extra.note, '', 'the reconnect note clears once the snapshot lands')
  pane.stop()
  await flush()
})

test('stopping a pane ends the pool instead of reconnecting forever', async () => {
  let attempts = 0
  const follow = async function* (options) {
    attempts += 1
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({ sessionId: 's', follow, rpc: async () => ({}), wait: async () => {} })
  pane.start()
  await flush()
  pane.stop()
  await flush()
  assert.equal(attempts, 1, 'no new attempt after stop')
})

test('retarget drops the old stream and starts a new one', async () => {
  const seen = []
  const follow = async function* (options) {
    seen.push(options.sessionId)
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))
  }
  const pane = createPane({ sessionId: 'first', follow, rpc: async () => ({}), wait: async () => {} })
  pane.start()
  await flush()
  const before = pane.state
  pane.retarget('second')
  await flush()
  assert.deepEqual(seen, ['first', 'second'])
  assert.equal(pane.sessionId, 'second')
  assert.notEqual(pane.state, before, 'a retargeted pane carries a fresh state, not the old numbers')
  assert.equal(pane.state.events.length, 0)
  pane.stop()
  await flush()
})

test('loadOlder adjusts scroll by measured wrapped rows instead of raw event count', async () => {
  const pane = createPane({
    sessionId: 's-page',
    follow: async function* () {},
    rpc: async () => ({
      records: [
        { event: { seq: 1, type: 'assistant/message' } },
        { event: { seq: 2, type: 'assistant/message' } },
      ],
      hasMore: false,
    }),
  })
  pane.ingest({
    type: 'snapshot',
    header: { id: 's-page' },
    cursor: 3,
    hasMore: true,
    records: [{ event: { seq: 3, type: 'user/message' } }],
  })
  pane.scroll = 4
  await pane.loadOlder({ measureAddedRows: ({ added }) => added * 5 })
  assert.equal(pane.scroll, 14)

  // Default fallback still uses added count when measureAddedRows is omitted
  pane.state.setHasMore(true)
  await pane.loadOlder()
  assert.equal(pane.scroll, 14, 'duplicate seqs add 0 rows')
})

test('ingest trims head only when scroll === 0, invokes onTrim, and trims on return to scroll 0', () => {
  const trimmedBatches = []
  const pane = createPane({
    sessionId: 's-trim',
    follow: async function* () {},
    rpc: async () => ({}),
    maxEvents: 3,
    onTrim: seqs => trimmedBatches.push(seqs),
  })
  pane.ingest({
    type: 'snapshot',
    header: { id: 's-trim' },
    cursor: 3,
    hasMore: false,
    records: [1, 2, 3].map(seq => ({ event: { seq, type: 'user/message' } })),
  })
  assert.equal(trimmedBatches.length, 0)

  // Scrolled up: pause trimming
  pane.scroll = 5
  pane.ingest({ type: 'event', event: { seq: 4, type: 'user/message' } })
  pane.ingest({ type: 'event', event: { seq: 5, type: 'user/message' } })
  assert.equal(pane.state.events.length, 5)
  assert.equal(trimmedBatches.length, 0)

  // Returning to bottom (scroll = 0) triggers immediate trim and sets hasMore=true
  pane.scroll = 0
  assert.equal(pane.state.events.length, 3)
  assert.deepEqual(trimmedBatches, [[1, 2]])
  assert.equal(pane.state.hasMore, true)

  // Subsequent ingest at scroll === 0 trims immediately
  pane.ingest({ type: 'event', event: { seq: 6, type: 'user/message' } })
  assert.equal(pane.state.events.length, 3)
  assert.deepEqual(trimmedBatches, [[1, 2], [3]])
})

test('default sleep aborts immediately on stop() without waiting for backoff timer', async () => {
  let attempts = 0
  const pane = createPane({
    sessionId: 's-abort',
    follow: async function* () {
      attempts += 1
      throw new Error('ECONNRESET')
    },
    rpc: async () => ({}),
  })
  pane.start()
  await flush()
  assert.equal(attempts, 1)
  const t0 = Date.now()
  pane.stop()
  await flush()
  assert.ok(Date.now() - t0 < 150)
  assert.equal(attempts, 1)
})

test('loadOlder error note sanitizes control chars and clips safely with clipFlat without splitting emoji', async () => {
  const emojiError = '连接错误\x1b]2;evil\x07\n' + '👨\u200d👩\u200d👧'.repeat(20)
  const pane = createPane({
    sessionId: 's-err',
    follow: async function* () {},
    rpc: async () => { throw new Error(emojiError) },
  })
  pane.state.setHasMore(true)
  await pane.loadOlder()
  assert.equal(pane.extra.note.includes('\x1b'), false)
  assert.equal(pane.extra.note.includes('\n'), false)
  assert.ok(pane.extra.note.startsWith('载入失败：连接错误'))
  // Ensure no broken lone high/low UTF-16 surrogates
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(pane.extra.note), false)
})

test('createPane tracks turn/stream timing with clock-skew guard and resets on retarget', () => {
  let tick = 10_000
  const pane = createPane({
    sessionId: 's-timing',
    follow: async function* () {},
    rpc: async () => ({ queue: [] }),
    now: () => tick,
  })

  // Epoch-1970 event.time=1000 must NOT override local turnStartedAt=10_000
  pane.ingest({ type: 'event', event: { seq: 1, type: 'turn/start', time: 1000 } })
  assert.equal(pane.extra.running, true)
  assert.equal(pane.extra.turnStartedAt, 10_000)

  tick = 11_000
  pane.ingest({ type: 'assistant-stream', frame: { type: 'start', attemptId: 'a1' } })
  tick = 12_000
  pane.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'A'.repeat(100) } } })
  assert.equal(pane.extra.streamStartedAt, 11_000)
  assert.equal(pane.extra.streamUpdatedAt, 12_000)
  assert.equal(pane.extra.streamChars, 100)

  tick = 13_000
  pane.ingest({ type: 'assistant-stream', frame: { type: 'end', attemptId: 'a1' } })
  pane.ingest({ type: 'event', event: { seq: 2, type: 'turn/end', time: 3500 } })
  assert.equal(pane.extra.running, false)
  assert.equal(pane.extra.turnStartedAt, null)
  assert.equal(pane.extra.lastTurnDurationMs, 2500)
  assert.equal(pane.extra.lastStreamRateCps, 100)

  pane.retarget('s-next')
  assert.equal(pane.extra.lastTurnDurationMs, null)
  assert.equal(pane.extra.lastStreamRateCps, null)
  assert.equal(pane.extra.streamChars, 0)
  pane.stop()
})

test('refreshProjections triggers on incomplete snapshot and lifecycle events, throttles step/end, and guards against stop/retarget', async () => {
  let tick = 10_000
  const projCalls = []
  let updates = 0
  let resolveSlow = null
  const pane = createPane({
    sessionId: 's-proj',
    follow: async function* (opts) {
      await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
    },
    wait: async () => {},
    now: () => tick,
    onUpdate: () => { updates += 1 },
    rpc: async (method, args) => {
      if (method === 'session/state') return { queue: [] }
      if (method === 'session/projections') {
        projCalls.push({ sessionId: args?.request?.sessionId, at: tick })
        if (projCalls.length === 4) {
          return new Promise(resolve => { resolveSlow = resolve })
        }
        return {
          values: {
            title: 'Proj #' + projCalls.length,
            contextPressure: { projectedTokens: 1000, contextWindow: 100_000 },
            modelSelection: { lastUsed: { model: 'deepseek-chat' } },
          },
        }
      }
      return {}
    },
  })
  try {

  // Snapshot with events and missing projections fires immediately
  pane.ingest(snapshot())
  await flush()
  assert.equal(projCalls.length, 1)
  assert.equal(pane.state.projections.title, 'Proj #1')

  // Snapshot with both contextPressure and modelSelection present does NOT fire
  pane.ingest({
    type: 'snapshot',
    header: { id: 's-proj' },
    projections: {
      values: {
        title: 'Complete',
        contextPressure: { projectedTokens: 10, contextWindow: 1000 },
        modelSelection: { lastUsed: { model: 'm' } },
      },
    },
    cursor: 5,
    hasMore: false,
    records: [{ event: { seq: 5, type: 'user/message', data: {} } }],
  })
  await flush()
  assert.equal(projCalls.length, 1)

  // step/end throttles within 1500ms and coalesces trailing timer
  tick = 10_200
  pane.ingest({ type: 'event', event: { seq: 6, type: 'step/end', data: {} } })
  pane.ingest({ type: 'event', event: { seq: 7, type: 'step/end', data: {} } })
  await flush()
  assert.equal(projCalls.length, 1, 'step/end within 1500ms is throttled')

  // turn/end fires immediately and cancels pending trailing step/end timer
  tick = 10_400
  pane.ingest({ type: 'event', event: { seq: 8, type: 'turn/end', data: {} } })
  await flush()
  assert.equal(projCalls.length, 2)

  // step/end after >= 1500ms fires immediately
  tick = 12_000
  pane.ingest({ type: 'event', event: { seq: 9, type: 'step/end', data: {} } })
  await flush()
  assert.equal(projCalls.length, 3)

  // In-flight RPC that resolves after retarget/stop must not mutate new state
  const updatesBeforeSlow = updates
  pane.refreshProjections({ immediate: true })
  assert.equal(projCalls.length, 4)
  pane.retarget('s-proj-2')
  const newState = pane.state
  const updatesAtRetarget = updates
  resolveSlow?.({ values: { title: 'Stale Old Session' } })
  await flush()
  assert.equal(newState.projections, null)
  assert.equal(updates, updatesAtRetarget)
  assert.ok(updatesAtRetarget >= updatesBeforeSlow)

  // Stopped pane ignores refreshProjections and RPC errors are swallowed silently
  pane.stop()
  const countAfterStop = projCalls.length
  pane.refreshProjections({ immediate: true })
  await flush()
  assert.equal(projCalls.length, countAfterStop)
  } finally {
    pane.stop()
  }
})

test('refreshProjections swallows RPC errors silently without setting error notes', async () => {
  const pane = createPane({
    sessionId: 's-proj-err',
    follow: async function* () {},
    rpc: async () => { throw new Error('network down') },
  })
  pane.ingest(snapshot())
  await flush()
  assert.equal(pane.extra.note, '')
  assert.equal(pane.state.projections, null)
  pane.stop()
})

test('/rename updates state.projections.title immediately before redraw', async () => {
  const state = createSessionState()
  state.ingest({ type: 'snapshot', header: { id: 's-ren' }, projections: { values: { title: 'Old' } }, cursor: 1, records: [] })
  let titleAtRedraw = null
  const handled = await runSessionCommand('/rename New Title', {
    state,
    sessionId: 's-ren',
    rpc: async (method, args) => {
      assert.equal(method, 'session/rename')
      assert.equal(args.request.title, 'New Title')
      return { title: 'New Title' }
    },
    ui: { input: '' },
    notifyNote: () => {},
    formatNoteError: p => p,
    redraw: () => { titleAtRedraw = state.projections?.title },
  })
  assert.equal(handled, true)
  assert.equal(titleAtRedraw, 'New Title')
})

test('createScreenView paneTitle reads unwrapped projections.title and currentCap tracks live theme capability', () => {
  const titles = []
  const chunks = []
  const screen = new Screen({
    columns: 100,
    rows: 24,
    write(t) { chunks.push(t); return true },
  })
  screen.setTitle = t => titles.push(t)

  const state = createSessionState()
  state.ingest({
    type: 'snapshot',
    header: { id: 's-view', title: '' },
    projections: { values: { title: 'Initial Unwrapped' } },
    cursor: 1,
    records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
  })
  const pane = { sessionId: 's-view', state, extra: { connected: true, running: false, note: '', queueSize: 0 }, scroll: 0 }
  const appearance = createAppearanceStore({ config: { theme: 'midnight', colorMode: 'none', outerBorder: false }, env: {} })
  const panes = createPaneManager({ initialPanes: [pane] })

  const view = createScreenView({
    screen,
    keymap: createKeymap(),
    appearance,
    panes,
    layers: createLayers(),
    ui: { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, popupOverride: null, editing: null, folded: createFoldState(), anchor: null },
  })

  view.draw()
  assert.equal(titles.at(-1), 'dsh-trail · Initial Unwrapped')
  const monoOut = chunks.join('')
  assert.equal(/\x1b\[38;2;/.test(monoOut), false, 'none capability emits no truecolor SGR')

  // Live title update via mergeProjections + theme capability switch via AppearanceStore
  chunks.length = 0
  state.mergeProjections({ title: 'Renamed Live' })
  appearance.setColorMode('truecolor')
  appearance.setTheme('catppuccin-mocha')
  view.draw()
  assert.equal(titles.at(-1), 'dsh-trail · Renamed Live')
  const trueOut = chunks.join('')
  assert.equal(/\x1b\[38;2;/.test(trueOut), true, 'currentCap picks up truecolor from updated AppearanceStore')
})

test('Pane 3-adapter contract: session, files, and git share seam fields, scrollBy, re-entrant start/stop, and pane.mjs stays rendering-free', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pane-contract-'))
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n', 'utf8')
    let followStarts = 0
    let gitCalls = 0

    const sessionPane = createPane({
      id: 'sess-contract',
      sessionId: 's-contract',
      follow: async function* (opts) {
        followStarts += 1
        await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
      },
      rpc: async () => ({}),
      wait: async () => {},
    })
    const filesPane = createFileBrowser({ id: 'files-contract', cwd: dir })
    const gitPane = createGitPanel({
      id: 'git-contract',
      cwd: dir,
      autoLoad: false,
      runGit: async args => {
        gitCalls += 1
        if (args[0] === 'status') return '# branch.head main\n? a.txt\n'
        return ''
      },
    })

    const adapters = [sessionPane, filesPane, gitPane]
    for (const adapter of adapters) {
      assert.equal(typeof adapter.kind, 'string')
      assert.equal(typeof adapter.id, 'string')
      assert.ok(adapter.id.length > 0)
      assert.equal(typeof adapter.title, 'string')
      assert.equal(typeof adapter.acceptsPrompt, 'boolean')
      assert.equal(typeof adapter.scroll, 'number')
      assert.equal(typeof adapter.scrollBy, 'function')
      assert.equal(typeof adapter.start, 'function')
      assert.equal(typeof adapter.stop, 'function')
      assert.equal(typeof adapter.extra, 'object')
    }

    assert.equal(sessionPane.kind, 'session')
    assert.equal(sessionPane.acceptsPrompt, true)
    assert.equal(sessionPane.sessionId, 's-contract')
    assert.equal(sessionPane.renderLines, undefined, 'ADR-0003: pane.mjs remains rendering-free')

    assert.equal(filesPane.kind, 'files')
    assert.equal(filesPane.acceptsPrompt, false)
    assert.equal(filesPane.sessionId, null)

    assert.equal(gitPane.kind, 'git')
    assert.equal(gitPane.acceptsPrompt, false)
    assert.equal(gitPane.sessionId, null)

    // Session pane title reflects state without rendering imports
    sessionPane.ingest({
      type: 'snapshot',
      header: { id: 's-contract', title: 'Contract Title' },
      cursor: 1,
      hasMore: false,
      records: [],
    })
    assert.equal(sessionPane.title, 'Contract Title')

    // Re-entrant start/stop/restart on session pane
    sessionPane.start()
    sessionPane.start()
    await flush()
    assert.equal(followStarts, 1, 're-entrant start() does not spawn duplicate follow loops')
    sessionPane.stop()
    sessionPane.start()
    await flush()
    assert.equal(followStarts, 2, 'start() after stop() restarts cleanly')
    sessionPane.stop()

    // scrollBy on session pane clamps against max and triggers loadOlder at top
    let paged = 0
    const pagePane = createPane({
      sessionId: 's-page-contract',
      follow: async function* () {},
      rpc: async method => {
        if (method === 'session/page') paged += 1
        return { records: [], hasMore: false }
      },
    })
    pagePane.ingest({ type: 'snapshot', header: { id: 's-page-contract' }, cursor: 2, hasMore: true, records: [] })
    assert.equal(pagePane.scrollBy(5, { max: 5 }), 5)
    assert.equal(paged, 1)
    assert.equal(pagePane.scrollBy(-3, { max: 5 }), 2)

    // Re-entrant start/stop/restart on git pane
    await gitPane.start()
    await gitPane.start()
    assert.equal(gitCalls, 2, 're-entrant start() runs one status+log pair')
    gitPane.stop()
    await gitPane.start()
    assert.equal(gitCalls, 4, 'start() after stop() refreshes cleanly')
    gitPane.stop()

    // ADR-0003 static purity guard: pane.mjs never imports view* or render-* modules
    const paneSource = fs.readFileSync(path.resolve('src/ui/pane.mjs'), 'utf8')
    assert.equal(/from ['"]\.\/view/.test(paneSource), false)
    assert.equal(/from ['"]\.\/render-/.test(paneSource), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})