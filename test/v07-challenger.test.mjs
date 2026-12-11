// Gate 2 Empirical Challenge regression tests for dsh-trail v0.7.0.
// Covers Wave 1–3 adversarial inputs, concurrency races, graph cycles,
// 25+ session stress caps, and extreme right-sidebar geometry/color matrices.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'

import {
  buildDesktopNotification,
  createFocusTracker,
  createDesktopNotifier,
} from '../src/ui/desktop-notify.mjs'
import {
  createPendingInbox,
  formatInboxItemRow,
  openInboxModal,
  syncPendingAndInbox,
} from '../src/ui/pending-inbox.mjs'
import { createPending } from '../src/session/pending.mjs'
import { createPaneManager } from '../src/ui/pane-manager.mjs'
import { buildMonitorTree, flattenMonitorTree } from '../src/session/monitor-tree.mjs'
import { createMonitorStore, MAX_MONITOR_WATCHERS } from '../src/ui/monitor-store.mjs'
import { sidePanel } from '../src/ui/sidepanel.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { openExternalEditor, parseEditorCommand } from '../src/ui/external-editor.mjs'
import { withSuspendedScreen } from '../src/ui/raw-screen.mjs'
import { extractCodeBlockEntries } from '../src/render/code-blocks.mjs'
import { collectSessionChanges } from '../src/ui/cmd-code-changes.mjs'
import { createGitPanel } from '../src/ui/git-panel.mjs'
import { createPinStore } from '../src/ui/pin-store.mjs'
import { attachKeys } from '../src/ui/session-keys.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createBottom } from '../src/ui/bottom.mjs'

const RISKY_SYMBOLS = ['\u2699', '\u2696', '\u2726', '\u2716', '\u2611', '\u2665']
const VS15 = '\uFE0E'

function assertNoBareRiskySymbols(plainText, contextLabel) {
  for (const glyph of RISKY_SYMBOLS) {
    let at = plainText.indexOf(glyph)
    while (at !== -1) {
      assert.equal(plainText[at + 1], VS15, `${contextLabel}: bare high-risk symbol U+${glyph.codePointAt(0).toString(16)} without U+FE0E`)
      at = plainText.indexOf(glyph, at + 1)
    }
  }
}

test('Wave 1 Adversarial: buildDesktopNotification & formatInboxItemRow neutralize ; / 4; / BEL / ESC / C1 / bidi', () => {
  const osc777 = buildDesktopNotification('proj;notify;evil', 'body;1', { protocol: 'osc777' })
  assert.ok(osc777.startsWith('\x1b]777;notify;'))
  assert.ok(osc777.endsWith('\x07'))
  const inner777 = osc777.slice('\x1b]777;notify;'.length, -1)
  const sep = inner777.indexOf(';')
  assert.equal(inner777.slice(0, sep), 'proj\u00b7notify\u00b7evil')
  assert.equal(inner777.slice(sep + 1), 'body;1')

  const osc9Direct = buildDesktopNotification('4;1;50', '', { protocol: 'osc9' })
  assert.equal(osc9Direct.startsWith('\x1b]9;4;'), false)
  assert.ok(osc9Direct.includes('4;1;50'))

  const osc9Stripped = buildDesktopNotification('', '\x1b[31m4;99\x07', { protocol: 'osc9' })
  assert.equal(osc9Stripped.startsWith('\x1b]9;4;'), false)
  assert.ok(osc9Stripped.includes('4;99'))

  const evilBoth = buildDesktopNotification(
    'T\x07\x1b]9;hack\x07\x1b[31m\x9dOSC\x9c\u202eevil',
    'B\x07\x1b\\ST\x1b[2Jclear\r\nnewline',
    { protocol: 'both' },
  )
  assert.equal([...evilBoth].filter(c => c === '\x1b').length, 2)
  assert.equal([...evilBoth].filter(c => c === '\x07').length, 2)
  assert.equal(evilBoth.includes('\u202e'), false)

  const row = formatInboxItemRow({
    eventId: 'ev-1',
    agentId: 'session-abc\x1b[31m\x07',
    event: 'approval/request',
    request: {
      toolName: 'bash\x1b]9;4;1;50\x07',
      displayReason: { zh: '原因\x1b[2J\u202e危险\r\n换行' },
    },
  }, {
    getSessionMeta: () => ({
      title: '主会话\x07\x1b[33m',
      origin: 'subagent',
      parentSessionId: 'parent-1',
      parentTitle: '父\x1b[31m会话',
    }),
  })
  assert.equal(/[\x00-\x1f\x7f-\x9f\u202e]/u.test(row.label), false)
  assert.equal(/[\x00-\x1f\x7f-\x9f\u202e]/u.test(row.filterText), false)
  assertNoBareRiskySymbols(row.label, 'formatInboxItemRow')
})

test('Wave 1 Adversarial: rapid focus flip, clearDedupe, y/n question guard, and tool-pane split sync', async () => {
  const emitted = []
  let notifier = null
  const tracker = createFocusTracker({
    initialFocused: true,
    onChange: focused => { if (focused) notifier?.clearDedupe() },
  })
  notifier = createDesktopNotifier({
    isFocused: () => tracker.isFocused(),
    write: seq => emitted.push(seq),
  })

  // Blur -> notify -> focus (clears dedupe) -> mute -> blur -> notify again
  assert.equal(tracker.handleSequence('\x1b[O'), true)
  assert.equal(notifier.notifyPending({ eventId: 'ev-1', sessionTitle: 'S', toolName: 'bash', isApproval: true }), true)
  assert.equal(notifier.notifyPending({ eventId: 'ev-1', sessionTitle: 'S', toolName: 'bash', isApproval: true }), false)
  assert.equal(tracker.handleSequence('\x1b[I'), true)
  assert.equal(notifier.notifyPending({ eventId: 'ev-1', sessionTitle: 'S', toolName: 'bash', isApproval: true }), false)
  assert.equal(tracker.handleSequence('\x1b[O'), true)
  assert.equal(notifier.notifyPending({ eventId: 'ev-1', sessionTitle: 'S', toolName: 'bash', isApproval: true }), true)
  assert.equal(emitted.length, 2)

  // y/n strictly guarded on question vs approval
  const inbox = createPendingInbox()
  inbox.add({
    type: 'waterfall',
    eventId: 'q1',
    agentId: 's2',
    event: 'user-questions/request',
    request: { questions: [{ id: 'q1', question: 'Proceed?' }] },
  })
  const ui = { clientId: 'c1', list: null, completions: [], popupOverride: null }
  const rpcCalls = []
  const toasts = []
  openInboxModal({
    ui,
    inbox,
    rpc: async (m, a) => { rpcCalls.push({ m, a }); return {} },
    notify: (msg, opts) => toasts.push({ msg, opts }),
  })
  ui.list.rows[0].keystrokes.y()
  ui.list.rows[0].keystrokes.n()
  await new Promise(r => setTimeout(r, 10))
  assert.equal(rpcCalls.length, 0)
  assert.equal(inbox.count, 1)
  assert.ok(toasts.length >= 2)

  // syncPendingAndInbox when replacing tool pane with session pane and closing split
  const pending = createPending()
  const inbox2 = createPendingInbox()
  const makeSess = id => ({
    kind: 'session',
    sessionId: id,
    acceptsPrompt: true,
    start() {},
    stop() {},
    retarget(nextId) { this.sessionId = nextId },
  })
  const sA = makeSess('sA')
  const toolMonitor = { kind: 'monitor', sessionId: null, acceptsPrompt: false, start() {}, stop() {} }
  const pm = createPaneManager({
    initialPanes: [sA],
    createPaneFor: id => makeSess(id),
    onCleanup: () => syncPendingAndInbox({ pending, inbox: inbox2, panes: pm }),
    onChange: () => syncPendingAndInbox({ pending, inbox: inbox2, panes: pm }),
  })
  inbox2.add({ type: 'waterfall', eventId: 'evB', agentId: 'sB', event: 'approval/request', request: { toolName: 'edit' } })
  pm.openToolSplit(toolMonitor)
  pm.setFocus(0)
  assert.equal(inbox2.count, 1)
  assert.equal(pending.items.length, 0)
  pm.openSplit('sB')
  assert.equal(inbox2.count, 0)
  assert.equal(pending.items.length, 1)
  pm.closePane(1)
  assert.equal(inbox2.count, 1)
  assert.equal(pending.items.length, 0)
})

test('Wave 1 Regression: settleItem in-flight + syncPendingAndInbox must not orphan locked item in pending', async () => {
  const pending = createPending()
  const inbox = createPendingInbox()
  const makeSess = id => ({
    kind: 'session',
    sessionId: id,
    acceptsPrompt: true,
    start() {},
    stop() {},
    retarget(nextId) { this.sessionId = nextId },
  })
  const panes = createPaneManager({
    initialPanes: [makeSess('sA')],
    createPaneFor: id => makeSess(id),
  })
  inbox.add({
    type: 'waterfall',
    eventId: 'ev-race',
    agentId: 'sB',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'test' },
  })
  const ui = { clientId: 'c1', list: null, completions: [], popupOverride: null }
  let resolveRpc
  openInboxModal({
    ui,
    inbox,
    pending,
    panes,
    rpc: () => new Promise(res => { resolveRpc = res }),
  })
  ui.list.rows[0].keystrokes.y()
  await Promise.resolve()
  assert.equal(inbox.get('ev-race').inFlight, true)

  panes.openSplit('sB')
  syncPendingAndInbox({ pending, inbox, panes })
  assert.equal(inbox.count, 0)
  assert.equal(pending.items.length, 1)

  resolveRpc({ ok: true })
  await new Promise(r => setTimeout(r, 20))
  const stuck = pending.items.find(i => i.eventId === 'ev-race')
  assert.equal(stuck, undefined, 'settled inbox item must not stay stuck in pending with inFlight: true')
})

test('Wave 2 Stress: subagent cycles, orphan subagents, 28-session cap <= 8, zero dup open panes, and clean abort', async () => {
  const roots = buildMonitorTree([
    { sessionId: 'A', title: 'A', origin: 'subagent', parentSessionId: 'B', running: true, updatedAt: 100 },
    { sessionId: 'B', title: 'B', origin: 'subagent', parentSessionId: 'A', running: true, updatedAt: 200 },
    { sessionId: 'C', title: 'C', origin: 'subagent', parentSessionId: 'C', running: false, updatedAt: 150 },
    { sessionId: 'O', title: 'Orphan', origin: 'subagent', parentSessionId: 'MISSING', running: false, updatedAt: 50 },
  ])
  const flat = flattenMonitorTree(roots)
  assert.equal(flat.length, 4)
  assert.deepEqual(new Set(flat.map(r => r.node.id)), new Set(['A', 'B', 'C', 'O']))

  const sessions = Array.from({ length: 28 }, (_, i) => ({
    sessionId: `s-${i}`,
    title: `Session ${i}`,
    running: true,
    updatedAt: 1000 + i,
  }))
  const activeSignals = new Map()
  const openPane = {
    kind: 'session',
    sessionId: 's-27',
    acceptsPrompt: true,
    state: { events: [], projections: {} },
    extra: { running: true },
  }
  const store = createMonitorStore({
    rpc: async () => ({ items: sessions }),
    panes: [openPane],
    followLiveSession: ({ sessionId, signal }) => {
      assert.notEqual(sessionId, 's-27', 'open pane must not open duplicate stream')
      activeSignals.set(sessionId, signal)
      return (async function* () {
        yield { type: 'snapshot', header: { id: sessionId }, records: [] }
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        activeSignals.delete(sessionId)
      })()
    },
    getPinnedIds: () => ['s-0'],
  })

  store.setActive(true)
  await store.start()
  assert.ok(store.watcherCount <= MAX_MONITOR_WATCHERS)
  assert.equal(store.watcherCount, 8)
  assert.equal(activeSignals.has('s-27'), false)
  assert.equal(activeSignals.has('s-0'), true)

  const capturedSignals = [...activeSignals.values()]
  store.setActive(false)
  await new Promise(r => setTimeout(r, 15))
  assert.equal(store.watcherCount, 1)
  assert.equal(activeSignals.has('s-0'), true)

  store.stop()
  await new Promise(r => setTimeout(r, 15))
  assert.equal(store.watcherCount, 0)
  assert.equal(activeSignals.size, 0)
  for (const sig of capturedSignals) assert.equal(sig.aborted, true)
})

test('Right Sidebar Matrix: extreme maxRows/columns, 4 color levels + NO_COLOR, priority pruning, bottom mascot, VS15 safety', () => {
  const state = {
    header: { cwd: '/tmp/proj', agentPreset: 'default' },
    projections: {
      contextPressure: { projectedTokens: 90000, contextWindow: 100000 },
      modelSelection: { next: { model: 'claude-sonnet', reasoningEffort: 'high' } },
      tokenUsage: { outputTokens: 4200 },
      todos: [{ status: 'completed', content: 'A' }, { status: 'in_progress', content: 'B' }],
    },
    events: [
      { type: 'tool/call', seq: 1, data: { callId: 'c1', name: 'edit_file', arguments: { file_path: 'src/a.mjs', old_string: '1', new_string: '2' } } },
      { type: 'tool/result', seq: 2, data: { callId: 'c1', isError: false } },
      { type: 'user/message', seq: 3, data: { message: { content: [{ type: 'text', text: '[work-state]\ngoal: ship v0.7\nnext: verify' }] } } },
    ],
  }
  const extra = { running: true, turnStartedAt: Date.now() - 5000 }
  const parallelSessions = [
    { id: 'p1', title: 'Sub1', status: 'running', running: true, currentTool: 'bash', isSubagent: true },
    { id: 'p2', title: 'Sub2', status: 'pending', hasPending: true, pendingTool: 'write' },
  ]
  const inboxItems = [{ agentId: 'p2', toolName: 'write' }]

  for (const cols of [40, 80, 119, 120, 160]) {
    for (const maxRows of [0, 1, 2, 4, 8, 15, 25, 60]) {
      for (const cap of ['truecolor', 'ansi256', 'basic16', 'none']) {
        const theme = createTheme('midnight', cap)
        const pal = cap === 'none' ? null : paletteOf(theme, cap)
        const res = sidePanel(state, extra, cols, {
          palette: pal,
          capability: cap,
          maxRows,
          inboxCount: 1,
          inboxItems,
          parallelSessions,
          gitStatus: { branch: 'dev', modified: 3, untracked: 1 },
          mascotPose: 'working',
        })
        if (cols < 120) {
          assert.equal(res, null)
          continue
        }
        assert.ok(res && Array.isArray(res.body))
        if (maxRows > 0) {
          assert.ok(res.body.length <= maxRows, `cols=${cols} maxRows=${maxRows} body=${res.body.length}`)
        }
        for (const line of res.body) {
          assert.ok(visibleWidth(line) <= res.width)
          if (cap === 'none') assert.equal(line.includes('\x1b'), false)
          assertNoBareRiskySymbols(stripAnsi(line), `cols=${cols} maxRows=${maxRows} cap=${cap}`)
        }
        if (maxRows === 60) {
          assert.notEqual(res.body[res.body.length - 1], '')
          const plainText = res.body.map(stripAnsi).join('\n')
          assert.ok(plainText.includes('看板娘'))
        }
      }
    }
  }

  // Strict priority order verification across shrinking maxRows
  const hasSection = (maxRows, needle) => {
    const r = sidePanel(state, extra, 140, {
      palette: null,
      capability: 'none',
      maxRows,
      inboxCount: 1,
      inboxItems,
      parallelSessions,
      gitStatus: { branch: 'dev', modified: 3, untracked: 1 },
      mascotPose: 'working',
    })
    return r.body.join('\n').includes(needle)
  }
  assert.equal(hasSection(60, '看板娘'), true)
  assert.equal(hasSection(60, '当前进展'), true)
  assert.equal(hasSection(60, '近期改动'), true)
  assert.equal(hasSection(60, '并行'), true)
  assert.equal(hasSection(60, '待答'), true)
  assert.equal(hasSection(8, '待答'), true)
  assert.equal(hasSection(8, '上下文'), true)
  assert.equal(hasSection(8, '看板娘'), false)
  assert.equal(hasSection(8, '当前进展'), false)
})

test('Wave 3 Boundary: external-editor quoted paths, ENOENT, non-zero, exception restore, CRLF+ANSI, cleanup', async () => {
  const winParsed = parseEditorCommand('"C:\\Program Files\\Microsoft VS Code\\Code.exe" --wait -n')
  assert.equal(winParsed.cmd, 'C:\\Program Files\\Microsoft VS Code\\Code.exe')
  assert.deepEqual(winParsed.args, ['--wait', '-n'])

  const posixParsed = parseEditorCommand("'/usr/local/my bin/nvim' -u NONE")
  assert.equal(posixParsed.cmd, '/usr/local/my bin/nvim')
  assert.deepEqual(posixParsed.args, ['-u', 'NONE'])

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-chal-ed-'))
  try {
    const fakeNoopStdin = { isRaw: false, setRawMode() {}, pause() {}, resume() {} }
    let createdFile = null
    const enoentRes = await openExternalEditor({
      initialText: 'hello',
      env: { EDITOR: 'nonexistent-binary-xyz' },
      tmpDir,
      stdin: fakeNoopStdin,
      spawnSyncImpl: (cmd, args) => {
        createdFile = args[args.length - 1]
        return { status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }
      },
    })
    assert.equal(enoentRes.ok, false)
    assert.equal(enoentRes.reason, 'spawn-error')
    assert.equal(fs.existsSync(createdFile), false)

    const nzRes = await openExternalEditor({
      initialText: 'hello',
      env: { EDITOR: 'vim' },
      tmpDir,
      stdin: fakeNoopStdin,
      spawnSyncImpl: (cmd, args) => {
        createdFile = args[args.length - 1]
        return { status: 2 }
      },
    })
    assert.equal(nzRes.ok, false)
    assert.equal(nzRes.reason, 'non-zero-exit')
    assert.equal(nzRes.status, 2)
    assert.equal(fs.existsSync(createdFile), false)

    const trace = []
    const origResize = () => {}
    const fakeStdin = { isRaw: true, setRawMode: v => trace.push(`raw:${v}`), pause: () => trace.push('pause'), resume: () => trace.push('resume') }
    const fakeScreen = { enter: () => trace.push('enter'), exit: () => trace.push('exit'), invalidate: () => trace.push('inv'), onResize: origResize }
    await assert.rejects(() => withSuspendedScreen({ stdin: fakeStdin, screen: fakeScreen }, async () => {
      throw new Error('boom')
    }), /boom/)
    assert.equal(fakeScreen.onResize, origResize)
    assert.deepEqual(trace, ['raw:false', 'pause', 'exit', 'enter', 'inv', 'raw:true', 'resume'])

    const okRes = await openExternalEditor({
      initialText: 'init',
      env: { EDITOR: 'nano' },
      tmpDir,
      stdin: fakeNoopStdin,
      spawnSyncImpl: (cmd, args) => {
        createdFile = args[args.length - 1]
        fs.writeFileSync(createdFile, 'line1\r\n\x1b[31mred\x1b[0m\tcol2\r\n\x1b]9;4;1;50\x07\u202esafe', 'utf8')
        return { status: 0 }
      },
    })
    assert.equal(okRes.ok, true)
    assert.equal(okRes.changed, true)
    assert.equal(okRes.text, 'line1\nred\tcol2\nsafe')
    assert.equal(fs.existsSync(createdFile), false)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Wave 3 Boundary: /code unclosed/nested fences, /changes ptc vs call+result, and gitPanel.openDiffForPath race', async () => {
  const unclosed = extractCodeBlockEntries('```py\nprint(1)\n')
  assert.equal(unclosed.length, 1)
  assert.equal(unclosed[0].lang, 'py')
  assert.equal(unclosed[0].code, 'print(1)\n')

  const nested = extractCodeBlockEntries('````md\n```js\nconst x = 1\n```\n````')
  assert.equal(nested.length, 1)
  assert.equal(nested[0].lang, 'md')
  assert.ok(nested[0].code.includes('```js'))

  const changes = collectSessionChanges({
    header: { cwd: 'D:\\Repo' },
    events: [
      { type: 'turn/start', seq: 1 },
      { type: 'tool/call', seq: 2, data: { callId: 'c1', name: 'edit_file', arguments: { file_path: 'D:\\Repo\\src\\a.mjs', old_string: 'a', new_string: 'b\nc' } } },
      { type: 'tool/result', seq: 3, data: { callId: 'c1' } },
      { type: 'tool/ptc-dispatch', seq: 4, data: { name: 'edit_file', arguments: { file_path: 'src\\a.mjs', old_string: 'x', new_string: 'y' } } },
    ],
  })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].path, 'src/a.mjs')
  assert.equal(changes[0].editCount, 2)
  assert.equal(changes[0].additions, 3)
  assert.equal(changes[0].deletions, 2)

  // Concurrent superseded refresh() race with openDiffForPath
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-chal-git-'))
  try {
    let callNum = 0
    let resolveR1, resolveR2
    const gp = createGitPanel({
      cwd: tmpDir,
      isLocal: true,
      autoLoad: false,
      runGit: async args => {
        if (args[0] === 'status') {
          callNum += 1
          if (callNum === 1) return new Promise(res => { resolveR1 = res })
          if (callNum === 2) return new Promise(res => { resolveR2 = res })
          return '# branch.head dev\n1 .M N... 100644 100644 100644 abc def src/target.mjs\n'
        }
        if (args[0] === 'log') return ''
        if (args[0] === 'diff') return '@@ -1 +1 @@\n-old\n+new\n'
        return ''
      },
    })
    const r1 = gp.refresh()
    const od = gp.openDiffForPath('src\\target.mjs')
    const r2 = gp.refresh()
    await new Promise(r => setTimeout(r, 5))
    resolveR1('# branch.head dev\n')
    await r1
    await new Promise(r => setTimeout(r, 10))
    resolveR2('# branch.head dev\n1 .M N... 100644 100644 100644 abc def src/target.mjs\n')
    await r2
    const odRes = await od
    assert.equal(odRes.ok, true, 'openDiffForPath must coalesce across superseded refresh() calls')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Wave 3 Boundary: pin-store corrupt JSON, >8 cap, DSH_TRAIL_CONFIG isolation, wrap-around, and session-keys Ctrl+X edges', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-chal-pin-'))
  try {
    const cfgPath = path.join(dir, 'config.toml')
    const expectedPinPath = path.join(dir, 'pins.json')
    fs.writeFileSync(expectedPinPath, '{bad json', 'utf8')
    const store = createPinStore({ env: { DSH_TRAIL_CONFIG: cfgPath } })
    assert.equal(store.storagePath, expectedPinPath)
    assert.deepEqual(store.list(), [])
    for (let i = 1; i <= 8; i += 1) {
      assert.equal(store.pin(`s${i}`).ok, true)
    }
    const ninth = store.pin('s9')
    assert.equal(ninth.ok, false)
    assert.equal(ninth.reason, 'limit')
    assert.equal(store.count, 8)
    assert.equal(store.next('s8'), 's1')
    assert.equal(store.prev('s1'), 's8')
    assert.equal(store.next('unknown'), 's1')
    assert.equal(store.prev('unknown'), 's8')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }

  const input = new EventEmitter()
  const ui = { input: '', cursor: 0, ctrlXPrefix: false, completions: [], list: null }
  const panes = createPaneManager({
    initialPanes: [{ kind: 'session', sessionId: 's1', acceptsPrompt: true, state: { events: [] }, extra: {}, scroll: 0 }],
  })
  const layers = createLayers()
  layers.push({ id: 'modal-test', priority: 20, modal: true, isOpen: () => Boolean(ui.list), lines: () => [], handleKey: () => false })
  const keymap = createKeymap()
  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: () => {} })
  const focusTracker = createFocusTracker({ initialFocused: true })
  let editorCalls = 0
  const detach = attachKeys({
    panes,
    appearance: { details: { values: {}, get: () => 'line', set: () => {} }, processStyle: 2 },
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
    openExternalEditorAction: () => { editorCalls += 1 },
  }, input)

  // Ctrl+X followed by non-Ctrl+E key ('a') -> clears ctrlXPrefix, types 'a', no editor
  input.emit('data', '\x18')
  assert.equal(ui.ctrlXPrefix, true)
  input.emit('data', 'a')
  assert.equal(ui.ctrlXPrefix, false)
  assert.equal(ui.input, 'a')
  assert.equal(editorCalls, 0)

  // Ctrl+X while modal open -> must NOT arm ctrlXPrefix
  ui.list = { rows: [] }
  input.emit('data', '\x18')
  assert.equal(ui.ctrlXPrefix, false)
  ui.list = null

  // \x1b[O / \x1b[I during ctrlXPrefix -> updates focus, preserves ctrlXPrefix
  input.emit('data', '\x18')
  assert.equal(ui.ctrlXPrefix, true)
  input.emit('data', '\x1b[O')
  assert.equal(focusTracker.isFocused(), false)
  assert.equal(ui.ctrlXPrefix, true)
  assert.equal(ui.input, 'a')
  input.emit('data', '\x1b[I')
  assert.equal(focusTracker.isFocused(), true)
  assert.equal(ui.ctrlXPrefix, true)
  input.emit('data', '\x05')
  assert.equal(editorCalls, 1)
  assert.equal(ui.ctrlXPrefix, false)

  // \x1b[O / \x1b[I during panes.prefix -> updates focus, preserves panes.prefix
  input.emit('data', '\x02')
  assert.equal(panes.prefix, true)
  input.emit('data', '\x1b[O')
  assert.equal(focusTracker.isFocused(), false)
  assert.equal(panes.prefix, true)
  input.emit('data', '\x1b[I')
  assert.equal(focusTracker.isFocused(), true)
  assert.equal(panes.prefix, true)

  detach()
})
