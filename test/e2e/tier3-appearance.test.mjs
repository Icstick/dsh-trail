// Milestone E2E-M2 — Tier 3: Appearance & Process Events Pairwise Combinations (PA01–PA16)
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

function requireE2eM1SgrHelpers() {
  assert.equal(typeof assertions.hasSgrTruecolor, 'function', 'E2E-M1 hasSgrTruecolor helper required')
  assert.equal(typeof assertions.hasAnySgrColor, 'function', 'E2E-M1 hasAnySgrColor helper required')
  assert.equal(typeof assertions.hasDimSgrOrDarkenedRgb, 'function', 'E2E-M1 hasDimSgrOrDarkenedRgb helper required')
}

function makeTempDir(t = null, prefix = 'dsh-e2e-t3app-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  if (t) {
    t.after(() => {
      fs.rmSync(dir, { recursive: true, force: true })
    })
  }
  return dir
}

function createTempGitDir(branchName = 'feat/pairwise') {
  const dir = makeTempDir(null, 'dsh-e2e-t3git-')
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

function makePairwiseEvents(baseTime = Date.now() - 4000) {
  return [
    { seq: 1, time: baseTime, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Pairwise check' }] } },
    {
      seq: 2,
      time: baseTime + 50,
      type: 'assistant/message',
      data: {
        reasoningDurationMs: 900,
        message: {
          role: 'assistant',
          content: [{ type: 'reasoning', durationMs: 900, text: 'Step 1\nStep 2\nStep 3' }],
        },
      },
    },
    { seq: 3, time: baseTime + 100, type: 'tool/call', data: { callId: 'pw-read', name: 'read_file', arguments: '{"file_path":"src/app.mjs"}' } },
    { seq: 4, time: baseTime + 218, type: 'tool/result', data: { message: { toolCallId: 'pw-read', isError: false, content: [{ type: 'text', text: 'l1\nl2\nl3' }] } } },
    {
      seq: 5,
      time: baseTime + 300,
      type: 'tool/call',
      data: {
        callId: 'pw-edit',
        name: 'edit_file',
        arguments: JSON.stringify({
          file_path: 'src/app.mjs',
          old_string: 'const PW_OLD = 1',
          new_string: 'const PW_NEW = 2',
        }),
      },
    },
    { seq: 6, time: baseTime + 384, type: 'tool/result', data: { message: { toolCallId: 'pw-edit', isError: false, content: [{ type: 'text', text: 'edited' }] } } },
  ]
}

// ============================================================================
// PA01–PA16: Pairwise Combinations
// ============================================================================

test('PA01: C + Style 2 + 145x40 + border=T + T/T/T + truecolor + sidepanel + inline diff -> auto-collapse', async t => {
  const gitDir = createTempGitDir('feat/pa01')
  const { host, tui } = await setupTuiSession(t, {
    columns: 145,
    rows: 40,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    sessions: [{
      sessionId: 'session-pa01',
      title: 'PA01 Wide C+2',
      cwd: gitDir,
      projections: { contextPressure: { projectedTokens: 53760, contextWindow: 128000 } },
      events: [
        { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PA01_READY' }] } } },
      ],
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 160,
      chunks: ['Stream ', 'with ', 'sidepanel ', 'streaming ', 'output ', 'PA01_DONE'],
    },
  })
  const idleFrame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('PA01_READY') && joined.includes('上下文') && joined.includes('feat/pa01')
  })
  const idleTop = locateChrome(idleFrame, 'C').topBarRows[0]
  assert.ok(idleTop.includes('#pa01') && idleTop.includes('feat/pa01') && idleTop.includes('42%'))

  // Start streaming turn first so user/message sits above the Style 2 group, then emit active edit + job
  const seqStream = tui.getUpdateSeq()
  const now = Date.now()
  tui.sendKeys('run pa01\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('run pa01') && SPIN_RE.test(locateChrome(f, 'C').dividerRow),
    { fromSeq: seqStream },
  )
  host.emitSessionFrame('session-pa01', {
    type: 'event',
    event: {
      time: now,
      type: 'tool/call',
      data: {
        callId: 'pa01-ed',
        name: 'edit_file',
        arguments: JSON.stringify({ file_path: 'src/pa01.mjs', old_string: 'const PA01_OLD = 1', new_string: 'const PA01_NEW = 2' }),
      },
    },
  })
  host.emitSessionFrame('session-pa01', {
    type: 'event',
    event: { time: now + 50, type: 'tool/result', data: { message: { toolCallId: 'pa01-ed', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
  })
  host.emitSessionFrame('session-pa01', {
    type: 'event',
    event: { time: now + 60, type: 'job/registered', data: { jobId: 'pa01-j', kind: 'shell', label: 'npm test' } },
  })

  const activeFrame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      const div = locateChrome(f, 'C').dividerRow
      return joined.includes('PA01_NEW') && SPIN_RE.test(div) && /\d+c\/s/.test(div) && BRAILLE_RE.test(div)
    },
    { fromSeq: seqStream },
  )
  assertFrameBounds(activeFrame.rows.join('\r\n'), 145, 40, 'PA01-active')
  assert.equal(locateChrome(activeFrame, 'C').topBarRows[0], idleTop, 'Layout C top bar stays static')

  const seqSettle = tui.getUpdateSeq()
  host.emitSessionFrame('session-pa01', {
    type: 'event',
    event: { time: now + 300, type: 'job/settled', data: { jobId: 'pa01-j', kind: 'shell', label: 'npm test', status: 'completed' } },
  })
  const settledFrame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      const bodyText = locateChrome(f, 'C').bodyRows.join('\n')
      return joined.includes('PA01_DONE') && joined.includes('工具链已完成') && !TREE_BRANCH_RE.test(bodyText)
    },
    { fromSeq: seqSettle },
  )
  assertFrameBounds(settledFrame.rows.join('\r\n'), 145, 40, 'PA01-settled')
})

test('PA02: B + Style 1 + 120x35 + border=T + T/T/T + truecolor + job + subagent + streaming', async t => {
  const gitDir = createTempGitDir('feat/pa02')
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    configToml: 'statusBarLayout = "B"\nprocessStyle = 1\n',
    sessions: [{
      sessionId: 'session-pa02',
      title: 'PA02 Workbench',
      cwd: gitDir,
      events: makePairwiseEvents(),
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 90,
      chunks: ['Stream ', 'PA02 ', 'chunks ', 'PA02_DONE'],
    },
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('edit_file'))

  const seq = tui.getUpdateSeq()
  host.emitSessionFrame('session-pa02', {
    type: 'event',
    event: { type: 'job/registered', data: { jobId: 'j-pa02', kind: 'shell', label: 'lint' } },
  })
  host.emitSessionFrame('session-pa02', {
    type: 'event',
    event: { type: 'subagent/start', data: { subagentId: 'a-pa02', name: 'reviewer' } },
  })
  tui.sendKeys('go pa02\r')

  const frame = await tui.waitForScreenFrame(
    f => {
      const top = locateChrome(f, 'B').topBarRows
      return /\u2699\uFE0E?.*1 job.*1 agent/.test(top[0]) && SPIN_RE.test(top[1]) && /\d+c\/s/.test(top[1]) && BRAILLE_RE.test(top[1])
    },
    { fromSeq: seq },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'PA02')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'PA02' })
  const joined = frame.plainRows.join('\n')
  assert.match(joined, /\u258f\s+\u2713/)
  assert.equal(joined.includes('/details toolResult summary 展开'), false)
  assert.equal(joined.includes('结果已折叠'), false)
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PA02_DONE'), { fromSeq: seq })
})

test('PA03: C + Style 3 + 80x24 + border=T + T/T/T + truecolor + narrow streaming', async t => {
  const gitDir = createTempGitDir('feat/pa03')
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    configToml: 'statusBarLayout = "C"\nprocessStyle = 3\n',
    sessions: [{
      sessionId: 'session-pa03',
      title: 'PA03 Narrow C+3',
      cwd: gitDir,
      projections: { contextPressure: { projectedTokens: 53760, contextWindow: 128000 } },
      events: makePairwiseEvents(),
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 90,
      chunks: ['Narrow ', 'PA03 ', 'stream ', 'PA03_DONE'],
    },
  })
  const idle = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('READ') && f.plainRows.join('\n').includes('EDIT'))
  const idleTop = locateChrome(idle, 'C').topBarRows[0]
  assert.ok(idleTop.includes('42%'))

  const seq = tui.getUpdateSeq()
  tui.sendKeys('pa03\r')
  const streaming = await tui.waitForScreenFrame(
    f => {
      const div = locateChrome(f, 'C').dividerRow
      return SPIN_RE.test(div) && /\d+c\/s/.test(div)
    },
    { fromSeq: seq },
  )
  assertFrameBounds(streaming.rows.join('\r\n'), 80, 24, 'PA03')
  assert.equal(locateChrome(streaming, 'C').topBarRows[0], idleTop, 'top row static at 80 cols')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PA03_DONE'), { fromSeq: seq })
})

test('PA04: B + Style 2 + 80x24 + border=F + F/T/F + ansi256 + narrow diff suppressed', async t => {
  requireE2eM1SgrHelpers()
  const gitDir = createTempGitDir('feat/pa04')
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    term: 'xterm-256color',
    colorterm: '',
    configToml: 'statusBarLayout = "B"\nprocessStyle = 2\nouterBorder = false\nshowSessionId = false\nshowBranch = true\nshowSparkline = false\ncolorMode = "256"\n',
    sessions: [{
      sessionId: 'session-pa04',
      title: 'PA04 Borderless 80',
      cwd: gitDir,
      events: makePairwiseEvents(),
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 90,
      chunks: ['B256 ', 'stream ', 'PA04_DONE'],
    },
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('工具链已完成'))
  // Expand group via Ctrl+O to verify diff suppressed at 80 cols
  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const expFrame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('src/app.mjs'), { fromSeq: seqExp })
  assertFrameBounds(expFrame.rows.join('\r\n'), 80, 24, 'PA04-exp')
  assert.equal(expFrame.plainRows[0].startsWith('\u256d'), false, 'outerBorder=false')
  assert.equal(locateChrome(expFrame, 'B').topBarRows[0].includes('#pa04'), false, 'showSessionId=false')
  assert.equal(expFrame.plainRows.join('\n').includes('PW_NEW'), false, 'inline diff suppressed at 80 cols')
  for (const r of expFrame.rows) {
    assert.equal(assertions.hasSgrTruecolor(r), false, 'ansi256 emits zero 24-bit SGR')
  }

  const seqRun = tui.getUpdateSeq()
  tui.sendKeys('go\r')
  const runFrame = await tui.waitForScreenFrame(
    f => SPIN_RE.test(locateChrome(f, 'B').topBarRows[1]),
    { fromSeq: seqRun },
  )
  assert.equal(BRAILLE_RE.test(locateChrome(runFrame, 'B').topBarRows[1]), false, 'showSparkline=false')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PA04_DONE'), { fromSeq: seqRun })
})

test('PA05: C + Style 1 + 120x35 + border=F + T/F/T + basic16 + modal approval SGR 2 dimming', async t => {
  requireE2eM1SgrHelpers()
  const gitDir = createTempGitDir('feat/pa05')
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    term: 'xterm',
    colorterm: '',
    configToml: 'statusBarLayout = "C"\nprocessStyle = 1\nouterBorder = false\nshowSessionId = true\nshowBranch = false\nshowSparkline = true\ncolorMode = "16"\n',
    sessions: [{
      sessionId: 'session-pa05',
      title: 'PA05 Basic16 Modal',
      cwd: gitDir,
      events: [
        ...makePairwiseEvents(),
        { seq: 7, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PA05_TRANSCRIPT_TEXT' }] } } },
      ],
    }],
  })
  const bright = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PA05_TRANSCRIPT_TEXT'))
  assert.equal(bright.plainRows[0].startsWith('\u256d'), false)
  assert.ok(bright.plainRows[0].includes('#pa05'))
  assert.equal(bright.plainRows[0].includes('feat/pa05'), false, 'showBranch=false')
  assert.match(bright.plainRows.join('\n'), /\u258f\s+\u2713/)
  for (const r of bright.rows) {
    assert.equal(assertions.hasSgrTruecolor(r), false)
  }
  const brightRow = bright.rows.find(r => stripAnsi(r).includes('PA05_TRANSCRIPT_TEXT'))

  const seqM = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 'session-pa05',
    event: 'approval/request',
    request: { toolName: 'bash', callId: 'c-pa05', reason: 'Approve basic16' },
  })
  const modal = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('[授权] bash'), { fromSeq: seqM })
  assertFrameBounds(modal.rows.join('\r\n'), 120, 35, 'PA05-modal')
  const dimRow = modal.rows.find(r => stripAnsi(r).includes('PA05_TRANSCRIPT_TEXT'))
  assert.ok(dimRow && assertions.hasDimSgrOrDarkenedRgb(dimRow, brightRow), 'basic16 uses SGR 2 faint dimming')
})

test('PA06: B + Style 3 + 145x40 + border=T + F/F/T + NO_COLOR=1 -> [TAG] fallback with 0 SGR color', async t => {
  requireE2eM1SgrHelpers()
  const gitDir = createTempGitDir('feat/pa06')
  const { tui } = await setupTuiSession(t, {
    columns: 145,
    rows: 40,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    env: { NO_COLOR: '1' },
    configToml: 'statusBarLayout = "B"\nprocessStyle = 3\nouterBorder = true\nshowSessionId = false\nshowBranch = false\nshowSparkline = true\n',
    sessions: [{
      sessionId: 'session-pa06',
      title: 'PA06 NoColor',
      cwd: gitDir,
      events: makePairwiseEvents(),
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('[THINK]') && f.plainRows.join('\n').includes('[EDIT'))
  assertFrameBounds(frame.rows.join('\r\n'), 145, 40, 'PA06')
  const chrome = locateChrome(frame, 'B')
  assert.equal(chrome.topBarRows[0].includes('#pa06'), false)
  assert.equal(chrome.topBarRows[0].includes('feat/pa06'), false)
  assert.match(frame.plainRows.join('\n'), /\[READ\s+\u2713\]/)
  for (const r of frame.rows) {
    assert.equal(assertions.hasAnySgrColor(r), false, 'NO_COLOR=1 frame must have zero SGR colors')
  }
})

test('PA07: C + Style 2 + 120x35 + border=T + T/T/F + truecolor + vertical split + focus switch + diff suppressed', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "C"\nprocessStyle = 2\nouterBorder = true\nshowSparkline = false\n',
    args: ['open', 'session-pa07a', 'session-pa07b'],
    sessions: [
      {
        sessionId: 'session-pa07a',
        title: 'PA07 Left',
        projections: { contextPressure: { projectedTokens: 32000, contextWindow: 128000 } }, // 25%
        events: makePairwiseEvents(),
      },
      {
        sessionId: 'session-pa07b',
        title: 'PA07 Right',
        projections: { contextPressure: { projectedTokens: 96000, contextWindow: 128000 } }, // 75%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PA07_RIGHT_READY' }] } } }],
      },
    ],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 90,
      chunks: ['Split ', 'no spark ', 'PA07_DONE'],
    },
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PA07_RIGHT_READY'))

  // Expand pane 1 Style 2 group: inline diff must stay suppressed because paneWidth <= 80
  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const fExp = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('src/app.mjs'), { fromSeq: seqExp })
  assert.equal(fExp.plainRows.join('\n').includes('PW_NEW'), false)
  assert.ok(locateChrome(fExp, 'C').topBarRows[0].includes('25%'))

  // Switch focus via Ctrl+B w -> top bar updates to 75%
  const seqSw = tui.getUpdateSeq()
  tui.sendKeys('\x02w')
  await tui.waitForScreenFrame(
    f => locateChrome(f, 'C').topBarRows[0].includes('75%') && /\u25cf.*#pa07b.*\[焦点\]/.test(f.plainRows.join('\n')),
    { fromSeq: seqSw },
  )

  const seqRun = tui.getUpdateSeq()
  tui.sendKeys('go\r')
  const fRun = await tui.waitForScreenFrame(
    f => SPIN_RE.test(locateChrome(f, 'C').dividerRow),
    { fromSeq: seqRun },
  )
  assert.equal(BRAILLE_RE.test(locateChrome(fRun, 'C').dividerRow), false, 'showSparkline=false suppresses braille')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PA07_DONE'), { fromSeq: seqRun })
})

test('PA08: B + Style 3 + 120x35 + border=F + T/T/T + truecolor + horizontal split + mouse click + modal draft', async t => {
  requireE2eM1SgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\nprocessStyle = 3\nouterBorder = false\norientation = "horizontal"\n',
    args: ['open', 'session-pa08a', 'session-pa08b'],
    sessions: [
      {
        sessionId: 'session-pa08a',
        title: 'PA08 Top',
        projections: { contextPressure: { projectedTokens: 32000, contextWindow: 128000 } }, // 25%
        events: makePairwiseEvents(),
      },
      {
        sessionId: 'session-pa08b',
        title: 'PA08 Bottom',
        projections: { contextPressure: { projectedTokens: 102400, contextWindow: 128000 } }, // 80%
        events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'PA08_BOT_TEXT' }] } } }],
      },
    ],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PA08_BOT_TEXT'))

  // Click bottom pane body (row 24, col 30) accounting for 2-row Layout B bodyStartRow
  const seqClick = tui.getUpdateSeq()
  tui.sendKeys('\x1b[<0;30;24M')
  const clicked = await tui.waitForScreenFrame(
    f => locateChrome(f, 'B').topBarRows[1].includes('80%') && /\u25cf.*#pa08b.*\[焦点\]/.test(f.plainRows.join('\n')),
    { fromSeq: seqClick },
  )
  const brightBotRow = clicked.rows.find(r => stripAnsi(r).includes('PA08_BOT_TEXT'))

  tui.sendKeys('draft_pa08')
  await tui.waitForScreenFrame(f => locateChrome(f, 'B').inputRows.some(r => r.includes('draft_pa08')))

  const seqM = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 'session-pa08b',
    event: 'approval/request',
    request: { toolName: 'run_command', callId: 'c-pa08', reason: 'Horizontal modal' },
  })
  const modal = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Alt+Y 允许一次') && f.plainRows.join('\n').includes('窗格 2/2'),
    { fromSeq: seqM },
  )
  assertFrameBounds(modal.rows.join('\r\n'), 120, 35, 'PA08-modal')
  const dimBotRow = modal.rows.find(r => stripAnsi(r).includes('PA08_BOT_TEXT'))
  assert.ok(dimBotRow && assertions.hasDimSgrOrDarkenedRgb(dimBotRow, brightBotRow))

  const seqApprove = tui.getUpdateSeq()
  tui.sendKeys('\x1by')
  const after = await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('Alt+Y 允许一次') && locateChrome(f, 'B').inputRows.some(r => r.includes('draft_pa08')),
    { fromSeq: seqApprove },
  )
  assertFrameBounds(after.rows.join('\r\n'), 120, 35, 'PA08-after')
})

test('PA09: C + Style 1 + 60x22 + border=T + T/T/T + TERM=dumb + /find active search', async t => {
  requireE2eM1SgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 60,
    rows: 22,
    term: 'dumb',
    colorterm: '',
    configToml: 'statusBarLayout = "C"\nprocessStyle = 1\nouterBorder = true\n',
    sessions: [{
      sessionId: 'session-pa09',
      title: 'PA09 Dumb 60',
      events: [
        ...makePairwiseEvents(),
        { seq: 7, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'DUMB_NEEDLE_OK' }] } } },
      ],
    }],
  })
  const initial = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('DUMB_NEEDLE_OK'))
  const topBefore = locateChrome(initial, 'C').topBarRows[0]
  for (const r of initial.rows) {
    assert.equal(assertions.hasAnySgrColor(r), false, 'TERM=dumb emits zero SGR colors')
  }

  const seqFind = tui.getUpdateSeq()
  tui.sendKeys('/find DUMB_NEEDLE\r')
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('搜索 "DUMB_NEEDLE"'), { fromSeq: seqFind })

  const seqEsc = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  const searchFrame = await tui.waitForScreenFrame(
    f => locateChrome(f, 'C').dividerRow.includes('搜索 "DUMB_NEEDLE"'),
    { fromSeq: seqEsc },
  )
  assertFrameBounds(searchFrame.rows.join('\r\n'), 60, 22, 'PA09')
  assert.equal(locateChrome(searchFrame, 'C').topBarRows[0], topBefore, 'top bar stays static during /find')
})

test('PA10: B + Style 2 + 42x18 + border=T + F/T/F + ansi256 + engineering artPack', async t => {
  requireE2eM1SgrHelpers()
  const gitDir = createTempGitDir('feat/pa10')
  const { tui } = await setupTuiSession(t, {
    columns: 42,
    rows: 18,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    term: 'xterm-256color',
    colorterm: '',
    configToml: 'statusBarLayout = "B"\nprocessStyle = 2\nouterBorder = true\nshowSessionId = false\nshowBranch = true\nshowSparkline = false\ncolorMode = "256"\nartPack = "engineering"\n',
    sessions: [{
      sessionId: 'session-pa10',
      title: 'PA10 Ultra Narrow',
      cwd: gitDir,
      events: makePairwiseEvents(),
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('工具链已完成'))
  assertFrameBounds(frame.rows.join('\r\n'), 42, 18, 'PA10')
  assert.match(frame.plainRows[0], /^\u250c\u2500/, 'engineering top-left corner ┌')
  assert.match(frame.plainRows[17], /^\u2514\u2500/, 'engineering bottom-left corner └')
  assert.equal(locateChrome(frame, 'B').topBarRows[0].includes('#pa10'), false)
  for (const r of frame.rows) {
    assert.equal(assertions.hasSgrTruecolor(r), false)
  }
})

test('PA11: C + Style 3 + 120x35 + border=T + T/T/T + basic16 + atelier + paper-light', async t => {
  requireE2eM1SgrHelpers()
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    term: 'xterm',
    colorterm: '',
    configToml: 'statusBarLayout = "C"\nprocessStyle = 3\nouterBorder = true\ncolorMode = "16"\nartPack = "atelier"\ntheme = "paper-light"\n',
    sessions: [{
      sessionId: 'session-pa11',
      title: 'PA11 Paper Atelier',
      events: makePairwiseEvents(),
    }],
  })
  const frame = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('[THINK]') && f.plainRows.join('\n').includes('[READ'))
  assertFrameBounds(frame.rows.join('\r\n'), 120, 35, 'PA11')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'PA11' })
  assert.match(frame.plainRows.join('\n'), /\[READ\s+\u2713\]/)
  for (const r of frame.rows) {
    assert.equal(assertions.hasSgrTruecolor(r), false, 'basic16 never emits 24-bit truecolor')
  }
})

test('PA12: B + Style 1 + 145x40 + border=F + T/F/F + truecolor + sidepanel + Shift+Enter multiline', async t => {
  const gitDir = createTempGitDir('feat/pa12')
  const { tui } = await setupTuiSession(t, {
    columns: 145,
    rows: 40,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    configToml: 'statusBarLayout = "B"\nprocessStyle = 1\nouterBorder = false\nshowSessionId = true\nshowBranch = false\nshowSparkline = false\n',
    sessions: [{
      sessionId: 'session-pa12',
      title: 'PA12 Wide Borderless',
      cwd: gitDir,
      events: makePairwiseEvents(),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('上下文') && f.plainRows.join('\n').includes('read_file'))

  const seqMulti = tui.getUpdateSeq()
  tui.sendKeys('first_line\x1b[13;2usecond_line')
  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.some(r => r.includes('first_line')) && f.plainRows.some(r => r.includes('second_line')),
    { fromSeq: seqMulti },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 145, 40, 'PA12')
  assert.equal(frame.plainRows[0].startsWith('\u256d'), false)
  assert.ok(frame.plainRows[0].includes('#pa12'))
  assert.equal(frame.plainRows[0].includes('feat/pa12'), false)
  assert.equal(frame.cursor.row, 40, 'borderless multiline cursor sits on bottom viewport row 40')
  assert.match(frame.plainRows.join('\n'), /\u258f\s+\u2713/)
})

test('PA13: C + Style 2 + 120x35 + border=T + truecolor live switching chain with zero stale rows', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    sessions: [{
      sessionId: 'session-pa13',
      title: 'PA13 Live Chain',
      events: makePairwiseEvents(),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('工具链已完成'))

  const steps = [
    ['/layout B\r', f => f.plainRows.join('\n').includes('已切换顶栏布局：B')],
    ['/style 1\r', f => f.plainRows.join('\n').includes('已切换过程风格：1') && /\u258f\s+\u2713/.test(f.plainRows.join('\n'))],
    ['/style 3\r', f => f.plainRows.join('\n').includes('已切换过程风格：3') && f.plainRows.join('\n').includes('READ')],
    ['/border off\r', f => f.plainRows.join('\n').includes('外边框：关') && !f.plainRows[0].startsWith('\u256d')],
    ['/style 2\r', f => f.plainRows.join('\n').includes('已切换过程风格：2') && f.plainRows.join('\n').includes('工具链已完成')],
    ['/layout C\r', f => f.plainRows.join('\n').includes('已切换顶栏布局：C')],
  ]
  for (const [cmd, pred] of steps) {
    const seq = tui.getUpdateSeq()
    tui.sendKeys(cmd)
    const fr = await tui.waitForScreenFrame(pred, { fromSeq: seq })
    assertFrameBounds(fr.rows.join('\r\n'), 120, 35, `PA13-${cmd.trim()}`)
  }

  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const finalFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('PW_NEW'),
    { fromSeq: seqExp },
  )
  assertFrameBounds(finalFrame.rows.join('\r\n'), 120, 35, 'PA13-final')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'PA13' })
})

test('PA14: B + Style 2 + 120x35 + border=T + T/T/T + truecolor + expanded diff + modal approval with draft', async t => {
  requireE2eM1SgrHelpers()
  const { host, tui } = await setupTuiSession(t, {
    columns: 120,
    rows: 35,
    configToml: 'statusBarLayout = "B"\nprocessStyle = 2\nouterBorder = true\n',
    sessions: [{
      sessionId: 'session-pa14',
      title: 'PA14 Diff Modal',
      events: makePairwiseEvents(),
    }],
  })
  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('工具链已完成'))
  const seqExp = tui.getUpdateSeq()
  tui.sendKeys('\x0f')
  const bright = await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('PW_NEW'), { fromSeq: seqExp })
  const brightDiffRow = bright.rows.find(r => stripAnsi(r).includes('PW_NEW'))
  const brightTop1 = bright.rows[1]
  const brightTop2 = bright.rows[2]

  tui.sendKeys('pa14_draft')
  await tui.waitForScreenFrame(f => locateChrome(f, 'B').inputRows.some(r => r.includes('pa14_draft')))

  const seqM = tui.getUpdateSeq()
  host.queuePending({
    sessionId: 'session-pa14',
    event: 'approval/request',
    request: { toolName: 'edit_file', callId: 'c-pa14', reason: 'Confirm diff edit' },
  })
  const modal = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Alt+Y 允许一次') && f.plainRows.join('\n').includes('Alt+N 拒绝'),
    { fromSeq: seqM },
  )
  assertFrameBounds(modal.rows.join('\r\n'), 120, 35, 'PA14-modal')
  const dimDiffRow = modal.rows.find(r => stripAnsi(r).includes('PW_NEW'))
  assert.ok(dimDiffRow && assertions.hasDimSgrOrDarkenedRgb(dimDiffRow, brightDiffRow), 'expanded diff dims under modal')
  assert.equal(assertions.hasDimSgrOrDarkenedRgb(modal.rows[1], brightTop1), false, 'Layout B row 1 stays bright')
  assert.equal(assertions.hasDimSgrOrDarkenedRgb(modal.rows[2], brightTop2), false, 'Layout B row 2 stays bright')
  assert.ok(locateChrome(modal, 'B').inputRows.some(r => r.includes('pa14_draft')))
})

test('PA15: C + Style 3 + 100x30 + border=T + F/T/F + catppuccin-mocha + atelier + job/subagent/approval', async t => {
  const gitDir = createTempGitDir('feat/pa15')
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    cwd: gitDir,
    cleanupDirs: [gitDir],
    configToml: 'statusBarLayout = "C"\nprocessStyle = 3\nouterBorder = true\nshowSessionId = false\nshowBranch = true\nshowSparkline = false\ntheme = "catppuccin-mocha"\nartPack = "atelier"\n',
    sessions: [{
      sessionId: 'session-pa15',
      title: 'PA15 Mocha Atelier',
      cwd: gitDir,
      events: [
        ...makePairwiseEvents(),
        { seq: 7, type: 'job/registered', data: { jobId: 'j15', kind: 'shell', label: 'npm test' } },
        { seq: 8, type: 'subagent/start', data: { subagentId: 'a15', name: 'auditor' } },
        { seq: 9, type: 'approval/asked', data: { id: 'ap15', toolName: 'run_command', reason: 'Check perms' } },
      ],
    }],
  })
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('JOB') && joined.includes('AGENT') && joined.includes('AUTH')
    },
  )
  assertFrameBounds(frame.rows.join('\r\n'), 100, 30, 'PA15')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'PA15' })
  const top = locateChrome(frame, 'C').topBarRows[0]
  assert.equal(top.includes('#pa15'), false, 'showSessionId=false')
  assert.ok(top.includes('feat/pa15'), 'showBranch=true')
})

test('PA16: B + Style 3 + 80x24 + border=T + T/T/T + truecolor + narrow vertical split', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    configToml: 'statusBarLayout = "B"\nprocessStyle = 3\nouterBorder = true\n',
    args: ['open', 'session-pa16a', 'session-pa16b'],
    sessions: [
      {
        sessionId: 'session-pa16a',
        title: 'PA16 Left',
        events: makePairwiseEvents(),
      },
      {
        sessionId: 'session-pa16b',
        title: 'PA16 Right',
        events: makePairwiseEvents(),
      },
    ],
  })
  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('PA16 Left') && f.plainRows.join('\n').includes('PA16 Right') && f.plainRows.join('\n').includes('READ'),
  )
  assertFrameBounds(frame.rows.join('\r\n'), 80, 24, 'PA16')
  assertSymbolSafety(tui.getOutput(), { mode: 'rendered', label: 'PA16' })
  const chrome = locateChrome(frame, 'B')
  assert.equal(chrome.topBarRows.length, 2)
  assert.equal(frame.cursor.row, 23, 'bordered 80x24 split keeps cursor at row 23')
  assert.ok(frame.plainRows.some(r => r.includes('PA16 Left') && r.includes('PA16 Right') && r.includes('[焦点]')))
})
