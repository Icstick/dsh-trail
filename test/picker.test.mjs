// Offline unit tests for src/cli/picker.mjs: dynamic CJK columns, narrow cards,
// live keyword filter, SS3/CSI navigation, authority forwarding, clean exit, try/finally.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { picker } from '../src/cli/picker.mjs'
import { Screen } from '../src/ui/screen.mjs'
import { visibleWidth, stripAnsi } from '../src/ui/width.mjs'

function makeTty(columns = 100, rows = 24) {
  const stdin = new EventEmitter()
  stdin.isRaw = false
  stdin.setRawMode = val => { stdin.isRaw = Boolean(val) }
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

const sampleItems = [
  {
    sessionId: 'session-1',
    cwd: 'D:\\work\\中文项目',
    updatedAt: Date.now() - 120_000,
    running: true,
    projections: { values: { title: '修复\u001b]0;evil\u0007宽度与对齐问题👨‍👩‍👧' } },
  },
  {
    sessionId: 'session-2',
    cwd: 'D:\\work\\archived-proj',
    updatedAt: Date.now() - 240_000,
    running: false,
    projections: { values: { title: '已归档会话' } },
  },
  {
    sessionId: 'session-3',
    cwd: 'D:\\work\\alpha',
    updatedAt: Date.now() - 360_000,
    running: false,
    projections: { values: { title: 'Beta 任务' } },
  },
]

test('picker falls back to list() on non-TTY or empty session list', async () => {
  let listCalls = 0
  await picker({
    rpc: async () => ({ items: sampleItems }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => { listCalls += 1 },
    stdout: { isTTY: false, write() {} },
  })
  assert.equal(listCalls, 1)

  const { stdin, stdout, screen } = makeTty()
  await picker({
    rpc: async () => ({ items: [] }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => { listCalls += 1 },
    stdin,
    stdout,
    screen,
  })
  assert.equal(listCalls, 2)
  assert.equal(screen.entered, 0)
})

test('picker forwards authority to readWorkspaces, hides archived, and sanitizes CJK columns <= columns', async () => {
  const { stdin, stdout, screen, frames } = makeTty(100, 24)
  let seenAuthority = null
  const openStream = async function* (opts) {
    seenAuthority = opts.authority
    yield { type: 'baseline', value: { items: [], archivedSessionIds: ['session-2'], pinnedSessionIds: [] } }
  }

  const run = picker({
    rpc: async () => ({ items: sampleItems }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080\u001b[2J',
    list: async () => {},
    openStream,
    cookie: 'dsh-auth=1',
    authority: 'remote.host:3080',
    stdin,
    stdout,
    screen,
    theme: 'midnight',
    env: { COLORTERM: 'truecolor' },
  })

  await new Promise(r => setImmediate(r))
  assert.equal(seenAuthority, 'remote.host:3080')
  const f100 = frames[frames.length - 1]
  const plain100 = f100.lines.map(stripAnsi)
  assert.equal(plain100.some(l => l.includes('已归档会话')), false)
  assert.ok(plain100.some(l => l.includes('第 1/2 项')))
  for (const line of plain100) {
    assert.equal(line.includes('\u001b'), false)
    assert.equal(line.includes('\u0007'), false)
    assert.ok(visibleWidth(line) <= 100, 'line exceeds 100 cols: ' + line)
  }

  // Narrow < 60 switches to 2-line compact cards and stays <= 50 cols
  stdout.columns = 50
  stdout.rows = 24
  screen.onResize()
  const f50 = frames[frames.length - 1]
  const plain50 = f50.lines.map(stripAnsi)
  assert.ok(plain50.some(l => l.includes('work/中文项目')))
  for (const line of plain50) {
    assert.ok(visibleWidth(line) <= 50, 'line exceeds 50 cols: ' + line)
  }

  stdin.emit('data', 'q')
  const outcome = await run
  assert.deepEqual(outcome, { quit: true })
})

test('picker hides subagent Sessions by default, names the count, and Ctrl+A toggles them', async () => {
  const { stdin, stdout, screen, frames } = makeTty(100, 24)
  const cwd = 'D:\\work\\projects\\dsh-trail\\src'
  const realItem = {
    sessionId: 'session-1',
    cwd,
    updatedAt: Date.now() - 120_000,
    projections: { values: { title: '真任务' } },
  }
  const subagentItem = {
    sessionId: 'abc123',
    cwd,
    updatedAt: Date.now() - 60_000,
    origin: 'subagent',
    parentSessionId: 'session-1',
    projections: { values: { title: '子代理任务' } },
  }
  const run = picker({
    rpc: async () => ({ items: [realItem, subagentItem] }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
  })
  const plain = () => frames[frames.length - 1].lines.map(stripAnsi).join('\n')

  await new Promise(r => setImmediate(r))
  assert.ok(plain().includes('第 1/1 项'), plain())
  assert.equal(plain().includes('子代理任务'), false)
  assert.ok(plain().includes('隐藏 1 条子代理'), 'the header names what it hid: ' + plain())
  // The row prints shortCwd ...
  assert.ok(plain().includes('dsh-trail/src'), plain())

  // ... but the filter matches the whole path: 'projects' is above those last two.
  stdin.emit('data', 'projects')
  assert.ok(plain().includes('第 1/1 项'), plain())
  stdin.emit('data', '\u001b')

  // Ctrl+A brings the subagent Sessions back and says the filter is off.
  stdin.emit('data', '\u0001')
  assert.ok(plain().includes('第 1/2 项'), plain())
  assert.ok(plain().includes('子代理任务'), plain())
  assert.ok(plain().includes('子代理:全部'), plain())

  // Ctrl+A again hides them.
  stdin.emit('data', '\u0001')
  assert.ok(plain().includes('第 1/1 项'), plain())
  assert.equal(plain().includes('子代理任务'), false)

  // Tab is only the filter cycle: it never flips the subagent switch, even
  // while subagent Sessions are hidden.
  stdin.emit('data', '\t')
  assert.match(plain(), /\[运行中\]/, plain())
  assert.equal(plain().includes('子代理:全部'), false)
  stdin.emit('data', '\t')
  assert.match(plain(), /\[当前目录\]/, plain())
  stdin.emit('data', '\t')
  assert.match(plain(), /\[全部\] 第 1\/1 项/, plain())

  stdin.emit('data', 'q')
  assert.deepEqual(await run, { quit: true })
})

test('a is a normal character: the first letter of a query is not eaten by the subagent switch', async () => {
  const { stdin, stdout, screen, frames } = makeTty(90, 24)
  const run = picker({
    rpc: async () => ({ items: [sampleItems[2]] }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
  })
  await new Promise(r => setImmediate(r))
  // It used to flip the subagent switch and leave the query empty, so 'api...'
  // filtered on 'pi...' with nothing on screen explaining why.
  stdin.emit('data', 'a')
  const plain = frames[frames.length - 1].lines.map(stripAnsi)
  assert.ok(plain.some(line => line.includes('过滤: a')), plain.join('\n'))
  assert.equal(plain.join('\n').includes('子代理:全部'), false)
  stdin.emit('data', '\u001b')
  stdin.emit('data', 'q')
  assert.deepEqual(await run, { quit: true })
})

test('Ctrl-A flips the subagent switch even while a filter is being typed', async () => {
  const { stdin, stdout, screen, frames } = makeTty(90, 24)
  const run = picker({
    rpc: async () => ({ items: [sampleItems[0], sampleItems[2]] }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
  })
  await new Promise(r => setImmediate(r))
  stdin.emit('data', 'beta')
  stdin.emit('data', '\u0001')
  const plain = frames[frames.length - 1].lines.map(stripAnsi).join('\n')
  assert.ok(plain.includes('子代理:全部'), plain)
  assert.ok(plain.includes('过滤: beta'), 'the filter survives the switch: ' + plain)
  stdin.emit('data', '\u001b')
  stdin.emit('data', 'q')
  assert.deepEqual(await run, { quit: true })
})

test('picker supports live keyword filter, grapheme Backspace, Esc clear-then-quit, and SS3 navigation', async () => {
  const { stdin, stdout, screen, frames } = makeTty(90, 24)
  const opened = []
  const run = picker({
    rpc: async () => ({ items: [sampleItems[0], sampleItems[2]] }),
    open: async id => { opened.push(id) },
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
  })

  // Initially 2 items, NO_COLOR emits zero ANSI
  await new Promise(r => setImmediate(r))
  for (const line of frames[0].lines) assert.equal(stripAnsi(line), line)

  // Type 'beta' (even 'q'/'j'/'k' type into filter when filtering!)
  stdin.emit('data', 'beta')
  let plain = frames[frames.length - 1].lines.map(stripAnsi)
  assert.ok(plain.some(l => l.includes('过滤: beta')))
  assert.ok(plain.some(l => l.includes('第 1/1 项')))
  assert.ok(plain.some(l => l.includes('Beta 任务')))

  // Esc clears non-empty filter instead of quitting
  stdin.emit('data', '\u001b')
  plain = frames[frames.length - 1].lines.map(stripAnsi)
  assert.ok(plain.some(l => l.includes('第 1/2 项')))

  // Type CJK + emoji grapheme and Backspace removes the full emoji grapheme
  stdin.emit('data', '测试👨‍👩‍👧\u007f')
  plain = frames[frames.length - 1].lines.map(stripAnsi)
  assert.ok(plain.some(l => l.includes('过滤: 测试')))
  assert.equal(plain.join('\n').includes('\u200d'), false)

  // Clear filter with Esc, then SS3 Down (\x1bOB) selects item 2 and Enter opens it
  stdin.emit('data', '\u001b\u001bOB\r')
  const outcome = await run
  assert.equal(outcome.chosen.id, 'session-3')
  assert.deepEqual(opened, ['session-3'])
  assert.ok(stdout.chunks.some(c => c.includes('打开 session-3')))
  assert.equal(screen.exited, 1)
  assert.equal(stdin.listenerCount('data'), 0)
})

test('picker exits cleanly via Esc when filter is empty without calling process.exit, and cleans up on error', async () => {
  const { stdin, stdout, screen } = makeTty()
  const external = () => {}
  stdin.on('data', external)

  const run = picker({
    rpc: async () => ({ items: [sampleItems[0]] }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin,
    stdout,
    screen,
  })
  await new Promise(r => setImmediate(r))
  stdin.emit('data', '\u001b')
  const outcome = await run
  assert.deepEqual(outcome, { quit: true })
  assert.deepEqual(stdin.listeners('data'), [external])
  assert.equal(screen.exited, 1)

  // Error path restores wasRaw & screen
  const tty2 = makeTty()
  tty2.stdin.isRaw = true
  tty2.screen.draw = () => { throw new Error('picker-draw-err') }
  await assert.rejects(() => picker({
    rpc: async () => ({ items: [sampleItems[0]] }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin: tty2.stdin,
    stdout: tty2.stdout,
    screen: tty2.screen,
  }), /picker-draw-err/)
  assert.equal(tty2.screen.exited, 1)
  assert.equal(tty2.stdin.isRaw, true)
  assert.equal(tty2.stdin.listenerCount('data'), 0)
})

test('picker strips OSC/DCS/C1 in paste/keys, ignores paste newlines, and preserves posText on narrow <60 headers', async () => {
  const { stdin, stdout, screen, frames } = makeTty(45, 24)
  const opened = []
  const run = picker({
    rpc: async () => ({ items: [sampleItems[0], sampleItems[2]] }),
    open: async id => { opened.push(id) },
    BASE: 'http://127.0.0.1:4099',
    list: async () => {},
    stdin,
    stdout,
    screen,
    env: { NO_COLOR: '1' },
  })

  await new Promise(r => setImmediate(r))
  // Narrow 45-col header clips BASE rather than truncating 第 1/2 项
  const head45 = stripAnsi(frames[frames.length - 1].lines[1])
  assert.ok(head45.includes('第 1/2 项'), 'narrow header dropped posText: ' + head45)
  assert.ok(visibleWidth(head45) <= 45)

  // Bracketed paste with OSC/C1 strips payloads cleanly
  stdin.emit('data', '\u001b[200~abc\u001b]2;evil\u0007\u009b31m\u001b[201~')
  let filterLine = stripAnsi(frames[frames.length - 1].lines[2])
  assert.ok(filterLine.includes('过滤: abc'), filterLine)
  assert.equal(filterLine.includes('2;evil'), false)
  assert.equal(filterLine.includes('31m'), false)

  // Multi-line bracketed paste must not trigger Enter selection
  stdin.emit('data', '\u001b\u001b[200~beta\r\n\u001b[201~')
  assert.deepEqual(opened, [])
  filterLine = stripAnsi(frames[frames.length - 1].lines[2])
  assert.ok(filterLine.includes('过滤: beta'), filterLine)

  // Outside-paste OSC/DCS/C1 does not leak into filter
  stdin.emit('data', '\u001bbe\u001b]2;evil\u0007t\u001bP123\u001b\\a')
  filterLine = stripAnsi(frames[frames.length - 1].lines[2])
  assert.ok(filterLine.includes('过滤: beta'), filterLine)

  stdin.emit('data', '\u0003')
  const outcome = await run
  assert.deepEqual(outcome, { quit: true })
})
test('picker supports Tab filter cycling, Ctrl+S two-pane split open, outerBorder, and action=home forwarding', async () => {
  const { stdin, stdout, screen, frames } = makeTty(90, 24)
  const opened = []
  const run = picker({
    rpc: async () => ({ items: [sampleItems[0], sampleItems[2]] }),
    open: async (id, secondId) => {
      opened.push({ id, secondId })
      return { action: 'home' }
    },
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin,
    stdout,
    screen,
    outerBorder: true,
    cwd: () => 'D:\\work\\alpha',
    env: { NO_COLOR: '1' },
  })

  await new Promise(r => setImmediate(r))
  assert.equal(frames[0].frame.outerBorder, true)
  assert.equal(typeof frames[0].frame.footer, 'string')
  assert.equal(frames[0].frame.status, undefined)

  // Tab -> running only (1 item: session-1)
  stdin.emit('data', '\t')
  let plain = frames[frames.length - 1].lines.map(stripAnsi).join('\n')
  assert.match(plain, /\[运行中\] 第 1\/1 项/)

  // Tab -> cwd only (D:\work\alpha -> session-3)
  stdin.emit('data', '\t')
  plain = frames[frames.length - 1].lines.map(stripAnsi).join('\n')
  assert.match(plain, /\[当前目录\] 第 1\/1 项/)

  // Tab -> back to all
  stdin.emit('data', '\t')
  plain = frames[frames.length - 1].lines.map(stripAnsi).join('\n')
  assert.match(plain, /\[全部\] 第 1\/2 项/)

  // Ctrl+S picks first pane, Down + Enter picks second pane & forwards action: 'home'
  stdin.emit('data', '\u0013')
  plain = frames[frames.length - 1].lines.map(stripAnsi).join('\n')
  assert.match(plain, /分屏第1格/)
  stdin.emit('data', '\u001b[B\r')
  const outcome = await run
  assert.deepEqual(opened, [{ id: 'session-1', secondId: 'session-3' }])
  assert.equal(outcome.action, 'home')
})

test('picker renders explicit footer via real Screen', async () => {
  const { stdin, stdout } = makeTty(90, 20)
  const realScreen = new Screen(stdout)
  const run = picker({
    rpc: async () => ({ items: [sampleItems[0]] }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin,
    stdout,
    screen: realScreen,
    env: { NO_COLOR: '1' },
  })
  await new Promise(r => setImmediate(r))
  const plain = stripAnsi(stdout.chunks.join(''))
  assert.ok(plain.includes('Enter 打开'), 'picker footer rendered on real Screen')
  stdin.emit('data', 'q')
  await run
})

test('picker paints the matched part of a title and leaves every other cell alone', async () => {
  const { stdin, stdout, screen, frames } = makeTty(100, 24)
  const items = [
    {
      sessionId: 'session-1',
      cwd: 'D:/work/alpha',
      updatedAt: Date.now() - 60_000,
      projections: { values: { title: 'Beta 任务 👨‍👩‍👧' } },
    },
    {
      sessionId: 'session-2',
      cwd: 'D:/work/other',
      updatedAt: Date.now() - 120_000,
      projections: { values: { title: '另一件事' } },
    },
  ]
  const run = picker({
    rpc: async () => ({ items }),
    open: async () => {},
    BASE: 'http://127.0.0.1:3080',
    list: async () => {},
    stdin,
    stdout,
    screen,
    theme: 'midnight',
    env: { COLORTERM: 'truecolor' },
  })
  await new Promise(r => setImmediate(r))

  const rowIndex = lines => lines.findIndex(line => stripAnsi(line).includes('Beta 任务'))
  const plain = frames[frames.length - 1].lines
  const plainAt = rowIndex(plain)
  assert.ok(plainAt >= 0, 'the row is on screen before anything is typed')

  // Colour and nothing else: the same row, in the same place, the same cells.
  const compare = (lines, at) => {
    assert.equal(stripAnsi(lines[at]), stripAnsi(plain[plainAt]), 'stripAnsi changed a byte')
    assert.equal(visibleWidth(lines[at]), visibleWidth(plain[plainAt]), 'visibleWidth moved')
  }

  for (const key of 'Beta') stdin.emit('data', key)
  const painted = frames[frames.length - 1].lines
  const paintedAt = rowIndex(painted)
  assert.equal(paintedAt, plainAt, 'the highlight did not move the row')
  assert.ok(painted[paintedAt].includes('\u001b['), 'the title hit carries SGR')
  compare(painted, paintedAt)
  // The SGR opens right before the hit rather than around the whole title, and
  // that is the one sequence the unpainted frame does not carry.
  const at = painted[paintedAt].indexOf('Beta')
  assert.ok(at > 0)
  const accent = painted[paintedAt].slice(0, at).match(/\u001b\[[0-9;]*m$/)
  assert.ok(accent, 'the hit is opened by SGR: ' + JSON.stringify(painted[paintedAt]))
  assert.equal(plain[plainAt].includes(accent[0]), false, 'no filter, no highlight')

  // A CJK needle lands the same way.
  stdin.emit('data', '\u001b')   // Esc clears the filter
  for (const key of '任务') stdin.emit('data', key)
  const cjk = frames[frames.length - 1].lines
  const cjkAt = rowIndex(cjk)
  assert.ok(cjk[cjkAt].includes(accent[0]), 'the CJK hit is painted')
  compare(cjk, cjkAt)

  // Narrow mode draws two lines per row; the promise holds there too.
  stdout.columns = 50
  screen.onResize()
  const narrow = frames[frames.length - 1].lines
  const narrowAt = rowIndex(narrow)
  assert.ok(narrow[narrowAt].includes(accent[0]), 'the narrow row is painted')
  for (const line of narrow) assert.ok(visibleWidth(line) <= 50, 'over 50 cols: ' + stripAnsi(line))
  stdin.emit('data', '\u001b')   // the same rows, without the highlight
  const narrowPlain = frames[frames.length - 1].lines
  const narrowPlainAt = rowIndex(narrowPlain)
  assert.equal(narrowPlain[narrowPlainAt].includes(accent[0]), false, 'cleared filter, cleared colour')
  assert.equal(stripAnsi(narrow[narrowAt]), stripAnsi(narrowPlain[narrowPlainAt]))
  assert.equal(visibleWidth(narrow[narrowAt]), visibleWidth(narrowPlain[narrowPlainAt]))

  // A query that only hits the workspace path paints nothing: it sorts, it does
  // not colour.
  stdin.emit('data', 'alpha')
  const cwdOnly = frames[frames.length - 1].lines
  const cwdAt = rowIndex(cwdOnly)
  assert.ok(cwdAt >= 0, 'the cwd hit still lists the row')
  assert.equal(cwdOnly[cwdAt].includes(accent[0]), false, 'a cwd hit is not painted')

  stdin.emit('data', '\u0003')
  assert.deepEqual(await run, { quit: true })
})
