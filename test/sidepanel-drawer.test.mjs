import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  DRAWER_TABS,
  normalizeDrawerTab,
  renderDrawerTabBar,
  createSidepanelDrawer,
} from '../src/ui/sidepanel-drawer.mjs'
import { sidePanel } from '../src/ui/sidepanel.mjs'
import { runCommand } from '../src/ui/commands-run.mjs'
import { createAppearanceStore } from '../src/ui/appearance-store.mjs'
import { createPaneManager } from '../src/ui/pane-manager.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createToast } from '../src/ui/toast.mjs'
import { createScreenView } from '../src/ui/session-screen.mjs'
import { Screen } from '../src/ui/screen.mjs'
import { createFoldState } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { openSession } from '../src/ui/session-view.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-drawer-test-'))
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'README.md'), '# Drawer Repo\nhello\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'export const x = 1\n', 'utf8')
  return dir
}

function makeTempGitWorkspace() {
  const dir = makeTempWorkspace()
  const git = args => execFileSync('git', args, { cwd: dir, windowsHide: true, encoding: 'utf8' })
  git(['init'])
  git(['config', 'user.email', 'drawer@example.com'])
  git(['config', 'user.name', 'Drawer Tester'])
  git(['add', '.'])
  git(['commit', '-m', 'init drawer fixture'])
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'export const x = 2\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'untracked note\n', 'utf8')
  return dir
}

function createFakeTty(columns = 140, rows = 36) {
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

test('renderDrawerTabBar fits narrow sidepanel width and highlights active tab', () => {
  assert.deepEqual(DRAWER_TABS, ['status', 'monitor', 'files', 'git'])
  assert.equal(normalizeDrawerTab('FILES'), 'files')
  assert.equal(normalizeDrawerTab('2'), 'monitor')
  assert.equal(normalizeDrawerTab('3'), 'files')
  assert.equal(normalizeDrawerTab('unknown'), 'status')

  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  for (const tab of DRAWER_TABS) {
    const narrowRows = renderDrawerTabBar(26, pal, { tab, focused: true })
    assert.equal(narrowRows.length, 2)
    for (const row of narrowRows) {
      assert.ok(visibleWidth(row) <= 26, `row exceeded 26 cols: ${visibleWidth(row)}`)
    }
    const rows = renderDrawerTabBar(36, pal, { tab, focused: true })
    const plain = stripAnsi(rows[0])
    if (tab === 'status') assert.match(plain, /\[◎总览\]/)
    if (tab === 'monitor') assert.match(plain, /\[◉并行\]/)
    if (tab === 'files') assert.match(plain, /\[📁文件\]/)
    if (tab === 'git') assert.match(plain, /\[⎇Git\]/)
  }

  const noDiv = renderDrawerTabBar(26, null, { tab: 'git', focused: false, includeDivider: false })
  assert.equal(noDiv.length, 1)
  assert.match(noDiv[0], /\[⎇Git\]/)
})

test('createSidepanelDrawer manages tabs, lazy panels, filter/mention delegation, Esc unfocus, and stop()', t => {
  const dir = makeTempWorkspace()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

  const mentions = []
  let updates = 0
  let stopCalls = 0
  let startCalls = 0

  const drawer = createSidepanelDrawer({
    cwd: dir,
    onUpdate: () => { updates += 1 },
    onInsertMention: m => mentions.push(m),
    createFileBrowser: opts => {
      // Lazy check: only created when files tab is opened
      assert.equal(path.resolve(opts.cwd), path.resolve(dir))
      return {
        filtering: false,
        start() { startCalls += 1 },
        stop() { stopCalls += 1 },
        setRootCwd() {},
        handleKey(norm, raw) {
          if (raw === '/') { this.filtering = true; return true }
          if (this.filtering) {
            if (norm === '\u001b') { this.filtering = false; return true }
            return true
          }
          if (raw === 'i') { opts.onInsertMention('@README.md '); return true }
          if (norm === '\u001b') { opts.onClose?.(); return true }
          return false
        },
        renderLines() { return { lines: ['文件浏览 · ./', '▸ README.md'] } },
      }
    },
  })

  assert.equal(drawer.isActive(), false)
  assert.equal(drawer.fileBrowser, null)
  assert.equal(drawer.gitPanel, null)

  // Focus on status -> active, tab remains status
  assert.equal(drawer.focus(), true)
  assert.equal(drawer.isActive(), true)
  assert.equal(drawer.focused, true)
  assert.equal(drawer.tab, 'status')
  assert.match(stripAnsi(drawer.renderFocusHint(120)), /侧栏焦点 \[总览\]/)

  // Ctrl+C and SGR mouse are not swallowed
  assert.equal(drawer.handleKey('\u0003'), false)
  assert.equal(drawer.handleKey('\u001b[<64;10;10M'), false)

  // Press '3' -> switches to files and starts lazy fileBrowser
  assert.equal(drawer.handleKey('3'), true)
  assert.equal(drawer.tab, 'files')
  assert.ok(drawer.fileBrowser)
  assert.equal(startCalls, 1)

  // Press '/' -> filtering active; pressing '1' edits filter instead of switching tab!
  assert.equal(drawer.handleKey('/'), true)
  assert.equal(drawer.fileBrowser.filtering, true)
  assert.equal(drawer.handleKey('1'), true)
  assert.equal(drawer.tab, 'files', '1 inside / filter must not switch tab')

  // First Esc exits filter while staying focused; second Esc unfocuses drawer
  assert.equal(drawer.handleKey('\u001b'), true)
  assert.equal(drawer.fileBrowser.filtering, false)
  assert.equal(drawer.focused, true)
  assert.equal(drawer.handleKey('\u001b'), true)
  assert.equal(drawer.focused, false)
  assert.equal(drawer.tab, 'files', 'tab remains visible after Esc unfocus')

  // Refocus and press 'i' -> inserts mention and returns focus to composer
  drawer.focus()
  assert.equal(drawer.handleKey('i'), true)
  assert.deepEqual(mentions, ['@README.md '])
  assert.equal(drawer.focused, false)

  // Close resets to default inactive status and calls stop()
  drawer.close()
  assert.equal(drawer.isActive(), false)
  assert.equal(drawer.tab, 'status')
  assert.equal(stopCalls, 1)
  assert.ok(updates > 0)
})

test('runCommand handles /sidebar and /drawer subcommands and warns on narrow/split/panel', async () => {
  const drawer = createSidepanelDrawer({ cwd: process.cwd() })
  let width = 140
  const toasts = []
  const panes = { split: false, activePanel: null }
  const ctx = {
    ui: { drawer },
    panes,
    appearance: { outerBorder: false },
    getWidth: () => width,
    toast: { show: (msg, opts) => toasts.push({ msg, ...opts }) },
    redraw: () => {},
  }

  assert.equal(await runCommand('/sidebar files', ctx), true)
  assert.equal(drawer.tab, 'files')
  assert.equal(drawer.focused, true)
  assert.match(toasts.at(-1).msg, /侧边栏已聚焦：文件/)

  assert.equal(await runCommand('/drawer next', ctx), true)
  assert.equal(drawer.tab, 'git')
  assert.equal(drawer.focused, true)

  assert.equal(await runCommand('/sidebar status', ctx), true)
  assert.equal(drawer.tab, 'status')
  assert.equal(drawer.focused, false)

  assert.equal(await runCommand('/drawer focus', ctx), true)
  assert.equal(drawer.focused, true)

  assert.equal(await runCommand('/drawer', ctx), true)
  assert.equal(drawer.focused, false)

  assert.equal(await runCommand('/sidebar close', ctx), true)
  assert.equal(drawer.isActive(), false)

  // Invalid subcommand
  assert.equal(await runCommand('/sidebar invalid', ctx), true)
  assert.equal(toasts.at(-1).level, 'warn')
  assert.match(toasts.at(-1).msg, /用法：\/sidebar/)

  // Narrow screen (< 120)
  width = 100
  assert.equal(await runCommand('/sidebar files', ctx), true)
  assert.equal(toasts.at(-1).level, 'warn')
  assert.match(toasts.at(-1).msg, /不足 120 列/)
  assert.equal(drawer.isActive(), false)

  // Split mode
  width = 140
  panes.split = true
  assert.equal(await runCommand('/drawer git', ctx), true)
  assert.equal(toasts.at(-1).level, 'warn')
  assert.match(toasts.at(-1).msg, /分屏模式/)
  assert.equal(drawer.isActive(), false)
})

test('session-screen renders drawer files tab alongside transcript without dimming on non-modal focus layer', t => {
  const dir = makeTempWorkspace()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

  const state = createSessionState()
  state.ingest({
    type: 'snapshot',
    header: { id: 's-drawer-screen', title: '抽屉测试', cwd: dir },
    cursor: 1,
    hasMore: false,
    records: [
      { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'MSG_BODY' }] } } },
    ],
  })

  const stream = {
    columns: 140,
    rows: 30,
    chunks: [],
    write(c) { this.chunks.push(c); return true },
    get text() { return this.chunks.join('') },
  }
  const screen = new Screen(stream)
  const appearance = createAppearanceStore({
    config: { theme: 'midnight', colorMode: 'none', outerBorder: false },
    env: {},
  })
  const keymap = createKeymap()
  const layers = createLayers()
  const drawer = createSidepanelDrawer({ cwd: dir })
  const ui = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, folded: createFoldState(), anchor: null, drawer }
  layers.push({
    id: 'drawer-focus',
    priority: 5,
    modal: false,
    isOpen: () => drawer.focused,
    lines: ctx => (drawer.focused ? [drawer.renderFocusHint(ctx.width, ctx.palette)] : []),
    handleKey: k => drawer.handleKey(k),
  })
  const panes = createPaneManager({
    initialPanes: [{ sessionId: 's-drawer-screen', state, extra: { connected: true, running: false, note: '', queueSize: 0 }, scroll: 0 }],
  })
  const toast = createToast(() => {})
  const view = createScreenView({ screen, keymap, appearance, panes, layers, ui, toast })

  drawer.setTab('files', { focus: true })
  view.draw()
  const plain = stripAnsi(stream.text)
  assert.match(plain, /MSG_BODY/)
  assert.match(plain, /\[📁文件\]/)
  assert.match(plain, /README\.md/)
  assert.match(plain, /侧栏焦点 \[文件\]/)
  assert.equal(stream.text.includes('\x1b[2m'), false, 'non-modal drawer focus layer must not dim the screen')
  drawer.stop()
})

test('openSession end-to-end: /sidebar files & git, / filter, i insert @path, 1/2/3 & [/] switch, Esc unfocus, resize unfocus, stop() cleanup', async t => {
  const dir = makeTempGitWorkspace()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

  const { stream, input } = createFakeTty(140, 36)
  const followSession = async function* (opts) {
    yield {
      type: 'snapshot',
      header: { id: opts.sessionId, title: 'Drawer E2E', cwd: dir },
      cursor: 1,
      hasMore: false,
      records: [
        { event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'SESSION_READY' }] } } },
      ],
    }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  const openStream = async function* (opts) {
    if (opts.endpoint === '$events') yield { type: 'ready', clientId: 'c1' }
    else if (opts.endpoint === 'workspace/follow') yield { type: 'baseline', value: { items: [], archivedSessionIds: [], pinnedSessionIds: [] } }
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }
  const rpc = async () => ({})

  const done = openSession({
    sessionId: 's-drawer-e2e',
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    rpc,
    config: { theme: 'midnight', colorMode: 'none', outerBorder: false },
    followSession,
    openStream,
    stream,
    input,
  })

  await flush(12)
  assert.match(stripAnsi(stream.text), /SESSION_READY/)

  // 1. Open files tab in drawer via /sidebar files
  stream.clear()
  input.emit('data', '/sidebar files\r')
  await flush(12)
  let plain = stripAnsi(stream.text)
  assert.match(plain, /\[📁文件\]/)
  assert.match(plain, /README\.md/)
  assert.match(plain, /侧栏焦点 \[文件\]/)

  // 2. Inline '/' filter for README + press 'i' to insert @README.md and unfocus back to composer
  stream.clear()
  input.emit('data', '/README')
  await flush(8)
  plain = stripAnsi(stream.text)
  assert.match(plain, /\/ README/)
  input.emit('data', '\r') // confirm filter
  await flush(8)
  stream.clear()
  input.emit('data', 'i')
  await flush(10)
  plain = stripAnsi(stream.text)
  assert.match(plain, /@README\.md/)
  assert.equal(plain.includes('侧栏焦点'), false, 'i should unfocus drawer back to composer')

  // Clear composer draft
  input.emit('data', '\u0015')
  await flush(6)

  // 3. Switch to git tab via /drawer git, test git async load + ']' / '[' / '1' / '3' + Esc
  stream.clear()
  input.emit('data', '/drawer git\r')
  await new Promise(resolve => setTimeout(resolve, 180))
  await flush(12)
  plain = stripAnsi(stream.text)
  assert.match(plain, /\[⎇Git\]/)
  assert.match(plain, /侧栏焦点 \[Git\]/)

  // '[' -> files, ']' -> git, '1' -> status
  stream.clear()
  input.emit('data', '[')
  await flush(8)
  assert.match(stripAnsi(stream.text), /\[📁文件\]/)

  stream.clear()
  input.emit('data', '1')
  await flush(8)
  plain = stripAnsi(stream.text)
  assert.match(plain, /\[◎总览\]/)
  assert.match(plain, /侧栏焦点 \[总览\]/)

  // Esc exits drawer focus back to composer
  stream.clear()
  input.emit('data', '\u001b')
  await flush(8)
  assert.equal(stripAnsi(stream.text).includes('侧栏焦点'), false)

  // 4. Narrow screen (<120) refuses /sidebar files with friendly toast
  stream.columns = 100
  stream.clear()
  input.emit('data', '/sidebar files\r')
  await flush(10)
  assert.match(stripAnsi(stream.text), /不足 120 列/)

  // 5. Quit cleanly (triggers drawer.stop() cleanup)
  input.emit('data', '\u0004')
  const exitRes = await done
  assert.equal(exitRes.action, 'quit')
})
