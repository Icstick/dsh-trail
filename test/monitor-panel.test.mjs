import test from 'node:test'
import assert from 'node:assert/strict'
import { createMonitorPanel } from '../src/ui/monitor-panel.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { S, CHECK } from '../src/render/symbols.mjs'

const makeRows = () => [
  {
    node: {
      id: 's-pend',
      title: 'Pending Session',
      status: 'pending',
      hasPending: true,
      pendingTool: 'bash',
      running: true,
      isPinned: true,
      isWatched: false,
      contextPercent: 45,
      updatedAt: Date.now() - 5000,
      currentTool: '',
      lastError: '',
    },
    depth: 0,
    isLastChild: false,
    treePrefix: '',
  },
  {
    node: {
      id: 's-run',
      title: 'Running Subagent',
      status: 'running',
      hasPending: false,
      pendingTool: '',
      running: true,
      isPinned: false,
      isWatched: true,
      contextPercent: 70,
      updatedAt: Date.now() - 1000,
      currentTool: 'edit_file',
      lastError: '',
    },
    depth: 1,
    isLastChild: true,
    treePrefix: '╰─ ',
  },
  {
    node: {
      id: 's-err',
      title: 'Failed Worker',
      status: 'error',
      hasPending: false,
      pendingTool: '',
      running: false,
      isPinned: false,
      isWatched: false,
      contextPercent: 10,
      updatedAt: Date.now() - 20_000,
      currentTool: '',
      lastError: 'timeout',
    },
    depth: 0,
    isLastChild: false,
    treePrefix: '',
  },
  {
    node: {
      id: 's-done',
      title: 'Done Worker',
      status: 'done',
      hasPending: false,
      pendingTool: '',
      running: false,
      isPinned: false,
      isWatched: false,
      contextPercent: null,
      updatedAt: Date.now() - 30_000,
      currentTool: '',
      lastError: '',
    },
    depth: 0,
    isLastChild: true,
    treePrefix: '',
  },
]

test('tasks prioritize attention, hide idle sessions and follow selection on reorder', () => {
  const rows = makeRows()
  rows.push({ node: { id: 'idle', status: 'idle' } })
  rows[3].node.resultPreview = 'Ready to ship'
  rows[3].node.lastTurnDurationMs = 4200
  let opened
  const panel = createMonitorPanel({ tasks: true, getRows: () => rows, onSwitchSession: id => { opened = id } })
  assert.deepEqual(panel.rows.map(r => r.node.status), ['pending', 'error', 'running', 'done'])
  assert.match(panel.renderLines(110).lines.join('\n'), /4\.2s Ready to ship/u)
  panel.handleKey('down')
  rows[2].node.status = 'running'
  rows[2].node.updatedAt = 0
  panel.handleKey('enter')
  assert.equal(opened, 's-err')
  panel.handleKey('/')
  panel.handleKey('ship', 'ship')
  assert.deepEqual(panel.rows.map(r => r.node.id), ['s-done'])
})

test('createMonitorPanel implements read-only Pane seam (kind: monitor, acceptsPrompt: false)', () => {
  const panel = createMonitorPanel({ getRows: () => makeRows() })
  assert.equal(panel.kind, 'monitor')
  assert.equal(panel.acceptsPrompt, false)
  assert.equal(panel.sessionId, null)
  assert.match(panel.id, /^monitor-/u)
  assert.equal(typeof panel.start, 'function')
  assert.equal(typeof panel.stop, 'function')
  assert.equal(typeof panel.dispose, 'function')
  assert.equal(typeof panel.renderLines, 'function')
  assert.equal(typeof panel.handleKey, 'function')
  assert.equal(typeof panel.scrollBy, 'function')
})

test('monitorPanel renders compact and full modes safely across all 4 color levels and NO_COLOR', () => {
  const panel = createMonitorPanel({ getRows: () => makeRows(), now: () => Date.now() })

  const caps = ['truecolor', 'ansi256', 'basic16', 'none']
  for (const cap of caps) {
    const pal = paletteOf(createTheme('midnight', { capability: cap }), cap)
    for (const width of [28, 42, 80]) {
      const { lines } = panel.renderLines(width, pal, { height: 12, focused: true })
      assert.ok(lines.length >= 1 && lines.length <= 12)
      for (const line of lines) {
        assert.ok(visibleWidth(line) <= width, `line exceeded ${width} cols: ${visibleWidth(line)}`)
        if (cap === 'none') {
          assert.equal(/\x1b\[/u.test(line), false, 'none capability must emit zero ANSI escapes')
        }
      }
      const plain = lines.map(stripAnsi).join('\n')
      assert.ok(plain.includes(S.approval), 'pending glyph includes U+FE0E')
      assert.ok(plain.includes(S.error), 'error glyph includes U+FE0E')
      assert.ok(plain.includes(CHECK))
      assert.ok(plain.includes('★'))
    }
  }

  // palette = null (NO_COLOR)
  const noColor = panel.renderLines(80, null, { height: 12, focused: true })
  for (const line of noColor.lines) {
    assert.equal(/\x1b\[/u.test(line), false)
    assert.ok(visibleWidth(line) <= 80)
  }

  // compact option
  const compactPanel = createMonitorPanel({ compact: true, getRows: () => makeRows() })
  const compactRes = compactPanel.renderLines(30, null, { height: 10, focused: false })
  assert.ok(compactRes.lines.length >= 1 && compactRes.lines.length <= 10)
  for (const line of compactRes.lines) {
    assert.ok(visibleWidth(line) <= 30)
  }
})

test('monitorPanel handles navigation, / live filtering, Enter, s, p, i, r, and q/Esc keys', async () => {
  const allRows = makeRows()
  let active = null
  let refreshes = 0
  const switched = []
  const split = []
  const pinned = []
  let inboxOpens = 0
  let closes = 0

  const store = {
    loading: false,
    error: '',
    getRows(query = '') {
      const q = query.trim().toLowerCase()
      return q ? allRows.filter(r => r.node.title.toLowerCase().includes(q)) : allRows
    },
    setActive(val) { active = val },
    start() {},
    refreshNow() { refreshes += 1; return Promise.resolve([]) },
    reconcile() {},
  }

  const panel = createMonitorPanel({
    store,
    onSwitchSession: id => switched.push(id),
    onSplitSession: id => split.push(id),
    onTogglePin: id => pinned.push(id),
    onOpenInbox: () => { inboxOpens += 1 },
    onClose: () => { closes += 1 },
  })

  panel.start()
  assert.equal(active, true)

  // Cursor movement: j/k/down/up/End/Home
  assert.equal(panel.cursor, 0)
  assert.equal(panel.handleKey('j', 'j'), true)
  assert.equal(panel.cursor, 1)
  assert.equal(panel.handleKey('k', 'k'), true)
  assert.equal(panel.cursor, 0)
  assert.equal(panel.handleKey('\x1b[F', '\x1b[F'), true) // End
  assert.equal(panel.cursor, 3)
  assert.equal(panel.handleKey('\x1b[H', '\x1b[H'), true) // Home
  assert.equal(panel.cursor, 0)

  // Enter switches, s splits, p pins, i opens inbox, r refreshes
  assert.equal(panel.handleKey('\r', '\r'), true)
  assert.deepEqual(switched, ['s-pend'])
  assert.equal(panel.handleKey('s', 's'), true)
  assert.deepEqual(split, ['s-pend'])
  assert.equal(panel.handleKey('p', 'p'), true)
  assert.deepEqual(pinned, ['s-pend'])
  assert.equal(panel.handleKey('i', 'i'), true)
  assert.equal(inboxOpens, 1)
  assert.equal(panel.handleKey('r', 'r'), true)
  assert.equal(refreshes, 1)

  // '/' enters live filter mode
  assert.equal(panel.handleKey('/', '/'), true)
  assert.equal(panel.filtering, true)
  for (const ch of 'fail') panel.handleKey(ch, ch)
  assert.equal(panel.filter, 'fail')
  assert.equal(panel.rows.length, 1)
  assert.equal(panel.selected.id, 's-err')

  // Enter exits filter input mode while keeping filter active
  assert.equal(panel.handleKey('\r', '\r'), true)
  assert.equal(panel.filtering, false)
  assert.equal(panel.filter, 'fail')

  // First q/Esc clears filter before closing
  assert.equal(panel.handleKey('q', 'q'), true)
  assert.equal(panel.filter, '')
  assert.equal(closes, 0)

  // Second Esc closes panel
  assert.equal(panel.handleKey('\x1b', '\x1b'), true)
  assert.equal(closes, 1)

  panel.stop()
  assert.equal(active, false)
})

test('monitorPanel supports scrollBy, PgUp/PgDn, and loading/error/empty render states', () => {
  const manyRows = Array.from({ length: 12 }, (_, i) => ({
    node: {
      id: `s-${i}`,
      title: `Worker ${i}`,
      status: 'running',
      hasPending: false,
      pendingTool: '',
      running: true,
      isPinned: false,
      isWatched: false,
      contextPercent: 10 + i,
      updatedAt: Date.now() - i * 1000,
      currentTool: 'bash',
      lastError: '',
    },
    depth: 0,
    isLastChild: i === 11,
    treePrefix: '',
  }))

  const panel = createMonitorPanel({ getRows: () => manyRows })
  // Initial render establishes lastViewportRows (height 7 -> header 3 + footer 1 => bodyH = 3)
  panel.renderLines(60, null, { height: 7, focused: true })
  assert.equal(panel.cursor, 0)
  assert.equal(panel.scroll, 0)

  // PgDn and PgUp jump by viewport rows
  assert.equal(panel.handleKey('\x1b[6~', '\x1b[6~'), true) // PgDn
  assert.ok(panel.cursor > 0)
  const afterPgDn = panel.cursor
  assert.equal(panel.handleKey('\x1b[5~', '\x1b[5~'), true) // PgUp
  assert.ok(panel.cursor < afterPgDn)
  assert.equal(panel.cursor, 0)

  // scrollBy follows TUI wheel convention: negative scrolls down (toward later rows), positive scrolls up
  panel.scrollBy(-4)
  assert.ok(panel.scroll > 0)
  panel.scrollBy(100)
  assert.equal(panel.scroll, 0)

  // loading / error / empty states
  let storeState = { loading: true, error: '', getRows: () => [] }
  const statePanel = createMonitorPanel({ store: storeState })
  const loadingPlain = statePanel.renderLines(60, null, { height: 8, focused: true }).lines.map(stripAnsi).join('\n')
  assert.match(loadingPlain, /加载|loading/i)

  storeState.loading = false
  storeState.error = 'connection refused'
  const errorPlain = statePanel.renderLines(60, null, { height: 8, focused: true }).lines.map(stripAnsi).join('\n')
  assert.match(errorPlain, /connection refused/)

  storeState.error = ''
  const emptyPlain = statePanel.renderLines(60, null, { height: 8, focused: true }).lines.map(stripAnsi).join('\n')
  assert.match(emptyPlain, /暂无|No matching|No active|没有/i)
})
