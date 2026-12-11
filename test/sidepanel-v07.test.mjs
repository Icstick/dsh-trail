import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DRAWER_TABS,
  normalizeDrawerTab,
  renderDrawerTabBar,
  createSidepanelDrawer,
} from '../src/ui/sidepanel-drawer.mjs'
import { sidePanel } from '../src/ui/sidepanel.mjs'
import { createPendingInbox } from '../src/ui/pending-inbox.mjs'
import { createMonitorStore } from '../src/ui/monitor-store.mjs'
import { createPinStore } from '../src/ui/pin-store.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { S, CHECK } from '../src/render/symbols.mjs'

const baseState = (overrides = {}) => ({
  events: [
    {
      seq: 1,
      type: 'tool/call',
      data: { callId: 'c1', name: 'edit_file', arguments: { file_path: 'src/app.mjs', old_string: 'a', new_string: 'a\nb' } },
    },
    { seq: 2, type: 'tool/result', data: { callId: 'c1', isError: false } },
    {
      seq: 3,
      type: 'tool/call',
      data: { callId: 'c2', name: 'bash', arguments: { command: 'npm test' } },
    },
    { seq: 4, type: 'tool/result', data: { callId: 'c2', isError: true } },
    {
      seq: 5,
      type: 'agent/inbox/spliced',
      data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 交付v0.7\nnext: 跑通门禁' }] }] },
    },
  ],
  header: { agentPreset: 'yuki', cwd: 'D:\\repo\\dsh-trail' },
  projections: {
    contextPressure: { projectedTokens: 45_000, contextWindow: 100_000 },
    modelSelection: { lastUsed: { model: 'deepseek-chat', reasoningEffort: 'high' } },
    tokenUsage: { outputTokens: 800 },
  },
  hasMore: false,
  ...overrides,
})

test('renderDrawerTabBar renders 4 compact tabs, supports inbox badge and includeDivider compatibility', () => {
  assert.deepEqual(DRAWER_TABS, ['status', 'monitor', 'files', 'git'])
  assert.equal(normalizeDrawerTab('1'), 'status')
  assert.equal(normalizeDrawerTab('总览'), 'status')
  assert.equal(normalizeDrawerTab('2'), 'monitor')
  assert.equal(normalizeDrawerTab('并行'), 'monitor')
  assert.equal(normalizeDrawerTab('3'), 'files')
  assert.equal(normalizeDrawerTab('4'), 'git')

  // Default includeDivider: true -> 2 rows
  const withDiv = renderDrawerTabBar(36, null, { tab: 'status' })
  assert.equal(withDiv.length, 2)

  // Compact 1-row bar with includeDivider: false and inbox badge
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const oneRow = renderDrawerTabBar(38, pal, {
    tab: 'status',
    focused: false,
    includeDivider: false,
    inboxCount: 2,
  })
  assert.equal(oneRow.length, 1)
  assert.ok(visibleWidth(oneRow[0]) <= 38)
  const plain = stripAnsi(oneRow[0])
  assert.ok(plain.includes('◎总览'))
  assert.ok(plain.includes('◉并行·2'))
  assert.ok(plain.includes('📁文件'))
  assert.ok(plain.includes('⎇Git'))
})

test('createSidepanelDrawer integrates monitor tab lazily with 1-4 and [/] navigation', () => {
  let monitorCreated = 0
  let monitorStarts = 0
  let monitorStops = 0
  const drawer = createSidepanelDrawer({
    cwd: '.',
    createMonitorPanel: opts => {
      monitorCreated += 1
      assert.equal(opts.compact, true)
      return {
        filtering: false,
        start() { monitorStarts += 1 },
        stop() { monitorStops += 1 },
        handleKey() { return false },
        scrollBy() {},
        renderLines(w) { return { lines: [`MON w=${w}`] } },
      }
    },
    createFileBrowser: () => ({
      filtering: false,
      start() {},
      stop() {},
      setRootCwd() {},
      handleKey() { return false },
      renderLines() { return { lines: ['FILES'] } },
    }),
    createGitPanel: () => ({
      filtering: false,
      start() {},
      stop() {},
      setCwd() {},
      handleKey() { return false },
      renderLines() { return { lines: ['GIT'] } },
    }),
  })

  assert.equal(monitorCreated, 0, 'lazy instantiation until monitor tab selected')
  drawer.focus()
  assert.equal(drawer.handleKey('2'), true)
  assert.equal(drawer.tab, 'monitor')
  assert.equal(monitorCreated, 1)
  assert.equal(monitorStarts, 1)
  assert.deepEqual(drawer.renderPanelBody(34, null, { height: 10 }), ['MON w=34'])

  // ']' steps to files and stops monitor panel
  assert.equal(drawer.handleKey(']'), true)
  assert.equal(drawer.tab, 'files')
  assert.equal(monitorStops, 1)

  // '[' steps back to monitor
  assert.equal(drawer.handleKey('['), true)
  assert.equal(drawer.tab, 'monitor')

  drawer.stop()
  assert.equal(drawer.focused, false)
})

test('sidePanel renders 4-tab bar, pendingAlert, parallel (hidden at 0 / capped at 4), recent activity, and Git dirty status', () => {
  // 1. Parallel auto-hidden when 0, tab bar shown, recent activity + git dirty shown
  const p1 = sidePanel(baseState(), {}, 160, {
    gitStatus: 'dev (M3 ?1)',
    parallelSessions: [],
    inboxCount: 0,
  })
  const plain1 = p1.body.map(stripAnsi).join('\n')
  assert.match(plain1, /◎总览/)
  assert.match(plain1, /dev \(M3 \?1\)/)
  assert.equal(plain1.includes('⚖︎ 待答'), false)
  assert.equal(plain1.includes('◉ 并行'), false, 'parallel block auto-hidden when 0')
  assert.match(plain1, /✎ 近期改动/)
  assert.match(plain1, /src\/app\.mjs/)
  assert.ok(plain1.includes(CHECK))
  assert.ok(plain1.includes(S.error))

  // 2. With pending inbox + 6 parallel sessions -> pendingAlert shown, parallel capped at 4 rows (3 + overflow)
  const parallelSessions = Array.from({ length: 6 }, (_, i) => ({
    id: `par-${i}`,
    title: `Worker ${i}`,
    status: i === 0 ? 'pending' : 'running',
    hasPending: i === 0,
    pendingTool: i === 0 ? 'bash' : '',
    currentTool: i > 0 ? 'read_file' : '',
    running: true,
    isSubagent: i > 0,
  }))

  const p2 = sidePanel(baseState(), {}, 160, {
    inboxCount: 2,
    inboxItems: [{ agentId: 'session-abc123', toolName: 'bash' }],
    parallelSessions,
    gitStatus: { branch: 'dev', modified: 3, untracked: 1 },
  })
  const plain2 = p2.body.map(stripAnsi).join('\n')
  assert.ok(plain2.includes(`${S.approval} 待答`))
  assert.match(plain2, /2 条待答 · \/inbox/)
  assert.match(plain2, /bash · #abc123/)
  assert.match(plain2, /◉ 并行/)
  assert.match(plain2, /另有 3 个/)

  // Verify no clock/CPU/RAM widgets
  assert.equal(/\b(CPU|RAM|内存)\b/iu.test(plain2), false)
})

test('sidePanel enforces strict maxRows priority pruning, bottom-anchored mascot, tiny maxRows safety, and NO_COLOR', () => {
  const st = baseState()
  const par = [{ id: 'p1', title: 'Sub 1', status: 'running', running: true, currentTool: 'bash' }]
  const opts = {
    inboxCount: 1,
    inboxItems: [{ agentId: 's9', toolName: 'edit_file' }],
    parallelSessions: par,
    gitStatus: 'dev (M1)',
    mascotPose: 'working',
  }

  // Tall viewport -> mascot anchored at bottom with blank padding before it
  const tall = sidePanel(st, {}, 160, { ...opts, maxRows: 48 })
  assert.equal(tall.body.length, 48)
  const mascotIdx = tall.body.findIndex(line => stripAnsi(line).includes('看板娘'))
  assert.ok(mascotIdx > 20)
  assert.equal(tall.body[mascotIdx - 1], '', 'mascot bottom-anchored with blank spacer')

  // Medium viewport -> keeps pendingAlert + core, drops lower priority blocks cleanly
  const med = sidePanel(st, {}, 160, { ...opts, maxRows: 22 })
  assert.ok(med.body.length <= 22)
  const medPlain = med.body.map(stripAnsi).join('\n')
  assert.match(medPlain, /待答/)
  assert.match(medPlain, /上下文/)
  assert.equal(medPlain.includes('看板娘'), false, 'mascot pruned first')

  // Tiny viewport -> hard post-condition body.length <= maxRows
  for (const tinyRows of [1, 2, 3, 4, 6]) {
    const tiny = sidePanel(st, {}, 160, { ...opts, maxRows: tinyRows })
    assert.ok(tiny.body.length <= tinyRows, `expected <= ${tinyRows}, got ${tiny.body.length}`)
  }

  // NO_COLOR + 4 capability levels
  for (const cap of ['truecolor', 'ansi256', 'basic16', 'none']) {
    const pal = paletteOf(createTheme('midnight', { capability: cap }), cap)
    const rendered = sidePanel(st, {}, 160, { ...opts, palette: pal, capability: cap, maxRows: 40 })
    for (const row of rendered.body) {
      assert.ok(visibleWidth(row) <= rendered.width - 2)
      if (cap === 'none') {
        assert.equal(/\x1b\[/u.test(row), false, 'none capability must emit zero ANSI escapes')
      }
    }
  }
  const noPal = sidePanel(st, {}, 160, { ...opts, palette: null, maxRows: 40 })
  for (const row of noPal.body) {
    assert.equal(/\x1b\[/u.test(row), false)
    assert.ok(visibleWidth(row) <= noPal.width - 2)
  }
})

test('sidePanel pendingAlert renders real createPendingInbox approval and question items, and drawer integrates real createMonitorPanel + pinStore', async t => {
  const st = baseState()
  const inbox = createPendingInbox()
  inbox.add({
    type: 'waterfall',
    eventId: 'ev-app',
    agentId: 'session-123456',
    event: 'approval/request',
    request: { toolName: 'edit_file', reason: 'Apply patch' },
  })
  const appPanel = sidePanel(st, {}, 160, { inboxCount: inbox.count, inboxItems: inbox.items, maxRows: 40 })
  const appPlain = appPanel.body.map(stripAnsi).join('\n')
  assert.match(appPlain, /edit_file/)
  assert.match(appPlain, /#123456/)

  const qInbox = createPendingInbox()
  qInbox.add({
    type: 'waterfall',
    eventId: 'ev-q',
    agentId: 'session-abcdef',
    event: 'user-questions/request',
    request: { questions: [{ id: 'q1', question: 'Deploy target?' }] },
  })
  const qPanel = sidePanel(st, {}, 160, { inboxCount: qInbox.count, inboxItems: qInbox.items, maxRows: 40 })
  const qPlain = qPanel.body.map(stripAnsi).join('\n')
  assert.match(qPlain, /Deploy target\?/)
  assert.match(qPlain, /#abcdef/)

  // Real createSidepanelDrawer + real createMonitorPanel + real createMonitorStore + createPinStore
  const pinStore = createPinStore({ storagePath: null })
  const monitorStore = createMonitorStore({
    rpc: async () => ({
      items: [
        { sessionId: 'mon-real-1', title: 'Real Worker', running: true, updatedAt: Date.now() },
      ],
    }),
    openStream: opts => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'snapshot', records: [] }
        await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
      },
    }),
    getPinnedIds: () => pinStore.list(),
    wait: async () => {},
  })
  t.after(() => monitorStore.stop())

  const drawer = createSidepanelDrawer({ cwd: '.', monitorStore, pinStore })
  t.after(() => drawer.stop())

  drawer.setTab('monitor', { focus: true })
  await monitorStore.start()
  for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve))

  const lines = drawer.renderPanelBody(38, null, { height: 12 }).map(stripAnsi).join('\n')
  assert.match(lines, /Real Worker/)
  assert.equal(drawer.handleKey('p'), true, 'p toggles pin through real monitorPanel -> pinStore')
  assert.equal(pinStore.has('mon-real-1'), true)
})
