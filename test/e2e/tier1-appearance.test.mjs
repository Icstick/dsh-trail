// Milestone E2E-M2 — Tier 1: Core Appearance & Process Events Coverage (F1–F14, 70 Tests)
// Opaque-box tests using node:* built-ins and ./harness/* only (NEVER import src/*).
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
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function requireE2eM1SgrHelpers() {
  assert.equal(typeof assertions.hasSgrTruecolor, 'function', 'E2E-M1 hasSgrTruecolor helper required')
  assert.equal(typeof assertions.hasAnySgrColor, 'function', 'E2E-M1 hasAnySgrColor helper required')
  assert.equal(typeof assertions.hasDimSgrOrDarkenedRgb, 'function', 'E2E-M1 hasDimSgrOrDarkenedRgb helper required')
}

function makeTempDir(t = null, prefix = 'dsh-e2e-t1app-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  if (t) {
    t.after(() => {
      fs.rmSync(dir, { recursive: true, force: true })
    })
  }
  return dir
}

function createTempGitDir(branchName = 'feat/bottom-status-bar') {
  const dir = makeTempDir(null, 'dsh-e2e-git-')
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['checkout', '-q', '-b', branchName], { cwd: dir, stdio: 'ignore' })
    return dir
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

async function setupTuiSession(t, {
  sessions = [],
  behavior = undefined,
  args = null,
  columns = 100,
  rows = 30,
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
      try {
        if (host) await host.close().catch(() => {})
      } finally {
        for (const dir of cleanupDirs) {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    }
  })
  host = await createLoopbackHost({ sessions, behavior })
  const launchArgs = args ?? (sessions.length > 0 ? ['open', sessions[0].sessionId] : [])
  tui = await spawnTui(launchArgs, {
    base: host.url,
    cookie: host.cookie,
    columns,
    rows,
    configToml,
    env,
    cwd,
    term,
    colorterm,
  })
  return { host, tui }
}

function locateChrome(frame, layout = 'C') {
  const plainRows = frame.plainRows ?? []
  const hasTopBorder = /^\s*[\u256d\u250c]/.test(plainRows[0] ?? '')
  const hasBottomBorder = /^\s*[\u2570\u2514]/.test(plainRows[plainRows.length - 1] ?? '')
  const topStart = hasTopBorder ? 1 : 0
  const topBarCount = layout === 'B' ? 2 : 1
  const topBarRows = plainRows.slice(topStart, topStart + topBarCount)
  const bottomEndIdx = plainRows.length - 1 - (hasBottomBorder ? 1 : 0)

  let firstInputIdx = -1
  const minSearchIdx = Math.max(topStart + topBarCount, bottomEndIdx - 14)
  for (let i = bottomEndIdx; i >= minSearchIdx; i -= 1) {
    if ((plainRows[i] ?? '').includes('\u276f')) {
      firstInputIdx = i
      break
    }
  }
  const dividerIdx = firstInputIdx > 0 ? firstInputIdx - 1 : -1
  const dividerRow = dividerIdx >= 0 ? (plainRows[dividerIdx] ?? '') : ''
  const inputRows = firstInputIdx >= 0 ? plainRows.slice(firstInputIdx, bottomEndIdx + 1) : []
  const bodyRows = (firstInputIdx >= 0 && dividerIdx > topStart + topBarCount)
    ? plainRows.slice(topStart + topBarCount, dividerIdx)
    : []
  return {
    hasTopBorder,
    hasBottomBorder,
    topStart,
    topBarRows,
    bottomEndIdx,
    firstInputIdx,
    dividerIdx,
    dividerRow,
    inputRows,
    bodyRows,
  }
}

async function waitForReadyScreen(tui, marker, opts = {}) {
  return tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes(marker),
    opts,
  )
}

async function selectHomeMenuItem(tui, pattern, { maxSteps = 25, enter = true } = {}) {
  const isHighlighted = f => f.plainRows.some(r => {
    const cursorMatch = r.match(/[\u25b8\u25aa\u25c8]/)
    const labelMatch = r.match(pattern)
    if (!cursorMatch || !labelMatch) return false
    const beforeCursor = r.slice(0, cursorMatch.index)
    return /^[\s\u2502]*$/.test(beforeCursor) && cursorMatch.index < labelMatch.index
  })
  let frame = tui.getScreenFrame()
  for (let step = 0; step < maxSteps; step += 1) {
    if (isHighlighted(frame)) break
    const seq = tui.getUpdateSeq()
    tui.sendKeys('\x1b[B')
    frame = await tui.waitForScreenFrame(() => true, { fromSeq: seq, timeoutMs: 4000 })
  }
  assert.ok(isHighlighted(frame), `Expected menu highlight matching ${String(pattern)}`)
  if (enter) {
    const seq = tui.getUpdateSeq()
    tui.sendKeys('\r')
    return tui.waitForScreenFrame(() => true, { fromSeq: seq, timeoutMs: 5000 })
  }
  return frame
}

function makeRichProcessEvents(baseTime = Date.now() - 5000) {
  return [
    { seq: 1, time: baseTime, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Inspect and fix keymap' }] } },
    {
      seq: 2,
      time: baseTime + 100,
      type: 'assistant/message',
      data: {
        reasoningDurationMs: 1400,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'reasoning',
              durationMs: 1400,
              text: Array.from({ length: 12 }, (_, i) => `Reasoning line ${i + 1}: check CSI u routing`).join('\n'),
            },
          ],
        },
      },
    },
    { seq: 3, time: baseTime + 200, type: 'tool/call', data: { callId: 'c-read', name: 'read_file', arguments: JSON.stringify({ file_path: 'src/ui/keymap.mjs' }) } },
    {
      seq: 4,
      time: baseTime + 318,
      type: 'tool/result',
      data: {
        message: {
          toolCallId: 'c-read',
          isError: false,
          content: [{ type: 'text', text: Array.from({ length: 42 }, (_, i) => `keymap line ${i + 1}`).join('\n') }],
        },
      },
    },
    {
      seq: 5,
      time: baseTime + 400,
      type: 'tool/call',
      data: {
        callId: 'c-edit',
        name: 'edit_file',
        arguments: JSON.stringify({
          file_path: 'src/ui/pending-layer.mjs',
          old_string: 'const handleKey = (key)',
          new_string: 'const key = normalizeKey(rawKey)',
        }),
      },
    },
    {
      seq: 6,
      time: baseTime + 484,
      type: 'tool/result',
      data: {
        message: {
          toolCallId: 'c-edit',
          isError: false,
          content: [{ type: 'text', text: 'Updated src/ui/pending-layer.mjs' }],
        },
      },
    },
  ]
}

// ============================================================================
// F1: Branch Baseline (Kitty CSI u, OSC 11 ST, Split Spinners, Diff Surrogates)
// ============================================================================

test('T1-F1.1 (F1): Kitty Shift+Enter and NumLock+Shift+Enter insert newlines in composer without submitting', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 'session-t1f11',
      title: 'Kitty Multiline',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F1_1_READY' }] } } }],
    }],
  })
  await waitForReadyScreen(tui, 'F1_1_READY')

  const seq1 = tui.getUpdateSeq()
  tui.sendKeys('line1\x1b[13;2uline2\x1b[13;130uline3')
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('line1') && joined.includes('line2') && joined.includes('line3')
    },
    { fromSeq: seq1 },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'T1-F1.1')
  const chrome = locateChrome(frame, 'C')
  assert.equal(chrome.inputRows.length, 3, 'composer expanded to 3 rows')
  assert.ok(chrome.inputRows[0].includes('line1'))
  assert.ok(chrome.inputRows[1].includes('line2'))
  assert.ok(chrome.inputRows[2].includes('line3'))
  assert.equal(frame.cursor.row, chrome.bottomEndIdx + 1, 'cursor sits on line3 row')
  assert.equal(host.getRequests().some(r => r.method === 'session/prompt'), false, 'must not submit on Shift+Enter')
})

test('T1-F1.2 (F1): Kitty Ctrl+C clears draft and Kitty Ctrl+O cycles fold/detail without crash', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 'session-t1f12',
      title: 'Kitty Ctrl',
      events: makeRichProcessEvents(),
    }],
  })
  await waitForReadyScreen(tui, 'Inspect and fix keymap')

  const seqDraft = tui.getUpdateSeq()
  tui.sendKeys('draft_text')
  await tui.waitForScreenFrame(f => f.plainRows.some(r => r.includes('draft_text')), { fromSeq: seqDraft })

  const seqClear = tui.getUpdateSeq()
  tui.sendKeys('\x1b[99;5u') // Kitty Ctrl+C
  const clearedFrame = await tui.waitForScreenFrame(
    f => !f.plainRows.some(r => r.includes('draft_text')),
    { fromSeq: seqClear },
  )
  assertFrameBounds(clearedFrame.rows.join('\r\n'), 100, 30, 'T1-F1.2-cleared')

  const seqCtrlO = tui.getUpdateSeq()
  tui.sendKeys('\x1b[111;5u') // Kitty Ctrl+O
  const toggledFrame = await tui.waitForScreenFrame(
    f => f.plainRows.some(r => /已切换|toolCall=/.test(r)) || locateChrome(f, 'C').bodyRows.some(r => TREE_BRANCH_RE.test(r)),
    { fromSeq: seqCtrlO },
  )
  assertFrameBounds(toggledFrame.rows.join('\r\n'), 100, 30, 'T1-F1.2-ctrl-o')
})

test('T1-F1.3 (F1): theme=auto with OSC 11 ST background probe resolves cleanly without leaking escape payload', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    configToml: 'theme = "auto"\n',
    sessions: [{
      sessionId: 'session-t1f13',
      title: 'OSC11 Auto Theme',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F1_3_READY' }] } } }],
    }],
  })
  // Wait deterministically for the OSC 11 background query before sending ST light reply + typed input
  await tui.waitForText('\x1b]11;?', { stripAnsi: false, timeoutMs: 5000 })
  assert.ok(tui.getOutput().includes('\x1b]11;?'), 'TUI must emit OSC 11 background query')
  tui.sendKeys('\x1b]11;rgb:ffff/ffff/ffff\x1b\\hi_osc11')
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('F1_3_READY') && joined.includes('hi_osc11')
    },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'T1-F1.3')
  const chrome = locateChrome(frame, 'C')
  assert.ok(chrome.inputRows.some(r => r.includes('hi_osc11')), 'hi_osc11 preserved in composer')
  assert.equal(frame.plainRows.join('\n').includes('rgb:ffff'), false, 'OSC 11 payload must not leak into UI')
})

test('T1-F1.4 (F1): split panes keep running spinner isolated to active pane while idle pane shows 空闲', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 's-split-1', 's-split-2'],
    sessions: [
      {
        sessionId: 's-split-1',
        title: 'Pane One',
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PANE_ONE_IDLE' }] } } }],
      },
      {
        sessionId: 's-split-2',
        title: 'Pane Two',
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PANE_TWO_IDLE' }] } } }],
      },
    ],
  })
  await waitForReadyScreen(tui, 'PANE_TWO_IDLE')

  const seqRun = tui.getUpdateSeq()
  host.emitSessionFrame('s-split-1', {
    type: 'event',
    event: { type: 'turn/start', data: { requestId: 'req-1', prompt: 'run s1' } },
  })
  host.emitSessionFrame('s-split-1', {
    type: 'assistant-stream',
    frame: { type: 'start', attemptId: 'att-1', turn: 1, step: 1, startedAt: Date.now() },
  })

  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.some(r => r.includes('Pane One') && SPIN_RE.test(r) && r.includes('Pane Two') && r.includes('空闲')),
    { fromSeq: seqRun },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F1.4')
  const headerRow = frame.plainRows.find(r => r.includes('Pane One') && r.includes('Pane Two'))
  assert.ok(headerRow, 'split pane header row present')
  const splitIdx = headerRow.indexOf(' │ ')
  assert.ok(splitIdx > 0)
  const leftHdr = headerRow.slice(0, splitIdx)
  const rightHdr = headerRow.slice(splitIdx + 3)
  assert.match(leftHdr, SPIN_RE, 'Pane 1 header shows spinner')
  assert.equal(SPIN_RE.test(rightHdr), false, 'Pane 2 header must not bleed spinner')
  assert.match(rightHdr, /空闲/, 'Pane 2 header shows 空闲')
})

test('T1-F1.5 (F1): Style 2 expanded edit_file inline diff handles astral emoji without broken UTF-16 surrogates', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f15',
      title: 'Emoji Diff Bounds',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Update banner' }] } },
        {
          seq: 2,
          type: 'tool/call',
          data: {
            callId: 'c-emoji',
            name: 'edit_file',
            arguments: JSON.stringify({
              file_path: 'src/banner.mjs',
              old_string: 'const tag = "🚀old"',
              new_string: 'const tag = "🎉new"',
            }),
          },
        },
        {
          seq: 3,
          type: 'tool/result',
          data: { message: { toolCallId: 'c-emoji', isError: false, content: [{ type: 'text', text: 'ok' }] } },
        },
      ],
    }],
  })
  await waitForReadyScreen(tui, '工具链已完成')

  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f') // Ctrl+O expands settled Style 2 group
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('src/banner.mjs') && joined.includes('🚀') && joined.includes('🎉')
    },
    { fromSeq: seqExp },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F1.5')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'T1-F1.5' })
  assert.equal(LONE_SURROGATE_RE.test(frame.plainRows.join('\n')), false, 'zero lone UTF-16 surrogates')
})

// ============================================================================
// F2: Appearance Config Schema, Fallback (C+2) & config.toml Persistence
// ============================================================================

test('T1-F2.1 (F2): empty config.toml defaults to Layout C (1-row top bar) and Style 2 process tree', async t => {
  const gitDir = createTempGitDir('feat/default-check')
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: '',
    cwd: gitDir,
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-ffa83ac9',
      title: 'Default C+2',
      cwd: gitDir,
      events: makeRichProcessEvents(),
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('#ffa83ac9') && joined.includes('工具链已完成') && joined.includes('思考完成')
    },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F2.1')
  const chrome = locateChrome(frame, 'C')
  assert.equal(chrome.topBarRows.length, 1, 'Layout C top bar is 1 row')
  assert.ok(chrome.topBarRows[0].includes('#ffa83ac9'))
  assert.ok(chrome.topBarRows[0].includes('feat/default-check'))
  assert.match(frame.plainRows.join('\n'), FOLD_GLYPH_RE, 'Style 2 renders fold glyph')
})

test('T1-F2.2 (F2): config.toml statusBarLayout=B and processStyle=1 render 2-row top bar and Style 1 rail', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\nprocessStyle = 1\n',
    sessions: [{
      sessionId: 'session-t1f22',
      title: 'Config B+1',
      events: makeRichProcessEvents(),
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('#t1f22') && joined.includes('read_file') && joined.includes('edit_file')
    },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F2.2')
  const chrome = locateChrome(frame, 'B')
  assert.equal(chrome.topBarRows.length, 2, 'Layout B top bar has 2 rows')
  assert.ok(chrome.topBarRows[0].includes('#t1f22'))
  assert.match(chrome.topBarRows[1], /deepseek-chat/)
  assert.match(frame.plainRows.join('\n'), /\u258f\s+(?:\u2726|\u2713)/, 'Style 1 renders left rail + 2-col status slot')
})

test('T1-F2.3 (F2): config.toml statusBarLayout=C and processStyle=3 render 1-row top bar and Style 3 pills', async t => {
  requireE2eM1SgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "C"\nprocessStyle = 3\n',
    sessions: [{
      sessionId: 'session-t1f23',
      title: 'Config C+3',
      events: makeRichProcessEvents(),
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('THINK') && joined.includes('READ') && joined.includes('EDIT')
    },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F2.3')
  const chrome = locateChrome(frame, 'C')
  assert.ok(chrome.topBarRows[0].includes('#t1f23'))
  const pillRow = frame.rows.find(r => stripAnsi(r).includes('READ'))
  assert.ok(pillRow, 'READ pill row exists')
  assert.equal(assertions.hasAnySgrColor(pillRow), true, 'Style 3 pill carries SGR color')
})

test('T1-F2.4 (F2): config aliases top-double and pill normalize to Layout B and Style 3', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "top-double"\nprocessStyle = "pill"\n',
    sessions: [{
      sessionId: 'session-t1f24',
      title: 'Alias Normalize',
      events: makeRichProcessEvents(),
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('THINK') && joined.includes('READ') && joined.includes('deepseek-chat')
    },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F2.4')
  const chrome = locateChrome(frame, 'B')
  assert.ok(chrome.topBarRows[0].includes('#t1f24'))
  assert.match(chrome.topBarRows[1], /deepseek-chat/)
})

test('T1-F2.5 (F2): Home prefs menu updates statusBarLayout, processStyle, showSessionId and persists to config.toml across restart', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 34,
    args: [],
    sessions: [{
      sessionId: 'session-t1f25',
      title: 'Persisted Prefs Session',
      events: makeRichProcessEvents(),
    }],
  })
  await waitForReadyScreen(tui, '偏好设置')

  // Open Prefs ('6')
  const seqPrefs = tui.getUpdateSeq()
  tui.sendKeys('6')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('顶栏布局'), { fromSeq: seqPrefs })

  // Set 顶栏布局 -> B
  await selectHomeMenuItem(tui, /顶栏布局/)
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('双层工作台顶栏'))
  await selectHomeMenuItem(tui, /B · 双层工作台顶栏/)
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换顶栏布局：B'))
  const seqBack1 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('过程事件风格'), { fromSeq: seqBack1 })

  // Set 过程事件风格 -> 1
  await selectHomeMenuItem(tui, /过程事件风格/)
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('1 · 统一左轨状态槽'))
  await selectHomeMenuItem(tui, /1 · 统一左轨状态槽/)
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换过程风格：1'))
  const seqBack2 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('顶栏显示会话短 #ID'), { fromSeq: seqBack2 })

  // Toggle 顶栏显示会话短 #ID -> off
  await selectHomeMenuItem(tui, /顶栏显示会话短 #ID/)
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('顶栏短 #ID：关'))

  // Save to config.toml
  await selectHomeMenuItem(tui, /保存到 config\.toml/)
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已保存：'))

  const savedToml = fs.readFileSync(tui.configPath, 'utf8')
  assert.match(savedToml, /statusBarLayout\s*=\s*"B"/)
  assert.match(savedToml, /processStyle\s*=\s*1/)
  assert.match(savedToml, /showSessionId\s*=\s*false/)

  await tui.close()

  // Relaunch directly into session using persisted config.toml
  let tui2 = null
  t.after(async () => {
    if (tui2) await tui2.close().catch(() => {})
  })
  tui2 = await spawnTui(['open', 'session-t1f25'], {
    base: host.url,
    cookie: host.cookie,
    columns: 120,
    rows: 35,
    configToml: savedToml,
  })
  const relaunched = await tui2.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('Inspect and fix keymap') && joined.includes('read_file') && joined.includes('deepseek-chat')
    },
  )
  const chrome = locateChrome(relaunched, 'B')
  assert.equal(chrome.topBarRows[0].includes('#t1f25'), false, 'showSessionId=false persisted across restart')
  assert.match(chrome.topBarRows[1], /deepseek-chat/, 'Layout B Row 2 persisted')
  assert.match(relaunched.plainRows.join('\n'), /\u258f\s+\u2713/, 'Style 1 rail persisted')
})

// ============================================================================
// F3: Live Switching Commands (/layout, /style, /events, /help, Completions)
// ============================================================================

test('T1-F3.1 (F3): /layout B and /layout C live switch top bar height while keeping cursor anchored', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f31',
      title: 'Live Layout Switch',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F3_1_READY' }] } } }],
    }],
  })
  const fC1 = await waitForReadyScreen(tui, 'F3_1_READY')
  assert.equal(fC1.cursor.row, 34)

  const seqB = tui.getUpdateSeq()
  tui.sendKeys('/layout B\r')
  const fB = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('已切换顶栏布局：B') && f.plainRows[2].includes('deepseek-chat'),
    { fromSeq: seqB },
  )
  assertFrameBounds(fB.rows.join('\r\n'), 120, 35, 'T1-F3.1-B')
  assert.equal(fB.cursor.row, 34, 'cursor stays anchored at row 34 in Layout B')
  assert.ok(fB.plainRows[1].includes('#t1f31'))

  const seqC = tui.getUpdateSeq()
  tui.sendKeys('/layout C\r')
  const fC2 = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('已切换顶栏布局：C') && f.plainRows[1].includes('deepseek-chat'),
    { fromSeq: seqC },
  )
  assertFrameBounds(fC2.rows.join('\r\n'), 120, 35, 'T1-F3.1-C')
  assert.equal(fC2.cursor.row, 34)
})

test('T1-F3.2 (F3): /style 1, /events 3, and /style tree immediately re-render existing transcript', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f32',
      title: 'Live Style Switch',
      events: makeRichProcessEvents(),
    }],
  })
  await waitForReadyScreen(tui, '工具链已完成')

  const seq1 = tui.getUpdateSeq()
  tui.sendKeys('/style 1\r')
  const f1 = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('已切换过程风格：1') && /\u258f\s+\u2713/.test(f.plainRows.join('\n')),
    { fromSeq: seq1 },
  )
  assert.equal(f1.plainRows.join('\n').includes('工具链已完成'), false, 'Style 2 header replaced by Style 1')

  const seq3 = tui.getUpdateSeq()
  tui.sendKeys('/events 3\r')
  const f3 = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('已切换过程风格：3') && joined.includes('READ') && joined.includes('EDIT')
    },
    { fromSeq: seq3 },
  )
  assert.ok(f3.plainRows.join('\n').includes('THINK'))

  const seq2 = tui.getUpdateSeq()
  tui.sendKeys('/style tree\r')
  const f2 = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('已切换过程风格：2') && joined.includes('工具链已完成')
    },
    { fromSeq: seq2 },
  )
  assert.match(f2.plainRows.join('\n'), FOLD_GLYPH_RE)
})

test('T1-F3.3 (F3): interactive /layout and /style pickers apply selection and redraw', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f33',
      title: 'Interactive Pickers',
      events: makeRichProcessEvents(),
    }],
  })
  await waitForReadyScreen(tui, '工具链已完成')

  const seqL = tui.getUpdateSeq()
  tui.sendKeys('/layout\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('顶栏布局与附加项'), { fromSeq: seqL })

  const seqLSelect = tui.getUpdateSeq()
  tui.sendKeys('\x1b[B\r') // Move to B · 双层工作台顶栏 and select
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换顶栏布局：B'), { fromSeq: seqLSelect })

  const seqS = tui.getUpdateSeq()
  tui.sendKeys('/style\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('过程事件风格 (3)'), { fromSeq: seqS })

  const seqSSelect = tui.getUpdateSeq()
  tui.sendKeys('\x1b[B\x1b[B\r') // Move to 3 · 语义微胶囊列 and select
  const fDone = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('已切换过程风格：3') && f.plainRows.join('\n').includes('READ'),
    { fromSeq: seqSSelect },
  )
  assertFrameBounds(fDone.rows.join('\r\n'), 120, 35, 'T1-F3.3')
})

test('T1-F3.4 (F3): /layout and /style Tab completions and /help documentation', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f34',
      title: 'Completions & Help',
      events: makeRichProcessEvents(),
    }],
  })
  await waitForReadyScreen(tui, '工具链已完成')

  const seqComp1 = tui.getUpdateSeq()
  tui.sendKeys('/layout ')
  const compFrame = await tui.waitForScreenFrame(
    f => {
      const compIdx = f.plainRows.findIndex(r => r.includes('补全'))
      if (compIdx === -1) return false
      const popup = f.plainRows.slice(compIdx, compIdx + 7).join('\n')
      return /\bC\b/.test(popup) && /\bB\b/.test(popup) && /\bid\b/.test(popup) && /\bbranch\b/.test(popup) && /\bspark\b/.test(popup)
    },
    { fromSeq: seqComp1 },
  )
  assert.ok(compFrame)
  assertFrameBounds(compFrame.rows.join('\r\n'), 120, 35, 'T1-F3.4-comp')

  // Dismiss completion popup with Esc, clear composer, then verify single-match Tab completion
  const seqDismiss = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('补全'),
    { fromSeq: seqDismiss },
  )

  const seqClear = tui.getUpdateSeq()
  tui.sendKeys('\x15')
  await tui.waitForScreenFrame(
    f => !f.plainRows.some(r => r.includes('/layout')),
    { fromSeq: seqClear },
  )

  const seqTab = tui.getUpdateSeq()
  tui.sendKeys('/style p\t')
  const tabFrame = await tui.waitForScreenFrame(
    f => f.plainRows.some(r => r.includes('/style 3')),
    { fromSeq: seqTab },
  )
  assert.ok(tabFrame)

  const seqComp2 = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('已切换过程风格：3'),
    { fromSeq: seqComp2 },
  )

  const seqHelp = tui.getUpdateSeq()
  tui.sendKeys('/help\r')
  let helpFrame = await tui.waitForScreenFrame(
    f => f.plainRows.some(r => r.includes('帮助')),
    { fromSeq: seqHelp },
  )
  assertFrameBounds(helpFrame.rows.join('\r\n'), 120, 35, 'T1-F3.4-help')
  let helpCollected = helpFrame.plainRows.join('\n')
  const expectedDocs = ['/details', '/border', '/layout', '/style', '/fold']
  for (let page = 0; page < 8 && expectedDocs.some(cmd => !helpCollected.includes(cmd)); page += 1) {
    const seqPage = tui.getUpdateSeq()
    tui.sendKeys('\x1b[6~')
    helpFrame = await tui.waitForScreenFrame(() => true, { fromSeq: seqPage, timeoutMs: 4000 })
    assertFrameBounds(helpFrame.rows.join('\r\n'), 120, 35, `T1-F3.4-help-p${page + 1}`)
    helpCollected += '\n' + helpFrame.plainRows.join('\n')
  }
  for (const cmd of expectedDocs) {
    assert.ok(helpCollected.includes(cmd), `/help documentation includes ${cmd}`)
  }
})

test('T1-F3.5 (F3): split panes redraw cleanly on /layout B, /style 3, and /layout id off', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 'session-sp1', 'session-sp2'],
    sessions: [
      { sessionId: 'session-sp1', title: 'Split Left', events: makeRichProcessEvents() },
      { sessionId: 'session-sp2', title: 'Split Right', events: makeRichProcessEvents() },
    ],
  })
  await waitForReadyScreen(tui, 'Split Right')

  const seq1 = tui.getUpdateSeq()
  tui.sendKeys('/layout B\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换顶栏布局：B'), { fromSeq: seq1 })

  const seq2 = tui.getUpdateSeq()
  tui.sendKeys('/style 3\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('已切换过程风格：3') && f.plainRows.join('\n').includes('READ'),
    { fromSeq: seq2 },
  )

  const seq3 = tui.getUpdateSeq()
  tui.sendKeys('/layout id off\r')
  const finalFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('顶栏短 ID：关'),
    { fromSeq: seq3 },
  )
  assertFrameBounds(finalFrame.rows.join('\r\n'), 120, 35, 'T1-F3.5')
  const chrome = locateChrome(finalFrame, 'B')
  assert.equal(chrome.topBarRows[0].includes('#sp1'), false, 'top bar omits #ID in split mode after /layout id off')
  assert.ok(finalFrame.plainRows.some(r => r.includes('READ') && r.includes(' │ ')), 'both split panes render Style 3 pills')
})

// ============================================================================
// F4: Legacy Bottom Status Bar Removal & Composer Cursor Alignment
// ============================================================================

test('T1-F4.1 (F4): default Layout C removes legacy bottom status bar completely', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f41',
      title: 'No Bottom Bar C',
      projections: { contextPressure: { projectedTokens: 64000, contextWindow: 128000 } },
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F4_1_READY' }] } } }],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'F4_1_READY')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F4.1')
  const chrome = locateChrome(frame, 'C')
  assert.equal(chrome.hasBottomBorder, true)
  assert.equal(chrome.firstInputIdx, chrome.bottomEndIdx, 'single-line composer sits directly above bottom border (0 status rows)')
  assert.equal(frame.cursor.row, chrome.bottomEndIdx + 1)
  assert.match(chrome.dividerRow, /[\u2500\u2504]/)
  const tailText = frame.plainRows.slice(chrome.firstInputIdx).join('\n')
  assert.equal(/(?:ctx\s+\d+%|c\/s|耗时)/.test(tailText), false, 'zero bottom status telemetry below composer')
})

test('T1-F4.2 (F4): Layout B removes legacy bottom status bar completely', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [{
      sessionId: 'session-t1f42',
      title: 'No Bottom Bar B',
      projections: { contextPressure: { projectedTokens: 64000, contextWindow: 128000 } },
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F4_2_READY' }] } } }],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'F4_2_READY')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F4.2')
  const chrome = locateChrome(frame, 'B')
  assert.equal(chrome.hasBottomBorder, true)
  assert.equal(chrome.firstInputIdx, chrome.bottomEndIdx, '0 bottom status rows in Layout B')
  assert.equal(frame.cursor.row, chrome.bottomEndIdx + 1)
  assert.match(chrome.dividerRow, /[\u2500\u2504]/)
  const tailText = frame.plainRows.slice(chrome.firstInputIdx).join('\n')
  assert.equal(/(?:ctx\s+\d+%|c\/s|耗时)/.test(tailText), false)
})

test('T1-F4.3 (F4): cursor.row stays aligned on ❯ row across outerBorder on/off in Layouts C and B', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 'session-t1f43',
      title: 'Cursor Alignment',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F4_3_READY' }] } } }],
    }],
  })
  const fCOn = await waitForReadyScreen(tui, 'F4_3_READY')
  assert.equal(fCOn.cursor.row, 29, 'Layout C + outerBorder=true -> cursor row 29')
  assert.ok(fCOn.plainRows[fCOn.cursor.row - 1].includes('\u276f'))

  const seqOff = tui.getUpdateSeq()
  tui.sendKeys('/border off\r')
  const fCOff = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('外边框：关'),
    { fromSeq: seqOff },
  )
  assert.equal(fCOff.cursor.row, 30, 'Layout C + outerBorder=false -> cursor row 30')
  assert.ok(fCOff.plainRows[fCOff.cursor.row - 1].includes('\u276f'))

  const seqBOff = tui.getUpdateSeq()
  tui.sendKeys('/layout B\r')
  const fBOff = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('已切换顶栏布局：B'),
    { fromSeq: seqBOff },
  )
  assert.equal(fBOff.cursor.row, 30, 'Layout B + outerBorder=false -> cursor row 30')
  assert.ok(fBOff.plainRows[fBOff.cursor.row - 1].includes('\u276f'))

  const seqBOn = tui.getUpdateSeq()
  tui.sendKeys('/border on\r')
  const fBOn = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('外边框：开'),
    { fromSeq: seqBOn },
  )
  assert.equal(fBOn.cursor.row, 29, 'Layout B + outerBorder=true -> cursor row 29')
  assert.ok(fBOn.plainRows[fBOn.cursor.row - 1].includes('\u276f'))
})

test('T1-F4.4 (F4): multiline composer shifts divider upward while keeping cursor on last input row', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 'session-t1f44',
      title: 'Multiline Cursor',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F4_4_READY' }] } } }],
    }],
  })
  await waitForReadyScreen(tui, 'F4_4_READY')

  const seq = tui.getUpdateSeq()
  tui.sendKeys('a\x1b[13;2ub\x1b[13;2uc')
  const frame = await tui.waitForScreenFrame(
    f => {
      const inp = locateChrome(f, 'C').inputRows
      return inp.length === 3 && inp[0].includes('a') && inp[1].includes('b') && inp[2].includes('c')
    },
    { fromSeq: seq },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'T1-F4.4')
  assert.equal(frame.cursor.row, 29)
  assert.ok(frame.plainRows[26].includes('a'))
  assert.ok(frame.plainRows[27].includes('b'))
  assert.ok(frame.plainRows[28].includes('c'))
  assert.match(frame.plainRows[25], /[\u2500\u2504]/, 'divider shifted up to row index 25')
})

test('T1-F4.5 (F4): non-session Home and Picker screens preserve their bottom footers cleanly', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    args: [],
    sessions: [{ sessionId: 'session-t1f45', title: 'Picker Target Session' }],
  })
  const homeFrame = await waitForReadyScreen(tui, '主菜单')
  assertFrameBounds(homeFrame.rows.join('\r\n'), 100, 30, 'T1-F4.5-home')
  assert.ok(homeFrame.plainRows.join('\n').includes('主菜单'), 'Home status footer present')

  const seqSess = tui.getUpdateSeq()
  tui.sendKeys('3')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('搜索会话'), { fromSeq: seqSess })

  const seqPick = tui.getUpdateSeq()
  tui.sendKeys('\r')
  const pickerFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Enter 打开') && f.plainRows.join('\n').includes('Picker Target Session'),
    { fromSeq: seqPick },
  )
  assertFrameBounds(pickerFrame.rows.join('\r\n'), 100, 30, 'T1-F4.5-picker')
  assert.ok(pickerFrame.plainRows.join('\n').includes('Esc 退出'), 'Picker footer preserved')
})

// ============================================================================
// F5: Outer Border Decoupling (╭─╮/╰─╯, outerBorder toggle, >=30x8 minimum)
// ============================================================================

test('T1-F5.1 (F5): outerBorder=true decouples top border from Layout C top bar', async t => {
  const gitDir = createTempGitDir('feat/border-c')
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    configToml: 'outerBorder = true\n',
    cwd: gitDir,
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-t1f51',
      title: 'Border C',
      cwd: gitDir,
      projections: { contextPressure: { projectedTokens: 64000, contextWindow: 128000 } },
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F5_1_READY' }] } } }],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'F5_1_READY')
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'T1-F5.1')
  assert.match(frame.plainRows[0], /^\u256d\u2500.*dsh-trail.*\u2500\u256e$/, 'Row 0 is clean outer top border')
  assert.equal(frame.plainRows[0].includes('#t1f51'), false, 'top border does not cram #ID')
  assert.equal(frame.plainRows[0].includes('50%'), false, 'top border does not cram ctx%')
  assert.ok(frame.plainRows[1].includes('#t1f51') && frame.plainRows[1].includes('50%'), 'Row 1 holds Layout C top bar')
  assert.match(frame.plainRows[29], /^\u2570\u2500.*\u2500\u256f$/, 'last row is outer bottom border')
})

test('T1-F5.2 (F5): outerBorder=true aligns side borders cleanly around Layout B 2-row top bar', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    configToml: 'outerBorder = true\nstatusBarLayout = "B"\n',
    sessions: [{
      sessionId: 'session-t1f52',
      title: 'Border B',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F5_2_READY' }] } } }],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'F5_2_READY')
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'T1-F5.2')
  assert.match(frame.plainRows[0], /^\u256d\u2500.*\u2500\u256e$/)
  assert.ok(frame.plainRows[1].includes('#t1f52'))
  assert.ok(frame.plainRows[2].includes('deepseek-chat'))
  const chrome = locateChrome(frame, 'B')
  for (let r = 1; r < 29; r += 1) {
    if (r === chrome.dividerIdx) {
      assert.ok(frame.plainRows[r].startsWith('\u251c') && frame.plainRows[r].endsWith('\u2524'), `Row ${r + 1} has aligned ├...┤ divider`)
    } else {
      assert.ok(frame.plainRows[r].startsWith('\u2502') && frame.plainRows[r].endsWith('\u2502'), `Row ${r + 1} has aligned │ side borders`)
    }
    assert.equal(visibleWidth(frame.plainRows[r]), 100, `Row ${r + 1} spans full 100 columns`)
  }
})

test('T1-F5.3 (F5): /border off removes outer frame and widens content; /border on restores it', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    configToml: 'outerBorder = true\n',
    sessions: [{
      sessionId: 'session-t1f53',
      title: 'Border Toggle',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F5_3_READY' }] } } }],
    }],
  })
  await waitForReadyScreen(tui, 'F5_3_READY')

  const seqOff = tui.getUpdateSeq()
  tui.sendKeys('/border off\r')
  const offFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('外边框：关') && !f.plainRows[0].startsWith('\u256d'),
    { fromSeq: seqOff },
  )
  assertFrameBounds(offFrame.rows.join('\r\n'), 100, 30, 'T1-F5.3-off')
  assert.equal(offFrame.plainRows[29].includes('\u2570'), false, 'bottom border removed')
  assert.ok(offFrame.plainRows[0].includes('#t1f53'), 'row 0 becomes top bar when borderless')

  const seqOn = tui.getUpdateSeq()
  tui.sendKeys('/border on\r')
  const onFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('外边框：开') && f.plainRows[0].startsWith('\u256d'),
    { fromSeq: seqOn },
  )
  assertFrameBounds(onFrame.rows.join('\r\n'), 100, 30, 'T1-F5.3-on')
  assert.match(onFrame.plainRows[29], /^\u2570\u2500.*\u256f$/)
})

test('T1-F5.4 (F5): config outerBorder=false starts borderless with row 0 top bar and cursor on last row', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    configToml: 'outerBorder = false\n',
    sessions: [{
      sessionId: 'session-t1f54',
      title: 'Borderless Start',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F5_4_READY' }] } } }],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'F5_4_READY')
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'T1-F5.4')
  assert.equal(frame.plainRows[0].startsWith('\u256d'), false)
  assert.ok(frame.plainRows[0].includes('#t1f54'))
  assert.equal(frame.cursor.row, 30)
  assert.ok(frame.plainRows[29].includes('\u276f'))
})

test('T1-F5.5 (F5): exact minimum 30x8 terminal renders intact outer border in both Layouts C and B', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 30,
    rows: 8,
    configToml: 'outerBorder = true\n',
    sessions: [{
      sessionId: 'session-t1f55',
      title: 'Min30x8',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } } }],
    }],
  })
  const fC = await tui.waitForScreenFrame(
    f => f.plainRows[0].startsWith('\u256d') && f.plainRows[7]?.startsWith('\u2570'),
  )
  assertFrameBounds(fC.rows.join('\r\n'), 30, 8, 'T1-F5.5-C')
  assert.equal(fC.cursor.row, 7)

  const seqB = tui.getUpdateSeq()
  tui.sendKeys('/layout B\r')
  const fB = await tui.waitForScreenFrame(
    f => f.plainRows[0].startsWith('\u256d') && f.plainRows[7]?.startsWith('\u2570') && f.plainRows[1]?.includes('#t1f55') && f.plainRows[2]?.includes('deepseek'),
    { fromSeq: seqB },
  )
  assertFrameBounds(fB.rows.join('\r\n'), 30, 8, 'T1-F5.5-B')
  assert.equal(fB.cursor.row, 7)
})

// ============================================================================
// F6: Top Bar Layout B (2-Row Workbench & 80-Col Narrow Truncation)
// ============================================================================

test('T1-F6.1 (F6): Layout B wide renders Row 1 identity/branch and Row 2 preset/model/ctx gauge', async t => {
  const gitDir = createTempGitDir('feat/e2e-b')
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\n',
    cwd: gitDir,
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-t1f61',
      title: 'Layout B Wide',
      cwd: gitDir,
      agentPreset: 'yuki',
      projections: {
        contextPressure: { projectedTokens: 64000, contextWindow: 128000 },
        modelSelection: {
          lastUsed: { provider: 'anthropic', model: 'carbon-high' },
          next: { provider: 'anthropic', model: 'carbon-high' },
        },
      },
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_1_READY' }] } } }],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'F6_1_READY')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F6.1')
  const chrome = locateChrome(frame, 'B')
  assert.match(chrome.topBarRows[0], /\u25cf.*Layout B Wide.*#t1f61.*feat\/e2e-b/)
  assert.match(chrome.topBarRows[1], /yuki.*carbon-high/)
  assert.match(chrome.topBarRows[1], /ctx 50% [\u2588\u2591]+/)
})

test('T1-F6.2 (F6): Layout B Row 1 displays active job/subagent counts and updates on settlement', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [{
      sessionId: 'session-t1f62',
      title: 'Layout B Bg Counts',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_2_READY' }] } } }],
    }],
  })
  await waitForReadyScreen(tui, 'F6_2_READY')

  const seqBg = tui.getUpdateSeq()
  host.emitSessionFrame('session-t1f62', {
    type: 'event',
    event: { type: 'job/registered', data: { jobId: 'job-1', kind: 'shell', label: 'npm test' } },
  })
  host.emitSessionFrame('session-t1f62', {
    type: 'event',
    event: { type: 'subagent/start', data: { subagentId: 'ag-1', name: 'auditor' } },
  })
  const activeFrame = await tui.waitForScreenFrame(
    f => /\u2699\uFE0E?.*1 job.*1 agent/.test(locateChrome(f, 'B').topBarRows[0]),
    { fromSeq: seqBg },
  )
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'T1-F6.2-active' })
  assert.ok(activeFrame)

  const seqSettle = tui.getUpdateSeq()
  host.emitSessionFrame('session-t1f62', {
    type: 'event',
    event: { type: 'job/settled', data: { jobId: 'job-1', kind: 'shell', status: 'completed' } },
  })
  host.emitSessionFrame('session-t1f62', {
    type: 'event',
    event: { type: 'subagent/end', data: { subagentId: 'ag-1' } },
  })
  const settledFrame = await tui.waitForScreenFrame(
    f => !/1 job/.test(locateChrome(f, 'B').topBarRows[0]) && !/1 agent/.test(locateChrome(f, 'B').topBarRows[0]),
    { fromSeq: seqSettle },
  )
  assertFrameBounds(settledFrame.rows.join('\r\n'), 120, 35, 'T1-F6.2-settled')
})

test('T1-F6.3 (F6): Layout B Row 2 shows live spinner, elapsed, c/s rate, and braille sparkline during streaming', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [{
      sessionId: 'session-t1f63',
      title: 'Layout B Stream',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_3_READY' }] } } }],
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 80,
      chunks: ['Stream ', 'delta ', 'three ', 'four ', 'five ', 'B_DONE_TOKEN'],
    },
  })
  await waitForReadyScreen(tui, 'F6_3_READY')

  const seqSend = tui.getUpdateSeq()
  tui.sendKeys('go stream\r')
  const streamFrame = await tui.waitForScreenFrame(
    f => {
      const r2 = locateChrome(f, 'B').topBarRows[1]
      return SPIN_RE.test(r2) && /\d+(?:\.\d+)?(?:ms|s)/.test(r2) && /\d+c\/s/.test(r2) && BRAILLE_RE.test(r2)
    },
    { fromSeq: seqSend },
  )
  assertFrameBounds(streamFrame.rows.join('\r\n'), 120, 35, 'T1-F6.3-stream')

  // Wait for the frame where the token is on screen AND the spinner is gone. Waiting on the
  // token alone races the turn/end that clears it: on a slow runner the token lands one frame
  // before the spinner clears, and the assertion below fails on timing rather than behaviour.
  const endFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('B_DONE_TOKEN')
      && !SPIN_RE.test(locateChrome(f, 'B').topBarRows[1] ?? ''),
    { fromSeq: seqSend },
  )
  const endR2 = locateChrome(endFrame, 'B').topBarRows[1]
  assert.equal(SPIN_RE.test(endR2), false, 'spinner clears after turn/end')
})

test('T1-F6.4 (F6): Layout B at 80x24 truncates title/branch/model/ctx cleanly within 2 rows without wrapping', async t => {
  const gitDir = createTempGitDir('feat/very-long-branch-name-for-narrow')
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    configToml: 'statusBarLayout = "B"\n',
    cwd: gitDir,
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-t1f64',
      title: '这是一个在八十列窄屏终端下需要安全截断的超长会话标题',
      cwd: gitDir,
      agentPreset: 'yuki',
      projections: {
        contextPressure: { projectedTokens: 53760, contextWindow: 128000 }, // 42%
        modelSelection: {
          lastUsed: { provider: 'anthropic', model: 'carbon-high' },
          next: { provider: 'anthropic', model: 'carbon-high' },
        },
      },
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_4_READY' }] } } }],
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 85,
      chunks: ['Narrow ', 'stream ', 'chunk ', '80COL_DONE'],
    },
  })
  await waitForReadyScreen(tui, 'F6_4_READY')

  const seq = tui.getUpdateSeq()
  tui.sendKeys('narrow\r')
  const frame = await tui.waitForScreenFrame(
    f => {
      const r2 = locateChrome(f, 'B').topBarRows[1]
      return SPIN_RE.test(r2) && r2.includes('42%') && r2.includes('carbon-high')
    },
    { fromSeq: seq },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 80, 24, 'T1-F6.4')
  const chrome = locateChrome(frame, 'B')
  assert.match(chrome.topBarRows[0], /\u25cf.*#t1f64/)
  assert.equal(visibleWidth(chrome.topBarRows[0]), 80)
  assert.equal(visibleWidth(chrome.topBarRows[1]), 80)
  assert.match(chrome.topBarRows[1], /carbon-high/)
  assert.match(chrome.topBarRows[1], /42%/)
  await waitForReadyScreen(tui, '80COL_DONE', { fromSeq: seq })
})

test('T1-F6.5 (F6): Layout B Row 2 renders 86% warn and 92% critical markers within bounds', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [
      {
        sessionId: 'session-t1f65a',
        title: 'Warn 86',
        projections: { contextPressure: { projectedTokens: 110080, contextWindow: 128000 } },
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'WARN86_READY' }] } } }],
      },
      {
        sessionId: 'session-t1f65b',
        title: 'Crit 92',
        projections: { contextPressure: { projectedTokens: 117760, contextWindow: 128000 } },
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'CRIT92_READY' }] } } }],
      },
    ],
  })
  const fWarn = await waitForReadyScreen(tui, 'WARN86_READY')
  assertFrameBounds(fWarn.rows.join('\r\n'), 120, 35, 'T1-F6.5-warn')
  assert.match(locateChrome(fWarn, 'B').topBarRows[1], /86%.*!/)

  await tui.close()
  let tui2 = null
  t.after(async () => {
    if (tui2) await tui2.close().catch(() => {})
  })
  tui2 = await spawnTui(['open', 'session-t1f65b'], {
    base: host.url,
    cookie: host.cookie,
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\n',
  })
  const fCrit = await waitForReadyScreen(tui2, 'CRIT92_READY')
  assertFrameBounds(fCrit.rows.join('\r\n'), 120, 35, 'T1-F6.5-crit')
  assert.match(locateChrome(fCrit, 'B').topBarRows[1], /92%.*!/)
})

// ============================================================================
// F7: Top Bar Layout C (Default 1-Row Static Identity + Bottom Divider Telemetry)
// ============================================================================

test('T1-F7.1 (F7): default Layout C at 145x40 renders 1-row identity, dir/branch, model, and 42% gauge', async t => {
  const gitDir = createTempGitDir('feat/layout-c-wide')
  const { tui } = await setupTuiSession(t, {
    columns: 145,
    rows: 40,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-t1f71',
      title: 'Layout C Wide',
      cwd: gitDir,
      agentPreset: 'yuki',
      projections: {
        contextPressure: { projectedTokens: 53760, contextWindow: 128000 }, // 42%
        modelSelection: {
          lastUsed: { provider: 'anthropic', model: 'carbon-high' },
          next: { provider: 'anthropic', model: 'carbon-high' },
        },
      },
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F7_1_READY' }] } } }],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'F7_1_READY')
  assertFrameBounds(frame.rows.join('\r\n'), 145, 40, 'T1-F7.1')
  const chrome = locateChrome(frame, 'C')
  assert.match(chrome.topBarRows[0], /\u25cf.*Layout C Wide.*#t1f71.*feat\/layout-c-wide/)
  assert.match(chrome.topBarRows[0], /yuki.*carbon-high/)
  assert.match(chrome.topBarRows[0], /ctx 42% [\u2588\u2591]+/)
})

test('T1-F7.2 (F7): Layout C top bar stays 100% static across streaming ticks without spinner/rate/sparkline', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f72',
      title: 'Static Top Row',
      projections: { contextPressure: { projectedTokens: 53760, contextWindow: 128000 } },
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F7_2_READY' }] } } }],
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 110,
      chunks: ['Tick1 ', 'Tick2 ', 'Tick3 ', 'Tick4 ', 'Tick5 ', 'Tick6 ', 'STATIC_DONE'],
    },
  })
  const idleFrame = await waitForReadyScreen(tui, 'F7_2_READY')
  const idleTop = locateChrome(idleFrame, 'C').topBarRows[0]

  const seq0 = tui.getUpdateSeq()
  tui.sendKeys('go static\r')
  const frameA = await tui.waitForScreenFrame(
    f => {
      const div = locateChrome(f, 'C').dividerRow
      return SPIN_RE.test(div) && f.plainRows.join('\n').includes('Tick2')
    },
    { fromSeq: seq0 },
  )
  const frameB = await tui.waitForScreenFrame(
    f => {
      const div = locateChrome(f, 'C').dividerRow
      return SPIN_RE.test(div) && f.plainRows.join('\n').includes('Tick5')
    },
    { fromSeq: frameA.updateSeq },
  )
  const topA = locateChrome(frameA, 'C').topBarRows[0]
  const topB = locateChrome(frameB, 'C').topBarRows[0]
  assert.equal(SPIN_RE.test(topA), false, 'top row never contains spinner')
  assert.equal(/\d+c\/s/.test(topA), false, 'top row never contains c/s rate')
  assert.equal(BRAILLE_RE.test(topA), false, 'top row never contains braille sparkline')
  assert.equal(topA, idleTop, 'top row unchanged from idle to streaming')
  assert.equal(topA, topB, 'top row byte-for-byte identical across streaming frames')
  await waitForReadyScreen(tui, 'STATIC_DONE', { fromSeq: frameB.updateSeq })
})

test('T1-F7.3 (F7): Layout C bottom input divider renders live telemetry on left and compact keyhints on right', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f73',
      title: 'Divider Telemetry',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F7_3_READY' }] } } }],
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 90,
      chunks: ['Delta1 ', 'Delta2 ', 'Delta3 ', 'Delta4 ', 'DIV_DONE'],
    },
  })
  await waitForReadyScreen(tui, 'F7_3_READY')

  const seq = tui.getUpdateSeq()
  tui.sendKeys('go divider\r')
  const frame = await tui.waitForScreenFrame(
    f => {
      const div = locateChrome(f, 'C').dividerRow
      return SPIN_RE.test(div) && /\d+c\/s/.test(div) && BRAILLE_RE.test(div)
    },
    { fromSeq: seq },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F7.3')
  const div = locateChrome(frame, 'C').dividerRow
  assert.match(div, /\d+(?:\.\d+)?(?:ms|s)/)
  assert.match(div, /(?:换行|折叠|分屏|\^O|\^B|Ctrl)/)
  await waitForReadyScreen(tui, 'DIV_DONE', { fromSeq: seq })
})

test('T1-F7.4 (F7): Layout C divider shows /find search label without disturbing top bar and restores on Esc', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f74',
      title: 'Divider Find',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Search needle here' }] } },
        { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Found needle once' }] } } },
      ],
    }],
  })
  const idleFrame = await waitForReadyScreen(tui, 'Found needle once')
  const idleTop = locateChrome(idleFrame, 'C').topBarRows[0]
  assert.match(locateChrome(idleFrame, 'C').dividerRow, /(?:换行|折叠|分屏)/)

  const seqFind = tui.getUpdateSeq()
  tui.sendKeys('/find needle\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('搜索 "needle" · 2 条命中'), { fromSeq: seqFind })

  const seqEsc1 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  const searchFrame = await tui.waitForScreenFrame(
    f => locateChrome(f, 'C').dividerRow.includes('搜索 "needle"'),
    { fromSeq: seqEsc1 },
  )
  assert.equal(locateChrome(searchFrame, 'C').topBarRows[0], idleTop, 'top bar untouched during /find')

  const seqEsc2 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  const restoredFrame = await tui.waitForScreenFrame(
    f => !locateChrome(f, 'C').dividerRow.includes('搜索 "needle"'),
    { fromSeq: seqEsc2 },
  )
  assert.match(locateChrome(restoredFrame, 'C').dividerRow, /(?:换行|折叠|分屏)/)
})

test('T1-F7.5 (F7): Layout C at 80x24 compacts top bar and divider telemetry within 80 columns', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    sessions: [{
      sessionId: 'session-t1f75',
      title: 'Layout C Narrow 80',
      projections: { contextPressure: { projectedTokens: 53760, contextWindow: 128000 } }, // 42%
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F7_5_READY' }] } } }],
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 85,
      chunks: ['NarrowC1 ', 'NarrowC2 ', 'NarrowC3 ', 'NC_DONE'],
    },
  })
  await waitForReadyScreen(tui, 'F7_5_READY')

  const seq = tui.getUpdateSeq()
  tui.sendKeys('go narrow c\r')
  const frame = await tui.waitForScreenFrame(
    f => {
      const div = locateChrome(f, 'C').dividerRow
      return SPIN_RE.test(div) && /\d+c\/s/.test(div)
    },
    { fromSeq: seq },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 80, 24, 'T1-F7.5')
  const chrome = locateChrome(frame, 'C')
  assert.ok(chrome.topBarRows[0].includes('42%'))
  assert.equal(visibleWidth(chrome.topBarRows[0]), 80)
  assert.equal(visibleWidth(chrome.dividerRow), 80)
  await waitForReadyScreen(tui, 'NC_DONE', { fromSeq: seq })
})

// ============================================================================
// F8: Visibility Toggles (showSessionId, showBranch, showSparkline) & CJK Width
// ============================================================================

test('T1-F8.1 (F8): showSessionId config and /layout id off|on toggle #ID in Layouts C and B', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'showSessionId = false\n',
    sessions: [{
      sessionId: 'session-t1f81',
      title: 'Toggle ID',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F8_1_READY' }] } } }],
    }],
  })
  const f1 = await waitForReadyScreen(tui, 'F8_1_READY')
  assert.equal(locateChrome(f1, 'C').topBarRows[0].includes('#t1f81'), false, 'config showSessionId=false hides #ID')

  const seqOn = tui.getUpdateSeq()
  tui.sendKeys('/layout id on\r')
  const f2 = await tui.waitForScreenFrame(
    f => locateChrome(f, 'C').topBarRows[0].includes('#t1f81'),
    { fromSeq: seqOn },
  )
  assert.ok(f2)

  const seqB = tui.getUpdateSeq()
  tui.sendKeys('/layout B\r')
  await tui.waitForScreenFrame(f => locateChrome(f, 'B').topBarRows[0].includes('#t1f81'), { fromSeq: seqB })

  const seqOffB = tui.getUpdateSeq()
  tui.sendKeys('/layout id off\r')
  const f3 = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('顶栏短 ID：关') && !locateChrome(f, 'B').topBarRows[0].includes('#t1f81'),
    { fromSeq: seqOffB },
  )
  assert.ok(f3)
})

test('T1-F8.2 (F8): showBranch config and /layout branch off|on toggle directory/branch in top bar', async t => {
  const gitDir = createTempGitDir('feat/branch-toggle')
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'showBranch = false\n',
    cwd: gitDir,
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-t1f82',
      title: 'Toggle Branch',
      cwd: gitDir,
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F8_2_READY' }] } } }],
    }],
  })
  const f1 = await waitForReadyScreen(tui, 'F8_2_READY')
  assert.equal(locateChrome(f1, 'C').topBarRows[0].includes('feat/branch-toggle'), false)

  const seqOn = tui.getUpdateSeq()
  tui.sendKeys('/layout branch on\r')
  const f2 = await tui.waitForScreenFrame(
    f => locateChrome(f, 'C').topBarRows[0].includes('feat/branch-toggle'),
    { fromSeq: seqOn },
  )
  assert.ok(f2)

  const seqOff = tui.getUpdateSeq()
  tui.sendKeys('/layout branch off\r')
  const f3 = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('顶栏目录/分支：关') && !locateChrome(f, 'C').topBarRows[0].includes('feat/branch-toggle'),
    { fromSeq: seqOff },
  )
  assert.ok(f3)
})

test('T1-F8.3 (F8): showSparkline config and /layout spark off|on toggle braille sparkline during streaming', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'showSparkline = false\n',
    sessions: [{
      sessionId: 'session-t1f83',
      title: 'Toggle Spark',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F8_3_READY' }] } } }],
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 95,
      chunks: ['Sp1 ', 'Sp2 ', 'Sp3 ', 'Sp4 ', 'Sp5 ', 'SPARK_DONE'],
    },
  })
  await waitForReadyScreen(tui, 'F8_3_READY')

  const seq1 = tui.getUpdateSeq()
  tui.sendKeys('stream no spark\r')
  const fNoSpark = await tui.waitForScreenFrame(
    f => {
      const div = locateChrome(f, 'C').dividerRow
      return SPIN_RE.test(div) && /\d+c\/s/.test(div)
    },
    { fromSeq: seq1 },
  )
  assert.equal(BRAILLE_RE.test(locateChrome(fNoSpark, 'C').dividerRow), false, 'braille absent when showSparkline=false')
  await waitForReadyScreen(tui, 'SPARK_DONE', { fromSeq: seq1 })

  const seqOn = tui.getUpdateSeq()
  tui.sendKeys('/layout spark on\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('速率微图：开'), { fromSeq: seqOn })

  const seq2 = tui.getUpdateSeq()
  tui.sendKeys('stream with spark\r')
  const fSpark = await tui.waitForScreenFrame(
    f => {
      const div = locateChrome(f, 'C').dividerRow
      return SPIN_RE.test(div) && BRAILLE_RE.test(div)
    },
    { fromSeq: seq2 },
  )
  assert.ok(fSpark)
  await waitForReadyScreen(tui, 'SPARK_DONE', { fromSeq: seq2 })
})

test('T1-F8.4 (F8): CJK title, CJK git cwd, and CJK branch maintain exact bounds and symbol safety at 80x24 and 120x35', async t => {
  const baseTmp = makeTempDir(null, 'dsh-e2e-cjk-')
  const cjkDir = path.join(baseTmp, '中文目录')
  try {
    fs.mkdirSync(cjkDir, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: cjkDir, stdio: 'ignore' })
    execFileSync('git', ['checkout', '-q', '-b', 'feat/中文分支'], { cwd: cjkDir, stdio: 'ignore' })
  } catch (err) {
    fs.rmSync(baseTmp, { recursive: true, force: true })
    throw err
  }

  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    cwd: cjkDir,
    cleanupDirs: [baseTmp],
    sessions: [{
      sessionId: 'session-t1f84',
      title: '中文会话标题排查',
      cwd: cjkDir,
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F8_4_READY' }] } } }],
    }],
  })
  const f80 = await waitForReadyScreen(tui, 'F8_4_READY')
  assertFrameBounds(f80.rows.join('\r\n'), 80, 24, 'T1-F8.4-80')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'T1-F8.4-80' })

  const seq120 = tui.getUpdateSeq()
  tui.resize(120, 35)
  const f120 = await tui.waitForScreenFrame(
    f => {
      const top = locateChrome(f, 'C').topBarRows[0] ?? ''
      return f.columns === 120 && visibleWidth(top) === 120 && top.includes('ctx') && top.includes('#t1f84')
    },
    { fromSeq: seq120 },
  )
  assertFrameBounds(f120.rows.join('\r\n'), 120, 35, 'T1-F8.4-120')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'T1-F8.4-120' })
  assert.ok(locateChrome(f120, 'C').topBarRows[0].includes('feat/中文分支'))
})

test('T1-F8.5 (F8): interactive /layout menu checkboxes toggle id, branch, and spark immediately', async t => {
  const gitDir = createTempGitDir('feat/menu-toggles')
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-t1f85',
      title: 'Menu Checkboxes',
      cwd: gitDir,
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F8_5_READY' }] } } }],
    }],
  })
  await waitForReadyScreen(tui, 'F8_5_READY')

  // Open /layout menu -> verify ☑ on id, branch, spark -> toggle id (row index 2)
  const seqMenu1 = tui.getUpdateSeq()
  tui.sendKeys('/layout\r')
  const m1 = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return /\u2611\uFE0E?\s+id/.test(joined) && /\u2611\uFE0E?\s+branch/.test(joined) && /\u2611\uFE0E?\s+spark/.test(joined)
    },
    { fromSeq: seqMenu1 },
  )
  assert.ok(m1)

  const seqToggleId = tui.getUpdateSeq()
  tui.sendKeys('\x1b[B\x1b[B\r') // Move to row 2 (id) and toggle
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('顶栏短 ID：关') && !locateChrome(f, 'C').topBarRows[0].includes('#t1f85'),
    { fromSeq: seqToggleId },
  )

  // Reopen /layout -> verify ☐ on id, then toggle branch (row index 3)
  const seqMenu2 = tui.getUpdateSeq()
  tui.sendKeys('/layout\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('\u2610 id'), { fromSeq: seqMenu2 })

  const seqToggleBranch = tui.getUpdateSeq()
  tui.sendKeys('\x1b[B\x1b[B\x1b[B\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('顶栏目录/分支：关') && !locateChrome(f, 'C').topBarRows[0].includes('feat/menu-toggles'),
    { fromSeq: seqToggleBranch },
  )
})

// ============================================================================
// F9: Split-Pane Headers, Focused Identity & No Per-Pane Bottom ctx%
// ============================================================================

test('T1-F9.1 (F9): vertical split shows focused pane in global top bar and independent pane headers with zero per-pane bottom bar', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 'session-f91a', 'session-f91b'],
    sessions: [
      {
        sessionId: 'session-f91a',
        title: 'Left Focus',
        projections: { contextPressure: { projectedTokens: 64000, contextWindow: 128000 } }, // 50%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'LEFT_BODY' }] } } }],
      },
      {
        sessionId: 'session-f91b',
        title: 'Right Idle',
        projections: { contextPressure: { projectedTokens: 115200, contextWindow: 128000 } }, // 90%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'RIGHT_BODY' }] } } }],
      },
    ],
  })
  const frame = await waitForReadyScreen(tui, 'RIGHT_BODY')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F9.1')
  const chrome = locateChrome(frame, 'C')
  assert.ok(chrome.topBarRows[0].includes('50%'), 'global top bar shows focused s1 50%')
  assert.equal(chrome.topBarRows[0].includes('90%'), false, 'global top bar does not show unfocused s2 90%')

  const headerRow = frame.plainRows.find(r => r.includes('Left Focus') && r.includes('Right Idle'))
  assert.ok(headerRow, 'both split pane headers rendered on same row')
  assert.match(headerRow, /\u25cf.*#f91a.*Left Focus.*\[焦点\]/)
  assert.match(headerRow, /\u25cb.*#f91b.*Right Idle.*空闲/)
  const bodyJoined = chrome.bodyRows.join('\n')
  assert.equal(/ctx\s+\d+%/.test(bodyJoined), false, 'zero per-pane bottom ctx% status bars')
})

test('T1-F9.2 (F9): horizontal split renders global top bar plus stacked pane headers within bounds', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 32,
    configToml: 'orientation = "horizontal"\n',
    args: ['open', 'session-f92a', 'session-f92b'],
    sessions: [
      {
        sessionId: 'session-f92a',
        title: 'Top Pane',
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'TOP_STACK_BODY' }] } } }],
      },
      {
        sessionId: 'session-f92b',
        title: 'Bottom Pane',
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'BOT_STACK_BODY' }] } } }],
      },
    ],
  })
  const frame = await tui.waitForScreenFrame(f => {
    const text = f.plainRows.join('\n')
    return text.includes('TOP_STACK_BODY') && text.includes('BOT_STACK_BODY') && text.includes('Top Pane') && text.includes('Bottom Pane')
  })
  assertFrameBounds(frame.rows.join('\r\n'), 100, 32, 'T1-F9.2')
  // 只匹配「窗格头」，不能退回 `r.includes('#f92a') && r.includes('Top Pane')` 这种宽松匹配：
  // 全局顶栏那行同样带聚焦会话的 ●、#f92a 和标题（终端够宽时标题不截断，
  // 见 120/140 列下顶栏 "● Top Pane #f92a · projects/..."），宽松匹配会先命中顶栏；
  // 而顶栏没有 [焦点]，下面的断言就会把一个正确渲染报成缺陷。
  // 窗格头的形状是 `│● #f92a · Top Pane [焦点]`：行内标记符紧跟会话 id，用这一点区分两者。
  const paneHeaderRe = id => new RegExp(`[●○]\\s+#${id}\\b`)
  const topPaneHdrIdx = frame.plainRows.findIndex(r => paneHeaderRe('f92a').test(r))
  const botPaneHdrIdx = frame.plainRows.findIndex(r => paneHeaderRe('f92b').test(r))
  assert.ok(topPaneHdrIdx > 0 && botPaneHdrIdx > topPaneHdrIdx, 'stacked pane headers appear in vertical order')
  assert.ok(frame.plainRows[topPaneHdrIdx].includes('[焦点]'), 'focused top pane header carries [焦点]')
})

test('T1-F9.3 (F9): Ctrl+B w switches focus, moves [焦点] and ●, and updates global top bar context', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 'session-f93a', 'session-f93b'],
    sessions: [
      {
        sessionId: 'session-f93a',
        title: 'Pane A',
        projections: { contextPressure: { projectedTokens: 64000, contextWindow: 128000 } }, // 50%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PANE_A_READY' }] } } }],
      },
      {
        sessionId: 'session-f93b',
        title: 'Pane B',
        projections: { contextPressure: { projectedTokens: 115200, contextWindow: 128000 } }, // 90%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PANE_B_READY' }] } } }],
      },
    ],
  })
  const f1 = await waitForReadyScreen(tui, 'PANE_B_READY')
  assert.ok(locateChrome(f1, 'C').topBarRows[0].includes('50%'))

  const seqSwitch = tui.getUpdateSeq()
  tui.sendKeys('\x02w')
  const f2 = await tui.waitForScreenFrame(
    f => {
      const top = locateChrome(f, 'C').topBarRows[0]
      const hdr = f.plainRows.find(r => r.includes('Pane A') && r.includes('Pane B')) ?? ''
      return top.includes('90%') && /\u25cf.*#f93b.*Pane B.*\[焦点\]/.test(hdr)
    },
    { fromSeq: seqSwitch },
  )
  assertFrameBounds(f2.rows.join('\r\n'), 120, 35, 'T1-F9.3')
})

test('T1-F9.4 (F9): unfocused pane running turn updates its header spinner independently of focused idle pane', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 'session-f94a', 'session-f94b'],
    sessions: [
      {
        sessionId: 'session-f94a',
        title: 'Focused Idle',
        projections: { contextPressure: { projectedTokens: 32000, contextWindow: 128000 } }, // 25%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PANE_94A' }] } } }],
      },
      {
        sessionId: 'session-f94b',
        title: 'Unfocused Active',
        projections: { contextPressure: { projectedTokens: 89600, contextWindow: 128000 } }, // 70%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PANE_94B' }] } } }],
      },
    ],
  })
  await waitForReadyScreen(tui, 'PANE_94B')

  const seqRun = tui.getUpdateSeq()
  host.emitSessionFrame('session-f94b', {
    type: 'event',
    event: { type: 'turn/start', data: { requestId: 'r94', prompt: 'bg' } },
  })
  const fActive = await tui.waitForScreenFrame(
    f => {
      const hdr = f.plainRows.find(r => r.includes('Focused Idle') && r.includes('Unfocused Active')) ?? ''
      const parts = hdr.split(' │ ')
      return parts.length >= 2 && /空闲/.test(parts[0]) && SPIN_RE.test(parts[1])
    },
    { fromSeq: seqRun },
  )
  assert.ok(locateChrome(fActive, 'C').topBarRows[0].includes('25%'))

  const seqFocus = tui.getUpdateSeq()
  tui.sendKeys('\x02w')
  const fSwitched = await tui.waitForScreenFrame(
    f => locateChrome(f, 'C').topBarRows[0].includes('70%'),
    { fromSeq: seqFocus },
  )
  assertFrameBounds(fSwitched.rows.join('\r\n'), 120, 35, 'T1-F9.4')
})

test('T1-F9.5 (F9): SGR mouse click on pane 2 body switches focus accurately in both Layout C and Layout B', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 'session-f95a', 'session-f95b'],
    sessions: [
      {
        sessionId: 'session-f95a',
        title: 'Mouse Left',
        projections: { contextPressure: { projectedTokens: 38400, contextWindow: 128000 } }, // 30%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'MOUSE_LEFT' }] } } }],
      },
      {
        sessionId: 'session-f95b',
        title: 'Mouse Right',
        projections: { contextPressure: { projectedTokens: 102400, contextWindow: 128000 } }, // 80%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'MOUSE_RIGHT' }] } } }],
      },
    ],
  })
  await waitForReadyScreen(tui, 'MOUSE_RIGHT')

  // Click pane 2 body in Layout C
  const seqCClick = tui.getUpdateSeq()
  tui.sendKeys('\x1b[<0;90;10M')
  await tui.waitForScreenFrame(
    f => locateChrome(f, 'C').topBarRows[0].includes('80%') && /\u25cf.*#f95b.*\[焦点\]/.test(f.plainRows.join('\n')),
    { fromSeq: seqCClick },
  )

  // Switch back to pane 1, then switch to Layout B and click pane 2 body again
  const seqBack = tui.getUpdateSeq()
  tui.sendKeys('\x1b[<0;20;10M')
  await tui.waitForScreenFrame(f => locateChrome(f, 'C').topBarRows[0].includes('30%'), { fromSeq: seqBack })

  const seqLayoutB = tui.getUpdateSeq()
  tui.sendKeys('/layout B\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换顶栏布局：B'), { fromSeq: seqLayoutB })

  const seqBClick = tui.getUpdateSeq()
  tui.sendKeys('\x1b[<0;90;10M')
  const fBClick = await tui.waitForScreenFrame(
    f => locateChrome(f, 'B').topBarRows[1].includes('80%') && /\u25cf.*#f95b.*\[焦点\]/.test(f.plainRows.join('\n')),
    { fromSeq: seqBClick },
  )
  assertFrameBounds(fBClick.rows.join('\r\n'), 120, 35, 'T1-F9.5')
})

// ============================================================================
// F10: Modal Approval Dimming Overlay & Draft-Aware Alt+Y/Alt+N Hints
// ============================================================================

test('T1-F10.1 (F10): modal approval dims transcript rows while keeping card, top bar, divider, and input bright', async t => {
  requireE2eM1SgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f101',
      title: 'Modal Dimming',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'DIM_USER_MARKER' }] } },
        { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '**DIM_ASSIST_MARKER**' }] } } },
      ],
    }],
  })
  const brightFrame = await waitForReadyScreen(tui, 'DIM_ASSIST_MARKER')
  const brightTopRaw = brightFrame.rows[locateChrome(brightFrame, 'C').topStart]
  const brightAssistRaw = brightFrame.rows.find(r => stripAnsi(r).includes('DIM_ASSIST_MARKER'))
  assert.ok(brightAssistRaw, 'bright transcript row located')

  const seqModal = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 'session-t1f101',
    event: 'approval/request',
    request: {
      toolName: 'run_command',
      callId: 'call_9821',
      reason: 'git push origin feat/bottom-status-bar',
    },
  })
  const modalFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('[授权] run_command') && f.plainRows.join('\n').includes('#call_9821'),
    { fromSeq: seqModal },
  )
  assertFrameBounds(modalFrame.rows.join('\r\n'), 120, 35, 'T1-F10.1')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'T1-F10.1' })

  const dimAssistRaw = modalFrame.rows.find(r => stripAnsi(r).includes('DIM_ASSIST_MARKER'))
  assert.ok(dimAssistRaw, 'dimmed transcript row still visible above modal')
  assert.equal(
    assertions.hasDimSgrOrDarkenedRgb(dimAssistRaw, brightAssistRaw),
    true,
    'transcript row must be dimmed under modal approval',
  )
  const modalTopRaw = modalFrame.rows[locateChrome(modalFrame, 'C').topStart]
  assert.equal(
    assertions.hasDimSgrOrDarkenedRgb(modalTopRaw, brightTopRaw),
    false,
    'top bar must remain bright during modal',
  )
  const cardRaw = modalFrame.rows.find(r => stripAnsi(r).includes('[授权] run_command'))
  assert.ok(cardRaw && assertions.hasAnySgrColor(cardRaw), 'approval card stays bright and styled')
})

test('T1-F10.2 (F10): empty composer shows y/n/Esc hints and y settles pendingOnPrompt turn', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f102',
      title: 'Empty Composer Approval',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F10_2_READY' }] } } }],
    }],
    behavior: {
      turnDelayMs: 10,
      chunkDelayMs: 10,
      pendingOnPrompt: {
        event: 'approval/request',
        request: { toolName: 'run_command', callId: 'call_empty', reason: 'Run verification' },
      },
      chunks: ['APPROVED_TURN_DONE'],
    },
  })
  await waitForReadyScreen(tui, 'F10_2_READY')

  const seqPrompt = tui.getUpdateSeq()
  tui.sendKeys('run check\r')
  const modalFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('y 允许一次') && f.plainRows.join('\n').includes('n 拒绝'),
    { fromSeq: seqPrompt },
  )
  assert.ok(modalFrame.plainRows.join('\n').includes('Esc 转交'))

  const seqApprove = tui.getUpdateSeq()
  tui.sendKeys('y')
  const doneFrame = await waitForReadyScreen(tui, 'APPROVED_TURN_DONE', { fromSeq: seqApprove })
  assert.equal(doneFrame.plainRows.join('\n').includes('[授权]'), false, 'approval card dismissed after y')
})

test('T1-F10.3 (F10): non-empty draft switches card to Alt+Y/Alt+N hints and preserves draft after Alt+Y', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f103',
      title: 'Draft Approval',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F10_3_READY' }] } } }],
    }],
  })
  await waitForReadyScreen(tui, 'F10_3_READY')

  const seqDraft = tui.getUpdateSeq()
  tui.sendKeys('keep my draft')
  await tui.waitForScreenFrame(f => locateChrome(f, 'C').inputRows.some(r => r.includes('keep my draft')), { fromSeq: seqDraft })

  const seqModal = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 'session-t1f103',
    event: 'approval/request',
    request: { toolName: 'run_command', callId: 'call_draft', reason: 'Approve while drafting' },
  })
  const modalFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Alt+Y 允许一次') && f.plainRows.join('\n').includes('Alt+N 拒绝'),
    { fromSeq: seqModal },
  )
  assert.ok(locateChrome(modalFrame, 'C').inputRows.some(r => r.includes('keep my draft')), 'draft remains visible in composer')

  const seqAltY = tui.getUpdateSeq()
  tui.sendKeys('\x1by')
  const settledFrame = await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('Alt+Y 允许一次') && locateChrome(f, 'C').inputRows.some(r => r.includes('keep my draft')),
    { fromSeq: seqAltY },
  )
  assertFrameBounds(settledFrame.rows.join('\r\n'), 120, 35, 'T1-F10.3')
})

test('T1-F10.4 (F10): modal approval renders cleanly and keeps top bar bright in both Layout B and Layout C', async t => {
  requireE2eM1SgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\n',
    sessions: [{
      sessionId: 'session-t1f104',
      title: 'Modal Layout B/C',
      events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'MODAL_BC_TRANSCRIPT' }] } } }],
    }],
  })
  const brightB = await waitForReadyScreen(tui, 'MODAL_BC_TRANSCRIPT')
  const brightBTop1 = brightB.rows[1]
  const brightBTop2 = brightB.rows[2]

  const seqM1 = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 'session-t1f104',
    event: 'approval/request',
    request: { toolName: 'edit_file', callId: 'call_b', reason: 'Modify file in B' },
  })
  const modalB = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('[授权] edit_file'),
    { fromSeq: seqM1 },
  )
  assertFrameBounds(modalB.rows.join('\r\n'), 120, 35, 'T1-F10.4-B')
  assert.equal(assertions.hasDimSgrOrDarkenedRgb(modalB.rows[1], brightBTop1), false, 'Layout B row 1 stays bright')
  assert.equal(assertions.hasDimSgrOrDarkenedRgb(modalB.rows[2], brightBTop2), false, 'Layout B row 2 stays bright')

  const seqDismiss1 = tui.getUpdateSeq()
  tui.sendKeys('y')
  await tui.waitForScreenFrame(f => !f.plainRows.join('\n').includes('[授权] edit_file'), { fromSeq: seqDismiss1 })

  const seqC = tui.getUpdateSeq()
  tui.sendKeys('/layout C\r')
  const brightC = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('已切换顶栏布局：C'), { fromSeq: seqC })
  const brightCTop = brightC.rows[1]

  const seqM2 = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 'session-t1f104',
    event: 'approval/request',
    request: { toolName: 'bash', callId: 'call_c', reason: 'Run command in C' },
  })
  const modalC = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('[授权] bash'),
    { fromSeq: seqM2 },
  )
  assertFrameBounds(modalC.rows.join('\r\n'), 120, 35, 'T1-F10.4-C')
  assert.equal(assertions.hasDimSgrOrDarkenedRgb(modalC.rows[1], brightCTop), false, 'Layout C top bar stays bright')
})

test('T1-F10.5 (F10): split-pane modal approval shows pane badge, dims transcript, and restores brightness on reject', async t => {
  requireE2eM1SgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 'session-f105a', 'session-f105b'],
    sessions: [
      {
        sessionId: 'session-f105a',
        title: 'Split Modal 1',
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'SPLIT_BRIGHT_ROW' }] } } }],
      },
      {
        sessionId: 'session-f105b',
        title: 'Split Modal 2',
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'SPLIT_OTHER_ROW' }] } } }],
      },
    ],
  })
  const before = await waitForReadyScreen(tui, 'SPLIT_OTHER_ROW')
  const brightRow = before.rows.find(r => stripAnsi(r).includes('SPLIT_BRIGHT_ROW'))

  const seqM = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 'session-f105a',
    event: 'approval/request',
    request: { toolName: 'run_command', callId: 'call_sp', reason: 'Confirm in pane 1' },
  })
  const during = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('窗格 1/2') && f.plainRows.join('\n').includes('[授权] run_command'),
    { fromSeq: seqM },
  )
  const dimRow = during.rows.find(r => stripAnsi(r).includes('SPLIT_BRIGHT_ROW'))
  assert.ok(dimRow && assertions.hasDimSgrOrDarkenedRgb(dimRow, brightRow), 'split transcript dimmed during modal')

  const seqReject = tui.getUpdateSeq()
  tui.sendKeys('n')
  const after = await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('[授权] run_command'),
    { fromSeq: seqReject },
  )
  const restoredRow = after.rows.find(r => stripAnsi(r).includes('SPLIT_BRIGHT_ROW'))
  assert.ok(restoredRow)
  assert.equal(assertions.hasDimSgrOrDarkenedRgb(restoredRow, brightRow), false, 'brightness restored after reject')
})

// ============================================================================
// F11: Process Style 1 (2-Col Slot + ▏ Rail, Right Metrics, No /details Spam)
// ============================================================================

test('T1-F11.1 (F11): Style 1 renders unified left rail, 2-col status slots, and edit +N -M across all event types', async t => {
  const t0 = Date.now() - 4000
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 'session-t1f111',
      title: 'Style 1 All Events',
      events: [
        ...makeRichProcessEvents(t0),
        { seq: 7, time: t0 + 500, type: 'tool/call', data: { callId: 'c-bash', name: 'bash', arguments: JSON.stringify({ command: 'npm test' }) } },
        { seq: 8, time: t0 + 600, type: 'tool/ptc-dispatch', data: { name: 'grep_search', arguments: { pattern: 'handleKey' }, isError: false, content: '2 hits' } },
        { seq: 9, time: t0 + 700, type: 'job/registered', data: { jobId: 'j1', kind: 'shell', label: 'npm test' } },
        { seq: 10, time: t0 + 800, type: 'subagent/start', data: { subagentId: 'a1', name: 'protocol-auditor', task: '核验 Kitty 序列' } },
      ],
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('read_file') && joined.includes('edit_file') && joined.includes('protocol-auditor')
    },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F11.1')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'T1-F11.1' })
  const joined = frame.plainRows.join('\n')
  assert.match(joined, /\u258f\s+\u2726\uFE0E?/, 'Style 1 thinking slot')
  assert.match(joined, /\u258f\s+\u2713/, 'Style 1 success slot')
  assert.match(joined, /\u258f\s+[\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f]/, 'Style 1 running spinner slot')
  assert.match(joined, /edit_file.*\+1\s+-1/, 'Style 1 edit shows +1 -1')
})

test('T1-F11.2 (F11): Style 1 right-aligns line count and elapsed time and removes /details toolResult summary spam', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 'session-t1f112',
      title: 'Style 1 No Spam',
      events: makeRichProcessEvents(),
    }],
  })
  const frame = await waitForReadyScreen(tui, 'read_file')
  const joined = frame.plainRows.join('\n')
  assert.match(joined, /42 lines\s+\u00b7\s+118ms/, 'Style 1 right-aligned 42 lines · 118ms')
  assert.equal(joined.includes('/details toolResult summary 展开'), false, 'must remove /details toolResult summary 展开 spam')
  assert.equal(joined.includes('结果已折叠'), false, 'must remove 结果已折叠 spam')
})

test('T1-F11.3 (F11): Style 1 thinking block shows line summary and expands/collapses along left rail via /details reasoning', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 'session-t1f113',
      title: 'Style 1 Thinking Toggle',
      events: makeRichProcessEvents(),
    }],
  })
  const summaryFrame = await waitForReadyScreen(tui, '12 行')
  assert.equal(summaryFrame.plainRows.join('\n').includes('Reasoning line 12'), false, 'collapsed thinking hides line 12')

  const seqFull = tui.getUpdateSeq()
  tui.sendKeys('/details reasoning full\r')
  const fullFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Reasoning line 12') && f.plainRows.join('\n').includes('收起'),
    { fromSeq: seqFull },
  )
  assert.ok(fullFrame.plainRows.some(r => r.includes('\u258f') && r.includes('Reasoning line 12')), 'expanded reasoning uses left rail')

  const seqSum = tui.getUpdateSeq()
  tui.sendKeys('/details reasoning summary\r')
  const backFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('12 行') && !f.plainRows.join('\n').includes('Reasoning line 12'),
    { fromSeq: seqSum },
  )
  assertFrameBounds(backFrame.rows.join('\r\n'), 120, 35, 'T1-F11.3')
})

test('T1-F11.4 (F11): Style 1 transitions live pending tool, job, and subagent from spinner to ✓ on settlement', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 'session-t1f114',
      title: 'Style 1 Live Settle',
      events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Run live jobs' }] } }],
    }],
  })
  await waitForReadyScreen(tui, 'Run live jobs')

  const seqStart = tui.getUpdateSeq()
  const now = Date.now()
  host.emitSessionFrame('session-t1f114', {
    type: 'event',
    event: { seq: 2, time: now, type: 'tool/call', data: { callId: 'c-live', name: 'bash', arguments: JSON.stringify({ command: 'echo hi' }) } },
  })
  host.emitSessionFrame('session-t1f114', {
    type: 'event',
    event: { seq: 3, time: now + 10, type: 'job/registered', data: { jobId: 'j-live', kind: 'shell', label: 'build' } },
  })
  host.emitSessionFrame('session-t1f114', {
    type: 'event',
    event: { seq: 4, time: now + 20, type: 'subagent/start', data: { subagentId: 'a-live', name: 'verifier' } },
  })

  const runningFrame = await tui.waitForScreenFrame(
    f => {
      const rows = f.plainRows
      const rBash = rows.find(r => r.includes('bash') && r.includes('echo hi')) ?? ''
      const rJob = rows.find(r => r.includes('build')) ?? ''
      const rAgent = rows.find(r => r.includes('verifier')) ?? ''
      return SPIN_RE.test(rBash) && SPIN_RE.test(rJob) && SPIN_RE.test(rAgent)
    },
    { fromSeq: seqStart },
  )
  assert.ok(runningFrame)

  const seqEnd = tui.getUpdateSeq()
  host.emitSessionFrame('session-t1f114', {
    type: 'event',
    event: { seq: 5, time: now + 120, type: 'tool/result', data: { message: { toolCallId: 'c-live', isError: false, content: [{ type: 'text', text: 'hi' }] } } },
  })
  host.emitSessionFrame('session-t1f114', {
    type: 'event',
    event: { seq: 6, time: now + 150, type: 'job/settled', data: { jobId: 'j-live', kind: 'shell', label: 'build', status: 'completed' } },
  })
  host.emitSessionFrame('session-t1f114', {
    type: 'event',
    event: { seq: 7, time: now + 180, type: 'subagent/end', data: { subagentId: 'a-live', name: 'verifier' } },
  })

  const settledFrame = await tui.waitForScreenFrame(
    f => {
      const rows = f.plainRows
      const rBash = rows.find(r => r.includes('bash') && r.includes('echo hi')) ?? ''
      const rJob = rows.find(r => r.includes('build')) ?? ''
      const rAgent = rows.find(r => r.includes('verifier')) ?? ''
      return rBash.includes('\u2713') && rJob.includes('\u2713') && rAgent.includes('\u2713')
    },
    { fromSeq: seqEnd },
  )
  assertFrameBounds(settledFrame.rows.join('\r\n'), 120, 35, 'T1-F11.4')
})

test('T1-F11.5 (F11): Style 1 renders ⚖︎ for approval and ✖︎ for error with left rail and symbol safety', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 'session-t1f115',
      title: 'Style 1 Approval & Error',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Run approvals and error' }] } },
        { seq: 2, type: 'approval/asked', data: { id: 'ap-1', toolName: 'run_command', reason: 'Need consent' } },
        { seq: 3, type: 'approval/asked', data: { id: 'ap-2', toolName: 'write_file', reason: 'Denied write' } },
        { seq: 4, type: 'approval/decided', data: { id: 'ap-2', outcome: 'rejected' } },
        { seq: 5, type: 'turn/error', data: { message: 'Process exited with code 1' } },
      ],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'Process exited with code 1')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F11.5')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'T1-F11.5' })
  const joined = frame.plainRows.join('\n')
  assert.match(joined, /\u258f\s+\u2696\uFE0E/)
  assert.match(joined, /\u258f\s+\u2716\uFE0E/)
})

// ============================================================================
// F12: Process Style 2 (Default Aggregated ├─/╰─ Tree, Auto-Collapse & Toggle)
// ============================================================================

test('T1-F12.1 (F12): Style 2 thinking renders collapsible header with duration/lines and left rail when expanded', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f121',
      title: 'Style 2 Thinking',
      events: [
        {
          seq: 1,
          type: 'assistant/message',
          data: {
            reasoningDurationMs: 1400,
            message: {
              role: 'assistant',
              content: [{
                type: 'reasoning',
                durationMs: 1400,
                text: Array.from({ length: 12 }, (_, i) => `Step ${i + 1}: trace route`).join('\n'),
              }],
            },
          },
        },
      ],
    }],
  })
  const collapsed = await waitForReadyScreen(tui, '思考完成')
  const hdr = collapsed.plainRows.find(r => r.includes('思考完成')) ?? ''
  assert.match(hdr, /\u25b8\s+\u2726\uFE0E?\s+思考完成/)
  assert.match(hdr, /1\.4s\s+\u00b7\s+12 行/)
  assert.equal(collapsed.plainRows.join('\n').includes('Step 12: trace route'), false)

  const seqFull = tui.getUpdateSeq()
  tui.sendKeys('/details reasoning full\r')
  const expanded = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Step 12: trace route'),
    { fromSeq: seqFull },
  )
  assert.match(expanded.plainRows.find(r => r.includes('思考完成')) ?? '', /\u25be\s+\u2726\uFE0E?/)
  assert.ok(expanded.plainRows.some(r => /\u2502/.test(r) && r.includes('Step 12: trace route')))
})

test('T1-F12.2 (F12): Style 2 aggregates active mixed steps into expanded ├─/╰─ tree with live counts', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f122',
      title: 'Style 2 Active Tree',
      events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Run toolchain' }] } }],
    }],
  })
  await waitForReadyScreen(tui, 'Run toolchain')

  const seq = tui.getUpdateSeq()
  const now = Date.now()
  host.emitSessionFrame('session-t1f122', {
    type: 'event',
    event: { seq: 2, time: now, type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: JSON.stringify({ file_path: 'src/ui/keymap.mjs' }) } },
  })
  host.emitSessionFrame('session-t1f122', {
    type: 'event',
    event: { seq: 3, time: now + 50, type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
  })
  host.emitSessionFrame('session-t1f122', {
    type: 'event',
    event: { seq: 4, time: now + 60, type: 'tool/ptc-dispatch', data: { name: 'grep_search', arguments: { pattern: 'CSI' }, isError: false, content: 'ok' } },
  })
  host.emitSessionFrame('session-t1f122', {
    type: 'event',
    event: { seq: 5, time: now + 80, type: 'job/registered', data: { jobId: 'j1', kind: 'shell', label: 'npm test' } },
  })
  host.emitSessionFrame('session-t1f122', {
    type: 'event',
    event: { seq: 6, time: now + 90, type: 'subagent/start', data: { subagentId: 'a1', name: 'protocol-auditor' } },
  })

  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      const bodyText = locateChrome(f, 'C').bodyRows.join('\n')
      return joined.includes('正在执行工具链') && joined.includes('2 已完成') && joined.includes('2 进行中') && bodyText.includes('\u251c\u2500') && bodyText.includes('\u2570\u2500')
    },
    { fromSeq: seq },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F12.2')
  const hdr = frame.plainRows.find(r => r.includes('正在执行工具链')) ?? ''
  assert.match(hdr, /\u25be/)
  assert.match(hdr, SPIN_RE)
})

test('T1-F12.3 (F12): Style 2 tree auto-collapses to 1-line summary once all steps settle', async t => {
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f123',
      title: 'Style 2 Auto Collapse',
      events: [{ seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Auto collapse test' }] } }],
    }],
  })
  await waitForReadyScreen(tui, 'Auto collapse test')

  const now = Date.now()
  const seqActive = tui.getUpdateSeq()
  host.emitSessionFrame('session-t1f123', {
    type: 'event',
    event: { seq: 2, time: now, type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: JSON.stringify({ file_path: 'a.mjs' }) } },
  })
  host.emitSessionFrame('session-t1f123', {
    type: 'event',
    event: { seq: 3, time: now + 40, type: 'job/registered', data: { jobId: 'j1', kind: 'shell', label: 'test' } },
  })
  await tui.waitForScreenFrame(f => locateChrome(f, 'C').bodyRows.join('\n').includes('\u2570\u2500'), { fromSeq: seqActive })

  const seqSettle = tui.getUpdateSeq()
  host.emitSessionFrame('session-t1f123', {
    type: 'event',
    event: { seq: 4, time: now + 100, type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'done' }] } } },
  })
  host.emitSessionFrame('session-t1f123', {
    type: 'event',
    event: { seq: 5, time: now + 150, type: 'job/settled', data: { jobId: 'j1', kind: 'shell', label: 'test', status: 'completed' } },
  })
  host.emitSessionFrame('session-t1f123', {
    type: 'event',
    event: { seq: 6, time: now + 200, type: 'turn/end', data: { status: 'completed', durationMs: 200 } },
  })

  const collapsed = await tui.waitForScreenFrame(
    f => {
      const bodyText = locateChrome(f, 'C').bodyRows.join('\n')
      return bodyText.includes('工具链已完成') && bodyText.includes('2 步') && !TREE_BRANCH_RE.test(bodyText)
    },
    { fromSeq: seqSettle },
  )
  assert.match(collapsed.plainRows.find(r => r.includes('工具链已完成')) ?? '', /\u25b8\s+\u2713/)
})

test('T1-F12.4 (F12): Ctrl+O manually expands a settled Style 2 group and collapses it back', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f124',
      title: 'Style 2 Manual Toggle',
      events: makeRichProcessEvents(),
    }],
  })
  const initial = await waitForReadyScreen(tui, '工具链已完成')
  assert.equal(TREE_BRANCH_RE.test(locateChrome(initial, 'C').bodyRows.join('\n')), false, 'settled group starts auto-collapsed')

  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const expanded = await tui.waitForScreenFrame(
    f => {
      const bodyText = locateChrome(f, 'C').bodyRows.join('\n')
      return TREE_BRANCH_RE.test(bodyText) && bodyText.includes('src/ui/keymap.mjs')
    },
    { fromSeq: seqExp },
  )
  assert.match(expanded.plainRows.find(r => r.includes('工具链已完成')) ?? '', /\u25be/)

  const seqCol = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const collapsed = await tui.waitForScreenFrame(
    f => {
      const bodyText = locateChrome(f, 'C').bodyRows.join('\n')
      return !TREE_BRANCH_RE.test(bodyText) && bodyText.includes('工具链已完成')
    },
    { fromSeq: seqCol },
  )
  assert.match(collapsed.plainRows.find(r => r.includes('工具链已完成')) ?? '', /\u25b8/)
})

test('T1-F12.5 (F12): assistant prose separates contiguous Style 2 tool chains into two distinct groups', async t => {
  const t0 = Date.now() - 4000
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f125',
      title: 'Style 2 Group Boundary',
      events: [
        { seq: 1, time: t0, type: 'tool/call', data: { callId: 'g1a', name: 'read_file', arguments: '{"file_path":"a.mjs"}' } },
        { seq: 2, time: t0 + 20, type: 'tool/result', data: { message: { toolCallId: 'g1a', isError: false, content: [{ type: 'text', text: 'a' }] } } },
        { seq: 3, time: t0 + 30, type: 'tool/call', data: { callId: 'g1b', name: 'read_file', arguments: '{"file_path":"b.mjs"}' } },
        { seq: 4, time: t0 + 50, type: 'tool/result', data: { message: { toolCallId: 'g1b', isError: false, content: [{ type: 'text', text: 'b' }] } } },
        { seq: 5, time: t0 + 60, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'MIDDLE_PROSE_SEPARATOR' }] } } },
        { seq: 6, time: t0 + 70, type: 'tool/call', data: { callId: 'g2a', name: 'bash', arguments: '{"command":"echo 1"}' } },
        { seq: 7, time: t0 + 90, type: 'tool/result', data: { message: { toolCallId: 'g2a', isError: false, content: [{ type: 'text', text: '1' }] } } },
        { seq: 8, time: t0 + 100, type: 'tool/call', data: { callId: 'g2b', name: 'bash', arguments: '{"command":"echo 2"}' } },
        { seq: 9, time: t0 + 120, type: 'tool/result', data: { message: { toolCallId: 'g2b', isError: false, content: [{ type: 'text', text: '2' }] } } },
      ],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'MIDDLE_PROSE_SEPARATOR')
  const groupRows = frame.plainRows.filter(r => r.includes('工具链已完成') && r.includes('2 步'))
  assert.equal(groupRows.length, 2, 'two separate 2-step collapsed groups rendered')
  const proseIdx = frame.plainRows.findIndex(r => r.includes('MIDDLE_PROSE_SEPARATOR'))
  const firstIdx = frame.plainRows.findIndex(r => r.includes('工具链已完成'))
  const lastIdx = frame.plainRows.findLastIndex(r => r.includes('工具链已完成'))
  assert.ok(firstIdx < proseIdx && proseIdx < lastIdx, 'assistant prose sits between the two groups')
})

// ============================================================================
// F13: Style 2 Inline Red/Green Edit Diff (>80 cols) & 80-Col/Split Suppression
// ============================================================================

test('T1-F13.1 (F13): Style 2 expanded edit_file at 120x35 renders +1 -1 and colored inline red/green diff', async t => {
  requireE2eM1SgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f131',
      title: 'Style 2 Inline Diff',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Edit demo.mjs' }] } },
        {
          seq: 2,
          type: 'tool/call',
          data: {
            callId: 'c-ed1',
            name: 'edit_file',
            arguments: JSON.stringify({
              file_path: 'src/demo.mjs',
              old_string: 'const a = 1',
              new_string: 'const a = 2',
            }),
          },
        },
        {
          seq: 3,
          type: 'tool/result',
          data: { message: { toolCallId: 'c-ed1', isError: false, content: [{ type: 'text', text: 'ok' }] } },
        },
      ],
    }],
  })
  await waitForReadyScreen(tui, '工具链已完成')

  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('src/demo.mjs') && joined.includes('const a = 1') && joined.includes('const a = 2')
    },
    { fromSeq: seqExp },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F13.1')
  const editRow = frame.plainRows.find(r => r.includes('src/demo.mjs')) ?? ''
  assert.match(editRow, /\+1\s+-1/)
  const diffRawRow = frame.rows.find(r => stripAnsi(r).includes('const a = 1') || stripAnsi(r).includes('const a = 2'))
  assert.ok(diffRawRow && assertions.hasAnySgrColor(diffRawRow), 'inline diff row carries red/green SGR color')
})

test('T1-F13.2 (F13): Style 2 multi-line edit diff nests cleanly before subsequent tree steps without breaking alignment', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f132',
      title: 'Style 2 Tree Diff Align',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Edit multi.mjs' }] } },
        {
          seq: 2,
          type: 'tool/call',
          data: {
            callId: 'c-ed3',
            name: 'edit_file',
            arguments: JSON.stringify({
              file_path: 'src/multi.mjs',
              old_string: 'old_line_1\nold_line_2\nold_line_3',
              new_string: 'new_line_1\nnew_line_2\nnew_line_3',
            }),
          },
        },
        { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-ed3', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
        { seq: 4, type: 'job/registered', data: { jobId: 'j-after', kind: 'shell', label: 'npm test' } },
      ],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'npm test')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F13.2')
  const editIdx = frame.plainRows.findIndex(r => r.includes('\u251c\u2500') && r.includes('src/multi.mjs'))
  const jobIdx = frame.plainRows.findIndex(r => r.includes('\u2570\u2500') && r.includes('npm test'))
  assert.ok(editIdx > 0 && jobIdx > editIdx + 1, 'inline diff lines sit cleanly between ├─ edit and ╰─ job')
  const diffSlice = frame.plainRows.slice(editIdx + 1, jobIdx).join('\n')
  assert.ok(diffSlice.includes('old_line_1') && diffSlice.includes('new_line_1'))
})

test('T1-F13.3 (F13): Style 2 at 80x24 suppresses inline edit diff while keeping +N -M summary', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    sessions: [{
      sessionId: 'session-t1f133',
      title: 'Style 2 80col Diff Suppress',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Edit narrow.mjs' }] } },
        {
          seq: 2,
          type: 'tool/call',
          data: {
            callId: 'c-ed80',
            name: 'edit_file',
            arguments: JSON.stringify({
              file_path: 'src/narrow.mjs',
              old_string: 'const NARROW_OLD_TOKEN = 1',
              new_string: 'const NARROW_NEW_TOKEN = 2',
            }),
          },
        },
        { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-ed80', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
      ],
    }],
  })
  await waitForReadyScreen(tui, '工具链已完成')

  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('src/narrow.mjs'),
    { fromSeq: seqExp },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 80, 24, 'T1-F13.3')
  const joined = frame.plainRows.join('\n')
  assert.match(joined, /\+1\s+-1/, '+1 -1 summary remains at 80 cols')
  assert.equal(joined.includes('NARROW_OLD_TOKEN'), false, 'inline diff preview suppressed at <=80 cols')
  assert.equal(joined.includes('NARROW_NEW_TOKEN'), false)
})

test('T1-F13.4 (F13): resizing 120x35 -> 80x24 -> 120x35 hides and restores Style 2 inline diff dynamically', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-t1f134',
      title: 'Diff Resize',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Edit resize.mjs' }] } },
        {
          seq: 2,
          type: 'tool/call',
          data: {
            callId: 'c-edr',
            name: 'edit_file',
            arguments: JSON.stringify({
              file_path: 'src/resize.mjs',
              old_string: 'const RESIZE_OLD_VAL = 10',
              new_string: 'const RESIZE_NEW_VAL = 20',
            }),
          },
        },
        { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-edr', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
      ],
    }],
  })
  await waitForReadyScreen(tui, '工具链已完成')

  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('RESIZE_NEW_VAL'), { fromSeq: seqExp })

  const seq80 = tui.getUpdateSeq()
  tui.resize(80, 24)
  const f80 = await tui.waitForScreenFrame(
    f => f.columns === 80 && !f.plainRows.join('\n').includes('RESIZE_NEW_VAL'),
    { fromSeq: seq80 },
  )
  assertFrameBounds(f80.rows.join('\r\n'), 80, 24, 'T1-F13.4-80')

  const seq120 = tui.getUpdateSeq()
  tui.resize(120, 35)
  const f120 = await tui.waitForScreenFrame(
    f => f.columns === 120 && f.plainRows.join('\n').includes('RESIZE_NEW_VAL'),
    { fromSeq: seq120 },
  )
  assertFrameBounds(f120.rows.join('\r\n'), 120, 35, 'T1-F13.4-120')
})

test('T1-F13.5 (F13): vertical split suppresses inline diff when pane width <= 80 and prevents cross-pane overflow', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    args: ['open', 'session-f135a', 'session-f135b'],
    sessions: [
      {
        sessionId: 'session-f135a',
        title: 'Split Diff Left',
        events: [
          { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Edit split-edit.mjs' }] } },
          {
            seq: 2,
            type: 'tool/call',
            data: {
              callId: 'c-sp',
              name: 'edit_file',
              arguments: JSON.stringify({
                file_path: 'src/split-edit.mjs',
                old_string: 'const SPLIT_DIFF_OLD = 1',
                new_string: 'const SPLIT_DIFF_NEW = 2',
              }),
            },
          },
          { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-sp', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
        ],
      },
      {
        sessionId: 'session-f135b',
        title: 'Split Diff Right',
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'RIGHT_PANE_CLEAN' }] } } }],
      },
    ],
  })
  await waitForReadyScreen(tui, 'RIGHT_PANE_CLEAN')

  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('split-edit.mjs'),
    { fromSeq: seqExp },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F13.5')
  const joined = frame.plainRows.join('\n')
  assert.equal(joined.includes('SPLIT_DIFF_OLD'), false, 'inline diff suppressed in <=80 col split pane')
  assert.equal(joined.includes('SPLIT_DIFF_NEW'), false)
  assert.ok(joined.includes('RIGHT_PANE_CLEAN'))
})

// ============================================================================
// F14: Process Style 3 (Semantic Pills + basic16/NO_COLOR [TAG] Fallback)
// ============================================================================

test('T1-F14.1 (F14): Style 3 renders colored semantic pills (THINK/READ/EDIT/JOB/AGENT/AUTH/ERR) and +N -M', async t => {
  requireE2eM1SgrHelpers()
  const t0 = Date.now() - 4000
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 3\n',
    sessions: [{
      sessionId: 'session-t1f141',
      title: 'Style 3 Semantic Pills',
      events: [
        ...makeRichProcessEvents(t0),
        { seq: 7, time: t0 + 500, type: 'job/registered', data: { jobId: 'j1', kind: 'shell', label: 'npm test' } },
        { seq: 8, time: t0 + 600, type: 'subagent/start', data: { subagentId: 'a1', name: 'protocol-auditor' } },
        { seq: 9, time: t0 + 700, type: 'approval/asked', data: { id: 'ap1', toolName: 'run_command', reason: 'confirm' } },
        { seq: 10, time: t0 + 800, type: 'turn/error', data: { message: 'boom error' } },
      ],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'boom error')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F14.1')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'T1-F14.1' })
  const joined = frame.plainRows.join('\n')
  for (const tag of ['THINK', 'READ', 'EDIT', 'JOB', 'AGENT', 'AUTH', 'ERR']) {
    assert.ok(joined.includes(tag), `Style 3 renders ${tag} pill`)
  }
  const editRow = frame.plainRows.find(r => r.includes('EDIT')) ?? ''
  assert.match(editRow, /\+1\s+-1/)
  const rawPillRow = frame.rows.find(r => stripAnsi(r).includes('READ'))
  assert.ok(rawPillRow && assertions.hasAnySgrColor(rawPillRow), 'Style 3 pills have SGR styling in truecolor')
})

test('T1-F14.2 (F14): Style 3 renders compact 42L · 118ms metric and themed vertical rail on expanded THINK', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 3\n',
    sessions: [{
      sessionId: 'session-t1f142',
      title: 'Style 3 Compact Metrics',
      events: makeRichProcessEvents(),
    }],
  })
  const collapsed = await waitForReadyScreen(tui, 'READ')
  assert.match(collapsed.plainRows.join('\n'), /42L\s+\u00b7\s+118ms/, 'Style 3 uses compact 42L · 118ms metric')

  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('/details reasoning full\r')
  const expanded = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Reasoning line 12'),
    { fromSeq: seqExp },
  )
  assert.ok(expanded.plainRows.some(r => r.includes('\u258f') && r.includes('Reasoning line 12')), 'expanded THINK uses vertical rail')
})

test('T1-F14.3 (F14): Style 3 at 80x24 keeps compact pills and long target paths within 80 columns', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    configToml: 'processStyle = 3\n',
    sessions: [{
      sessionId: 'session-t1f143',
      title: 'Style 3 80 Cols',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Run narrow style 3' }] } },
        { seq: 2, type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: JSON.stringify({ file_path: 'src/very/deeply/nested/module/for/narrow/width/handling/keymap.mjs' }) } },
        { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
        { seq: 4, type: 'tool/ptc-dispatch', data: { name: 'grep_search', arguments: { pattern: 'longPattern' }, isError: false, content: 'ok' } },
        { seq: 5, type: 'job/registered', data: { jobId: 'j1', kind: 'shell', label: 'npm test -- --verbose' } },
      ],
    }],
  })
  const frame = await waitForReadyScreen(tui, 'READ')
  assertFrameBounds(frame.rows.join('\r\n'), 80, 24, 'T1-F14.3')
  const joined = frame.plainRows.join('\n')
  assert.ok(joined.includes('PTC') && joined.includes('JOB'))
})

test('T1-F14.4 (F14): Style 3 under NO_COLOR=1 degrades pills to [TAG] bracketed text with zero SGR colors', async t => {
  requireE2eM1SgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 3\n',
    env: { NO_COLOR: '1' },
    sessions: [{
      sessionId: 'session-t1f144',
      title: 'Style 3 NO_COLOR',
      events: [
        ...makeRichProcessEvents(),
        { seq: 7, type: 'job/registered', data: { jobId: 'j1', kind: 'shell', label: 'npm test' } },
        { seq: 8, type: 'subagent/start', data: { subagentId: 'a1', name: 'auditor' } },
      ],
    }],
  })
  const frame = await waitForReadyScreen(tui, '[THINK]')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F14.4')
  const joined = frame.plainRows.join('\n')
  assert.match(joined, /\[THINK\]/)
  assert.match(joined, /\[READ\s+\u2713\]/)
  assert.match(joined, /\[EDIT\s+\u2713\]/)
  assert.match(joined, /\[JOB\s+/)
  assert.match(joined, /\[AGENT\s+/)
  for (const tag of ['[THINK]', '[READ', '[EDIT', '[JOB', '[AGENT']) {
    const rawRow = frame.rows.find(r => stripAnsi(r).includes(tag))
    assert.ok(rawRow, `Row for ${tag} exists`)
    assert.equal(assertions.hasAnySgrColor(rawRow), false, `NO_COLOR row for ${tag} must have zero SGR color`)
  }
})

test('T1-F14.5 (F14): Style 3 under basic16 degrades pills to [TAG] with zero truecolor SGR sequences', async t => {
  requireE2eM1SgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'processStyle = 3\ncolorMode = "16"\n',
    term: 'xterm',
    colorterm: '',
    sessions: [{
      sessionId: 'session-t1f145',
      title: 'Style 3 basic16',
      events: makeRichProcessEvents(),
    }],
  })
  const frame = await waitForReadyScreen(tui, '[THINK]')
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'T1-F14.5')
  const joined = frame.plainRows.join('\n')
  assert.match(joined, /\[THINK\]/)
  assert.match(joined, /\[READ\s+\u2713\]/)
  assert.match(joined, /\[EDIT\s+\u2713\]/)
  for (const rawRow of frame.rows) {
    assert.equal(assertions.hasSgrTruecolor(rawRow), false, 'basic16 frame must contain zero 24-bit SGR truecolor')
  }
})
