import test from 'node:test'
import assert from 'node:assert/strict'
import { createPaneManager, isSessionPane, isToolPane } from '../src/ui/pane-manager.mjs'

const makeSessionPane = (sessionId, { title = sessionId } = {}) => {
  const calls = []
  return {
    sessionId,
    state: { header: { id: sessionId, title }, projections: {}, events: [], streaming: new Map() },
    extra: { connected: true, running: false, note: '', queueSize: 0 },
    scroll: 5,
    calls,
    start() { calls.push('start:' + this.sessionId) },
    stop() { calls.push('stop:' + this.sessionId) },
    retarget(nextId) {
      this.stop()
      this.sessionId = nextId
      this.scroll = 0
      this.start()
    },
  }
}

const makeToolPane = (kind = 'files', id = 'files-1') => {
  const calls = []
  return {
    kind,
    id,
    sessionId: null,
    state: null,
    extra: { connected: true, running: false, note: '' },
    scroll: 0,
    title: kind === 'files' ? '文件浏览' : 'Git',
    calls,
    start() { calls.push('start') },
    stop() { calls.push('stop') },
  }
}

test('isSessionPane and isToolPane classify session panes, tool panes, and null safely', () => {
  const sPane = makeSessionPane('s1')
  const tPane = makeToolPane('files')
  assert.equal(isSessionPane(sPane), true)
  assert.equal(isToolPane(sPane), false)
  assert.equal(isSessionPane(tPane), false)
  assert.equal(isToolPane(tPane), true)
  assert.equal(isSessionPane(null), false)
  assert.equal(isToolPane(undefined), false)
})

test('createPaneManager exposes frozen panes view, tracks focus/MRU, and cleans focus transitions', () => {
  const p0 = makeSessionPane('s0')
  const p1 = makeSessionPane('s1')
  const cleanups = []
  const changes = []
  const manager = createPaneManager({
    initialPanes: [p0, p1],
    orientation: 'vertical',
    onCleanup: info => cleanups.push(info),
    onChange: ({ reason }) => changes.push(reason),
  })

  assert.equal(Object.isFrozen(manager.panes), true)
  assert.equal(manager.count, 2)
  assert.equal(manager.focus, 0)
  assert.equal(manager.focusedPane, p0)
  assert.equal(manager.activeSessionPane(), p0)
  assert.ok(manager.getMruTimestamp('s0') > 0)

  manager.focusNext()
  assert.equal(manager.focus, 1)
  assert.equal(manager.focusedPane, p1)
  assert.equal(manager.activeSessionPane(), p1)
  assert.ok(manager.getMruTimestamp('s1') >= manager.getMruTimestamp('s0'))
  assert.equal(cleanups.at(-1).reason, 'focus')
  assert.equal(cleanups.at(-1).clearAnchor, true)
  assert.equal(cleanups.at(-1).clearEditing, true)
  assert.equal(cleanups.at(-1).clearInput, true)
  assert.ok(changes.includes('focus'))
})

test('retargetPane restarts target session pane and clears stale UI state and toast', () => {
  const p0 = makeSessionPane('s0')
  const p1 = makeSessionPane('s1')
  const tool = makeToolPane('git', 'git-1')
  const cleanups = []
  const manager = createPaneManager({
    initialPanes: [p0, p1],
    onCleanup: info => cleanups.push(info),
  })
  manager.setSplit(true)

  const retargeted = manager.retargetPane(0, 's2')
  assert.equal(retargeted, p0)
  assert.equal(p0.sessionId, 's2')
  assert.equal(p0.scroll, 0)
  assert.deepEqual(p0.calls, ['stop:s0', 'start:s2'])
  assert.equal(cleanups.at(-1).reason, 'retarget')
  assert.equal(cleanups.at(-1).prevSessionId, 's0')
  assert.equal(cleanups.at(-1).nextSessionId, 's2')
  assert.equal(cleanups.at(-1).clearToastPane, 0)
  assert.equal(cleanups.at(-1).clearAnchor, true)
  assert.equal(cleanups.at(-1).forceSearchReset, true)

  // Replacing a tool pane with a session fails cleanly without createPaneFor, or replaces it when createPaneFor is set
  manager.openToolSplit(tool)
  assert.equal(manager.retargetPane(1, 's3'), null)
  assert.equal(tool.sessionId, null)
})

test('openSplit, openToolSplit, and swapPanes maintain single session anchor and always clear anchor on swap', () => {
  const created = []
  const p0 = makeSessionPane('s0')
  const cleanups = []
  const manager = createPaneManager({
    initialPanes: [p0],
    createPaneFor: id => {
      const next = makeSessionPane(id)
      created.push(next)
      return next
    },
    onCleanup: info => cleanups.push(info),
  })

  const second = manager.openSplit('s0', 'horizontal')
  assert.equal(manager.count, 2)
  assert.equal(manager.split, true)
  assert.equal(manager.orientation, 'horizontal')
  assert.equal(manager.focus, 1)
  assert.equal(second.calls[0], 'start:s0')

  // Swapping two panes watching the same sessionId still clears anchor (BUG-T3-2)
  assert.equal(manager.swapPanes(), true)
  assert.equal(manager.panes[0], second)
  assert.equal(manager.panes[1], p0)
  assert.equal(cleanups.at(-1).reason, 'swap')
  assert.equal(cleanups.at(-1).clearAnchor, true)
  assert.equal(cleanups.at(-1).clearEditing, true)

  // openToolSplit replaces a non-session pane rather than destroying the last session pane
  const tool1 = makeToolPane('files', 'files-1')
  const tool2 = makeToolPane('git', 'git-1')
  manager.setFocus(0) // focused on second ('s0'), opposite is p0 ('s0')
  manager.openToolSplit(tool1)
  assert.equal(manager.panes.filter(isSessionPane).length, 1)
  assert.equal(manager.focusedPane, tool1)
  assert.equal(manager.activeSessionPane(), second)

  manager.setFocus(0) // focused on single session pane, opposite is tool1
  manager.openToolSplit(tool2)
  assert.deepEqual(tool1.calls, ['start', 'stop'])
  assert.equal(manager.panes.filter(isSessionPane).length, 1)
  assert.equal(manager.focusedPane, tool2)
})

test('closePane stops closed pane, updates split/focus, and emits centralized cleanup including toast', () => {
  const p0 = makeSessionPane('s0')
  const p1 = makeSessionPane('s1')
  const cleanups = []
  const manager = createPaneManager({
    initialPanes: [p0],
    onCleanup: info => cleanups.push(info),
  })
  assert.deepEqual(manager.closePane(0), { closed: false, reason: 'last-pane' })

  const tool = makeToolPane('files')
  manager.openToolSplit(tool)
  const toolClose = manager.closePane(1)
  assert.deepEqual(toolClose, {
    closed: true,
    kind: 'pane',
    closedIndex: 1,
    closedPane: tool,
    wasSession: false,
  })
  assert.equal(manager.split, false)
  assert.equal(manager.focus, 0)
  assert.equal(cleanups.at(-1).reason, 'close')
  assert.equal(cleanups.at(-1).clearAnchor, true)
  assert.equal(cleanups.at(-1).clearEditing, true)
  assert.equal(cleanups.at(-1).clearInput, false)
  assert.equal(cleanups.at(-1).clearToastPane, 1)

  const manager2 = createPaneManager({
    initialPanes: [p0, p1],
    onCleanup: info => cleanups.push(info),
  })
  manager2.setSplit(true)
  manager2.setFocus(1)
  const sessionClose = manager2.closePane(1)
  assert.equal(sessionClose.wasSession, true)
  assert.equal(cleanups.at(-1).clearInput, true)
  assert.equal(cleanups.at(-1).clearToastPane, 1)
  assert.ok(p1.calls.includes('stop:s1'))
})

test('openPanel, closePanel, and promotePanel manage fullscreen tool overlays cleanly', () => {
  const p0 = makeSessionPane('s0')
  const panel1 = makeToolPane('files', 'panel-1')
  const panel2 = makeToolPane('git', 'panel-2')
  const manager = createPaneManager({ initialPanes: [p0] })

  assert.equal(manager.openPanel(panel1), panel1)
  assert.equal(manager.activePanel, panel1)
  assert.deepEqual(panel1.calls, ['start'])

  assert.equal(manager.openPanel(panel2), panel2)
  assert.deepEqual(panel1.calls, ['start', 'stop'])
  assert.equal(manager.activePanel, panel2)

  assert.equal(manager.closePanel(), true)
  assert.equal(manager.activePanel, null)
  assert.deepEqual(panel2.calls, ['start', 'stop'])

  manager.openPanel(panel1)
  assert.equal(manager.promotePanel(panel1), true)
  assert.equal(manager.activePanel, null)
  assert.equal(manager.split, true)
  assert.equal(manager.count, 2)
  assert.equal(manager.focusedPane, panel1)

  panel1.stop = () => { throw new Error('boom') }
  assert.doesNotThrow(() => manager.stopAll())
})

test('adjustSplitRatio and resetSplitRatio clamp cleanly to minimum pane dimensions', () => {
  const manager = createPaneManager({
    initialPanes: [makeSessionPane('s0')],
    splitRatio: 0.5,
    createPaneFor: id => makeSessionPane(id),
  })
  assert.deepEqual(manager.adjustSplitRatio(0.1, { columns: 100, rows: 24 }), {
    ok: false,
    reason: 'no-split',
    ratio: 0.5,
  })

  manager.openSplit('s1')
  assert.deepEqual(manager.adjustSplitRatio(0.1, { columns: 20, rows: 24 }), {
    ok: false,
    reason: 'too-narrow',
    ratio: 0.5,
  })

  const wider = manager.adjustSplitRatio(0.4, { columns: 103, rows: 24, outerBorder: false })
  assert.equal(wider.ok, true)
  assert.equal(wider.ratio, 0.8)

  assert.deepEqual(manager.resetSplitRatio(), { ok: true, ratio: 0.5 })
})
