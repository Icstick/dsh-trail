// Offline unit tests for src/cli/home.mjs (Scheme A multi-level menu workbench):
// non-TTY fallback, honest connection banner states, multi-level navigation,
// picker roundtrip, live reprobe/theme/doctor, and inline grapheme/CJK/security editor.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { home } from '../src/cli/home.mjs'
import { Screen } from '../src/ui/screen.mjs'
import { buildMenuPage } from '../src/cli/home-menu.mjs'
import { createInputProcessor } from '../src/cli/home-input.mjs'
import { visibleWidth, stripAnsi } from '../src/ui/width.mjs'

function makeTty(columns = 80, rows = 24) {
  const stdin = new EventEmitter()
  stdin.isRaw = false
  stdin.rawHistory = []
  stdin.setRawMode = val => { stdin.isRaw = Boolean(val); stdin.rawHistory.push(Boolean(val)) }
  stdin.resume = () => {}
  stdin.pause = () => {}
  stdin.setEncoding = () => {}

  const stdout = {
    isTTY: true,
    columns,
    rows,
    chunks: [],
    write(chunk) { this.chunks.push(String(chunk)); return true },
  }

  const frames = []
  const screen = {
    entered: 0,
    exited: 0,
    onResize: null,
    size: () => ({ columns: stdout.columns, rows: stdout.rows }),
    enter() { this.entered += 1 },
    exit() { this.exited += 1 },
    draw(lines, frame) { frames.push({ lines, frame }) },
  }

  return { stdin, stdout, screen, frames }
}

const frameText = frame => frame.lines.map(stripAnsi).join('\n')

test('home falls back to list() when stdout is not a TTY', async () => {
  let listed = 0
  let entered = 0
  await home({
    rpc: async () => ({}),
    open: async () => {},
    list: async () => { listed += 1 },
    picker: async () => {},
    stdout: { isTTY: false, write() {} },
    screen: { enter() { entered += 1 }, exit() {}, size: () => ({ columns: 80, rows: 24 }), draw() {} },
  })
  assert.equal(listed, 1)
  assert.equal(entered, 0)
})

test('home exits cleanly on q, Ctrl+C, Ctrl+D, and menu 8 without leaking listeners', async () => {
  for (const seq of ['q', '\u0003', '\u0004', '8']) {
    const { stdin, stdout, screen } = makeTty()
    const external = () => {}
    stdin.on('data', external)

    const run = home({
      rpc: async () => { throw new Error('should not rpc') },
      open: async () => {},
      list: async () => {},
      picker: async () => { throw new Error('should not pick') },
      stdin,
      stdout,
      screen,
      env: { NO_COLOR: '1' },
    })
    stdin.emit('data', seq)
    const outcome = await run
    assert.deepEqual(outcome, { quit: true })
    assert.equal(screen.entered, 1)
    assert.equal(screen.exited, 1)
    assert.equal(screen.onResize, null)
    assert.equal(stdin.isRaw, false)
    assert.deepEqual(stdin.listeners('data'), [external])
  }
})

test('home renders honest connected, auth_failed, and disconnected attachment status banners', async () => {
  const cases = [
    {
      initialStatus: {
        status: 'connected',
        base: 'http://127.0.0.1:3080',
        sourceLabel: '自动发现',
        totalCount: 12,
        runningCount: 2,
        recentSession: { id: 'session-abc', title: '修复测试', updatedAt: Date.now() },
        sessions: [{ id: 'session-abc', title: '修复测试', updatedAt: Date.now() }],
      },
      expectPattern: /\u25cf 已连接.*3080[\s\S]*12 个会话（2 运行中）/,
    },
    {
      initialStatus: {
        status: 'auth_failed',
        base: 'http://127.0.0.1:3080',
        error: '端口在线 · 鉴权被拒 (401)',
        hint: 'Web 模式只认一次性启动令牌',
        sessions: [],
      },
      expectPattern: /\u25d0 未鉴权.*401/,
    },
    {
      initialStatus: {
        status: 'disconnected',
        base: 'http://127.0.0.1:3080',
        error: '未检测到运行中的 DSH Host',
        hint: '启动 DSH 后按 r 扫描',
        sessions: [],
      },
      expectPattern: /\u25cb 未连接.*未检测到运行中的 DSH Host/,
    },
  ]

  for (const c of cases) {
    // 100 columns: outerBorder is on by default now, and the 80-column frame clips
    // the "401" out of the banner this test is about.
    const { stdin, stdout, screen, frames } = makeTty(100, 24)
    const run = home({
      rpc: async () => ({}),
      open: async () => {},
      list: async () => {},
      picker: async () => {},
      initialStatus: c.initialStatus,
      stdin,
      stdout,
      screen,
      env: { NO_COLOR: '1' },
    })
    const txt = frameText(frames[0])
    assert.match(txt, c.expectPattern, txt)
    stdin.emit('data', 'q')
    await run
  }
})

test('home navigates 3-level submenus, pops with Esc without quitting, triggers reprobe/theme/doctor/picker', async () => {
  const { stdin, stdout, screen, frames } = makeTty(90, 26)
  const opened = []
  let reprobed = 0
  let pickCalls = 0
  let doctorCalls = 0
  const cfg = {
    hosts: [{ name: 'cloud', base: 'http://127.0.0.1:13080', ssh: 'remote-host' }],
    base: 'http://127.0.0.1:3080',
    theme: 'midnight',
    colorMode: 'truecolor',
    details: { system: 'collapsed' },
  }

  const run = home({
    rpc: async () => ({ sessionId: 's-new' }),
    open: async (id, secondId) => { opened.push({ id, secondId }) },
    list: async () => {},
    picker: async () => {
      pickCalls += 1
      // First visit: user presses Esc/q -> should return cleanly into Home Menu!
      return { quit: true }
    },
    config: cfg,
    initialStatus: {
      status: 'disconnected',
      base: 'http://127.0.0.1:3080',
      error: '未检测到运行中的 DSH Host',
      hint: '按 r 扫描',
      sessions: [],
    },
    actions: {
      reprobe: async () => {
        reprobed += 1
        return {
          status: 'connected',
          base: 'http://127.0.0.1:51234',
          sourceLabel: '自动发现',
          totalCount: 2,
          runningCount: 1,
          recentSession: { id: 's-1', title: 'Recent Work', updatedAt: Date.now() },
          sessions: [
            { id: 's-1', title: 'Recent Work', updatedAt: Date.now() },
            { id: 's-2', title: 'Second Task', updatedAt: Date.now() - 1000 },
          ],
        }
      },
      refresh: async () => ({
        status: 'connected',
        base: 'http://127.0.0.1:51234',
        sourceLabel: '自动发现',
        totalCount: 2,
        runningCount: 1,
        recentSession: { id: 's-1', title: 'Recent Work', updatedAt: Date.now() },
        sessions: [
          { id: 's-1', title: 'Recent Work', updatedAt: Date.now() },
          { id: 's-2', title: 'Second Task', updatedAt: Date.now() - 1000 },
        ],
      }),
    },
    runDoctorInline: async ({ verbose }) => {
      doctorCalls += 1
      return {
        exitCode: 0,
        text: `dsh-trail doctor (verbose=${verbose})\n  ✓ runtime.node ok\n摘要：1 通过 · 0 告警 · 0 致命错误`,
      }
    },
    stdin,
    stdout,
    screen,
    env: { COLORTERM: 'truecolor' },
  })

  // At root, Esc does NOT quit; entering Host -> Boot (3rd level) -> Esc pops cleanly
  stdin.emit('data', '\u001b')
  stdin.emit('data', '4') // 4 -> 连接与 Host 挂钩
  assert.match(frameText(frames[frames.length - 1]), /主菜单 ▸ 连接与 Host/)
  stdin.emit('data', '\u001b[B\u001b[B\u001b[B\u001b[B\r') // 5th item: 启动本地 DSH Host (3rd level)
  assert.match(frameText(frames[frames.length - 1]), /主菜单 ▸ 连接与 Host ▸ 启动本地 Host/)
  stdin.emit('data', '\u001b\u001b') // Pop back to root
  assert.doesNotMatch(frameText(frames[frames.length - 1]), /连接与 Host ▸/)

  // Press 'r' to auto-reprobe and attach live
  stdin.emit('data', 'r')
  await new Promise(r => setImmediate(r))
  assert.equal(reprobed, 1)
  assert.match(frameText(frames[frames.length - 1]), /51234/)

  // Open Prefs -> Theme -> select catppuccin-mocha -> Esc Esc
  stdin.emit('data', '6\r\u001b[B\u001b[B\r')
  assert.equal(cfg.theme, 'catppuccin-mocha')
  stdin.emit('data', '\u001b\u001b')

  // Open Doctor via 'd', toggle verbose 'v', Esc back to menu
  stdin.emit('data', 'd')
  await new Promise(r => setImmediate(r))
  assert.equal(doctorCalls, 1)
  assert.match(frameText(frames[frames.length - 1]), /runtime\.node ok/)
  stdin.emit('data', 'v')
  await new Promise(r => setImmediate(r))
  assert.equal(doctorCalls, 2)
  stdin.emit('data', '\u001b')

  // Open Session workbench (3) -> picker (1st item), which returns { quit: true }, resuming home!
  stdin.emit('data', '3\r')
  await new Promise(r => setTimeout(r, 15))
  assert.equal(pickCalls, 1)
  assert.equal(screen.entered, 2) // Re-entered home menu cleanly inside 'sessions'

  // Pop back to root and press '1' -> resumeRecent opens 's-1'
  stdin.emit('data', '\u001b')
  await new Promise(r => setImmediate(r))
  stdin.emit('data', '1')
  const outcome = await run
  assert.deepEqual(outcome, { openId: 's-1' })
  assert.deepEqual(opened, [{ id: 's-1', secondId: undefined }])
})

test('home inline composer guards against double-Enter concurrent session/create RPCs', async () => {
  const { stdin, stdout, screen } = makeTty()
  let rpcCount = 0
  let resolveRpc = null
  const opened = []

  const run = home({
    rpc: async () => {
      rpcCount += 1
      return new Promise(res => { resolveRpc = res })
    },
    open: async (id, _b, prompt) => { opened.push({ id, prompt }) },
    list: async () => {},
    picker: async () => {},
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
    cwd: () => '/tmp/work',
  })

  stdin.emit('data', 'n你好世界\r\r\r')
  await new Promise(r => setImmediate(r))
  assert.equal(rpcCount, 1)
  resolveRpc({ sessionId: 'session-123' })
  const outcome = await run
  assert.deepEqual(outcome, { created: { id: 'session-123', text: '你好世界' } })
  assert.deepEqual(opened, [{ id: 'session-123', prompt: '你好世界' }])
})

test('home restores rawMode and screen in try/finally even if draw throws', async () => {
  const { stdin, stdout, screen } = makeTty()
  stdin.isRaw = true
  screen.draw = () => { throw new Error('draw-boom') }
  await assert.rejects(() => home({
    rpc: async () => ({}),
    open: async () => {},
    list: async () => {},
    picker: async () => {},
    stdin,
    stdout,
    screen,
  }), /draw-boom/)
  assert.equal(screen.exited, 1)
  assert.equal(screen.onResize, null)
  assert.equal(stdin.isRaw, true)
  assert.equal(stdin.listenerCount('data'), 0)
})

test('home composer supports grapheme editing, SS3 arrows, Home/End, Delete, Ctrl+U/K/W, and bracketed paste', async () => {
  const { stdin, stdout, screen, frames } = makeTty(80, 24)
  let submitted = null
  const run = home({
    rpc: async () => ({ sessionId: 's1' }),
    open: async (_id, _b, text) => { submitted = text },
    list: async () => {},
    picker: async () => {},
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
  })

  // Enter New Session composer via 'n', type 'a👨‍👩‍👧b', SS3 Left, Backspace -> 'ab'
  stdin.emit('data', 'na👨‍👩‍👧b\u001bOD\u007f')
  let last = frames[frames.length - 1]
  assert.ok(frameText(last).includes('ab'))
  assert.equal(frameText(last).includes('\u200d'), false)

  // SS3 Home (\x1bOH), Delete (\x1b[3~) -> removes 'a', leaves 'b'
  stdin.emit('data', '\u001bOH\u001b[3~')
  last = frames[frames.length - 1]
  const txt = frameText(last)
  assert.ok(txt.includes('b') && !txt.includes('ab'))

  // Bracketed paste with ESC & newline sanitized without submitting
  stdin.emit('data', '\u001b[200~hello\u001b[31m\nworld\u001b[201~')
  assert.equal(submitted, null)

  // Ctrl+A, Ctrl+K clears all; type 'foo bar', Ctrl+W removes 'bar' -> submits 'foo'
  stdin.emit('data', '\u0001\u000bfoo bar\u0017\r')
  await run
  assert.equal(submitted, 'foo')
})

test('home aligns CJK box width, clamps narrow 30-col & short 6-row viewports, and honors NO_COLOR vs truecolor', async () => {
  const { stdin, stdout, screen, frames } = makeTty(80, 24)
  const run = home({
    rpc: async () => ({ sessionId: 's1' }),
    open: async () => {},
    list: async () => {},
    picker: async () => {},
    stdin,
    stdout,
    screen,
    theme: 'violet-frost',
    env: { COLORTERM: 'truecolor' },
  })

  assert.ok(frames[0].lines.some(l => l.includes('\u001b[')))

  // Enter composer and type long CJK string
  stdin.emit('data', 'n' + '测试中文宽度对齐'.repeat(6))
  const last80 = frames[frames.length - 1]
  const outerRows = last80.lines.filter(l => /[\u256d\u2502\u2570]/.test(stripAnsi(l)))
  const outerWidths = outerRows.map(r => visibleWidth(stripAnsi(r)))
  assert.ok(outerWidths.every(w => w === outerWidths[0]))

  // Compact narrow viewport columns = 30 clamps safely <= 30 cols
  stdout.columns = 30
  stdout.rows = 24
  screen.onResize()
  const narrowFrame = frames[frames.length - 1]
  for (const line of narrowFrame.lines) {
    assert.ok(visibleWidth(stripAnsi(line)) <= 30, 'overflow: ' + stripAnsi(line))
  }

  stdin.emit('data', 'q') // 'q' in input inserts 'q'; use Ctrl+D to quit
  stdin.emit('data', '\u0004')
  await run

  // NO_COLOR=1 emits zero SGR
  const noColor = makeTty(80, 24)
  const run2 = home({
    rpc: async () => ({}),
    open: async () => {},
    list: async () => {},
    picker: async () => {},
    stdin: noColor.stdin,
    stdout: noColor.stdout,
    screen: noColor.screen,
    theme: 'midnight',
    env: { NO_COLOR: '1' },
  })
  for (const line of noColor.frames[0].lines) {
    assert.equal(stripAnsi(line), line)
  }
  noColor.stdin.emit('data', 'q')
  await run2
})

test('home strips OSC/DCS/APC/C1 in paste/errors and lands cursorRow on input row across 80x12, 80x13, and 80x6', async () => {
  // Frames are row-diffed: a chunk carries only the rows that changed, so a
  // single chunk is not a whole screen. Replay every absolutely-positioned row
  // from every chunk into a grid, which is what the terminal itself sees.
  const parseScreenFrame = (chunks, rows) => {
    const grid = new Array(rows).fill('')
    const touched = new Set()
    let cursorRow = 1
    for (const chunk of chunks) {
      const cup = /\u001b\[(\d+);(\d+)H\u001b\[\?25h$/.exec(chunk)
      if (cup) cursorRow = Number(cup[1])
      const parts = String(chunk).split(/\u001b\[(\d+);1H/u)
      for (let i = 1; i < parts.length; i += 2) {
        const row = Number(parts[i]) - 1
        if (row < 0 || row >= rows) continue
        touched.add(row)
        grid[row] = parts[i + 1] ?? ''
      }
    }
    const renderedRows = grid.map(r => stripAnsi(r.replace(/\u001b\[K/gu, '')).replace(/\r\n/gu, ''))
    return { cursorRow, renderedRows, touched: touched.size }
  }

  // Split-chunk OSC/DCS/C1 + bracketed paste
  const tty = makeTty(80, 24)
  let submitted = null
  const run = home({
    rpc: async () => ({ sessionId: 's-paste' }),
    open: async (_id, _b, text) => { submitted = text },
    list: async () => {},
    picker: async () => {},
    stdin: tty.stdin,
    stdout: tty.stdout,
    screen: tty.screen,
    env: { NO_COLOR: '1' },
  })
  tty.stdin.emit('data', 'nA\u001b]2;ti')
  tty.stdin.emit('data', 'tle\u0007B\u001bP123\u001b\\C\u009b31mD\u009d0;x\u009c')
  tty.stdin.emit('data', '\u001b[200~E\u001b[20')
  tty.stdin.emit('data', '1~F\r')
  await run
  assert.equal(submitted, 'ABCDEF')

  // RPC error control sequence sanitization + cursorRow alignment across heights
  for (const { cols, rows, triggerError } of [
    { cols: 80, rows: 12, triggerError: false },
    { cols: 80, rows: 13, triggerError: true },
    { cols: 80, rows: 6, triggerError: false },
    { cols: 80, rows: 6, triggerError: true },
  ]) {
    const { stdin, stdout } = makeTty(cols, rows)
    const realScreen = new Screen(stdout)
    const runErr = home({
      rpc: async () => { throw new Error('\u001b]0;evil\u0007网关\u001b[2J错误') },
      open: async () => {},
      list: async () => {},
      picker: async () => {},
      stdin,
      stdout,
      screen: realScreen,
      env: { NO_COLOR: '1' },
    })

    stdin.emit('data', 'nhi')
    if (triggerError) {
      stdin.emit('data', '\r')
      await new Promise(r => setImmediate(r))
    }

    const { cursorRow, renderedRows, touched } = parseScreenFrame(stdout.chunks, rows)
    assert.equal(touched, rows, `rows=${rows}`)
    const targetRow = renderedRows[cursorRow - 1]
    assert.ok(targetRow.includes('\u2502') && targetRow.includes('hi'), `rows=${rows} err=${triggerError} landed on: ${targetRow}`)
    if (triggerError) {
      const joined = renderedRows.join('\n')
      assert.equal(joined.includes('\u001b'), false)
      assert.equal(joined.includes('\u0007'), false)
      assert.match(joined, /网关错误/)
    }

    stdin.emit('data', '\u0004')
    await runErr
  }
})

test('home presents workspace picker when workspaces exist, supports @ file/dir completion, and creates session via workspaceId', async () => {
  const fsMod = await import('node:fs')
  const osMod = await import('node:os')
  const pathMod = await import('node:path')
  const tmpWs = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'trail-ws-'))
  try {
    fsMod.mkdirSync(pathMod.join(tmpWs, 'docs'))
    fsMod.writeFileSync(pathMod.join(tmpWs, 'docs', 'spec.md'), '# spec')

    const { stdin, stdout, screen, frames } = makeTty(90, 26)
    const rpcCalls = []
    const opened = []
    const run = home({
      rpc: async (method, args) => {
        rpcCalls.push({ method, args })
        return { sessionId: 'session-ws-new' }
      },
      open: async (id, _b, text) => { opened.push({ id, text }) },
      list: async () => {},
      picker: async () => {},
      stdin,
      stdout,
      screen,
      env: { NO_COLOR: '1' },
      initialStatus: {
        status: 'connected',
        base: 'http://127.0.0.1:3080',
        sourceLabel: '自动发现',
        totalCount: 1,
        runningCount: 0,
        sessions: [{ id: 's1', title: 'Old', updatedAt: Date.now() }],
        workspaces: [{ workspaceId: 'ws-alpha', title: 'Alpha Project', path: tmpWs, shortPath: 'tmp/ws', sessionCount: 1 }],
        recentSession: { id: 's1', title: 'Old', updatedAt: Date.now() },
      },
    })

    // Pressing '2' enters workspace selector
    stdin.emit('data', '2')
    assert.match(frameText(frames[frames.length - 1]), /选择工作区/)
    assert.match(frameText(frames[frames.length - 1]), /Alpha Project/)

    // Selecting workspace '1' opens workspace-scoped new-prompt editor
    stdin.emit('data', '1')
    assert.match(frameText(frames[frames.length - 1]), /在工作区「Alpha Project」新建对话/)

    // Typing '@do' shows docs/ completion, Enter drills in, then index 0 './（引用此目录）' + Enter inserts '@docs/ ', then Enter submits!
    stdin.emit('data', '看 @do')
    assert.match(frameText(frames[frames.length - 1]), /docs\//)
    stdin.emit('data', '\r')
    assert.match(frameText(frames[frames.length - 1]), /插入目录引用 @docs\//)
    stdin.emit('data', '\r')
    assert.equal(rpcCalls.length, 0, 'picking @ completion must not prematurely create session')
    assert.match(frameText(frames[frames.length - 1]), /看 @docs\//)

    stdin.emit('data', '\r')
    const outcome = await run
    assert.equal(rpcCalls.length, 1)
    assert.equal(rpcCalls[0].method, 'session/create')
    assert.deepEqual(rpcCalls[0].args.request, { workspaceId: 'ws-alpha' })
    assert.deepEqual(outcome, { created: { id: 'session-ws-new', text: '看 @docs/' } })
    assert.deepEqual(opened, [{ id: 'session-ws-new', text: '看 @docs/' }])
  } finally {
    fsMod.rmSync(tmpWs, { recursive: true, force: true })
  }
})

test('home loops seamlessly back into root menu when open() returns { action: "home" }', async () => {
  const { stdin, stdout, screen, frames } = makeTty(80, 24)
  const calls = []
  let refreshCalls = 0
  const run = home({
    rpc: async () => ({ sessionId: 's1' }),
    open: async id => {
      calls.push(id)
      return calls.length === 1 ? { action: 'home' } : { action: 'quit' }
    },
    list: async () => {},
    picker: async () => {},
    actions: {
      refresh: async () => {
        refreshCalls += 1
        return {
          status: 'connected',
          base: 'http://127.0.0.1:3080',
          sourceLabel: '自动发现',
          totalCount: 1,
          runningCount: 0,
          recentSession: { id: 's1', title: 'S1', updatedAt: Date.now() },
          sessions: [{ id: 's1', title: 'S1', updatedAt: Date.now() }],
        }
      },
    },
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
    initialStatus: {
      status: 'connected',
      base: 'http://127.0.0.1:3080',
      sourceLabel: '自动发现',
      totalCount: 1,
      runningCount: 0,
      recentSession: { id: 's1', title: 'S1', updatedAt: Date.now() },
      sessions: [{ id: 's1', title: 'S1', updatedAt: Date.now() }],
    },
  })

  // Open first session -> returns { action: 'home' } -> loops back to Home Menu!
  stdin.emit('data', '1')
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(calls, ['s1'])
  assert.equal(refreshCalls, 1)
  assert.equal(screen.entered, 2)
  assert.match(frameText(frames[frames.length - 1]), /继续最近会话/)

  // Now quit cleanly with Ctrl+D
  stdin.emit('data', '\u0004')
  const outcome = await run
  assert.deepEqual(outcome, { quit: true })
})

test('home renders ASCII-Art banner on tall terminal, supports outerBorder/asciiArt toggles and save-prefs, and loops when picker returns action=home', async () => {
  const { stdin, stdout, screen, frames } = makeTty(100, 34)
  const saved = []
  let pickCount = 0
  const cfg = {
    hosts: [],
    base: 'http://127.0.0.1:3080',
    theme: 'midnight',
    colorMode: 'none',
    outerBorder: true,
    asciiArt: true,
    bellOnPending: true,
    bellOnTurnEnd: false,
    details: { system: 'collapsed' },
  }

  const run = home({
    rpc: async () => ({ sessionId: 's1' }),
    open: async () => ({ action: 'home' }),
    list: async () => {},
    picker: async () => {
      pickCount += 1
      return { chosen: { id: 's1' }, action: 'home' }
    },
    saveConfig: async c => {
      saved.push({
        artPack: c.artPack,
        contrast: c.contrast,
        statusBarLayout: c.statusBarLayout,
        processStyle: c.processStyle,
        outerBorder: c.outerBorder,
        showSessionId: c.showSessionId,
        showBranch: c.showBranch,
        showSparkline: c.showSparkline,
        asciiArt: c.asciiArt,
      })
      return 'C:\\tmp\\config.toml'
    },
    config: cfg,
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
    initialStatus: {
      status: 'connected',
      base: 'http://127.0.0.1:3080',
      sourceLabel: '自动发现',
      totalCount: 1,
      runningCount: 0,
      recentSession: { id: 's1', title: 'S1', updatedAt: Date.now() },
      sessions: [{ id: 's1', title: 'S1', updatedAt: Date.now() }],
    },
  })

  // Tall terminal renders Chibi Whale-Girl half-block banner and outerBorder
  const f0 = frames[0]
  assert.equal(f0.frame.outerBorder, true)
  assert.match(frameText(f0), /███▙.*DeepSeek Harness/s)

  // Enter prefs (6) -> switch artPack via 视觉风格 submenu (2) -> atelier (3) -> Esc back -> outerBorder toggle -> save-prefs
  stdin.emit('data', '6')
  stdin.emit('data', '2') // opens prefs-art-pack (hotkey 2 -> prefs selectedIndex is 1)
  stdin.emit('data', '3') // atelier
  assert.equal(cfg.artPack, 'atelier')
  assert.equal(frames[frames.length - 1].frame.palette.artPack, 'atelier')
  stdin.emit('data', '\u001b') // back to prefs (cursor stays at index 1 = artPack)

  // Cycle contrast (index 2) -> 1.15 -> 0.9 -> 1.0 -> 1.15
  stdin.emit('data', '\u001b[B') // index 2 = pref-contrast
  stdin.emit('data', '\r') // 1.0 -> 1.15
  assert.equal(cfg.contrast, 1.15)
  stdin.emit('data', '\r') // 1.15 -> 0.9
  assert.equal(cfg.contrast, 0.9)

  // Switch statusBarLayout (index 3) to B, processStyle (index 4) to 1, and toggle showSparkline (index 14)
  stdin.emit('data', '\u001b[B') // index 3 = pref-status-bar-layout
  stdin.emit('data', '\r') // open prefs-layout
  stdin.emit('data', '2') // B
  assert.equal(cfg.statusBarLayout, 'B')
  stdin.emit('data', '\u001b') // back to prefs (index 3)

  stdin.emit('data', '\u001b[B') // index 4 = pref-process-style
  stdin.emit('data', '\r') // open prefs-process-style
  stdin.emit('data', '1') // 1
  assert.equal(cfg.processStyle, 1)
  stdin.emit('data', '\u001b') // back to prefs (index 4)

  // Prefs menu: 4=processStyle, 11=outerBorder, 12=showSessionId, 13=showBranch, 14=showSparkline, ..., 18=save-prefs
  for (let i = 0; i < 7; i += 1) stdin.emit('data', '\u001b[B')
  stdin.emit('data', '\r') // toggle outerBorder -> false
  assert.equal(cfg.outerBorder, false)
  assert.equal(frames[frames.length - 1].frame.outerBorder, false)

  for (let i = 0; i < 3; i += 1) stdin.emit('data', '\u001b[B')
  stdin.emit('data', '\r') // toggle showSparkline -> false
  assert.equal(cfg.showSparkline, false)

  for (let i = 0; i < 4; i += 1) stdin.emit('data', '\u001b[B')
  stdin.emit('data', '\r') // save-prefs
  await new Promise(r => setTimeout(r, 15))
  assert.deepEqual(saved, [{
    artPack: 'atelier',
    contrast: 0.9,
    statusBarLayout: 'B',
    processStyle: 1,
    outerBorder: false,
    showSessionId: undefined,
    showBranch: undefined,
    showSparkline: false,
    asciiArt: true,
  }])

  // Esc back to root, open sessions workbench (3) -> picker -> action: 'home' loops back!
  stdin.emit('data', '\u001b')
  stdin.emit('data', '3')
  stdin.emit('data', '\r') // first item in sessions = picker
  await new Promise(r => setTimeout(r, 20))
  assert.equal(pickCount, 1)
  assert.equal(screen.entered, 2)

  stdin.emit('data', '\u0004')
  const outcome = await run
  assert.deepEqual(outcome, { quit: true })
})

test('home passes explicit frame.footer and renders bottom footer via real Screen without legacy frame.status', async () => {
  const { stdin, stdout } = makeTty(90, 24)
  const realScreen = new Screen(stdout)
  const run = home({
    rpc: async () => ({}),
    open: async () => {},
    list: async () => {},
    picker: async () => {},
    stdin,
    stdout,
    screen: realScreen,
    env: { NO_COLOR: '1' },
    initialStatus: {
      status: 'connected',
      base: 'http://127.0.0.1:3080',
      sourceLabel: '默认',
      totalCount: 1,
      runningCount: 0,
      sessions: [],
    },
  })
  const plain = stripAnsi(stdout.chunks.join(''))
  assert.ok(plain.includes('127.0.0.1:3080'), 'footer rendered on real Screen')
  stdin.emit('data', 'q')
  await run
})

test('the split-screen chooser hides subagent Sessions by default and says how many', () => {
  const sessions = [
    { id: 'session-real', title: 'real task', cwd: 'D:/a', updatedAt: Date.now() - 60_000 },
    {
      id: 'abc123', title: 'child task', cwd: 'D:/a', updatedAt: Date.now() - 30_000,
      origin: 'subagent', parentSessionId: 'session-real',
    },
  ]
  const page = buildMenuPage('split-first', { connStatus: { sessions } })
  const labels = page.items.map(item => item.label).join('\n')
  assert.ok(labels.includes('real task'), labels)
  assert.equal(labels.includes('child task'), false, 'subagent row is hidden by default')
  assert.match(page.title, /已隐藏 1 条子代理/)
  // The back row is still there, and it is still the last one.
  assert.equal(page.items[page.items.length - 1].id, 'back')
})
test('createInputProcessor: Ctrl+C ends a paste that never closed and re-parses the key after it', () => {
  const feed = createInputProcessor()
  assert.deepEqual(feed('\u001b[200~abc'), [{ type: 'paste', text: 'abc' }])
  assert.deepEqual(feed('\u0003'), [{ type: 'key', key: '\u0003' }], 'the break key is a key event, not paste text')
  // Paste mode is over: the next chunk is ordinary input again.
  assert.deepEqual(feed('x'), [{ type: 'key', key: 'x' }])
})

test('createInputProcessor: an OSC or CSI inside the paste body does not end the paste', () => {
  const feed = createInputProcessor()
  const first = feed('\u001b[200~a\u001b]0;title\u0007b\u001b[31mc')
  assert.equal(first.every(ev => ev.type === 'paste'), true, JSON.stringify(first))
  assert.deepEqual(feed('\u001b[201~'), [])
  assert.deepEqual(feed('d'), [{ type: 'key', key: 'd' }])
})

test('createInputProcessor: the watchdog ends a paste that goes quiet', async () => {
  const feed = createInputProcessor({ pasteTimeoutMs: 15 })
  assert.deepEqual(feed('\u001b[200~stuck'), [{ type: 'paste', text: 'stuck' }])
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.deepEqual(feed('x'), [{ type: 'key', key: 'x' }], 'keys are parsed again once the paste times out')
})

