import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { renderTopStatusBar, renderBottomDivider } from '../src/ui/status-bar.mjs'
import { COMMANDS, NO_ARG_COMMANDS, completionFor } from '../src/ui/commands.mjs'
import { runCommand } from '../src/ui/commands-run.mjs'
import { createSplitController } from '../src/ui/session-split.mjs'
import { attachKeys } from '../src/ui/session-keys.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createBottom } from '../src/ui/bottom.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createPaneManager } from '../src/ui/pane-manager.mjs'
import { createFocusTracker } from '../src/ui/desktop-notify.mjs'
import { openSession } from '../src/ui/session-view.mjs'
import { createPinStore } from '../src/ui/pin-store.mjs'
import { getVersion } from '../src/runtime.mjs'
import { validateConfig, DEFAULT_CONFIG, sampleConfig } from '../src/config.mjs'
import { S } from '../src/render/symbols.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createTheme } from '../src/ui/theme.mjs'

const flush = async (rounds = 10) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

const createFakeTty = (columns = 140, rows = 36) => {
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
  input.setRawMode = () => {}
  input.resume = () => {}
  input.pause = () => {}
  input.setEncoding = () => {}
  return { stream, input }
}

test('status-bar renders ⚖︎ N inbox badge in Layout B, Layout C top bar, and Layout C bottom divider with narrow priority', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const state = {
    header: { id: 'session-123456', title: 'Main Session', cwd: '/repo/dsh', agentPreset: 'yuki' },
    events: [{ seq: 1, type: 'job/registered', data: { jobId: 'j1' } }],
    projections: {
      contextPressure: { projectedTokens: 20_000, contextWindow: 100_000 },
      modelSelection: { lastUsed: { model: 'deepseek-chat' } },
    },
  }

  // Layout B Row 1 (wide & narrow)
  const bWide = renderTopStatusBar(state, { connected: true }, 120, { layout: 'B', palette: pal, inboxCount: 2 })
  assert.equal(bWide.length, 2)
  assert.ok(stripAnsi(bWide[0]).includes(`${S.approval} 2`))

  const bNarrow = renderTopStatusBar(state, { connected: true }, 34, { layout: 'B', palette: pal, inboxCount: 3 })
  assert.ok(visibleWidth(bNarrow[0]) <= 34)
  assert.ok(stripAnsi(bNarrow[0]).includes(`${S.approval} 3`), 'inbox badge prioritized over bg counts on narrow B')

  // Layout C Top Bar (wide & narrow < 60)
  const cWide = renderTopStatusBar(state, { connected: true }, 120, { layout: 'C', palette: pal, inboxCount: 4 })
  assert.equal(cWide.length, 1)
  assert.ok(stripAnsi(cWide[0]).includes(`${S.approval} 4`))

  const cNarrow = renderTopStatusBar(state, { connected: true }, 44, { layout: 'C', palette: pal, inboxCount: 5 })
  assert.ok(visibleWidth(cNarrow[0]) <= 44)
  assert.ok(stripAnsi(cNarrow[0]).includes(`${S.approval} 5`), 'inbox badge preserved at < 60 cols')

  // Layout C Bottom Divider (idle, idle with lastTurnDurationMs, running)
  const divIdle = renderBottomDivider(state, {}, 100, { layout: 'C', inboxCount: 2 })
  assert.ok(divIdle.ruleLabel.includes(`${S.approval} 2`))
  const divLast = renderBottomDivider(state, { lastTurnDurationMs: 5000 }, 100, { layout: 'C', inboxCount: 2 })
  assert.ok(divLast.ruleLabel.includes(`${S.approval} 2`))
  const divRun = renderBottomDivider(state, { running: true, turnStartedAt: 1000 }, 100, { layout: 'C', inboxCount: 2, now: 3000 })
  assert.ok(divRun.ruleLabel.includes(`${S.approval} 2`))
})

test('commands, completions, /help hints, /sessions & /recent pin sorting/badges integrate cleanly', async () => {
  for (const cmd of ['/inbox', '/monitor', '/code', '/changes', '/pin', '/pins']) {
    assert.ok(COMMANDS.some(c => c.name === cmd), `missing COMMANDS entry: ${cmd}`)
  }
  for (const cmd of ['/inbox', '/monitor', '/pins']) {
    assert.equal(NO_ARG_COMMANDS.has(cmd), true, `missing NO_ARG_COMMANDS entry: ${cmd}`)
  }

  assert.ok(completionFor('/split ').some(c => c.text === 'monitor'))
  assert.ok(completionFor('/sidebar ').some(c => c.text === 'monitor'))
  assert.deepEqual(completionFor('/pin ').map(c => c.text), ['list', 'next', 'prev', 'clear'])

  // /help includes v0.7 shortcut hints
  const ui = { list: null, popupOverride: null, completions: [], drawer: null }
  await runCommand('/help', {
    state: {},
    appearance: { details: { get: () => 'line' } },
    ui,
    redraw: () => {},
    keymap: createKeymap({}),
    exit: () => {},
  })
  const helpText = ui.list.rows.map(r => r.label).join('\n')
  assert.match(helpText, /Ctrl\+X Ctrl\+E/)
  assert.match(helpText, /Ctrl\+B i/)
  assert.match(helpText, /Ctrl\+B m/)
  assert.match(helpText, /Ctrl\+B p/)
  assert.match(helpText, /Ctrl\+B \[ \/ \]/)

  // /sidebar monitor dispatches to drawer
  const drawerCalls = []
  const fakeDrawer = {
    setTab(tab, opts) { drawerCalls.push({ tab, opts }) },
    checkAvailability: () => ({ ok: true }),
  }
  assert.equal(await runCommand('/sidebar monitor', {
    ui: { ...ui, drawer: fakeDrawer },
    redraw: () => {},
    notifyNote: () => {},
    exit: () => {},
  }), true)
  assert.deepEqual(drawerCalls, [{ tab: 'monitor', opts: { focus: true } }])

  // /sessions and openRecentSwitcher sort pinned sessions first with ★ badge
  const now = Date.now()
  const pinStore = createPinStore({ storagePath: null })
  pinStore.pin('s-older-pinned')
  const sessionsRpc = async method => {
    if (method === 'session/list') {
      return {
        items: [
          { sessionId: 's-newer', cwd: '/repo', updatedAt: now, projections: { values: { title: 'Newer Unpinned' } } },
          { sessionId: 's-older-pinned', cwd: '/repo', updatedAt: now - 50_000, projections: { values: { title: 'Older Pinned' } } },
        ],
      }
    }
    return {}
  }

  await runCommand('/sessions', {
    state: { header: { cwd: '/repo' } },
    rpc: sessionsRpc,
    ui,
    pinStore,
    redraw: () => {},
    notifyNote: () => {},
    exit: () => {},
  })
  const memberRows = ui.list.rows.filter(r => !r.groupCwd)
  assert.ok(memberRows[0].label.includes('★ Older Pinned'))

  const panes = createPaneManager({
    initialPanes: [{ kind: 'session', sessionId: 's-cur', state: {}, extra: {}, start() {}, stop() {}, retarget() {} }],
    createPaneFor: id => ({ kind: 'session', sessionId: id, state: {}, extra: {}, start() {}, stop() {} }),
  })
  const splitCtrl = createSplitController({
    panes,
    rpc: sessionsRpc,
    ui,
    toast: { show() {} },
    screen: { layoutMetrics: null },
    workspaces: null,
    pinStore,
    isFinished: () => false,
    requestRedraw: () => {},
  })
  await splitCtrl.openRecentSwitcher()
  assert.ok(ui.list.rows[0].label.includes('★ Older Pinned'))
})

test('session-keys intercepts focusTracker, Ctrl+B i/m/p/P/[/], Ctrl+X Ctrl+E before Ctrl+E, and gates Ctrl+X on modal', () => {
  const input = new EventEmitter()
  const ui = { input: 'hello world', cursor: 0, completions: [], completionIndex: 0, ctrlXPrefix: false, list: null }
  const layers = createLayers()
  layers.push({ id: 'modal-test', priority: 20, modal: true, isOpen: () => Boolean(ui.list), lines: () => [], handleKey: () => false })
  const keymap = createKeymap({})
  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: () => {} })
  const panes = createPaneManager({
    initialPanes: [{ kind: 'session', sessionId: 's1', state: {}, extra: {}, start() {}, stop() {} }],
    createPaneFor: id => ({ kind: 'session', sessionId: id, state: {}, extra: {}, start() {}, stop() {} }),
  })

  const focusTracker = createFocusTracker({ initialFocused: true })
  const calls = []
  const detach = attachKeys({
    panes,
    appearance: { details: { get: () => 'line', values: {} } },
    ui,
    layers,
    bottom,
    keymap,
    focusTracker,
    redraw: () => {},
    requestRedraw: () => {},
    submit: () => {},
    cancel: () => {},
    scrollBy: () => {},
    openInbox: () => calls.push('inbox'),
    openMonitor: () => calls.push('monitor'),
    togglePin: () => calls.push('togglePin'),
    openPins: () => calls.push('openPins'),
    cyclePin: dir => calls.push(`cyclePin:${dir}`),
    openExternalEditorAction: () => calls.push('extEditor'),
  }, input)

  try {
    // 1. Focus-out / Focus-in intercepted at top without leaking into ctrlXPrefix/prefix/composer
    ui.ctrlXPrefix = true
    input.emit('data', '\x1b[O')
    assert.equal(focusTracker.isFocused(), false)
    assert.equal(ui.ctrlXPrefix, true, 'focus sequence must not clear or disturb chord state')
    input.emit('data', '\x1b[I')
    assert.equal(focusTracker.isFocused(), true)
    ui.ctrlXPrefix = false

    // 2. Ctrl+X Ctrl+E invokes external editor instead of moving cursor to end of 'hello world'
    ui.cursor = 0
    input.emit('data', '\u0018')
    assert.equal(ui.ctrlXPrefix, true)
    input.emit('data', '\u0005')
    assert.equal(ui.ctrlXPrefix, false)
    assert.deepEqual(calls, ['extEditor'])
    assert.equal(ui.cursor, 0, 'Ctrl+E was consumed by Ctrl+X chord, not editLineKey end-of-line')

    // 3. Ctrl+X is gated when a modal layer is open
    ui.list = { title: 't', rows: [] }
    input.emit('data', '\u0018')
    assert.equal(ui.ctrlXPrefix, false, 'Ctrl+X must not arm while modal layer is open')
    ui.list = null

    // 4. Ctrl+B i/m/p/P/]/[ prefix shortcuts
    for (const key of ['i', 'm', 'p', 'P', ']', '[']) {
      input.emit('data', '\u0002' + key)
    }
    assert.deepEqual(calls, [
      'extEditor',
      'inbox',
      'monitor',
      'togglePin',
      'openPins',
      'cyclePin:1',
      'cyclePin:-1',
    ])
  } finally {
    detach()
  }
})

test('openSession integrates Master-Detail monitor modes, syncPendingAndInbox, focus desktop notify, and version', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-v07-int-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

  const env = {
    ...process.env,
    DSH_TRAIL_CONFIG: path.join(tmpDir, 'config.toml'),
    DSH_TRAIL_PINS: path.join(tmpDir, 'pins.json'),
    DSH_TRAIL_CACHE: path.join(tmpDir, 'cache'),
  }

  const { stream, input } = createFakeTty(140, 36)
  const rpcCalls = []
  const sessionFollowers = new Map()
  let emitEvent = null

  const followSession = async function* (opts) {
    yield {
      type: 'snapshot',
      header: { id: opts.sessionId, title: `Title-${opts.sessionId}`, cwd: tmpDir },
      cursor: 1,
      hasMore: false,
      records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
    }
    sessionFollowers.set(opts.sessionId, opts)
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }

  const openStream = async function* (opts) {
    if (opts.endpoint === '$events') {
      yield { type: 'ready', clientId: 'cid-int-1' }
      await new Promise(resolve => {
        emitEvent = f => { /* handled below via push queue */ void f }
        // Simple queue-backed emitter
        const q = []
        let wake = null
        emitEvent = frame => {
          q.push(frame)
          wake?.()
        }
        void (async () => {
          // Wait until abort while draining queue
          while (!opts.signal.aborted) {
            while (q.length > 0) {
              // note: cannot yield from inner async IIFE, handled below
              break
            }
            await new Promise(r => { wake = r; opts.signal.addEventListener('abort', r, { once: true }) })
          }
          resolve()
        })()
      })
      return
    }
    if (opts.endpoint === 'workspace/follow') {
      yield { type: 'baseline', value: { items: [], archivedSessionIds: [], pinnedSessionIds: [] } }
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }

  // Better queue-backed $events stream so we can push waterfall + cancel live
  const eventQueue = []
  let wakeEvents = null
  const pushHostEvent = frame => {
    eventQueue.push(frame)
    wakeEvents?.()
  }
  const openStreamQueued = async function* (opts) {
    if (opts.endpoint === '$events') {
      yield { type: 'ready', clientId: 'cid-int-1' }
      while (!opts.signal.aborted) {
        if (eventQueue.length > 0) {
          yield eventQueue.shift()
          continue
        }
        await new Promise(resolve => {
          wakeEvents = resolve
          opts.signal.addEventListener('abort', resolve, { once: true })
        })
      }
      return
    }
    if (opts.endpoint === 'workspace/follow') {
      yield { type: 'baseline', value: { items: [], archivedSessionIds: [], pinnedSessionIds: [] } }
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  void openStream; void emitEvent

  const rpc = async (method, args) => {
    rpcCalls.push({ method, args })
    if (method === 'session/list') {
      return {
        items: [
          { sessionId: 's-main', running: false, cwd: tmpDir, updatedAt: Date.now(), projections: { values: { title: 'Main' } } },
          { sessionId: 's-bg', running: true, cwd: tmpDir, updatedAt: Date.now() - 1000, projections: { values: { title: 'Worker BG' } } },
        ],
      }
    }
    return { queue: [] }
  }

  const sessionPromise = openSession({
    sessionId: 's-main',
    BASE: 'http://127.0.0.1:3080',
    cookie: 'c=1',
    rpc,
    followSession,
    openStream: openStreamQueued,
    outerBorder: true,
    notifyOnBlur: true,
    notifyTurnThresholdMs: 5000,
    notifyProtocol: 'osc9',
    env,
    stream,
    input,
  })

  await flush(20)
  // Version check in outer border
  assert.ok(stripAnsi(stream.text).includes('dsh-trail v' + getVersion()))

  // 1. Background waterfall triggers unfocused OSC 9 notification when blurred (\x1b[O) and updates ⚖︎ 1 badge
  input.emit('data', '\x1b[O')
  stream.clear()
  pushHostEvent({
    type: 'waterfall',
    eventId: 'bg-ev-1',
    agentId: 's-bg',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'run script' },
  })
  await flush(20)
  assert.ok(stream.text.includes('\x1b]9;'), 'unfocused background waterfall emits OSC 9 notification')
  assert.ok(stripAnsi(stream.text).includes(`${S.approval} 1`), 'top/bottom status bar shows ⚖︎ 1')

  // Focus back (\x1b[I) mutes notifications
  input.emit('data', '\x1b[I')
  stream.clear()
  pushHostEvent({
    type: 'waterfall',
    eventId: 'bg-ev-2',
    agentId: 's-bg',
    event: 'approval/request',
    request: { toolName: 'write_file', reason: 'write' },
  })
  await flush(20)
  assert.equal(stream.text.includes('\x1b]9;'), false, 'focused terminal must mute desktop notification')
  assert.ok(stripAnsi(stream.text).includes(`${S.approval} 2`))

  // Cancel bg-ev-2 -> drops to ⚖︎ 1
  pushHostEvent({ type: 'cancel', eventId: 'bg-ev-2' })
  await flush(20)
  assert.ok(stripAnsi(stream.text).includes(`${S.approval} 1`))

  // 2. Open /split monitor (Master-Detail), navigate to s-bg, press Enter -> switches paired session pane and syncs bg-ev-1 into pending
  for (const ch of '/split monitor\r') input.emit('data', ch)
  await flush(20)
  assert.ok(stripAnsi(stream.text).includes('并行监控'))

  // Select s-bg in monitor (first row is s-bg because it hasPending!) and press Enter
  stream.clear()
  input.emit('data', '\r')
  await flush(20)
  // Monitor split remains open (并行监控 still visible), paired pane switched to s-bg, and bg-ev-1 synced to pending card!
  const plainAfterEnter = stripAnsi(stream.text)
  assert.ok(plainAfterEnter.includes('Title-s-bg') || plainAfterEnter.includes('Worker BG'))
  assert.ok(plainAfterEnter.includes('[授权]') && plainAfterEnter.includes('bash'), 'syncPendingAndInbox promoted bg-ev-1 to active pending card')

  // Answer pending card with 'y' -> settles $events/result
  input.emit('data', 'y')
  await flush(20)
  assert.ok(rpcCalls.some(c => c.method === '$events/result' && c.args.eventId === 'bg-ev-1'))

  // Quit cleanly
  input.emit('data', '\u0004')
  const exitRes = await sessionPromise
  assert.equal(exitRes.action, 'quit')
})

test('config.mjs validates notifyOnBlur/notifyTurnThresholdMs/notifyProtocol without altering DEFAULT_CONFIG', () => {
  assert.equal('notifyOnBlur' in DEFAULT_CONFIG, false)
  assert.equal('notifyTurnThresholdMs' in DEFAULT_CONFIG, false)
  assert.equal('notifyProtocol' in DEFAULT_CONFIG, false)

  const baseCfg = validateConfig({})
  assert.equal('notifyOnBlur' in baseCfg, false)

  const valid = validateConfig({
    notifyOnBlur: false,
    notifyTurnThresholdMs: 15000,
    notifyProtocol: ' OSC777 ',
  })
  assert.equal(valid.notifyOnBlur, false)
  assert.equal(valid.notifyTurnThresholdMs, 15000)
  assert.equal(valid.notifyProtocol, 'osc777')

  assert.throws(() => validateConfig({ notifyOnBlur: 'yes' }), /notifyOnBlur/)
  assert.throws(() => validateConfig({ notifyTurnThresholdMs: -1 }), /notifyTurnThresholdMs/)
  assert.throws(() => validateConfig({ notifyTurnThresholdMs: 1.5 }), /notifyTurnThresholdMs/)
  assert.throws(() => validateConfig({ notifyProtocol: 'ntfy' }), /notifyProtocol/)

  const sample = sampleConfig()
  assert.match(sample, /notifyOnBlur/)
  assert.match(sample, /notifyTurnThresholdMs/)
  assert.match(sample, /notifyProtocol/)
})
