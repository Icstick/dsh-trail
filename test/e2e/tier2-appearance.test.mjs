// Tier 2 Opaque-Box E2E Tests: Boundary, Corner & Negative Cases for F1–F14 (70 tests).
// Uses ONLY node:* built-ins and ./harness/* (zero src/* or third-party imports).
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createLoopbackHost } from './harness/loopback-host.mjs'
import { runCli, spawnTui } from './harness/tui-runner.mjs'
import * as assertions from './harness/assertions.mjs'

const {
  visibleWidth,
  stripAnsi,
  assertFrameBounds,
  assertSymbolSafety,
} = assertions

const SPIN_RE = /[\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f]/
const BRAILLE_RE = /[\u28c0\u28e4\u28f6\u28ff]{4,}/
const TREE_BRANCH_RE = /[\u251c\u2570]\u2500/
const FOLD_GLYPH_RE = /[\u25be\u25b8]/
const LEGACY_FOLD_SPAM_RE = /\/details\s+toolResult\s+summary\s+展开|行结果已折叠/
const TELEMETRY_RATE_RE = /\d+\s*c\/s/i
const DELAY = ms => new Promise(resolve => setTimeout(resolve, ms))

function requireSgrHelpers() {
  assert.equal(typeof assertions.hasSgrTruecolor, 'function', 'assertions.hasSgrTruecolor is required (E2E-M1)')
  assert.equal(typeof assertions.hasAnySgrColor, 'function', 'assertions.hasAnySgrColor is required (E2E-M1)')
  assert.equal(typeof assertions.hasDimSgrOrDarkenedRgb, 'function', 'assertions.hasDimSgrOrDarkenedRgb is required (E2E-M1)')
  return {
    hasSgrTruecolor: assertions.hasSgrTruecolor,
    hasAnySgrColor: assertions.hasAnySgrColor,
    hasDimSgrOrDarkenedRgb: assertions.hasDimSgrOrDarkenedRgb,
  }
}

function assertVirtualScreenApi(tui) {
  assert.equal(typeof tui.getUpdateSeq, 'function', 'spawnTui.getUpdateSeq is required (E2E-M1)')
  assert.equal(typeof tui.getScreenFrame, 'function', 'spawnTui.getScreenFrame is required (E2E-M1)')
  assert.equal(typeof tui.waitForScreenFrame, 'function', 'spawnTui.waitForScreenFrame is required (E2E-M1)')
}

function makeTempDir(prefix = 'dsh-e2e-t2-app-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function createTempGitDir(branchName = 'feat/e2e-branch', prefix = 'dsh-e2e-git-') {
  const dir = makeTempDir(prefix)
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['checkout', '-q', '-b', branchName], { cwd: dir, stdio: 'ignore' })
  return dir
}

async function setupTuiSession(t, {
  sessions = [],
  behavior = undefined,
  args = null,
  columns = 120,
  rows = 35,
  configToml = undefined,
  env = undefined,
  cwd = undefined,
  term = undefined,
  colorterm = undefined,
  cleanupDirs = [],
} = {}) {
  let host = null
  let tui = null
  t.after(async () => {
    try {
      if (tui) await tui.close().catch(() => {})
    } finally {
      if (host) await host.close().catch(() => {})
      for (const dir of cleanupDirs) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  host = await createLoopbackHost({ sessions, behavior })
  const launchArgs = args ?? (sessions[0] ? ['open', sessions[0].sessionId ?? sessions[0].id] : [])
  tui = await spawnTui(launchArgs, {
    base: host.url,
    cookie: host.cookie,
    columns,
    rows,
    ...(configToml !== undefined ? { configToml } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(term !== undefined ? { term } : {}),
    ...(colorterm !== undefined ? { colorterm } : {}),
  })
  assertVirtualScreenApi(tui)
  return { host, tui }
}

function locateChrome(plainRows, layout = 'C', inputLines = 1) {
  const topHasBorder = /^\s*[\u256d\u250c]/.test(plainRows[0] ?? '')
  const topStart = topHasBorder ? 1 : 0
  const topBarCount = layout === 'B' ? 2 : 1
  const topBarRows = plainRows.slice(topStart, topStart + topBarCount)
  const bottomHasBorder = /^\s*[\u2570\u2514]/.test(plainRows[plainRows.length - 1] ?? '')
  const lastInputIdx = plainRows.length - 1 - (bottomHasBorder ? 1 : 0)
  const firstInputIdx = Math.max(0, lastInputIdx - inputLines + 1)
  const dividerIdx = Math.max(0, firstInputIdx - 1)
  return {
    topHasBorder,
    bottomHasBorder,
    topStart,
    topBarRows,
    dividerIdx,
    dividerRow: plainRows[dividerIdx] ?? '',
    firstInputIdx,
    lastInputIdx,
    inputRows: plainRows.slice(firstInputIdx, lastInputIdx + 1),
  }
}

function getBodyRows(plainRows, layout = 'C', inputLines = 1) {
  const chrome = locateChrome(plainRows, layout, inputLines)
  const bodyStart = chrome.topStart + chrome.topBarRows.length
  return plainRows.slice(bodyStart, chrome.dividerIdx)
}

function assertNoLegacySessionBottomBar(plainRows, layout = 'C', inputLines = 1) {
  const chrome = locateChrome(plainRows, layout, inputLines)
  const belowInput = plainRows.slice(chrome.lastInputIdx + 1)
  for (const row of belowInput) {
    assert.equal(/\bctx\b|\bc\/s\b|耗时/i.test(row), false, `unexpected bottom status bar row below composer: ${JSON.stringify(row)}`)
  }
  if (chrome.bottomHasBorder) {
    assert.equal(belowInput.length, 1, `expected only outer bottom border below composer, got ${belowInput.length} rows`)
  } else {
    assert.equal(belowInput.length, 0, `expected 0 rows below borderless composer, got ${belowInput.length} rows`)
  }
  return chrome
}

function assertNoLoneSurrogates(text, label = 'surrogates') {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      assert.ok(next >= 0xdc00 && next <= 0xdfff, `${label}: lone high surrogate at ${i}`)
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      assert.fail(`${label}: lone low surrogate at ${i}`)
    }
  }
}

async function runCommand(tui, cmd, opts = {}) {
  const fromSeq = tui.getUpdateSeq()
  tui.sendKeys(`${cmd}\r`)
  if (opts.waitText) {
    await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes(opts.waitText), { fromSeq, timeoutMs: opts.timeoutMs ?? 8000, label: cmd })
  } else if (opts.predicate) {
    await tui.waitForScreenFrame(opts.predicate, { fromSeq, timeoutMs: opts.timeoutMs ?? 8000, label: cmd })
  } else {
    await tui.waitForScreenFrame(() => true, { fromSeq, timeoutMs: opts.timeoutMs ?? 8000, label: cmd })
  }
}

function isHomeMenuRowSelected(row, label) {
  const idx = row.indexOf(label)
  if (idx < 0) return false
  const prefix = row.slice(0, idx)
  return /^\s*(?:\u2502\s*)*[\u25b8\u25aa\u25c8]\s+(?:\d+\.\s*)?$/.test(prefix)
}

async function moveHomeSelectionTo(tui, label) {
  for (let step = 0; step < 30; step += 1) {
    const frame = tui.getScreenFrame()
    if (frame.plainRows.some(r => isHomeMenuRowSelected(r, label))) {
      return frame
    }
    const fromSeq = tui.getUpdateSeq()
    tui.sendKeys('\x1b[B')
    await tui.waitForScreenFrame(() => true, { fromSeq, timeoutMs: 4000, label: `home-nav-${label}` })
  }
  assert.fail(`Could not move Home menu selection to "${label}"`)
}

function editToolEvents(oldStr, newStr, filePath = 'src/ui/pending-layer.mjs', seq = 1) {
  const t0 = 1_700_000_000_000
  return [
    {
      seq,
      time: t0,
      type: 'user/message',
      data: { role: 'user', content: [{ type: 'text', text: 'Apply edit' }] },
    },
    {
      seq: seq + 1,
      time: t0 + 10,
      type: 'tool/call',
      data: {
        callId: `call-edit-${seq}`,
        name: 'edit_file',
        arguments: JSON.stringify({ file_path: filePath, old_string: oldStr, new_string: newStr }),
      },
    },
    {
      seq: seq + 2,
      time: t0 + 94,
      type: 'tool/result',
      data: {
        message: { toolCallId: `call-edit-${seq}`, isError: false, content: [{ type: 'text', text: 'updated' }] },
      },
    },
  ]
}

// ============================================================================
// F1: Branch Baseline (Kitty CSI u, OSC 11, Split Spinners, UTF-16 Diffs) — 5 tests
// ============================================================================

test('T2-F1.1: malformed/unknown Kitty CSI u sequences do not crash or corrupt composer', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-t2-f1-1',
      title: 'Kitty Malformed',
      events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'F1_1_READY' }] } }],
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('F1_1_READY'))

  let seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b[999;9u\x1b[13;9uhello')
  const typed = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('hello'), { fromSeq: seq })
  assertFrameBounds(typed.rows.join('\r\n'), 100, 30, 'T2-F1.1-typed')
  assertNoLegacySessionBottomBar(typed.plainRows, 'C')

  seq = tui.getUpdateSeq()
  tui.sendKeys('\x15/help\r')
  const helpFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('帮助') && f.plainRows.join('\n').includes('ctrl+D'),
    { fromSeq: seq },
  )
  assertFrameBounds(helpFrame.rows.join('\r\n'), 100, 30, 'T2-F1.1-help')
})

test('T2-F1.2: theme = "auto" falls back cleanly to midnight + Layout C + Style 2 on OSC 11 timeout', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 32,
    configToml: 'theme = "auto"\n',
    sessions: [{
      sessionId: 's-t2-f1-2',
      title: 'Auto Theme Timeout',
      events: editToolEvents('const a = 1', 'const a = 2'),
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('#s-t2-f1-') && f.plainRows.join('\n').includes('Apply edit'),
    { timeoutMs: 8000 },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 110, 32, 'T2-F1.2')
  const chrome = assertNoLegacySessionBottomBar(frame.plainRows, 'C')
  assert.equal(chrome.topBarRows.length, 1)
  assert.match(chrome.topBarRows[0], /#s-t2-f1-/)
  assert.match(chrome.topBarRows[0], /Auto/)
})

test('T2-F1.3: split panes isolate turn/error on pane 1 from active streaming spinner on pane 2', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    args: ['open', 's-t2-f1-3a', 's-t2-f1-3b'],
    sessions: [
      { sessionId: 's-t2-f1-3a', title: 'ErrorPane', events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'ERR_PANE' }] } }] },
      { sessionId: 's-t2-f1-3b', title: 'StreamPane', events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'STR_PANE' }] } }] },
    ],
  })
  await tui.waitForScreenFrame(f => {
    const p = f.plainRows.join('\n')
    return p.includes('ErrorPane') && p.includes('StreamPane')
  })

  const seq = tui.getUpdateSeq()
  host.emitSessionFrame('s-t2-f1-3a', { type: 'event', event: { type: 'turn/error', data: { message: 'boom-pane-1' } } })
  host.emitSessionFrame('s-t2-f1-3b', { type: 'event', event: { type: 'turn/start', data: { requestId: 'r-2', prompt: 'run' } } })
  host.emitSessionFrame('s-t2-f1-3b', { type: 'assistant-stream', frame: { type: 'start', attemptId: 'att-2', turn: 1, step: 1 } })

  const frame = await tui.waitForScreenFrame(f => {
    const headerRow = f.plainRows.find(r => r.includes('ErrorPane') && r.includes('StreamPane'))
    return headerRow && SPIN_RE.test(headerRow) && f.plainRows.join('\n').includes('boom-pane-1')
  }, { fromSeq: seq })
  const headerRow = frame.plainRows.find(r => r.includes('ErrorPane') && r.includes('StreamPane'))
  const errSide = headerRow.slice(0, headerRow.indexOf('StreamPane'))
  const streamSide = headerRow.slice(headerRow.indexOf('StreamPane'))
  assert.equal(SPIN_RE.test(errSide), false, 'error pane 1 must not show running spinner')
  assert.equal(SPIN_RE.test(streamSide), true, 'streaming pane 2 must show running spinner')
})

test('T2-F1.4: ZWJ emoji, astral math glyph, and CJK in edit_file diff render without lone surrogates', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 's-t2-f1-4',
      title: 'Unicode Surrogates',
      events: editToolEvents('const label = "旧🧪𝔘"', 'const label = "新👩‍🔬𝔘🚀"'),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f1-') && f.plainRows.join('\n').includes('Apply edit'))
  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })
  const wideFrame = tui.getScreenFrame({ columns: 120, rows: 35, label: 'T2-F1.4-wide' })
  assertNoLoneSurrogates(wideFrame.plainRows.join('\n'), 'T2-F1.4-wide')
  assertSymbolSafety(wideFrame.rows.join('\n'), { mode: 'rendered', label: 'T2-F1.4-wide' })

  const seq = tui.getUpdateSeq()
  tui.resize(80, 24)
  const narrowFrame = await tui.waitForScreenFrame(f => f.columns === 80 && f.viewportRows === 24, { fromSeq: seq })
  assertFrameBounds(narrowFrame.rows.join('\r\n'), 80, 24, 'T2-F1.4-narrow')
  assertNoLoneSurrogates(narrowFrame.plainRows.join('\n'), 'T2-F1.4-narrow')
})

test('T2-F1.5: rapid resize burst during Kitty multiline input settles cleanly within bounds', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 's-t2-f1-5',
      title: 'Resize Burst',
      events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'BURST_READY' }] } }],
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('BURST_READY'))

  tui.sendKeys('alpha\x1b[13;2ubeta')
  tui.resize(80, 24)
  await DELAY(20)
  tui.resize(45, 16)
  await DELAY(20)
  const seq = tui.getUpdateSeq()
  tui.resize(120, 35)

  const frame = await tui.waitForScreenFrame(
    f => f.columns === 120 && f.viewportRows === 35 && f.plainRows.join('\n').includes('alpha') && f.plainRows.join('\n').includes('beta'),
    { fromSeq: seq },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T2-F1.5')
  assert.ok(frame.cursor.row >= 1 && frame.cursor.row <= 35)
  assert.ok(frame.plainRows[frame.cursor.row - 1].includes('beta'))
})

// ============================================================================
// F2: Appearance Config Schema, Fallback (C+2) & Persistence — 5 tests
// ============================================================================

test('T2-F2.1: invalid statusBarLayout values in config.toml fall back to Layout C', async t => {
  for (const rawVal of ['"A"', '"Z"', '123', '""', 'true']) {
    const { tui } = await setupTuiSession(t, {
      columns: 110,
      rows: 30,
      configToml: `statusBarLayout = ${rawVal}\n`,
      sessions: [{ sessionId: `s-f2-1-${rawVal.replace(/\W/g, '')}`, title: 'Invalid Layout Fallback' }],
    })
    const frame = await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes('#s-f2-1-') && f.plainRows.join('\n').includes('deepseek-chat'),
    )
    const chrome = assertNoLegacySessionBottomBar(frame.plainRows, 'C')
    assert.equal(chrome.topBarRows.length, 1, `expected 1-row Layout C fallback for statusBarLayout=${rawVal}`)
    assert.match(chrome.topBarRows[0], /#s-f2-1-/)
    assert.match(chrome.topBarRows[0], /Inval/)
    await tui.close()
  }
})

test('T2-F2.2: invalid processStyle values in config.toml fall back to Style 2', async t => {
  for (const rawVal of ['0', '4', '-1', '1.5', '"bogus"', 'false']) {
    const { tui } = await setupTuiSession(t, {
      columns: 120,
      rows: 32,
      configToml: `processStyle = ${rawVal}\n`,
      sessions: [{
        sessionId: `s-f2-2-${rawVal.replace(/\W/g, '')}`,
        title: 'Invalid Style Fallback',
        events: editToolEvents('old1', 'new1'),
      }],
    })
    const settled = await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes('#s-f2-2-') && f.plainRows.join('\n').includes('Apply edit'),
    )
    assert.match(settled.plainRows.join('\n'), FOLD_GLYPH_RE, `Style 2 fallback must show fold glyph for processStyle=${rawVal}`)
    const expandSeq = tui.getUpdateSeq()
    tui.sendKeys('\x0f')
    await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })
    await tui.close()
  }
})

test('T2-F2.3: non-boolean showSessionId/showBranch/showSparkline fall back safely to true', async t => {
  const gitDir = createTempGitDir('feat/fallback-bool')
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 32,
    cleanupDirs: [gitDir],
    behavior: { chunks: ['tok1 ', 'tok2 ', 'tok3 ', 'tok4 ', 'tok5'], chunkDelayMs: 80, turnDelayMs: 30 },
    configToml: 'showSessionId = "no"\nshowBranch = 0\nshowSparkline = "off"\n',
    sessions: [{ sessionId: 'session-f2bool99', title: 'Bool Fallback', cwd: gitDir }],
  })
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('#f2bool99')
      && f.plainRows.join('\n').includes('deepseek-chat')
      && f.plainRows.join('\n').includes('\u25cf'),
  )

  const seq = tui.getUpdateSeq()
  tui.sendKeys('stream\r')
  const streaming = await tui.waitForScreenFrame(f => {
    const chrome = locateChrome(f.plainRows, 'C')
    return SPIN_RE.test(chrome.dividerRow) && BRAILLE_RE.test(chrome.dividerRow)
  }, { fromSeq: seq })
  const chrome = locateChrome(streaming.plainRows, 'C')
  assert.match(chrome.topBarRows[0], /#f2bool99/)
  assert.ok(chrome.topBarRows[0].includes('feat/fallback-bool') || chrome.topBarRows[0].includes(path.basename(gitDir)))
  assert.match(chrome.dividerRow, BRAILLE_RE)
  void host
})

test('T2-F2.4: malformed TOML syntax exits with code 1 and config error without silent fallback', async t => {
  const res = await runCli(['list'], {
    configToml: 'statusBarLayout = [unclosed\n',
  })
  assert.equal(res.code, 1, `expected exit code 1, got ${res.code} (stderr: ${res.stderr})`)
  assert.match(res.stderr, /config:/i)
})

test('T2-F2.5: Home prefs save preserves [[hosts]], comments, [details], [keybindings] alongside B + 3', async t => {
  const initialToml = [
    '# Custom header comment',
    'base = "http://127.0.0.1:3080"',
    '',
    '[[hosts]]',
    'name = "prod-box"',
    'base = "http://127.0.0.1:3080"',
    '',
    '[details]',
    'reasoning = "full"',
    '',
    '[keybindings]',
    '"app:prefix" = "ctrl+a"',
    '',
  ].join('\n')

  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 34,
    args: [],
    configToml: initialToml,
    sessions: [{ sessionId: 's-t2-f2-5', title: 'Save Prefs Host' }],
  })

  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('偏好设置'))
  let seq = tui.getUpdateSeq()
  tui.sendKeys('6')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('顶栏布局'), { fromSeq: seq })

  await moveHomeSelectionTo(tui, '顶栏布局')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('B · 双层工作台顶栏'), { fromSeq: seq })
  await moveHomeSelectionTo(tui, 'B · 双层工作台顶栏')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换顶栏布局：B'), { fromSeq: seq })
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('过程事件风格'), { fromSeq: seq })

  await moveHomeSelectionTo(tui, '过程事件风格')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('3 · 语义微胶囊列'), { fromSeq: seq })
  await moveHomeSelectionTo(tui, '3 · 语义微胶囊列')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换过程风格：3'), { fromSeq: seq })
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('保存到 config.toml'), { fromSeq: seq })

  await moveHomeSelectionTo(tui, '保存到 config.toml')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已保存'), { fromSeq: seq })

  const saved = fs.readFileSync(tui.configPath, 'utf8')
  assert.match(saved, /# Custom header comment/)
  assert.match(saved, /\[\[hosts\]\]/)
  assert.match(saved, /name = "prod-box"/)
  assert.match(saved, /\[details\]/)
  assert.match(saved, /reasoning = "full"/)
  assert.match(saved, /\[keybindings\]/)
  assert.match(saved, /"app:prefix" = "ctrl\+a"/)
  assert.match(saved, /statusBarLayout\s*=\s*"B"/)
  assert.match(saved, /processStyle\s*=\s*3/)
})

// ============================================================================
// F3: Live Switching Commands, Aliases, Completions & Prefs — 5 tests
// ============================================================================

test('T2-F3.1: invalid /layout subcommands warn without altering active layout or toggles', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 30,
    sessions: [{ sessionId: 'session-f31id', title: 'Invalid Layout Cmd' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#f31id') && f.plainRows.join('\n').includes('\u276f'))

  for (const [cmd, warn] of [
    ['/layout A', '用法：/layout'],
    ['/layout id maybe', '用法：/layout id'],
    ['/layout branch 2', '用法：/layout branch'],
    ['/layout spark x', '用法：/layout spark'],
  ]) {
    const seq = tui.getUpdateSeq()
    tui.sendKeys(`${cmd}\r`)
    const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes(warn), { fromSeq: seq })
    const chrome = locateChrome(frame.plainRows, 'C')
    assert.equal(chrome.topBarRows.length, 1)
    assert.match(chrome.topBarRows[0], /#f31id/)
  }
})

test('T2-F3.2: invalid /style and /events arguments warn and preserve current processStyle', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 32,
    sessions: [{
      sessionId: 's-t2-f3-2',
      title: 'Invalid Style Cmd',
      events: editToolEvents('x', 'y'),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f3-') && f.plainRows.join('\n').includes('Apply edit'))

  for (const cmd of ['/style 0', '/style 4', '/style foo', '/events unknown']) {
    let seq = tui.getUpdateSeq()
    tui.sendKeys(cmd)
    await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes(cmd), { fromSeq: seq })
    seq = tui.getUpdateSeq()
    tui.sendKeys('\r')
    await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes('用法：/style [1|2|3]') && !f.plainRows.join('\n').includes(cmd),
      { fromSeq: seq },
    )
  }
  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })
})

test('T2-F3.3: case and alias variations normalize cleanly (/layout b, DOUBLE, SPLIT, /style RAIL, /events Pill, SESSIONID OFF)', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    sessions: [{
      sessionId: 'session-alias77',
      title: 'Alias Test',
      events: editToolEvents('oldLine', 'newLine'),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#alias77') && f.plainRows.join('\n').includes('Apply edit'))

  await runCommand(tui, '/layout b', { waitText: '已切换顶栏布局：B' })
  assert.equal(locateChrome(tui.getScreenFrame().plainRows, 'B').topBarRows.length, 2)

  await runCommand(tui, '/layout SPLIT', { waitText: '已切换顶栏布局：C' })
  assert.equal(locateChrome(tui.getScreenFrame().plainRows, 'C').topBarRows.length, 1)

  await runCommand(tui, '/layout DOUBLE', { waitText: '已切换顶栏布局：B' })
  assert.equal(locateChrome(tui.getScreenFrame().plainRows, 'B').topBarRows.length, 2)

  await runCommand(tui, '/layout SESSIONID OFF', { waitText: '顶栏短 ID：关' })
  assert.equal(locateChrome(tui.getScreenFrame().plainRows, 'B').topBarRows[0].includes('#alias77'), false)

  await runCommand(tui, '/style RAIL', { waitText: '已切换过程风格：1' })
  assert.match(tui.getScreenFrame().plainRows.join('\n'), /\u258f/)

  await runCommand(tui, '/events Pill', { waitText: '已切换过程风格：3' })
  assert.match(tui.getScreenFrame().plainRows.join('\n'), /EDIT/)
})

test('T2-F3.4: Esc cancels /layout and /style completion popups without mutating state or submitting', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 30,
    sessions: [{ sessionId: 's-t2-f3-4', title: 'Cancel Completion' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f3-') && f.plainRows.join('\n').includes('\u276f'))

  for (const prefix of ['/layout ', '/style ']) {
    let seq = tui.getUpdateSeq()
    tui.sendKeys(prefix)
    await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('── 补全'), { fromSeq: seq })
    seq = tui.getUpdateSeq()
    tui.sendKeys('\x1b')
    const afterEsc = await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('── 补全'), { fromSeq: seq })
    assert.equal(locateChrome(afterEsc.plainRows, 'C').topBarRows.length, 1)
    seq = tui.getUpdateSeq()
    tui.sendKeys('\x15')
    await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes(prefix.trim()), { fromSeq: seq })
  }
  assert.equal(host.getRequests().filter(r => r.path === '/api/session/prompt').length, 0)
})

test('T2-F3.5: rapid /layout and /style switching mid-stream drops zero deltas and leaves zero stale rows', async t => {
  const chunks = ['SEG_1 ', 'SEG_2 ', 'SEG_3 ', 'SEG_4 ', 'SEG_5 ', 'SEG_6']
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    behavior: { chunks, chunkDelayMs: 90, turnDelayMs: 25 },
    sessions: [{
      sessionId: 's-t2-f3-5',
      title: 'Midstream Switch',
      events: editToolEvents('alpha', 'omega'),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f3-') && f.plainRows.join('\n').includes('Apply edit'))

  tui.sendKeys('go\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('SEG_1'))

  for (const cmd of ['/layout B', '/style 1', '/layout C', '/style 3', '/style 2']) {
    tui.sendKeys(`${cmd}\r`)
    await DELAY(35)
  }

  const done = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('SEG_6') && joined.includes('SEG_1') && !SPIN_RE.test(locateChrome(f.plainRows, 'C').dividerRow)
  }, { timeoutMs: 10000 })
  assertFrameBounds(done.rows.join('\r\n'), 120, 34, 'T2-F3.5')
  for (const seg of chunks) {
    assert.ok(done.plainRows.join('\n').includes(seg.trim()), `missing streamed chunk ${seg}`)
  }
})

// ============================================================================
// F4: Legacy Bottom Status Bar Removal & Composer Cursor Alignment — 5 tests
// ============================================================================

test('T2-F4.1: tiny 35x10 viewport in Layout C and Layout B has 0 bottom status rows and valid cursor.row', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 35,
    rows: 10,
    sessions: [{ sessionId: 's-t2-f4-1', title: 'Tiny 35x10' }],
  })
  const frameC = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('\u276f'))
  assertFrameBounds(frameC.rows.join('\r\n'), 35, 10, 'T2-F4.1-C')
  assertNoLegacySessionBottomBar(frameC.plainRows, 'C')
  assert.ok(frameC.cursor.row >= 1 && frameC.cursor.row <= 10)
  assert.ok(frameC.plainRows[frameC.cursor.row - 1].includes('\u276f'))

  await runCommand(tui, '/layout B', { waitText: '已切换顶栏布局：B' })
  const frameB = tui.getScreenFrame({ columns: 35, rows: 10, label: 'T2-F4.1-B' })
  assertNoLegacySessionBottomBar(frameB.plainRows, 'B')
  assert.ok(frameB.cursor.row >= 1 && frameB.cursor.row <= 10)
  assert.ok(frameB.plainRows[frameB.cursor.row - 1].includes('\u276f'))
})

test('T2-F4.2: long toast notification stays above divider without spawning bottom status row', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 90,
    rows: 26,
    sessions: [{ sessionId: 's-t2-f4-2', title: 'Long Toast' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f4-') && f.plainRows.join('\n').includes('\u276f'))

  await runCommand(tui, '/details unknown_category_name_for_long_warning_toast level', { waitText: 'unknown' })
  const frame = tui.getScreenFrame({ columns: 90, rows: 26, label: 'T2-F4.2' })
  const chrome = assertNoLegacySessionBottomBar(frame.plainRows, 'C')
  assert.equal(frame.cursor.row - 1, chrome.lastInputIdx)
  assert.ok(chrome.inputRows[0].includes('\u276f'))
})

test('T2-F4.3: 12-line composer input via Shift+Enter clamps safely with cursor inside viewport', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 24,
    sessions: [{ sessionId: 's-t2-f4-3', title: 'Tall Composer' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f4-') && f.plainRows.join('\n').includes('\u276f'))

  const seq = tui.getUpdateSeq()
  const lines = Array.from({ length: 12 }, (_, i) => `L${i + 1}`)
  tui.sendKeys(lines.join('\x1b[13;2u'))

  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('L12'), { fromSeq: seq })
  assertFrameBounds(frame.rows.join('\r\n'), 100, 24, 'T2-F4.3')
  assert.ok(frame.cursor.row >= 1 && frame.cursor.row <= 24)
  assert.ok(frame.plainRows[frame.cursor.row - 1].includes('L12'))
  const belowCursor = frame.plainRows.slice(frame.cursor.row)
  assert.equal(belowCursor.some(r => /\bctx\b|\bc\/s\b/i.test(r)), false)
})

test('T2-F4.4: completion popup open with /border off keeps cursor at bottom row without bottom status bar', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 28,
    configToml: 'outerBorder = false\n',
    sessions: [{ sessionId: 's-t2-f4-4', title: 'Popup Borderless' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f4-') && f.plainRows.join('\n').includes('\u276f'))

  const seq = tui.getUpdateSeq()
  tui.sendKeys('/layout ')
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('补全'), { fromSeq: seq })
  assertFrameBounds(frame.rows.join('\r\n'), 100, 28, 'T2-F4.4')
  assertNoLegacySessionBottomBar(frame.plainRows, 'C')
  assert.equal(frame.cursor.row, 28)
  assert.ok(frame.plainRows[27].includes('\u276f'))
})

test('T2-F4.5: 0-event empty session and 60-event session render zero legacy bottom status rows in C & B', async t => {
  const sixtyEvents = Array.from({ length: 60 }, (_, i) => (
    i % 2 === 0
      ? { seq: i + 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: `U_${i}` }] } }
      : { seq: i + 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: `A_${i}` }] } } }
  ))
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 30,
    sessions: [
      { sessionId: 's-empty', title: 'Empty Session', events: [] },
      { sessionId: 's-sixty', title: 'Sixty Events', events: sixtyEvents },
    ],
  })
  const emptyC = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-empty') && f.plainRows.join('\n').includes('\u276f'))
  assertNoLegacySessionBottomBar(emptyC.plainRows, 'C')
  await runCommand(tui, '/layout B', { waitText: '已切换顶栏布局：B' })
  assertNoLegacySessionBottomBar(tui.getScreenFrame().plainRows, 'B')

  await runCommand(tui, '/sessions Sixty', { waitText: 'Sixty Events' })
  const swSeq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  const sixtyB = await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('Enter 切换')
      && f.plainRows.join('\n').includes('#s-sixty')
      && f.plainRows.join('\n').includes('A_59'),
    { fromSeq: swSeq },
  )
  assertNoLegacySessionBottomBar(sixtyB.plainRows, 'B')
  await runCommand(tui, '/layout C', { waitText: '已切换顶栏布局：C' })
  assertNoLegacySessionBottomBar(tui.getScreenFrame().plainRows, 'C')
})

// ============================================================================
// F5: Outer Border Decoupling — 5 tests
// ============================================================================

test('T2-F5.1: outerBorder = true suppresses box border automatically at 29x24 and 80x7', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 29,
    rows: 24,
    configToml: 'outerBorder = true\n',
    sessions: [{ sessionId: 's-t2-f5-1', title: 'Below Min Border' }],
  })
  const smallW = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('\u276f'))
  assertFrameBounds(smallW.rows.join('\r\n'), 29, 24, 'T2-F5.1-29x24')
  assert.equal(/^\s*[\u256d\u250c]/.test(smallW.plainRows[0]), false, 'border must be suppressed when cols < 30')
  assert.equal(/^\s*[\u2570\u2514]/.test(smallW.plainRows[smallW.plainRows.length - 1]), false)

  const seq = tui.getUpdateSeq()
  tui.resize(80, 7)
  const smallH = await tui.waitForScreenFrame(
    f => f.columns === 80 && f.viewportRows === 7 && !/^\s*[\u256d\u250c]/.test(f.plainRows[0]),
    { fromSeq: seq },
  )
  assertFrameBounds(smallH.rows.join('\r\n'), 80, 7, 'T2-F5.1-80x7')
  assert.equal(/^\s*[\u256d\u250c]/.test(smallH.plainRows[0]), false, 'border must be suppressed when rows < 8')
})

test('T2-F5.2: resize crossing 29x12 <-> 30x12 and 80x7 <-> 80x8 toggles outer border cleanly', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 29,
    rows: 12,
    configToml: 'outerBorder = true\n',
    sessions: [{ sessionId: 's-t2-f5-2', title: 'Boundary Border' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('\u276f'))

  let seq = tui.getUpdateSeq()
  tui.resize(30, 12)
  const at30x12 = await tui.waitForScreenFrame(f => f.columns === 30 && /^\s*[\u256d\u250c]/.test(f.plainRows[0]), { fromSeq: seq })
  assertFrameBounds(at30x12.rows.join('\r\n'), 30, 12, 'T2-F5.2-30x12')

  seq = tui.getUpdateSeq()
  tui.resize(80, 7)
  const at80x7 = await tui.waitForScreenFrame(
    f => f.columns === 80 && f.viewportRows === 7 && !/^\s*[\u256d\u250c]/.test(f.plainRows[0]),
    { fromSeq: seq },
  )
  assert.equal(/^\s*[\u256d\u250c]/.test(at80x7.plainRows[0]), false)

  seq = tui.getUpdateSeq()
  tui.resize(80, 8)
  const at80x8 = await tui.waitForScreenFrame(f => f.columns === 80 && f.viewportRows === 8 && /^\s*[\u256d\u250c]/.test(f.plainRows[0]), { fromSeq: seq })
  assertFrameBounds(at80x8.rows.join('\r\n'), 80, 8, 'T2-F5.2-80x8')
})

test('T2-F5.3: invalid /border bogus warns and preserves current border state', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    configToml: 'outerBorder = true\n',
    sessions: [{ sessionId: 's-t2-f5-3', title: 'Invalid Border Arg' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f5-') && f.plainRows.join('\n').includes('\u276f'))

  await runCommand(tui, '/border bogus', { waitText: '用法：/border [on|off]' })
  const frame = tui.getScreenFrame()
  assert.match(frame.plainRows[0], /^\s*\u256d/)
  assert.match(frame.plainRows[frame.plainRows.length - 1], /^\s*\u2570/)
})

test('T2-F5.4: 100-char title + 60-char git branch with outerBorder at 80x24 never wraps border or topBar', async t => {
  const longBranch = 'feat/' + 'b'.repeat(55)
  const gitDir = createTempGitDir(longBranch)
  const longTitle = 'T'.repeat(100)
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    configToml: 'outerBorder = true\n',
    cleanupDirs: [gitDir],
    sessions: [{ sessionId: 's-t2-f5-4', title: longTitle, cwd: gitDir }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f5-') && f.plainRows.join('\n').includes('TTTT'))
  assertFrameBounds(frame.rows.join('\r\n'), 80, 24, 'T2-F5.4')
  const chrome = locateChrome(frame.plainRows, 'C')
  assert.equal(chrome.topHasBorder, true)
  assert.equal(chrome.bottomHasBorder, true)
  assert.equal(chrome.topBarRows.length, 1)
  assert.ok(visibleWidth(chrome.topBarRows[0]) <= 80)
})

test('T2-F5.5: artPack engineering and atelier decouple outer borders cleanly in Layout B & C', async t => {
  for (const artPack of ['engineering', 'atelier']) {
    const { tui } = await setupTuiSession(t, {
      columns: 110,
      rows: 32,
      configToml: `outerBorder = true\nartPack = "${artPack}"\n`,
      sessions: [{ sessionId: `s-f5-5-${artPack}`, title: `Pack ${artPack}` }],
    })
    const frameC = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-f5-5-') && f.plainRows.join('\n').includes('\u276f'))
    assertFrameBounds(frameC.rows.join('\r\n'), 110, 32, `T2-F5.5-${artPack}-C`)
    assert.equal(locateChrome(frameC.plainRows, 'C').topBarRows.length, 1)

    await runCommand(tui, '/layout B', { waitText: '已切换顶栏布局：B' })
    const frameB = tui.getScreenFrame({ columns: 110, rows: 32, label: `T2-F5.5-${artPack}-B` })
    assert.equal(locateChrome(frameB.plainRows, 'B').topBarRows.length, 2)
    assertSymbolSafety(frameB.rows.join('\n'), { mode: 'rendered', label: `T2-F5.5-${artPack}` })
    await tui.close()
  }
})

// ============================================================================
// F6: Top Bar Layout B (2-Row Workbench & Boundary Telemetry) — 5 tests
// ============================================================================

test('T2-F6.1: Layout B at ultra-narrow 40x18 keeps both top rows <= 40 cols without crash', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 40,
    rows: 18,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [{ sessionId: 's-t2-f6-1', title: 'Ultra Narrow Layout B' }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('\u276f'))
  assertFrameBounds(frame.rows.join('\r\n'), 40, 18, 'T2-F6.1')
  const chrome = assertNoLegacySessionBottomBar(frame.plainRows, 'B')
  assert.equal(chrome.topBarRows.length, 2)
  assert.ok(visibleWidth(chrome.topBarRows[0]) <= 40)
  assert.ok(visibleWidth(chrome.topBarRows[1]) <= 40)
})

test('T2-F6.2: Layout B with null/zero/negative contextPressure omits ctx% with zero NaN/Infinity/undefined', async t => {
  for (const cp of [null, { projectedTokens: 5000, contextWindow: 0 }, { projectedTokens: -50, contextWindow: 128000 }]) {
    const { host, tui } = await setupTuiSession(t, {
      columns: 110,
      rows: 30,
      configToml: 'statusBarLayout = "B"\n',
      sessions: [{
        sessionId: 's-t2-f6-2',
        title: 'Bad Context B',
        projections: { contextPressure: cp ?? { projectedTokens: 0, contextWindow: 0 } },
      }],
    })
    if (cp === null) host.state.sessions.get('s-t2-f6-2').projections.contextPressure = null
    const frame = await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes('#s-t2-f6-')
        && f.plainRows.join('\n').includes('deepseek-chat')
        && f.plainRows.join('\n').includes('\u276f'),
    )
    const topText = locateChrome(frame.plainRows, 'B').topBarRows.join('\n')
    assert.equal(/\bNaN\b|Infinity|undefined|-\d+%/i.test(topText), false, `unexpected invalid context output: ${topText}`)
    await tui.close()
  }
})

test('T2-F6.3: Layout B clamps gauge bar and renders 125% + ! when contextPressure > 100%', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 32,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [{
      sessionId: 's-t2-f6-3',
      title: 'Over Quota B',
      projections: { contextPressure: { projectedTokens: 160000, contextWindow: 128000 } },
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('125%'))
  assertFrameBounds(frame.rows.join('\r\n'), 120, 32, 'T2-F6.3')
  const row2 = locateChrome(frame.plainRows, 'B').topBarRows[1]
  assert.match(row2, /ctx 125% \u2588{8}!/)
})

test('T2-F6.4: Layout B stalled stream (0 deltas > 1s) displays spinner + elapsed without 0c/s or NaN', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 32,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [{ sessionId: 's-t2-f6-4', title: 'Stalled Stream B' }],
  })
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('#s-t2-f6-')
      && f.plainRows.join('\n').includes('deepseek-chat')
      && f.plainRows.join('\n').includes('\u276f'),
  )

  const seq = tui.getUpdateSeq()
  host.emitSessionFrame('s-t2-f6-4', { type: 'event', event: { type: 'turn/start', data: { requestId: 'r-stall', prompt: 'wait' } } })
  host.emitSessionFrame('s-t2-f6-4', { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a-stall', turn: 1, step: 1 } })

  await DELAY(1050)
  const frame = await tui.waitForScreenFrame(f => {
    const row2 = locateChrome(f.plainRows, 'B').topBarRows[1]
    return SPIN_RE.test(row2) && /\d+\.\ds/.test(row2)
  }, { fromSeq: seq })
  const row2 = locateChrome(frame.plainRows, 'B').topBarRows[1]
  assert.equal(/\b0\s*c\/s\b|\bNaN\b/i.test(row2), false, `stalled stream row2 must omit 0c/s & NaN: ${row2}`)
})

test('T2-F6.5: Layout B with 12 active jobs & 5 active subagents formats cleanly within 80x24', async t => {
  const events = [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Many Tasks' }] } }]
  let seqNum = 2
  for (let i = 1; i <= 12; i += 1) {
    events.push({ seq: seqNum++, type: 'job/registered', data: { jobId: `j-${i}`, kind: 'shell', label: `job-${i}` } })
  }
  for (let i = 1; i <= 5; i += 1) {
    events.push({ seq: seqNum++, type: 'subagent/start', data: { subagentId: `ag-${i}`, name: `agent-${i}`, task: `task-${i}` } })
  }
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [{ sessionId: 's-t2-f6-5', title: '12 Jobs 5 Agents', events }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('12'))
  assertFrameBounds(frame.rows.join('\r\n'), 80, 24, 'T2-F6.5')
  const row1 = locateChrome(frame.plainRows, 'B').topBarRows[0]
  assert.match(row1, /12\s*job/i)
  assert.match(row1, /5\s*agent/i)
  assert.ok(visibleWidth(row1) <= 80)
})

// ============================================================================
// F7: Top Bar Layout C (Static Identity + Bottom Divider Telemetry) — 5 tests
// ============================================================================

test('T2-F7.1: Layout C at ultra-narrow 40x18 streaming keeps static top row & divider <= 40 cols', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 40,
    rows: 18,
    behavior: { chunks: ['a', 'b', 'c', 'd', 'e', 'f'], chunkDelayMs: 90, turnDelayMs: 20 },
    sessions: [{ sessionId: 's-t2-f7-1', title: 'Ultra Narrow Layout C' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('\u25cf') && f.plainRows.join('\n').includes('\u276f'))
  const seq = tui.getUpdateSeq()
  tui.sendKeys('hi\r')

  const frame = await tui.waitForScreenFrame(f => SPIN_RE.test(locateChrome(f.plainRows, 'C').dividerRow), { fromSeq: seq })
  assertFrameBounds(frame.rows.join('\r\n'), 40, 18, 'T2-F7.1')
  const chrome = locateChrome(frame.plainRows, 'C')
  assert.equal(chrome.topBarRows.length, 1)
  assert.equal(SPIN_RE.test(chrome.topBarRows[0]), false, 'Layout C top bar must stay static without spinner')
  assert.ok(visibleWidth(chrome.topBarRows[0]) <= 40)
  assert.ok(visibleWidth(chrome.dividerRow) <= 40)
})

test('T2-F7.2: Layout C with null/zero/negative contextPressure omits ctx% safely without NaN', async t => {
  for (const cp of [null, { projectedTokens: 1000, contextWindow: 0 }, { projectedTokens: -1, contextWindow: 128000 }]) {
    const { host, tui } = await setupTuiSession(t, {
      columns: 110,
      rows: 30,
      sessions: [{
        sessionId: 's-t2-f7-2',
        title: 'Bad Context C',
        projections: { contextPressure: cp ?? { projectedTokens: 0, contextWindow: 0 } },
      }],
    })
    if (cp === null) host.state.sessions.get('s-t2-f7-2').projections.contextPressure = null
    const frame = await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes('#s-t2-f7-')
        && f.plainRows.join('\n').includes('deepseek-chat')
        && f.plainRows.join('\n').includes('\u276f'),
    )
    const topRow = locateChrome(frame.plainRows, 'C').topBarRows[0]
    assert.equal(/\bNaN\b|Infinity|undefined|-\d+%/i.test(topRow), false, `invalid context in Layout C: ${topRow}`)
    await tui.close()
  }
})

test('T2-F7.3: Layout C divider handles /find, Ctrl+B prefix, and /steer within viewport bounds', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-t2-f7-3',
      title: 'Divider Modes',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'findme here' }] } },
        { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'findme reply' }] } } },
      ],
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('findme reply'))
  const initialTop = locateChrome(tui.getScreenFrame().plainRows, 'C').topBarRows[0]

  await runCommand(tui, '/find findme', { predicate: f => locateChrome(f.plainRows, 'C').dividerRow.includes('findme') })
  let frame = tui.getScreenFrame({ columns: 100, rows: 30 })
  assert.equal(locateChrome(frame.plainRows, 'C').topBarRows[0], initialTop)

  let seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('Enter 跳转'), { fromSeq: seq })
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => !locateChrome(f.plainRows, 'C').dividerRow.includes('搜索'), { fromSeq: seq })

  seq = tui.getUpdateSeq()
  tui.sendKeys('\x02')
  frame = await tui.waitForScreenFrame(
    f => /ctrl\+b/i.test(f.plainRows.join('\n')) && f.plainRows.join('\n').includes('w 焦点'),
    { fromSeq: seq },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'T2-F7.3-prefix')
  assert.equal(locateChrome(frame.plainRows, 'C').topBarRows[0], initialTop)
  assert.ok(visibleWidth(locateChrome(frame.plainRows, 'C').dividerRow) <= 100)
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('w 焦点'), { fromSeq: seq })

  await runCommand(tui, '/steer', { predicate: f => locateChrome(f.plainRows, 'C').dividerRow.includes('插话') })
  assertFrameBounds(tui.getScreenFrame().rows.join('\r\n'), 100, 30, 'T2-F7.3-steer')
})

test('T2-F7.4: Layout C stalled stream (>1s) shows spinner + elapsed on divider without 0c/s and leaves top row untouched', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 32,
    sessions: [{ sessionId: 's-t2-f7-4', title: 'Stalled Stream C' }],
  })
  const baseFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('#s-t2-f7-')
      && f.plainRows.join('\n').includes('deepseek-chat')
      && f.plainRows.join('\n').includes('\u276f'),
  )
  const baseTop = locateChrome(baseFrame.plainRows, 'C').topBarRows[0]

  const seq = tui.getUpdateSeq()
  host.emitSessionFrame('s-t2-f7-4', { type: 'event', event: { type: 'turn/start', data: { requestId: 'r-c-stall', prompt: 'stall' } } })
  host.emitSessionFrame('s-t2-f7-4', { type: 'assistant-stream', frame: { type: 'start', attemptId: 'a-c-stall', turn: 1, step: 1 } })
  await DELAY(1050)

  const frame = await tui.waitForScreenFrame(f => {
    const div = locateChrome(f.plainRows, 'C').dividerRow
    return SPIN_RE.test(div) && /\d+\.\ds/.test(div)
  }, { fromSeq: seq })
  const chrome = locateChrome(frame.plainRows, 'C')
  assert.equal(chrome.topBarRows[0], baseTop, 'Layout C top bar must stay byte-for-byte static')
  assert.equal(/\b0\s*c\/s\b|\bNaN\b/i.test(chrome.dividerRow), false)
})

test('T2-F7.5: Layout C with showSessionId=false, showBranch=false, and empty title still renders cleanly', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    configToml: 'showSessionId = false\nshowBranch = false\n',
    sessions: [{
      sessionId: 'session-hiddenid',
      title: '',
      projections: { contextPressure: { projectedTokens: 42000, contextWindow: 100000 } },
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('42%'))
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'T2-F7.5')
  const topRow = locateChrome(frame.plainRows, 'C').topBarRows[0]
  assert.match(topRow, /\u25cf/)
  assert.match(topRow, /42%/)
  assert.equal(topRow.includes('#hiddenid'), false)
})

// ============================================================================
// F8: Visibility Toggles, Control Sanitization & CJK/ANSI Width — 5 tests
// ============================================================================

test('T2-F8.1: ESC/OSC/C0 injection in session title and git branch is stripped before rendering', async t => {
  const dir = makeTempDir('dsh-e2e-evil-')
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 30,
    cleanupDirs: [dir],
    sessions: [{
      sessionId: 's-t2-f8-1',
      title: 'Safe\x1b[31mEvil\x1b]0;pwn\x07Title',
      cwd: dir,
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f8-') && f.plainRows.join('\n').includes('Safe'))
  assertFrameBounds(frame.rows.join('\r\n'), 110, 30, 'T2-F8.1')
  const raw = tui.getOutput()
  assert.equal(raw.includes('\x1b]0;pwn'), false, 'injected OSC 0 title escape must not appear in stdout')
  const topRow = locateChrome(frame.plainRows, 'C').topBarRows[0]
  assert.match(topRow, /SafeEvilTitle|Safe.*Title/)
})

test('T2-F8.2: long CJK + emoji title clips safely at 80x24 with zero symbol-safety violations', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    sessions: [{
      sessionId: 's-t2-f8-2',
      title: '中文测试🚀'.repeat(8),
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('中文测试'))
  assertFrameBounds(frame.rows.join('\r\n'), 80, 24, 'T2-F8.2')
  assertSymbolSafety(frame.rows.join('\n'), { mode: 'rendered', label: 'T2-F8.2' })
  assertNoLoneSurrogates(frame.plainRows.join('\n'), 'T2-F8.2')
})

test('T2-F8.3: non-git directory with showBranch = true renders basename without git errors', async t => {
  const nonGitDir = makeTempDir('dsh-nongit-')
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 30,
    cleanupDirs: [nonGitDir],
    configToml: 'showBranch = true\n',
    sessions: [{ sessionId: 's-t2-f8-3', title: 'NonGit Dir', cwd: nonGitDir }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f8-') && f.plainRows.join('\n').includes(path.basename(nonGitDir)))
  const topRow = locateChrome(frame.plainRows, 'C').topBarRows[0]
  assert.ok(topRow.includes(path.basename(nonGitDir)))
  assert.equal(/fatal:|not a git repository|undefined/i.test(topRow), false)
})

test('T2-F8.4: showSparkline = false suppresses braille sparkline in Layout B & C while keeping spin + c/s', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 32,
    configToml: 'showSparkline = false\n',
    behavior: { chunks: ['11 ', '22 ', '33 ', '44 ', '55 ', '66'], chunkDelayMs: 90, turnDelayMs: 25 },
    sessions: [{ sessionId: 's-t2-f8-4', title: 'No Sparkline' }],
  })
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('#s-t2-f8-')
      && f.plainRows.join('\n').includes('\u25cf')
      && f.plainRows.join('\n').includes('\u276f'),
  )

  let seq = tui.getUpdateSeq()
  tui.sendKeys('run\r')
  const streamC = await tui.waitForScreenFrame(f => {
    const div = locateChrome(f.plainRows, 'C').dividerRow
    return SPIN_RE.test(div) && TELEMETRY_RATE_RE.test(div)
  }, { fromSeq: seq })
  assert.equal(BRAILLE_RE.test(locateChrome(streamC.plainRows, 'C').dividerRow), false)

  await runCommand(tui, '/layout B', { waitText: '已切换顶栏布局：B' })
  await tui.waitForScreenFrame(f => !SPIN_RE.test(locateChrome(f.plainRows, 'B').topBarRows[1]))

  seq = tui.getUpdateSeq()
  tui.sendKeys('run2\r')
  const streamB = await tui.waitForScreenFrame(f => {
    const row2 = locateChrome(f.plainRows, 'B').topBarRows[1]
    return SPIN_RE.test(row2) && TELEMETRY_RATE_RE.test(row2)
  }, { fromSeq: seq })
  assert.equal(BRAILLE_RE.test(locateChrome(streamB.plainRows, 'B').topBarRows[1]), false)
})

test('T2-F8.5: cycling all visibility toggles under NO_COLOR=1 emits zero SGR colors', async t => {
  const { hasAnySgrColor } = requireSgrHelpers()
  const gitDir = createTempGitDir('feat/nocolor-toggles')
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 30,
    cleanupDirs: [gitDir],
    env: { NO_COLOR: '1' },
    sessions: [{ sessionId: 'session-nc85', title: 'NoColor Toggles', cwd: gitDir }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#nc85') && f.plainRows.join('\n').includes('\u276f'))

  for (const [cmd, expected] of [
    ['/layout id off', '顶栏短 ID：关'],
    ['/layout branch off', '顶栏目录/分支：关'],
    ['/layout spark off', '速率微图：关'],
    ['/layout id on', '顶栏短 ID：开'],
    ['/layout branch on', '顶栏目录/分支：开'],
  ]) {
    await runCommand(tui, cmd, { waitText: expected })
    const frame = tui.getScreenFrame({ columns: 110, rows: 30 })
    for (const row of frame.rows) {
      assert.equal(hasAnySgrColor(row), false, `NO_COLOR=1 must emit zero SGR color codes: ${JSON.stringify(row)}`)
    }
  }
})

// ============================================================================
// F9: Split-Pane Headers, Layout & Mouse Bounds — 5 tests
// ============================================================================

test('T2-F9.1: narrow vertical split (50x24) fits headers and 42x24 ratio clamp warns cleanly', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 50,
    rows: 24,
    args: ['open', 's-f9-1a', 's-f9-1b'],
    sessions: [
      { sessionId: 's-f9-1a', title: 'PaneAlpha' },
      { sessionId: 's-f9-1b', title: 'PaneBeta' },
    ],
  })
  const f50 = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('焦点'))
  assertFrameBounds(f50.rows.join('\r\n'), 50, 24, 'T2-F9.1-50x24')

  let seq = tui.getUpdateSeq()
  tui.resize(42, 24)
  await tui.waitForScreenFrame(f => f.columns === 42, { fromSeq: seq })
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x02<')
  const warned = await tui.waitForScreenFrame(
    f => f.columns === 42 && f.plainRows.join('\n').includes('终端尺寸过小'),
    { fromSeq: seq },
  )
  assertFrameBounds(warned.rows.join('\r\n'), 42, 24, 'T2-F9.1-42x24')
  assert.ok(warned.plainRows.join('\n').includes('终端尺寸过小'))
  assertNoLegacySessionBottomBar(warned.plainRows, 'C')
})

test('T2-F9.2: closing split pane via Ctrl+B x removes split headers and keeps Layout B/C top bar', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 32,
    args: ['open', 's-f9-2a', 's-f9-2b'],
    sessions: [
      { sessionId: 's-f9-2a', title: 'KeepPane' },
      { sessionId: 's-f9-2b', title: 'DropPane' },
    ],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('[焦点]'))

  const seq = tui.getUpdateSeq()
  tui.sendKeys('\x02x')
  const closed = await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('[焦点]'), { fromSeq: seq })
  assert.equal(closed.plainRows.join('\n').includes('DropPane'), false)
  assert.equal(locateChrome(closed.plainRows, 'C').topBarRows.length, 1)

  await runCommand(tui, '/layout B', { waitText: '已切换顶栏布局：B' })
  assert.equal(locateChrome(tui.getScreenFrame().plainRows, 'B').topBarRows.length, 2)
})

test('T2-F9.3: Ctrl+B s swaps panes and Ctrl+B - / | re-orients split headers while tracking focus', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    args: ['open', 's-f9-3a', 's-f9-3b'],
    sessions: [
      { sessionId: 's-f9-3a', title: 'LeftFirst', projections: { contextPressure: { projectedTokens: 20000, contextWindow: 100000 } } },
      { sessionId: 's-f9-3b', title: 'RightSecond', projections: { contextPressure: { projectedTokens: 70000, contextWindow: 100000 } } },
    ],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('LeftFirst'))

  let seq = tui.getUpdateSeq()
  tui.sendKeys('\x02s')
  const swapped = await tui.waitForScreenFrame(f => {
    const hdr = f.plainRows.find(r => r.includes('RightSecond') && r.includes('LeftFirst'))
    return hdr && hdr.indexOf('RightSecond') < hdr.indexOf('LeftFirst')
  }, { fromSeq: seq })
  assert.match(locateChrome(swapped.plainRows, 'C').topBarRows[0], /70%/)

  seq = tui.getUpdateSeq()
  tui.sendKeys('\x02-')
  const horiz = await tui.waitForScreenFrame(f => {
    const rows = f.plainRows
    const iRight = rows.findIndex(r => r.includes('RightSecond') && !r.includes('LeftFirst'))
    const iLeft = rows.findIndex(r => r.includes('LeftFirst') && !r.includes('RightSecond'))
    return iRight >= 0 && iLeft > iRight
  }, { fromSeq: seq })
  assertFrameBounds(horiz.rows.join('\r\n'), 120, 34, 'T2-F9.3-horiz')

  seq = tui.getUpdateSeq()
  tui.sendKeys('\x02|')
  await tui.waitForScreenFrame(f => f.plainRows.some(r => r.includes('RightSecond') && r.includes('LeftFirst')), { fromSeq: seq })
})

test('T2-F9.4: Ctrl+B z zoom hides unfocused pane header and restores both headers on unzoom', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    args: ['open', 's-f9-4a', 's-f9-4b'],
    sessions: [
      { sessionId: 's-f9-4a', title: 'ZoomPrimary' },
      { sessionId: 's-f9-4b', title: 'ZoomSecondary' },
    ],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('ZoomSecondary'))

  let seq = tui.getUpdateSeq()
  tui.sendKeys('\x02z')
  const zoomed = await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('ZoomSecondary') && !f.plainRows.join('\n').includes('#s-f9-4b'),
    { fromSeq: seq },
  )
  assert.ok(zoomed.plainRows.join('\n').includes('#s-f9-4a'))

  seq = tui.getUpdateSeq()
  tui.sendKeys('\x02z')
  const unzoomed = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('ZoomSecondary'), { fromSeq: seq })
  assertFrameBounds(unzoomed.rows.join('\r\n'), 120, 34, 'T2-F9.4-unzoom')
})

test('T2-F9.5: mouse clicks on outer border row, top bar row, and divider row do NOT switch pane focus', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    configToml: 'outerBorder = true\n',
    args: ['open', 's-f9-5a', 's-f9-5b'],
    sessions: [
      { sessionId: 's-f9-5a', title: 'MouseOne' },
      { sessionId: 's-f9-5b', title: 'MouseTwo' },
    ],
  })
  const initial = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('MouseTwo'))
  const chrome = locateChrome(initial.plainRows, 'C')
  const dividerOneBased = chrome.dividerIdx + 1

  for (const row of [1, 2, dividerOneBased]) {
    tui.sendKeys(`\x1b[<0;95;${row}M`)
    await DELAY(40)
    const cur = tui.getScreenFrame()
    const hdr = cur.plainRows.find(r => r.includes('MouseOne') && r.includes('MouseTwo'))
    assert.ok(hdr && hdr.indexOf('[焦点]') < hdr.indexOf('MouseTwo'), `click at chrome row ${row} must not switch focus to MouseTwo`)
  }
})

// ============================================================================
// F10: Modal Approval Dimming Overlay & Draft-Aware Hints — 5 tests
// ============================================================================

test('T2-F10.1: modal approval dimming under basic16 applies SGR 2 faint on transcript while keeping card bright', async t => {
  const { hasSgrTruecolor, hasDimSgrOrDarkenedRgb } = requireSgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    term: 'xterm',
    colorterm: '',
    configToml: 'colorMode = "16"\n',
    sessions: [{
      sessionId: 's-t2-f10-1',
      title: 'Basic16 Modal',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'DIM_TARGET_LINE_BASIC16' }] } },
        { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'BASIC16_BRIGHT_REPLY' }] } } },
      ],
    }],
  })
  const bright = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('DIM_TARGET_LINE_BASIC16'))
  const brightRow = bright.rows.find(r => stripAnsi(r).includes('DIM_TARGET_LINE_BASIC16'))
  assert.ok(brightRow)
  assert.equal(hasSgrTruecolor(brightRow), false)

  const seq = tui.getUpdateSeq()
  host.queuePending({ sessionId: 's-t2-f10-1', request: { toolName: 'run_shell', callId: 'c101', reason: 'Approve basic16?' } })
  const modal = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('[授权]'), { fromSeq: seq })
  const dimmedRow = modal.rows.find(r => stripAnsi(r).includes('DIM_TARGET_LINE_BASIC16'))
  assert.ok(dimmedRow)
  assert.equal(hasDimSgrOrDarkenedRgb(dimmedRow, brightRow), true, 'basic16 transcript must be dimmed via SGR 2')
  const cardBodyRow = modal.rows.find(r => stripAnsi(r).includes('Approve basic16?'))
  assert.ok(cardBodyRow)
  assert.equal(/\x1b\[(?:[^m]*;)?2(?:;|m)/.test(cardBodyRow), false, 'approval card body text must not carry SGR 2 dim')
})

test('T2-F10.2: modal approval under NO_COLOR=1 emits zero SGR colors while Alt+Y draft approval works', async t => {
  const { hasAnySgrColor } = requireSgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 32,
    env: { NO_COLOR: '1' },
    behavior: { pendingOnPrompt: { request: { toolName: 'bash', callId: 'c102', reason: 'Confirm NO_COLOR?' } } },
    sessions: [{ sessionId: 's-t2-f10-2', title: 'NoColor Modal' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f10') && f.plainRows.join('\n').includes('\u276f'))

  let seq = tui.getUpdateSeq()
  tui.sendKeys('trigger\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('[授权]'), { fromSeq: seq })
  seq = tui.getUpdateSeq()
  tui.sendKeys('my draft')
  const withDraft = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Alt+Y'), { fromSeq: seq })
  for (const row of withDraft.rows) {
    assert.equal(hasAnySgrColor(row), false, `NO_COLOR=1 must have zero SGR colors: ${JSON.stringify(row)}`)
  }

  seq = tui.getUpdateSeq()
  tui.sendKeys('\x1by')
  const done = await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('[授权]') && f.plainRows.join('\n').includes('Echo: trigger'), { fromSeq: seq })
  assert.ok(done.plainRows.join('\n').includes('my draft'))
  void host
})

test('T2-F10.3: typing draft during modal switches hint y/n -> Alt+Y/Alt+N, Ctrl+U reverts to y/n', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 32,
    sessions: [{ sessionId: 's-t2-f10-3', title: 'Dynamic Hint' }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f10') && f.plainRows.join('\n').includes('\u276f'))

  let seq = tui.getUpdateSeq()
  host.queuePending({ sessionId: 's-t2-f10-3', request: { toolName: 'edit', callId: 'c103', reason: 'Edit file?' } })
  const emptyHint = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('y 允许一次'), { fromSeq: seq })
  assert.equal(emptyHint.plainRows.join('\n').includes('Alt+Y'), false)

  seq = tui.getUpdateSeq()
  tui.sendKeys('draft text')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Alt+Y 允许一次'), { fromSeq: seq })

  seq = tui.getUpdateSeq()
  tui.sendKeys('\x15')
  const reverted = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('y 允许一次'), { fromSeq: seq })
  assert.equal(reverted.plainRows.join('\n').includes('Alt+Y'), false)
})

test('T2-F10.4: queued double approval keeps dimming active across first rejection until second approval settles', async t => {
  const { hasDimSgrOrDarkenedRgb } = requireSgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    sessions: [{
      sessionId: 's-t2-f10-4',
      title: 'Double Approval',
      events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'DOUBLE_MODAL_BASE' }] } }],
    }],
  })
  const bright = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('DOUBLE_MODAL_BASE'))
  const brightRow = bright.rows.find(r => stripAnsi(r).includes('DOUBLE_MODAL_BASE'))
  assert.ok(brightRow)

  let seq = tui.getUpdateSeq()
  host.queuePending({ sessionId: 's-t2-f10-4', eventId: 'ev-1', request: { toolName: 'tool_one', callId: 'c1', reason: 'First?' } })
  host.queuePending({ sessionId: 's-t2-f10-4', eventId: 'ev-2', request: { toolName: 'tool_two', callId: 'c2', reason: 'Second?' } })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('tool_one'), { fromSeq: seq })

  seq = tui.getUpdateSeq()
  tui.sendKeys('n')
  const second = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('tool_two'), { fromSeq: seq })
  const dimmedRow = second.rows.find(r => stripAnsi(r).includes('DOUBLE_MODAL_BASE'))
  assert.ok(dimmedRow)
  assert.equal(hasDimSgrOrDarkenedRgb(dimmedRow, brightRow), true, 'dimming must stay active for 2nd approval')

  seq = tui.getUpdateSeq()
  tui.sendKeys('y')
  const restored = await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('[授权]'), { fromSeq: seq })
  const restoredRow = restored.rows.find(r => stripAnsi(r).includes('DOUBLE_MODAL_BASE'))
  assert.equal(restoredRow, brightRow, 'brightness must restore after last pending settles')
})

test('T2-F10.5: question modal dims transcript, stays bright, and resolves cleanly on 1 + Enter', async t => {
  const { hasDimSgrOrDarkenedRgb } = requireSgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    sessions: [{
      sessionId: 's-t2-f10-5',
      title: 'Question Modal',
      events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'QUESTION_BG_LINE' }] } }],
    }],
  })
  const bright = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('QUESTION_BG_LINE'))
  const brightRow = bright.rows.find(r => stripAnsi(r).includes('QUESTION_BG_LINE'))
  assert.ok(brightRow)

  let seq = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 's-t2-f10-5',
    kind: 'question',
    request: { questions: [{ id: 'q1', question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }] },
  })
  const qFrame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('需要确认'), { fromSeq: seq })
  const dimmedRow = qFrame.rows.find(r => stripAnsi(r).includes('QUESTION_BG_LINE'))
  assert.ok(dimmedRow)
  assert.equal(hasDimSgrOrDarkenedRgb(dimmedRow, brightRow), true)

  seq = tui.getUpdateSeq()
  tui.sendKeys('1\r')
  const after = await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('需要确认'), { fromSeq: seq })
  const restoredRow = after.rows.find(r => stripAnsi(r).includes('QUESTION_BG_LINE'))
  assert.equal(restoredRow, brightRow)
})

// ============================================================================
// F11: Process Style 1 (Unified Left Rail) — 5 tests
// ============================================================================

test('T2-F11.1: Style 1 with /details hidden for toolCall/reasoning/job/approval emits zero orphan rails', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 's-t2-f11-1',
      title: 'Style 1 Hidden',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'USER_PROMPT_S1' }] } },
        { seq: 2, type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: '{"path":"a.js"}' } },
        { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'content' }] } } },
        { seq: 4, type: 'job/registered', data: { jobId: 'j1', kind: 'shell', label: 'bg-job' } },
        { seq: 5, type: 'approval/asked', data: { id: 'ap1', toolName: 'bash', reason: 'check' } },
        { seq: 6, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'secret think' }, { type: 'text', text: 'FINAL_ANSWER_S1' }] } } },
      ],
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('FINAL_ANSWER_S1'))

  for (const [cmd, expected] of [
    ['/details toolCall hidden', 'toolCall=hidden'],
    ['/details reasoning hidden', 'reasoning=hidden'],
    ['/details job hidden', 'job=hidden'],
    ['/details approval hidden', 'approval=hidden'],
  ]) {
    await runCommand(tui, cmd, {
      predicate: f => f.plainRows.join('\n').includes(expected) && !f.plainRows.join('\n').includes(cmd),
    })
  }
  const frame = tui.getScreenFrame()
  const chrome = locateChrome(frame.plainRows, 'C')
  const body = frame.plainRows.slice(chrome.topStart + 1, chrome.dividerIdx)
  assert.equal(body.some(r => /^\s*(?:\u2502\s*)?\u258f(?:\s*\u2502)?\s*$/u.test(r)), false, 'hidden categories must leave zero orphan rail lines')
  assert.equal(body.join('\n').includes('read_file'), false)
  assert.equal(body.join('\n').includes('secret think'), false)
})

test('T2-F11.2: Style 1 sanitizes ANSI/C0 controls in tool args, result, and turn/error', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 's-t2-f11-2',
      title: 'Style 1 Sanitize',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'run' }] } },
        { seq: 2, type: 'tool/call', data: { callId: 'c-bad', name: 'bash', arguments: '{"command":"echo \x1b[31mRED\x1b]0;hack\x07"}' } },
        { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-bad', isError: true, content: [{ type: 'text', text: 'out\x1b[2Jclear' }] } } },
        { seq: 4, type: 'turn/error', data: { message: 'fail\x1b]2;evil\x07err' } },
      ],
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('#s-t2-f11') && f.plainRows.join('\n').includes('fail'))
  assertFrameBounds(frame.rows.join('\r\n'), 120, 34, 'T2-F11.2')
  assert.equal(tui.getOutput().includes('\x1b]0;hack'), false)
  assert.equal(tui.getOutput().includes('\x1b]2;evil'), false)
  assertSymbolSafety(frame.rows.join('\n'), { mode: 'rendered', label: 'T2-F11.2' })
})

test('T2-F11.3: Style 1 60-line toolResult omits /details spam in collapsed mode and caps at 40 lines in full mode', async t => {
  const sixtyLines = Array.from({ length: 60 }, (_, i) => `RES_LINE_${i + 1}`).join('\n')
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 50,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 's-t2-f11-3',
      title: 'Style 1 60 Lines',
      events: [
        { seq: 1, time: 900, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Read big file' }] } },
        { seq: 2, time: 1000, type: 'tool/call', data: { callId: 'c60', name: 'read_file', arguments: '{"path":"big.txt"}' } },
        { seq: 3, time: 1120, type: 'tool/result', data: { message: { toolCallId: 'c60', content: [{ type: 'text', text: sixtyLines }] } } },
      ],
    }],
  })
  const collapsed = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('big.txt'))
  const colText = collapsed.plainRows.join('\n')
  assert.equal(LEGACY_FOLD_SPAM_RE.test(colText), false, 'Style 1 must not emit /details toolResult summary spam')
  assert.match(colText, /60\s*(?:lines?|L|行)/i)

  await runCommand(tui, '/details toolResult full', { predicate: f => f.plainRows.join('\n').includes('RES_LINE_1') })
  const fullText = tui.getScreenFrame().plainRows.join('\n')
  assert.equal(fullText.includes('RES_LINE_55'), false, 'full mode must cap result lines at <= 40')
  assert.match(fullText, /未显示/)
})

test('T2-F11.4: Style 1 on 40x18 ultra-narrow terminal clips tool name, target, and duration safely', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 40,
    rows: 18,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 's-t2-f11-4',
      title: 'Style 1 Narrow',
      events: editToolEvents('old_value_here', 'new_value_here', 'src/very/deep/nested/directory/component.mjs'),
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('edit_file') && f.plainRows.join('\n').includes('84ms'),
  )
  assert.ok(frame.plainRows.join('\n').includes('src/v'))
  assertFrameBounds(frame.rows.join('\r\n'), 40, 18, 'T2-F11.4')
  assertSymbolSafety(frame.rows.join('\n'), { mode: 'rendered', label: 'T2-F11.4' })
})

test('T2-F11.5: Style 1 with missing timestamps or negative duration renders without NaNms or -5ms', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 30,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 's-t2-f11-5',
      title: 'Style 1 Bad Time',
      events: [
        { seq: 1, time: 900, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Check bad time' }] } },
        { seq: 2, time: 2000, type: 'tool/call', data: { callId: 'c-neg', name: 'read_file', arguments: '{"path":"neg.mjs"}' } },
        { seq: 3, time: 1995, type: 'tool/result', data: { message: { toolCallId: 'c-neg', content: [{ type: 'text', text: 'ok' }] } } },
        { seq: 4, time: 'invalid', type: 'tool/call', data: { callId: 'c-no-t', name: 'bash', arguments: '{"command":"pwd"}' } },
        { seq: 5, time: 0, type: 'tool/result', data: { message: { toolCallId: 'c-no-t', content: [{ type: 'text', text: '/tmp' }] } } },
      ],
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('neg.mjs') && f.plainRows.join('\n').includes('pwd'),
  )
  const text = frame.plainRows.join('\n')
  assert.equal(/NaN|undefined|-\d+\s*m?s/i.test(text), false, `invalid duration rendered: ${text}`)
})

// ============================================================================
// F12: Process Style 2 (Aggregated Tree, Auto-Collapse & Toggle) — 5 tests
// ============================================================================

test('T2-F12.1: Style 2 single-step vs 5-step mixed group uses ╰─ on last/single item', async t => {
  const t0 = 1_700_000_000_000
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 40,
    sessions: [{
      sessionId: 's-t2-f12-1',
      title: 'Style 2 Trees',
      events: [
        { seq: 1, time: t0, type: 'tool/call', data: { callId: 'one', name: 'read_file', arguments: '{"path":"solo.mjs"}' } },
        { seq: 2, time: t0 + 10, type: 'tool/result', data: { message: { toolCallId: 'one', content: [{ type: 'text', text: 'ok' }] } } },
        { seq: 3, time: t0 + 20, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'BETWEEN_GROUPS' }] } } },
        { seq: 4, time: t0 + 30, type: 'tool/call', data: { callId: 'm1', name: 'read_file', arguments: '{"path":"a.mjs"}' } },
        { seq: 5, time: t0 + 40, type: 'tool/result', data: { message: { toolCallId: 'm1', content: [{ type: 'text', text: 'a' }] } } },
        { seq: 6, time: t0 + 50, type: 'tool/call', data: { callId: 'm2', name: 'edit_file', arguments: JSON.stringify({ file_path: 'b.mjs', old_string: '1', new_string: '2' }) } },
        { seq: 7, time: t0 + 60, type: 'tool/result', data: { message: { toolCallId: 'm2', content: [{ type: 'text', text: 'b' }] } } },
        { seq: 8, time: t0 + 70, type: 'tool/ptc-dispatch', data: { name: 'grep', arguments: { pattern: 'x' }, content: '1 match' } },
        { seq: 9, time: t0 + 80, type: 'job/registered', data: { jobId: 'j12', kind: 'shell', label: 'npm test' } },
        { seq: 10, time: t0 + 90, type: 'subagent/start', data: { subagentId: 'ag12', name: 'auditor', task: 'verify' } },
      ],
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('BETWEEN_GROUPS'))
  await runCommand(tui, '/details toolResult summary', { predicate: f => f.plainRows.join('\n').includes('solo.mjs') })

  const branchRows = getBodyRows(tui.getScreenFrame().plainRows, 'C').filter(r => TREE_BRANCH_RE.test(r))
  assert.ok(branchRows.length >= 2)
  assert.match(branchRows[branchRows.length - 1], /\u2570\u2500/, 'last branch in tree must use ╰─, never ├─')
})

test('T2-F12.2: Style 2 group with isError tool result and turn/error renders ✖︎ visibly', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    sessions: [{
      sessionId: 's-t2-f12-2',
      title: 'Style 2 Errors',
      events: [
        { seq: 1, time: 900, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Run failing cmd' }] } },
        { seq: 2, time: 1000, type: 'tool/call', data: { callId: 'ce1', name: 'bash', arguments: '{"command":"false"}' } },
        { seq: 3, time: 1020, type: 'tool/result', data: { message: { toolCallId: 'ce1', isError: true, content: [{ type: 'text', text: 'exit 1' }] } } },
        { seq: 4, time: 1030, type: 'turn/error', data: { message: 'Turn aborted with error' } },
      ],
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Turn aborted'))
  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })
  const frame = tui.getScreenFrame()
  assert.match(frame.plainRows.join('\n'), /\u2716\uFE0E?/)
  assertSymbolSafety(frame.rows.join('\n'), { mode: 'rendered', label: 'T2-F12.2' })
})

test('T2-F12.3: Style 2 empty or whitespace-only reasoning block emits no empty ✦︎ header', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 30,
    sessions: [{
      sessionId: 's-t2-f12-3',
      title: 'Blank Reasoning',
      events: [
        { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: '   \n\t  ' }, { type: 'text', text: 'ONLY_VISIBLE_TEXT' }] } } },
      ],
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('ONLY_VISIBLE_TEXT'))
  const chrome = locateChrome(frame.plainRows, 'C')
  const body = frame.plainRows.slice(chrome.topStart + 1, chrome.dividerIdx).join('\n')
  assert.equal(/\u2726/.test(body), false, 'whitespace-only reasoning must not render ✦︎ thinking header')
})

test('T2-F12.4: Style 2 cache invalidation updates output immediately on /details subagent and /style switches', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    sessions: [{
      sessionId: 's-t2-f12-4',
      title: 'Cache Invalidation',
      events: [
        { seq: 1, time: 900, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'CHECK_CACHE_USER' }] } },
        { seq: 2, time: 1000, type: 'subagent/start', data: { subagentId: 'sub1', name: 'sub-worker', task: 'inspect-cache' } },
        { seq: 3, time: 1500, type: 'subagent/end', data: { subagentId: 'sub1', name: 'sub-worker', status: 'completed' } },
        { seq: 4, time: 1600, type: 'tool/call', data: { callId: 'c-inv', name: 'read_file', arguments: '{"path":"cache.mjs"}' } },
        { seq: 5, time: 1650, type: 'tool/result', data: { message: { toolCallId: 'c-inv', content: [{ type: 'text', text: 'ok' }] } } },
      ],
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('CHECK_CACHE_USER') && f.plainRows.join('\n').includes('#s-t2-f12'))

  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })

  await runCommand(tui, '/details subagent inline', {
    predicate: f => f.plainRows.join('\n').includes('subagent=inline') && f.plainRows.join('\n').includes('inspect-cache'),
  })
  await runCommand(tui, '/unfold', { waitText: '已展开全部' })
  await runCommand(tui, '/style 1', {
    predicate: f => f.plainRows.join('\n').includes('\u258f') && f.plainRows.join('\n').includes('inspect-cache'),
  })
  await runCommand(tui, '/style 2', {
    predicate: f => FOLD_GLYPH_RE.test(f.plainRows.join('\n')),
  })
  const reExpandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(
    f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')) && f.plainRows.join('\n').includes('inspect-cache'),
    { fromSeq: reExpandSeq },
  )
  await runCommand(tui, '/details subagent collapsed', {
    predicate: f => f.plainRows.join('\n').includes('subagent=collapsed') && !f.plainRows.join('\n').includes('inspect-cache'),
  })
  assertFrameBounds(tui.getScreenFrame().rows.join('\r\n'), 120, 34, 'T2-F12.4')
})

test('T2-F12.5: Style 2 at 40x18 ultra-narrow terminal obeys bounds in both collapsed and expanded states', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 40,
    rows: 18,
    sessions: [{
      sessionId: 's-t2-f12-5',
      title: 'Style 2 40x18',
      events: editToolEvents('long_identifier_old', 'long_identifier_new', 'src/very/long/path/target.mjs'),
    }],
  })
  const collapsed = await tui.waitForScreenFrame(f => FOLD_GLYPH_RE.test(f.plainRows.join('\n')))
  assertFrameBounds(collapsed.rows.join('\r\n'), 40, 18, 'T2-F12.5-collapsed')

  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })
  const expanded = tui.getScreenFrame({ columns: 40, rows: 18, label: 'T2-F12.5-expanded' })
  assert.ok(expanded.plainRows.every(r => visibleWidth(r) <= 40))
})

// ============================================================================
// F13: Style 2 Inline Red/Green Edit Diff (>80 vs <=80 Suppression) — 5 tests
// ============================================================================

test('T2-F13.1: exact width boundary innerCols 80 (82x28 bordered) suppresses diff, 81 (83x28) shows it', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 82,
    rows: 28,
    configToml: 'outerBorder = true\n',
    sessions: [{
      sessionId: 's-t2-f13-1',
      title: 'Diff Width Boundary',
      events: editToolEvents('DIFF_OLD_TOKEN', 'DIFF_NEW_TOKEN'),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Apply edit') && FOLD_GLYPH_RE.test(f.plainRows.join('\n')))
  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })

  const at80Inner = tui.getScreenFrame({ columns: 82, rows: 28, label: 'T2-F13.1-inner80' })
  assert.equal(at80Inner.plainRows.join('\n').includes('DIFF_OLD_TOKEN'), false, 'inline diff must be suppressed when innerCols <= 80')

  const seq = tui.getUpdateSeq()
  tui.resize(83, 28)
  const at81Inner = await tui.waitForScreenFrame(
    f => f.columns === 83 && f.plainRows.join('\n').includes('DIFF_OLD_TOKEN') && f.plainRows.join('\n').includes('DIFF_NEW_TOKEN'),
    { fromSeq: seq },
  )
  assertFrameBounds(at81Inner.rows.join('\r\n'), 83, 28, 'T2-F13.1-inner81')
})

test('T2-F13.2: edit_file with missing old/new or identical old === new renders +0 -0 without crashing', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 34,
    sessions: [{
      sessionId: 's-t2-f13-2',
      title: 'Empty Diff',
      events: [
        { seq: 1, time: 900, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'EMPTY_DIFF_USER' }] } },
        { seq: 2, time: 1000, type: 'tool/call', data: { callId: 'e-miss', name: 'edit_file', arguments: '{"file_path":"a.mjs"}' } },
        { seq: 3, time: 1020, type: 'tool/result', data: { message: { toolCallId: 'e-miss', content: [{ type: 'text', text: 'ok' }] } } },
        { seq: 4, time: 1030, type: 'tool/call', data: { callId: 'e-same', name: 'edit_file', arguments: JSON.stringify({ file_path: 'b.mjs', old_string: 'same', new_string: 'same' }) } },
        { seq: 5, time: 1040, type: 'tool/result', data: { message: { toolCallId: 'e-same', content: [{ type: 'text', text: 'ok' }] } } },
      ],
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('EMPTY_DIFF_USER') && FOLD_GLYPH_RE.test(f.plainRows.join('\n')))
  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })
  const frame = tui.getScreenFrame({ columns: 120, rows: 34, label: 'T2-F13.2' })
  assert.equal(/undefined|NaN/.test(frame.plainRows.join('\n')), false)
})

test('T2-F13.3: 200-char single-line diff with CJK at 120x35 clips cleanly within 120 cols', async t => {
  const longOld = 'const 原始变量 = "' + '甲'.repeat(90) + '"'
  const longNew = 'const 更新变量 = "' + '乙'.repeat(90) + '"'
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 's-t2-f13-3',
      title: 'Long Inline Diff',
      events: editToolEvents(longOld, longNew),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Apply edit') && FOLD_GLYPH_RE.test(f.plainRows.join('\n')))
  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })
  const frame = tui.getScreenFrame({ columns: 120, rows: 35, label: 'T2-F13.3' })
  assertNoLoneSurrogates(frame.plainRows.join('\n'), 'T2-F13.3')
})

test('T2-F13.4: 40-line diff block at 120x35 caps inline preview to compact line budget', async t => {
  const old40 = Array.from({ length: 40 }, (_, i) => `OLD_L_${i + 1}`).join('\n')
  const new40 = Array.from({ length: 40 }, (_, i) => `NEW_L_${i + 1}`).join('\n')
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 's-t2-f13-4',
      title: 'Capped Diff Preview',
      events: editToolEvents(old40, new40),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Apply edit') && FOLD_GLYPH_RE.test(f.plainRows.join('\n')))
  const expandSeq = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')), { fromSeq: expandSeq })
  const text = tui.getScreenFrame().plainRows.join('\n')
  assert.match(text, /\+40\s+-40/)
  assert.equal(text.includes('NEW_L_35'), false, '40-line diff preview must cap at compact line budget')
})

test('T2-F13.5: inline edit diff under NO_COLOR=1 and basic16 remains readable with expected SGR limits', async t => {
  const { hasAnySgrColor, hasSgrTruecolor } = requireSgrHelpers()
  for (const mode of ['nocolor', 'basic16']) {
    const { tui } = await setupTuiSession(t, {
      columns: 120,
      rows: 35,
      ...(mode === 'nocolor'
        ? { env: { NO_COLOR: '1' } }
        : { term: 'xterm', colorterm: '', configToml: 'colorMode = "16"\n' }),
      sessions: [{
        sessionId: `s-f13-5-${mode}`,
        title: `Diff ${mode}`,
        events: editToolEvents('OLD_ITEM_A', 'NEW_ITEM_B'),
      }],
    })
    await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Apply edit') && FOLD_GLYPH_RE.test(f.plainRows.join('\n')))
    const expandSeq = tui.getUpdateSeq()
    tui.sendKeys('\x0f')
    await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes('OLD_ITEM_A') && f.plainRows.join('\n').includes('NEW_ITEM_B'),
      { fromSeq: expandSeq },
    )
    const frame = tui.getScreenFrame()
    if (mode === 'nocolor') {
      for (const row of frame.rows) assert.equal(hasAnySgrColor(row), false)
    } else {
      for (const row of frame.rows) assert.equal(hasSgrTruecolor(row), false)
    }
    await tui.close()
  }
})

// ============================================================================
// F14: Process Style 3 (Semantic Pills & [TAG] Degraded Fallback) — 5 tests
// ============================================================================

function fullPillEvents() {
  const t0 = 1_700_000_000_000
  return [
    { seq: 1, time: t0, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'All pills' }] } },
    { seq: 2, time: t0 + 10, type: 'tool/call', data: { callId: 'p-r', name: 'read_file', arguments: '{"path":"a.mjs"}' } },
    { seq: 3, time: t0 + 25, type: 'tool/result', data: { message: { toolCallId: 'p-r', content: [{ type: 'text', text: 'l1\nl2' }] } } },
    { seq: 4, time: t0 + 30, type: 'tool/call', data: { callId: 'p-e', name: 'edit_file', arguments: JSON.stringify({ file_path: 'b.mjs', old_string: '1', new_string: '2' }) } },
    { seq: 5, time: t0 + 50, type: 'tool/result', data: { message: { toolCallId: 'p-e', content: [{ type: 'text', text: 'ok' }] } } },
    { seq: 6, time: t0 + 60, type: 'tool/call', data: { callId: 'p-b', name: 'bash', arguments: '{"command":"npm test"}' } },
    { seq: 7, time: t0 + 80, type: 'tool/result', data: { message: { toolCallId: 'p-b', content: [{ type: 'text', text: 'pass' }] } } },
    { seq: 8, time: t0 + 90, type: 'tool/ptc-dispatch', data: { name: 'grep_search', arguments: { pattern: 'foo' }, content: '2 hits' } },
    { seq: 9, time: t0 + 100, type: 'job/registered', data: { jobId: 'pj1', kind: 'shell', label: 'lint' } },
    { seq: 10, time: t0 + 110, type: 'subagent/start', data: { subagentId: 'pa1', name: 'qa-bot', task: 'check' } },
    { seq: 11, time: t0 + 120, type: 'approval/asked', data: { id: 'pap1', toolName: 'bash', reason: 'confirm' } },
    { seq: 12, time: t0 + 130, type: 'turn/error', data: { message: 'pill err' } },
    { seq: 13, time: t0 + 140, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'pill thought' }, { type: 'text', text: 'PILLS_DONE' }] } } },
  ]
}

test('T2-F14.1: Style 3 all pill variants degrade to [TAG] with zero SGR color under NO_COLOR=1', async t => {
  const { hasAnySgrColor } = requireSgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 42,
    env: { NO_COLOR: '1' },
    configToml: 'processStyle = 3\n',
    sessions: [{ sessionId: 's-t2-f14-1', title: 'Style 3 NO_COLOR', events: fullPillEvents() }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PILLS_DONE'))
  for (const row of frame.rows) {
    assert.equal(hasAnySgrColor(row), false, `NO_COLOR=1 Style 3 must emit zero SGR color codes: ${JSON.stringify(row)}`)
  }
  const text = frame.plainRows.join('\n')
  for (const tagRe of [/\[THINK[^\]]*\]/, /\[READ[^\]]*\]/, /\[EDIT[^\]]*\]/, /\[(?:BASH|SHELL)[^\]]*\]/, /\[PTC[^\]]*\]/, /\[JOB[^\]]*\]/, /\[AGENT[^\]]*\]/, /\[AUTH[^\]]*\]/, /\[ERR[^\]]*\]/]) {
    assert.match(text, tagRe, `expected bracket fallback tag ${tagRe}`)
  }
})

test('T2-F14.2: Style 3 under TERM=dumb degrades to [TAG] with zero SGR color codes', async t => {
  const { hasAnySgrColor } = requireSgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 40,
    term: 'dumb',
    colorterm: '',
    configToml: 'processStyle = 3\n',
    sessions: [{ sessionId: 's-t2-f14-2', title: 'Style 3 Dumb', events: fullPillEvents() }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PILLS_DONE'))
  for (const row of frame.rows) {
    assert.equal(hasAnySgrColor(row), false, `TERM=dumb must emit zero SGR color codes: ${JSON.stringify(row)}`)
  }
  assert.match(frame.plainRows.join('\n'), /\[THINK[^\]]*\]/)
  assert.match(frame.plainRows.join('\n'), /\[READ[^\]]*\]/)
})

test('T2-F14.3: Style 3 at 40x18 ultra-narrow terminal keeps pills compact within bounds', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 40,
    rows: 18,
    configToml: 'processStyle = 3\n',
    sessions: [{ sessionId: 's-t2-f14-3', title: 'Style 3 40x18', events: fullPillEvents() }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PILLS_DONE'))
  assertFrameBounds(frame.rows.join('\r\n'), 40, 18, 'T2-F14.3')
  assert.match(frame.plainRows.join('\n'), /THINK|READ|EDIT|ERR/)
})

test('T2-F14.4: Style 3 with artPack engineering & atelier across midnight & paper-light passes bounds & symbol safety', async t => {
  for (const [artPack, theme] of [['engineering', 'midnight'], ['atelier', 'paper-light']]) {
    const { tui } = await setupTuiSession(t, {
      columns: 120,
      rows: 36,
      configToml: `processStyle = 3\nartPack = "${artPack}"\ntheme = "${theme}"\n`,
      sessions: [{ sessionId: `s-f14-4-${artPack}`, title: `S3 ${artPack}`, events: fullPillEvents() }],
    })
    const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PILLS_DONE'))
    assertFrameBounds(frame.rows.join('\r\n'), 120, 36, `T2-F14.4-${artPack}`)
    assertSymbolSafety(frame.rows.join('\n'), { mode: 'rendered', label: `T2-F14.4-${artPack}` })
    await tui.close()
  }
})

test('T2-F14.5: Style 3 live /theme switching (paper-light -> mono -> catppuccin-mocha) updates pills cleanly', async t => {
  const { hasAnySgrColor, hasSgrTruecolor } = requireSgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 36,
    configToml: 'processStyle = 3\n',
    sessions: [{ sessionId: 's-t2-f14-5', title: 'Style 3 Theme Switch', events: fullPillEvents() }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PILLS_DONE'))

  await runCommand(tui, '/theme paper-light', { waitText: '已切换主题：paper-light' })
  const lightPill = tui.getScreenFrame().rows.find(r => stripAnsi(r).includes('READ'))
  assert.equal(hasSgrTruecolor(lightPill), true)

  await runCommand(tui, '/theme mono', { waitText: '已切换主题：mono' })
  const monoPill = tui.getScreenFrame().rows.find(r => stripAnsi(r).includes('READ'))
  assert.equal(hasSgrTruecolor(monoPill), false, 'mono theme must drop truecolor RGB pills')
  void hasAnySgrColor

  await runCommand(tui, '/theme catppuccin-mocha', { waitText: '已切换主题：catppuccin-mocha' })
  const mochaPill = tui.getScreenFrame().rows.find(r => stripAnsi(r).includes('READ'))
  assert.equal(hasSgrTruecolor(mochaPill), true)
})
