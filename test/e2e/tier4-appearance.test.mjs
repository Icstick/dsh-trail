// Tier 4 Opaque-Box E2E Tests: 7 Real-World Application Workflow Scenarios (A1–A7).
// Uses ONLY node:* built-ins and ./harness/* (zero src/* or third-party imports).
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnTui } from './harness/tui-runner.mjs'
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

function createTempGitDir(branchName = 'feat/bottom-status-bar', prefix = 'dsh-e2e-t4-git-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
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

function assertNoLegacyBottomStatus(plainRows, layout = 'C', inputLines = 1) {
  const chrome = locateChrome(plainRows, layout, inputLines)
  const below = plainRows.slice(chrome.lastInputIdx + 1)
  for (const row of below) {
    assert.equal(/\bctx\b|\bc\/s\b|耗时/i.test(row), false, `legacy bottom status row found: ${JSON.stringify(row)}`)
  }
  assert.equal(below.length, chrome.bottomHasBorder ? 1 : 0)
  return chrome
}

async function runCommand(tui, cmd, opts = {}) {
  const fromSeq = tui.getUpdateSeq()
  tui.sendKeys(`${cmd}\r`)
  const inputCleared = f => !locateChrome(f.plainRows).inputRows.some(r => r.includes(cmd))
  if (opts.waitText instanceof RegExp) {
    await tui.waitForScreenFrame(
      f => opts.waitText.test(f.plainRows.join('\n')) && inputCleared(f),
      { fromSeq, timeoutMs: opts.timeoutMs ?? 8000, label: cmd },
    )
  } else if (opts.waitText) {
    await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes(opts.waitText) && inputCleared(f),
      { fromSeq, timeoutMs: opts.timeoutMs ?? 8000, label: cmd },
    )
  } else if (opts.predicate) {
    await tui.waitForScreenFrame(
      f => opts.predicate(f) && inputCleared(f),
      { fromSeq, timeoutMs: opts.timeoutMs ?? 8000, label: cmd },
    )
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

// ============================================================================
// A1: Default Launch (C+2), Streaming Tool Chain + Inline Edit Diff + Auto-Collapse + /layout B
// ============================================================================

test('A1: Default Launch (C+2), streaming tool chain, inline diff, auto-collapse & /layout B switch', async t => {
  const { hasAnySgrColor } = requireSgrHelpers()
  const gitDir = createTempGitDir('feat/bottom-status-bar')
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: '',
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-a1demo01',
      title: '修复 Kitty 协议与顶栏设计',
      cwd: gitDir,
      projections: { contextPressure: { projectedTokens: 42000, contextWindow: 100000 } },
    }],
  })

  const boot = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('42%') && joined.includes('git:feat/bottom-status')
  })
  assertFrameBounds(boot.rows.join('\r\n'), 120, 35, 'A1-boot')
  const bootChrome = assertNoLegacyBottomStatus(boot.plainRows, 'C')
  assert.equal(bootChrome.topBarRows.length, 1)
  assert.equal(boot.cursor.row, 34)
  assert.match(bootChrome.topBarRows[0], /#a1demo01/)
  assert.match(bootChrome.topBarRows[0], /42%/)

  const staticTop = bootChrome.topBarRows[0]
  const t0 = Date.now()
  let seq = tui.getUpdateSeq()
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'turn/start', time: t0, data: { requestId: 'r-a1', prompt: 'fix kitty' } } })
  host.emitSessionFrame('session-a1demo01', { type: 'assistant-stream', frame: { type: 'start', attemptId: 'att-a1', turn: 1, step: 1 } })
  host.emitSessionFrame('session-a1demo01', { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'att-a1', chunk: { type: 'reasoning-delta', text: 'Inspecting Kitty handler' } } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'tool/call', time: t0 + 20, data: { callId: 'c-read', name: 'read_file', arguments: '{"file_path":"src/ui/keymap.mjs"}' } } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'tool/result', time: t0 + 138, data: { message: { toolCallId: 'c-read', content: [{ type: 'text', text: 'line1\nline2' }] } } } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'tool/call', time: t0 + 150, data: { callId: 'c-edit', name: 'edit_file', arguments: JSON.stringify({ file_path: 'src/ui/pending-layer.mjs', old_string: 'const handleKey = (k)', new_string: 'const key = normalizeKey(k)' }) } } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'tool/result', time: t0 + 234, data: { message: { toolCallId: 'c-edit', content: [{ type: 'text', text: 'patched' }] } } } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'job/registered', time: t0 + 240, data: { jobId: 'j-a1', kind: 'shell', label: 'npm test' } } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'subagent/start', time: t0 + 250, data: { subagentId: 'ag-a1', name: 'protocol-auditor', task: 'verify' } } })

  for (const ch of ['Stream ', 'chunk ', 'one ', 'two ', 'three ']) {
    host.emitSessionFrame('session-a1demo01', { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'att-a1', chunk: { type: 'text-delta', text: ch } } })
    await DELAY(70)
  }

  const streamFrame1 = await tui.waitForScreenFrame(f => {
    const c = locateChrome(f.plainRows, 'C')
    const bodyTxt = getBodyRows(f.plainRows, 'C').join('\n')
    return SPIN_RE.test(c.dividerRow) && TELEMETRY_RATE_RE.test(c.dividerRow) && TREE_BRANCH_RE.test(bodyTxt)
  }, { fromSeq: seq })
  const streamText = streamFrame1.plainRows.join('\n')
  assert.match(streamText, /const handleKey = \(k\)/)
  assert.match(streamText, /const key = normalizeKey\(k\)/)
  assert.equal(locateChrome(streamFrame1.plainRows, 'C').topBarRows[0], staticTop, 'Layout C top row must remain static during streaming')
  assert.equal(SPIN_RE.test(locateChrome(streamFrame1.plainRows, 'C').topBarRows[0]), false)

  const editDiffRow = streamFrame1.rows.find(r => stripAnsi(r).includes('normalizeKey(k)'))
  assert.equal(hasAnySgrColor(editDiffRow), true, 'inline red/green edit diff must be SGR colored')

  seq = tui.getUpdateSeq()
  host.emitSessionFrame('session-a1demo01', { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'att-a1', chunk: { type: 'text-delta', text: 'four' } } })
  const streamFrame2 = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('four'), { fromSeq: seq })
  assert.equal(locateChrome(streamFrame2.plainRows, 'C').topBarRows[0], staticTop)

  // Settle all active tasks & turn
  seq = tui.getUpdateSeq()
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'job/settled', time: t0 + 400, data: { jobId: 'j-a1', kind: 'shell', label: 'npm test', status: 'completed' } } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'subagent/end', time: t0 + 450, data: { subagentId: 'ag-a1', name: 'protocol-auditor', status: 'completed' } } })
  host.emitSessionFrame('session-a1demo01', { type: 'assistant-stream', frame: { type: 'end', attemptId: 'att-a1', turn: 1, step: 1 } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'assistant/message', time: t0 + 500, data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'Inspecting Kitty handler' }, { type: 'text', text: 'A1_TURN_DONE' }] } } } })
  host.emitSessionFrame('session-a1demo01', { type: 'event', event: { type: 'turn/end', time: t0 + 510, data: { requestId: 'r-a1', turn: 1, status: 'completed', durationMs: 510 } } })

  const settled = await tui.waitForScreenFrame(f => {
    const bodyTxt = getBodyRows(f.plainRows, 'C').join('\n')
    return bodyTxt.includes('A1_TURN_DONE') && FOLD_GLYPH_RE.test(bodyTxt) && !TREE_BRANCH_RE.test(bodyTxt)
  }, { fromSeq: seq })
  assertFrameBounds(settled.rows.join('\r\n'), 120, 35, 'A1-settled')

  // Expand settled Style 2 group -> tree + inline diff
  await runCommand(tui, '/details toolResult summary', {
    predicate: f => {
      const bodyTxt = getBodyRows(f.plainRows, 'C').join('\n')
      return TREE_BRANCH_RE.test(bodyTxt) && bodyTxt.includes('normalizeKey(k)')
    },
  })

  // Live switch to Layout B and back to Layout C
  await runCommand(tui, '/layout B', { waitText: '已切换顶栏布局：B' })
  const frameB = tui.getScreenFrame({ columns: 120, rows: 35, label: 'A1-layout-B' })
  assertNoLegacyBottomStatus(frameB.plainRows, 'B')
  assert.equal(locateChrome(frameB.plainRows, 'B').topBarRows.length, 2)

  await runCommand(tui, '/layout C', { waitText: '已切换顶栏布局：C' })
  assert.equal(locateChrome(tui.getScreenFrame().plainRows, 'C').topBarRows.length, 1)
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'A1' })
})

// ============================================================================
// A2: Split-Pane Session + Concurrent Active/Idle + /style 3 + Modal Approval with Draft
// ============================================================================

test('A2: Split-pane active/idle headers, /style 3 pills, focus switch & modal approval preserving draft', async t => {
  const { hasDimSgrOrDarkenedRgb } = requireSgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 'session-a2pane1', 'session-a2pane2'],
    sessions: [
      {
        sessionId: 'session-a2pane1',
        title: 'PrimaryPane',
        projections: { contextPressure: { projectedTokens: 50000, contextWindow: 100000 } },
        events: [
          { seq: 1, time: 1000, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'A2_BRIGHT_TRANSCRIPT' }] } },
          { seq: 2, time: 1020, type: 'tool/call', data: { callId: 'c-a2', name: 'read_file', arguments: '{"path":"src/main.mjs"}' } },
          { seq: 3, time: 1080, type: 'tool/result', data: { message: { toolCallId: 'c-a2', content: [{ type: 'text', text: 'ok' }] } } },
        ],
      },
      {
        sessionId: 'session-a2pane2',
        title: 'SecondaryPane',
        projections: { contextPressure: { projectedTokens: 90000, contextWindow: 100000 } },
        events: [{ seq: 1, time: 1000, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'PANE2_MSG' }] } }],
      },
    ],
  })

  const init = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('SecondaryPane'))
  assertFrameBounds(init.rows.join('\r\n'), 120, 35, 'A2-init')
  const initTop = locateChrome(init.plainRows, 'C').topBarRows[0]
  assert.match(initTop, /50%/)
  assert.equal(initTop.includes('90%'), false)

  // Start streaming turn on unfocused pane 2 while pane 1 stays idle
  let seq = tui.getUpdateSeq()
  host.emitSessionFrame('session-a2pane2', { type: 'event', event: { type: 'turn/start', data: { requestId: 'r-p2', prompt: 'run p2' } } })
  host.emitSessionFrame('session-a2pane2', { type: 'assistant-stream', frame: { type: 'start', attemptId: 'att-p2', turn: 1, step: 1 } })
  const activeP2 = await tui.waitForScreenFrame(f => {
    const hdr = f.plainRows.find(r => r.includes('PrimaryPane') && r.includes('SecondaryPane'))
    return hdr && hdr.includes('空闲') && SPIN_RE.test(hdr)
  }, { fromSeq: seq })
  const hdrRow = activeP2.plainRows.find(r => r.includes('PrimaryPane') && r.includes('SecondaryPane'))
  assert.ok(hdrRow.indexOf('空闲') < hdrRow.indexOf('SecondaryPane'))
  assert.ok(SPIN_RE.test(hdrRow.slice(hdrRow.indexOf('SecondaryPane'))))

  // Switch to /style 3
  await runCommand(tui, '/style 3', { waitText: '已切换过程风格：3' })
  assert.match(tui.getScreenFrame().plainRows.join('\n'), /READ/)

  // Switch focus via Ctrl+B w -> top bar shows 90%
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x02w')
  const focusP2 = await tui.waitForScreenFrame(f => locateChrome(f.plainRows, 'C').topBarRows[0].includes('90%'), { fromSeq: seq })
  assert.equal(locateChrome(focusP2.plainRows, 'C').topBarRows[0].includes('50%'), false)

  // SGR mouse click back to pane 1 body (col 20, row 10) -> top bar swaps back to 50%
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b[<0;20;10M')
  const focusP1 = await tui.waitForScreenFrame(f => locateChrome(f.plainRows, 'C').topBarRows[0].includes('50%'), { fromSeq: seq })
  const brightRow = focusP1.rows.find(r => stripAnsi(r).includes('A2_BRIGHT_TRANSCRIPT'))
  assert.ok(brightRow)

  // Type draft and trigger modal approval on pane 1
  seq = tui.getUpdateSeq()
  tui.sendKeys('hold on')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('hold on'), { fromSeq: seq })

  seq = tui.getUpdateSeq()
  const pending = host.queuePending({
    sessionId: 'session-a2pane1',
    request: { toolName: 'run_shell', callId: 'call-a2', reason: 'Deploy build?' },
  })
  const modal = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Alt+Y'), { fromSeq: seq })
  const modalText = modal.plainRows.join('\n')
  assert.match(modalText, /窗格\s*1\/2/)
  assert.ok(modalText.includes('hold on'))
  const dimmedRow = modal.rows.find(r => stripAnsi(r).includes('A2_BRIGHT_TRANSCRIPT'))
  assert.ok(dimmedRow)
  assert.equal(hasDimSgrOrDarkenedRgb(dimmedRow, brightRow), true, 'split transcript must dim under modal')

  // Approve via Alt+Y; draft stays intact, brightness restores
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x1by')
  const settled = await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('[授权]'), { fromSeq: seq })
  assert.ok(settled.plainRows.join('\n').includes('hold on'))
  const restoredRow = settled.rows.find(r => stripAnsi(r).includes('A2_BRIGHT_TRANSCRIPT'))
  assert.equal(restoredRow, brightRow)
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'A2' })
  void pending
})

// ============================================================================
// A3: 80-Column Narrow Terminal Workflow Across B & C, Styles 1/2/3 & Shift+Enter
// ============================================================================

test('A3: 80-col narrow workflow across Layouts B & C, Styles 1/2/3, /border off & Shift+Enter multiline', async t => {
  const gitDir = createTempGitDir('feat/窄屏分支')
  const t0 = 1_700_000_000_000
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    configToml: 'outerBorder = true\n',
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-a3narrow',
      title: '中文窄屏编码会话工作流',
      cwd: gitDir,
      projections: { contextPressure: { projectedTokens: 42000, contextWindow: 100000 } },
      events: [
        { seq: 1, time: t0, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Narrow test' }] } },
        { seq: 2, time: t0 + 10, type: 'tool/call', data: { callId: 'r80', name: 'read_file', arguments: '{"path":"src/ui/keymap.mjs"}' } },
        { seq: 3, time: t0 + 90, type: 'tool/result', data: { message: { toolCallId: 'r80', content: [{ type: 'text', text: 'line1\nline2\nline3' }] } } },
        { seq: 4, time: t0 + 100, type: 'tool/call', data: { callId: 'e80', name: 'edit_file', arguments: JSON.stringify({ file_path: 'src/ui/screen.mjs', old_string: 'NARROW_OLD_DIFF_LINE', new_string: 'NARROW_NEW_DIFF_LINE' }) } },
        { seq: 5, time: t0 + 150, type: 'tool/result', data: { message: { toolCallId: 'e80', content: [{ type: 'text', text: 'ok' }] } } },
        { seq: 6, time: t0 + 160, type: 'job/registered', data: { jobId: 'j80', kind: 'shell', label: 'npm test' } },
        { seq: 7, time: t0 + 200, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'Narrow reasoning' }, { type: 'text', text: 'A3_READY' }] } } },
      ],
    }],
  })

  const fC2 = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('A3_READY'))
  assertFrameBounds(fC2.rows.join('\r\n'), 80, 24, 'A3-C2')
  assertNoLegacyBottomStatus(fC2.plainRows, 'C')

  // Style 2 expanded must suppress inline diff at 80 cols
  await runCommand(tui, '/details toolResult summary', {
    predicate: f => f.plainRows.join('\n').includes('toolResult=summary') && TREE_BRANCH_RE.test(getBodyRows(f.plainRows, 'C').join('\n')),
  })
  const fC2Open = tui.getScreenFrame({ columns: 80, rows: 24, label: 'A3-C2-open' })
  assert.equal(fC2Open.plainRows.join('\n').includes('NARROW_OLD_DIFF_LINE'), false, 'inline diff must be suppressed at 80 cols')

  // Style 1: left rail + no /details spam
  await runCommand(tui, '/style 1', { waitText: '已切换过程风格：1' })
  const fC1 = tui.getScreenFrame({ columns: 80, rows: 24, label: 'A3-C1' })
  assert.match(fC1.plainRows.join('\n'), /\u258f/)
  assert.equal(LEGACY_FOLD_SPAM_RE.test(fC1.plainRows.join('\n')), false)

  // Style 3: compact pills within 80 cols
  await runCommand(tui, '/style 3', { waitText: '已切换过程风格：3' })
  const fC3 = tui.getScreenFrame({ columns: 80, rows: 24, label: 'A3-C3' })
  assert.match(fC3.plainRows.join('\n'), /READ/)
  assert.match(fC3.plainRows.join('\n'), /EDIT/)

  // Layout B: 2-row top bar within 80 cols
  await runCommand(tui, '/layout B', { waitText: '已切换顶栏布局：B' })
  const fB3 = tui.getScreenFrame({ columns: 80, rows: 24, label: 'A3-B3' })
  assertNoLegacyBottomStatus(fB3.plainRows, 'B')
  assert.equal(locateChrome(fB3.plainRows, 'B').topBarRows.length, 2)

  // /border off -> cursor moves to row 24, multiline Shift+Enter works cleanly
  await runCommand(tui, '/border off', { waitText: '外边框：关' })
  let seq = tui.getUpdateSeq()
  tui.sendKeys('line1\x1b[13;2uline2')
  const multi = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('line2'), { fromSeq: seq })
  assertFrameBounds(multi.rows.join('\r\n'), 80, 24, 'A3-multiline')
  assert.equal(multi.cursor.row, 24)
  assert.ok(multi.plainRows[23].includes('line2'))
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'A3' })
})

// ============================================================================
// A4: Full Multi-Event Agentic Turn Across Styles 1, 2, 3
// ============================================================================

test('A4: Full multi-event agentic turn (Thinking+Read+Edit+PTC+Job+Subagent+Approval+Error) in Styles 1, 2, 3', async t => {
  const t0 = 1_700_000_000_000
  const events = [
    { seq: 1, time: t0, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Run full pipeline' }] } },
    { seq: 2, time: t0 + 10, type: 'tool/call', data: { callId: 'a4-r', name: 'read_file', arguments: '{"file_path":"src/config.mjs"}' } },
    { seq: 3, time: t0 + 45, type: 'tool/result', data: { message: { toolCallId: 'a4-r', content: [{ type: 'text', text: 'line1\nline2\nline3\nline4' }] } } },
    { seq: 4, time: t0 + 60, type: 'tool/call', data: { callId: 'a4-e', name: 'edit_file', arguments: JSON.stringify({ file_path: 'src/ui/diff.mjs', old_string: 'const oldVar = 1', new_string: 'const newVar = 2' }) } },
    { seq: 5, time: t0 + 110, type: 'tool/result', data: { message: { toolCallId: 'a4-e', content: [{ type: 'text', text: 'edited' }] } } },
    { seq: 6, time: t0 + 120, type: 'tool/ptc-dispatch', data: { name: 'ripgrep', arguments: { pattern: 'processStyle' }, isError: false, content: '5 matches' } },
    { seq: 7, time: t0 + 130, type: 'job/registered', data: { jobId: 'a4-j1', kind: 'shell', label: 'npm run check' } },
    { seq: 8, time: t0 + 230, type: 'job/settled', data: { jobId: 'a4-j1', kind: 'shell', label: 'npm run check', status: 'completed' } },
    { seq: 9, time: t0 + 240, type: 'subagent/start', data: { subagentId: 'a4-s1', name: 'e2e-auditor', task: 'audit diff' } },
    { seq: 10, time: t0 + 340, type: 'subagent/end', data: { subagentId: 'a4-s1', name: 'e2e-auditor', status: 'completed' } },
    { seq: 11, time: t0 + 350, type: 'approval/asked', data: { id: 'a4-ap', toolName: 'bash', reason: 'Run deploy script?' } },
    { seq: 12, time: t0 + 380, type: 'approval/decided', data: { id: 'a4-ap', outcome: 'allowed-once' } },
    { seq: 13, time: t0 + 390, type: 'turn/error', data: { message: 'Non-fatal step warning' } },
    { seq: 14, time: t0 + 395, type: 'approval/asked', data: { id: 'a4-ap-pending', toolName: 'bash', reason: 'Pending deploy?' } },
    { seq: 15, time: t0 + 400, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'Step 1: inspect\nStep 2: patch' }, { type: 'text', text: 'A4_PIPELINE_END' }] } } },
  ]

  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 45,
    sessions: [{ sessionId: 's-a4-full', title: 'Full Agentic Turn', events }],
  })

  // Style 2 default: settled group auto-collapses -> /details toolResult summary expands tree + inline diff
  const s2Collapsed = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('A4_PIPELINE_END'))
  assert.match(s2Collapsed.plainRows.join('\n'), FOLD_GLYPH_RE)
  assert.equal(s2Collapsed.plainRows.join('\n').includes('const newVar = 2'), false, 'settled group must auto-collapse before expansion')
  await runCommand(tui, '/details toolResult summary', {
    predicate: f => {
      const bodyTxt = getBodyRows(f.plainRows, 'C').join('\n')
      return TREE_BRANCH_RE.test(bodyTxt) && bodyTxt.includes('const newVar = 2')
    },
  })
  const s2Expanded = tui.getScreenFrame({ columns: 120, rows: 45, label: 'A4-style2' })
  assert.match(s2Expanded.plainRows.join('\n'), /\u2696\uFE0E?/)
  assert.match(s2Expanded.plainRows.join('\n'), /已允许/)
  assert.match(s2Expanded.plainRows.join('\n'), /\u2716\uFE0E?/)

  // Style 1: left rail + 2-col status icons + zero spam
  await runCommand(tui, '/style 1', { waitText: '已切换过程风格：1' })
  const s1Frame = tui.getScreenFrame({ columns: 120, rows: 45, label: 'A4-style1' })
  const s1Text = s1Frame.plainRows.join('\n')
  assert.match(s1Text, /\u258f/)
  assert.match(s1Text, /\u2726\uFE0E?/)
  assert.match(s1Text, /\u2713/)
  assert.match(s1Text, /\u2716\uFE0E?/)
  assert.match(s1Text, /\u2696\uFE0E?/)
  assert.match(s1Text, /已允许/)
  assert.equal(LEGACY_FOLD_SPAM_RE.test(s1Text), false)

  // Style 3: semantic pills across all event kinds
  await runCommand(tui, '/style 3', { waitText: '已切换过程风格：3' })
  const s3Frame = tui.getScreenFrame({ columns: 120, rows: 45, label: 'A4-style3' })
  const s3Text = s3Frame.plainRows.join('\n')
  for (const tagRe of [/THINK/, /READ/, /EDIT/, /PTC/, /JOB/, /AGENT/, /AUTH/, /ERR/]) {
    assert.match(s3Text, tagRe, `Style 3 missing pill ${tagRe}`)
  }
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'A4' })
})

// ============================================================================
// A5: NO_COLOR=1 & basic16 Degraded Session with Style 3 [TAG] & Layout C Static Identity
// ============================================================================

test('A5: NO_COLOR=1 and basic16 degraded terminal sessions with Style 3 [TAG] fallback & Layout C', async t => {
  const { hasAnySgrColor, hasSgrTruecolor, hasDimSgrOrDarkenedRgb } = requireSgrHelpers()
  const events = [
    { seq: 1, time: 1000, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'A5_USER_LINE' }] } },
    { seq: 2, time: 1010, type: 'tool/call', data: { callId: 'c5r', name: 'read_file', arguments: '{"path":"a.mjs"}' } },
    { seq: 3, time: 1050, type: 'tool/result', data: { message: { toolCallId: 'c5r', content: [{ type: 'text', text: 'ok' }] } } },
    { seq: 4, time: 1060, type: 'tool/call', data: { callId: 'c5e', name: 'edit_file', arguments: JSON.stringify({ file_path: 'b.mjs', old_string: 'x', new_string: 'y' }) } },
    { seq: 5, time: 1090, type: 'tool/result', data: { message: { toolCallId: 'c5e', content: [{ type: 'text', text: 'ok' }] } } },
    { seq: 6, time: 1100, type: 'job/registered', data: { jobId: 'j5', kind: 'shell', label: 'test' } },
    { seq: 7, time: 1110, type: 'subagent/start', data: { subagentId: 's5', name: 'helper', task: 'check' } },
    { seq: 8, time: 1120, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'thinking degraded' }, { type: 'text', text: 'A5_DONE' }] } } },
  ]

  // Sub-flow 1: NO_COLOR=1
  {
    const { tui } = await setupTuiSession(t, {
      columns: 120,
      rows: 35,
      env: { NO_COLOR: '1' },
      configToml: 'processStyle = 3\n',
      sessions: [{ sessionId: 's-a5-nc', title: 'A5 NoColor', events }],
    })
    const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('A5_DONE'))
    for (const row of frame.rows) {
      assert.equal(hasAnySgrColor(row), false, `NO_COLOR=1 must emit zero SGR colors: ${JSON.stringify(row)}`)
    }
    const text = frame.plainRows.join('\n')
    for (const tag of [/\[THINK[^\]]*\]/, /\[READ[^\]]*\]/, /\[EDIT[^\]]*\]/, /\[JOB[^\]]*\]/, /\[AGENT[^\]]*\]/]) {
      assert.match(text, tag)
    }
    assert.equal(locateChrome(frame.plainRows, 'C').topBarRows.length, 1)
    await tui.close()
  }

  // Sub-flow 2: basic16 + modal approval SGR 2 dimming
  {
    const { host, tui } = await setupTuiSession(t, {
      columns: 120,
      rows: 35,
      term: 'xterm',
      colorterm: '',
      configToml: 'colorMode = "16"\nprocessStyle = 3\n',
      sessions: [{ sessionId: 's-a5-16', title: 'A5 Basic16', events }],
    })
    const bright = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('A5_DONE'))
    for (const row of bright.rows) {
      assert.equal(hasSgrTruecolor(row), false, 'basic16 must not emit 24-bit RGB SGR')
    }
    assert.match(bright.plainRows.join('\n'), /\[READ[^\]]*\]/)
    const brightRow = bright.rows.find(r => stripAnsi(r).includes('A5_USER_LINE'))
    assert.ok(brightRow)

    const seq = tui.getUpdateSeq()
    host.queuePending({ sessionId: 's-a5-16', request: { toolName: 'bash', callId: 'c5ap', reason: 'Allow basic16?' } })
    const modal = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('[授权]'), { fromSeq: seq })
    const dimmedRow = modal.rows.find(r => stripAnsi(r).includes('A5_USER_LINE'))
    assert.ok(dimmedRow)
    assert.equal(hasDimSgrOrDarkenedRgb(dimmedRow, brightRow), true)
    await tui.close()
  }
})

// ============================================================================
// A6: Invalid config.toml Fallback (C+2) -> Home Prefs Reconfig (B+1, Toggles) -> Save & Relaunch
// ============================================================================

test('A6: Invalid config fallback (C+2) -> Home prefs reconfig (B+1, toggles) -> save & restart persistence', async t => {
  const gitDir = createTempGitDir('feat/a6-persist')
  const badToml = [
    '# Preserved host comment',
    'statusBarLayout = "INVALID"',
    'processStyle = 99',
    'showSessionId = "bad"',
    '',
    '[[hosts]]',
    'name = "a6-host"',
    'base = "http://127.0.0.1:3080"',
    '',
  ].join('\n')

  const host = await createLoopbackHost({
    sessions: [{
      sessionId: 'session-a6persist',
      title: 'A6 Persistence',
      cwd: gitDir,
      events: [
        { seq: 1, time: 900, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'A6_USER_PROMPT' }] } },
        { seq: 2, time: 1000, type: 'tool/call', data: { callId: 'ca6', name: 'read_file', arguments: '{"path":"README.md"}' } },
        { seq: 3, time: 1040, type: 'tool/result', data: { message: { toolCallId: 'ca6', content: [{ type: 'text', text: 'readme' }] } } },
      ],
    }],
  })
  let tui = null
  let sharedConfigPath = null
  t.after(async () => {
    try {
      if (tui) await tui.close().catch(() => {})
    } finally {
      await host.close().catch(() => {})
      if (sharedConfigPath) fs.rmSync(sharedConfigPath, { recursive: true, force: true })
      fs.rmSync(gitDir, { recursive: true, force: true })
    }
  })

  // Step 1: Launch session with invalid config -> verify C + 2 + ID shown
  tui = await spawnTui(['open', 'session-a6persist'], {
    base: host.url,
    cookie: host.cookie,
    columns: 120,
    rows: 34,
    configToml: badToml,
  })
  assertVirtualScreenApi(tui)
  const fallbackFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('#a6persis') && f.plainRows.join('\n').includes('A6_USER_PROMPT'),
  )
  const fallbackChrome = locateChrome(fallbackFrame.plainRows, 'C')
  assert.equal(fallbackChrome.topBarRows.length, 1)
  assert.match(fallbackChrome.topBarRows[0], /#a6persis/)
  assert.match(fallbackFrame.plainRows.join('\n'), FOLD_GLYPH_RE)
  sharedConfigPath = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-a6-cfg-'))
  const persistentCfgFile = path.join(sharedConfigPath, 'config.toml')
  fs.writeFileSync(persistentCfgFile, badToml, 'utf8')
  await tui.close()
  tui = null

  // Step 2: Launch Home with persistentCfgFile, set B + 1, toggle showSessionId=false & showBranch=false, save
  tui = await spawnTui([], {
    base: host.url,
    cookie: host.cookie,
    columns: 110,
    rows: 34,
    env: { DSH_TRAIL_CONFIG: persistentCfgFile },
  })
  assertVirtualScreenApi(tui)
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
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('1 · 统一左轨状态槽'), { fromSeq: seq })
  await moveHomeSelectionTo(tui, '1 · 统一左轨状态槽')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换过程风格：1'), { fromSeq: seq })
  seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('顶栏显示会话短 #ID'), { fromSeq: seq })

  await moveHomeSelectionTo(tui, '顶栏显示会话短 #ID')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('顶栏短 #ID：关'), { fromSeq: seq })

  await moveHomeSelectionTo(tui, '顶栏显示目录与分支')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('顶栏目录/分支：关'), { fromSeq: seq })

  await moveHomeSelectionTo(tui, '保存到 config.toml')
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已保存'), { fromSeq: seq })
  await tui.close()
  tui = null

  const savedToml = fs.readFileSync(persistentCfgFile, 'utf8')
  assert.match(savedToml, /\[\[hosts\]\]/)
  assert.match(savedToml, /name = "a6-host"/)
  assert.match(savedToml, /statusBarLayout\s*=\s*"B"/)
  assert.match(savedToml, /processStyle\s*=\s*1/)
  assert.match(savedToml, /showSessionId\s*=\s*false/)
  assert.match(savedToml, /showBranch\s*=\s*false/)

  // Step 3: Relaunch session and verify persisted B + 1 + hidden ID/branch
  tui = await spawnTui(['open', 'session-a6persist'], {
    base: host.url,
    cookie: host.cookie,
    columns: 120,
    rows: 34,
    env: { DSH_TRAIL_CONFIG: persistentCfgFile },
  })
  assertVirtualScreenApi(tui)
  const relaunched = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('README.md'))
  const reChrome = assertNoLegacyBottomStatus(relaunched.plainRows, 'B')
  assert.equal(reChrome.topBarRows.length, 2)
  assert.equal(reChrome.topBarRows[0].includes('#a6persis'), false)
  assert.equal(reChrome.topBarRows[0].includes('feat/a6-persist'), false)
  assert.match(relaunched.plainRows.join('\n'), /\u258f/)
})

// ============================================================================
// A7: Long Scrollback + Live Transitions With Zero Dirty Rows
// ============================================================================

test('A7: Long 25-turn scrollback + live /layout, /style, /border, /fold, /unfold transitions', async t => {
  const events = []
  let seqNum = 1
  for (let turn = 1; turn <= 25; turn += 1) {
    events.push({ seq: seqNum++, time: 1000 + turn * 100, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: `SCROLL_USER_${turn}` }] } })
    events.push({ seq: seqNum++, time: 1010 + turn * 100, type: 'tool/call', data: { callId: `c-${turn}`, name: 'read_file', arguments: `{"path":"src/file_${turn}.mjs"}` } })
    events.push({ seq: seqNum++, time: 1040 + turn * 100, type: 'tool/result', data: { message: { toolCallId: `c-${turn}`, content: [{ type: 'text', text: `res-${turn}` }] } } })
    events.push({ seq: seqNum++, time: 1060 + turn * 100, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: `SCROLL_REPLY_${turn}` }] } } })
  }

  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{ sessionId: 's-a7-scroll', title: 'Long Scrollback', events }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('SCROLL_REPLY_25'))

  // Scroll up 3 pages
  for (let i = 0; i < 3; i += 1) {
    const seq = tui.getUpdateSeq()
    tui.sendKeys('\x1b[5~')
    await tui.waitForScreenFrame(() => true, { fromSeq: seq })
  }

  const transitions = [
    ['/layout B', '已切换顶栏布局：B', 'B', true],
    ['/style 1', '已切换过程风格：1', 'B', true],
    ['/border off', '外边框：关', 'B', false],
    ['/style 3', '已切换过程风格：3', 'B', false],
    ['/style 2', '已切换过程风格：2', 'B', false],
    ['/fold', /已(?:折叠|展开).*（/, 'B', false],
    ['/unfold', '已展开全部', 'B', false],
    ['/border on', '外边框：开', 'B', true],
    ['/layout C', '已切换顶栏布局：C', 'C', true],
  ]

  for (const [cmd, waitText, expectedLayout, expectedBorder] of transitions) {
    await runCommand(tui, cmd, { waitText })
    const frame = tui.getScreenFrame({ columns: 120, rows: 35, label: `A7-${cmd}` })
    assertFrameBounds(frame.rows.join('\r\n'), 120, 35, `A7-${cmd}`)
    assertSymbolSafety(frame.rows.join('\n'), { mode: 'rendered', label: `A7-${cmd}` })
    const chrome = assertNoLegacyBottomStatus(frame.plainRows, expectedLayout)
    assert.equal(chrome.topHasBorder, expectedBorder, `top border mismatch after ${cmd}`)
    assert.equal(chrome.bottomHasBorder, expectedBorder, `bottom border mismatch after ${cmd}`)
    assert.equal(frame.cursor.row - 1, chrome.lastInputIdx, `cursor row mismatch after ${cmd}`)
    assert.ok(frame.plainRows[frame.cursor.row - 1].includes('\u276f'))
  }

  const seq = tui.getUpdateSeq()
  tui.sendKeys('\x1b[F')
  const bottom = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('SCROLL_REPLY_25'), { fromSeq: seq })
  assertFrameBounds(bottom.rows.join('\r\n'), 120, 35, 'A7-bottom')
  assertNoLegacyBottomStatus(bottom.plainRows, 'C')
})
