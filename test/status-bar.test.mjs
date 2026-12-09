import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SPARK_FRAMES,
  sparklineGlyph,
  clearGitBranchCache,
  resolveGitBranch,
  refreshGitBranch,
  countActiveBackground,
  renderTopStatusBar,
  renderBottomDivider,
} from '../src/ui/status-bar.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const makeState = ({
  id = 'session-ffa83ac91234',
  title = '修复 Kitty 协议与顶栏设计',
  cwd = '',
  gitBranch = 'feat/bottom-status-bar',
  agentPreset = 'yuki',
  model = 'carbon-high',
  projectedTokens = 42000,
  contextWindow = 100000,
  events = [],
} = {}) => ({
  header: {
    id,
    title,
    cwd,
    ...(gitBranch !== undefined ? { gitBranch } : {}),
    agentPreset,
  },
  projections: {
    values: { title },
    modelSelection: { next: { model } },
    contextPressure: { projectedTokens, contextWindow },
  },
  events,
  streaming: new Map(),
})

test('SPARK_FRAMES and sparklineGlyph cycle across 6 frames and respect showSparkline=false', () => {
  assert.equal(SPARK_FRAMES.length, 6)
  for (const frame of SPARK_FRAMES) {
    assert.equal(visibleWidth(frame), 8)
    assert.match(frame, /^[\u28c0\u28e4\u28f6\u28ff]{8}$/, 'SPARK_FRAMES uses only symmetric wave cells')
  }
  assert.equal(sparklineGlyph(0, true), SPARK_FRAMES[0])
  assert.equal(sparklineGlyph(7, true), SPARK_FRAMES[1])
  assert.equal(sparklineGlyph(-1, true), SPARK_FRAMES[5])
  assert.equal(sparklineGlyph(2, false), '')
})

test('resolveGitBranch reads .git/HEAD, detached SHA, worktree gitdir, respects isLocal=false and TTL cache', async () => {
  clearGitBranchCache()
  const root = mkdtempSync(join(tmpdir(), 'dsh-git-branch-'))
  try {
    const repo = join(root, 'repo')
    const sub = join(repo, 'packages', 'ui')
    mkdirSync(join(repo, '.git', 'worktrees', 'wt1'), { recursive: true })
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/bottom-status-bar\n')

    // Cold render hot path performs zero sync disk I/O and returns null until async refresh resolves
    assert.equal(resolveGitBranch(repo, { now: 1000 }), null)
    assert.equal(await refreshGitBranch(repo, { now: 1000 }), 'feat/bottom-status-bar')
    assert.equal(resolveGitBranch(repo, { now: 1000 }), 'feat/bottom-status-bar')
    assert.equal(await refreshGitBranch(sub, { now: 1000 }), 'feat/bottom-status-bar')
    assert.equal(resolveGitBranch(sub, { now: 1000 }), 'feat/bottom-status-bar')
    assert.equal(resolveGitBranch(repo, { isLocal: false, now: 1000 }), null)
    assert.equal(await refreshGitBranch(join(root, 'missing-dir'), { now: 1000 }), null)

    // Within 3s TTL, cached value is returned even after HEAD changes
    writeFileSync(join(repo, '.git', 'HEAD'), 'a1b2c3d4e5f678901234567890abcdef12345678\n')
    assert.equal(resolveGitBranch(repo, { now: 2000 }), 'feat/bottom-status-bar')

    // Past TTL -> stale-while-revalidate returns stale value synchronously while refreshing async
    assert.equal(resolveGitBranch(repo, { now: 5000 }), 'feat/bottom-status-bar')
    assert.equal(await refreshGitBranch(repo, { now: 5000 }), 'a1b2c3d')
    assert.equal(resolveGitBranch(repo, { now: 5000 }), 'a1b2c3d')

    const sha256 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    writeFileSync(join(repo, '.git', 'HEAD'), sha256 + '\n')
    assert.equal(await refreshGitBranch(repo, { now: 10000 }), '0123456')
    assert.equal(resolveGitBranch(repo, { now: 10000 }), '0123456')

    // Backward clock (now < cached.at) must NOT return stale future-timestamped cache
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/clock-reset-branch\n')
    assert.equal(resolveGitBranch(repo, { now: 1000 }), null)
    assert.equal(await refreshGitBranch(repo, { now: 1000 }), 'clock-reset-branch')
    assert.equal(resolveGitBranch(repo, { now: 1000 }), 'clock-reset-branch')

    // Linked worktree (.git file with gitdir:)
    const wt = join(root, 'wt')
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(repo, '.git', 'worktrees', 'wt1', 'HEAD'), 'ref: refs/heads/worktree-branch\n')
    writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'wt1')}\n`)
    assert.equal(await refreshGitBranch(wt, { now: 5000 }), 'worktree-branch')
    assert.equal(resolveGitBranch(wt, { now: 5000 }), 'worktree-branch')

    // Nested broken worktree (.git file pointing to nonexistent gitdir) must return null rather than walking upward
    const brokenWt = join(repo, 'packages', 'broken-wt')
    mkdirSync(brokenWt, { recursive: true })
    writeFileSync(join(brokenWt, '.git'), 'gitdir: ./nonexistent\n')
    assert.equal(await refreshGitBranch(brokenWt, { now: 5000 }), null)
    assert.equal(resolveGitBranch(brokenWt, { now: 5000 }), null)
  } finally {
    clearGitBranchCache()
    rmSync(root, { recursive: true, force: true })
  }
})

test('countActiveBackground tracks keyed and unkeyed jobs and subagents safely', () => {
  const counts = countActiveBackground({
    events: [
      { type: 'job/registered', data: { jobId: 'j1', kind: 'shell' } },
      { type: 'job/registered', data: { jobId: 'j2', kind: 'build' } },
      { type: 'job/settled', data: { jobId: 'j1' } },
      { type: 'job/registered', data: { kind: 'lint', label: 'unkeyed' } },
      { type: 'subagent/start', data: { subagentId: 'a1', name: 'auditor' } },
      { type: 'subagent/start', data: { name: 'helper' } },
      { type: 'subagent/end', data: { name: 'helper' } },
    ],
  })
  assert.deepEqual(counts, { jobs: 2, agents: 1 })

  // Floor at 0 when settled/end arrive without prior registered/start
  assert.deepEqual(countActiveBackground({
    events: [
      { type: 'job/settled', data: {} },
      { type: 'subagent/end', data: {} },
    ],
  }), { jobs: 0, agents: 0 })
})

test('Layout B renders 2-row workbench with jobs/agents, telemetry, sparkline, and context bar', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const state = makeState({
    cwd: '/tmp/dsh-trail',
    events: [
      { type: 'tool/call', data: { callId: 'c1', name: 'read_file' } },
      { type: 'job/registered', data: { jobId: 'j1', kind: 'shell' } },
      { type: 'subagent/start', data: { subagentId: 'a1', name: 'auditor' } },
    ],
  })
  const rows = renderTopStatusBar(state, {
    connected: true,
    running: true,
    spin: 2,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 148,
  }, 120, { layout: 'B', palette: pal, now: 2000, branch: 'feat/bottom-status-bar' })

  assert.equal(rows.length, 2)
  const p1 = stripAnsi(rows[0])
  const p2 = stripAnsi(rows[1])
  assert.equal(visibleWidth(rows[0]), 120)
  assert.equal(visibleWidth(rows[1]), 120)
  assert.ok(p1.includes('\u25cf'))
  assert.ok(p1.includes('修复 Kitty 协议与顶栏设计'))
  assert.ok(p1.includes('#ffa83ac9'))
  assert.ok(p1.includes('(git:feat/bottom-status-bar)'))
  assert.equal(p1.includes('\uE0A0'), false)
  assert.ok(p1.includes('1 job · 1 agent'))

  assert.ok(p2.includes('yuki · carbon-high'))
  assert.ok(p2.includes('运行中'))
  assert.ok(p2.includes('1.0s'))
  assert.ok(p2.includes('148c/s'))
  assert.ok(p2.includes(SPARK_FRAMES[2]))
  assert.ok(p2.includes('ctx 42%'))

  // When stream stalls (>1.5s) while tool/background jobs are active, Layout B switches to 工具执行中
  const stalledB = renderTopStatusBar(state, {
    connected: true,
    running: true,
    spin: 2,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 148,
  }, 120, { layout: 'B', palette: pal, now: 5000, branch: 'feat/bottom-status-bar' })
  assert.ok(stripAnsi(stalledB[1]).includes('工具执行中'))

  // Disconnected + high watermark (>=90% uses error color) + idle summary
  const highState = makeState({ projectedTokens: 95000, contextWindow: 100000 })
  const idleRows = renderTopStatusBar(highState, {
    connected: false,
    running: false,
    lastTurnDurationMs: 2500,
  }, 120, { layout: 'B', palette: pal, branch: null })
  assert.ok(stripAnsi(idleRows[0]).includes('\u25cb 重连中'))
  assert.ok(stripAnsi(idleRows[1]).includes('空闲 · 上轮 2.5s'))
  assert.ok(idleRows[1].includes(pal.error))
  assert.ok(stripAnsi(idleRows[1]).includes('ctx 95%') && stripAnsi(idleRows[1]).includes('!'))
})

test('Layout C (default) keeps top identity byte-identical across streaming ticks and puts telemetry on bottom divider', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const state = makeState({ cwd: '/tmp/dsh-trail' })
  const opts = { layout: 'C', palette: pal, branch: 'feat/bottom-status-bar' }

  const topTick1 = renderTopStatusBar(state, {
    connected: true,
    running: true,
    spin: 0,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 50,
  }, 120, { ...opts, now: 2000 })

  const topTick2 = renderTopStatusBar(state, {
    connected: true,
    running: true,
    spin: 4,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 8400,
    streamChars: 900,
  }, 120, { ...opts, now: 8400 })

  assert.equal(topTick1.length, 1)
  assert.equal(topTick1[0], topTick2[0], 'Layout C top bar must stay byte-identical across streaming ticks')
  const topPlain = stripAnsi(topTick1[0])
  assert.ok(topPlain.includes('#ffa83ac9'))
  assert.ok(topPlain.includes('yuki · carbon-high │ ctx 42%'))
  assert.equal(topPlain.includes('c/s'), false)
  assert.equal(topPlain.includes(SPARK_FRAMES[0]), false)

  const divRunning = renderBottomDivider(state, {
    connected: true,
    running: true,
    spin: 3,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 148,
  }, 120, { layout: 'C', palette: pal, now: 2000, keymap: createKeymap() })
  assert.equal(divRunning.ruleLabelRole, 'warning')
  assert.ok(divRunning.ruleLabel.includes('运行中'))
  assert.ok(divRunning.ruleLabel.includes('1.0s'))
  assert.ok(divRunning.ruleLabel.includes('148c/s'))
  assert.ok(divRunning.ruleLabel.includes(SPARK_FRAMES[3]))
  assert.equal(divRunning.ruleRight, '⇧⏎ 换行 · ^O 折叠 · ^B 分屏')

  // Steer & search coordination
  const divSteer = renderBottomDivider(state, { running: true, spin: 1 }, 100, {
    layout: 'C',
    ui: { steer: true },
  })
  assert.equal(divSteer.ruleLabelRole, 'steerAccent')
  assert.ok(divSteer.ruleLabel.startsWith('⇢ 插话模式'))
  assert.ok(divSteer.ruleLabel.includes('运行中'))

  const divSearch = renderBottomDivider(state, { running: true, spin: 1 }, 100, {
    layout: 'C',
    ui: { search: { query: 'needle', matches: [{ seq: 1 }], index: 0 } },
  })
  assert.equal(divSearch.ruleLabelRole, 'steerAccent')
  assert.ok(divSearch.ruleLabel.includes('搜索 "needle" 1/1'))
})

test('80-col narrow truncation, visibility toggles, CJK width bounds, and capability none/mono degradation', () => {
  const longCjk = makeState({
    id: 'session-12345678',
    title: '超长中文标题宽度防溢出测试会话'.repeat(4),
    cwd: 'D:\\workspace\\very\\deep\\dsh-trail',
    gitBranch: 'feat/super-long-branch-name',
    agentPreset: 'engineer',
    model: 'deepseek-reasoner',
    projectedTokens: 42000,
    contextWindow: 100000,
  })

  // Narrow 80-col: drops branch (keeps leaf dir), drops preset (keeps model), drops 'ctx ' & gauge (keeps '42%')
  const narrowC = stripAnsi(renderTopStatusBar(longCjk, { connected: true }, 78, { layout: 'C', branch: 'feat/super-long-branch-name' })[0])
  assert.ok(narrowC.includes('dsh-trail'))
  assert.equal(narrowC.includes('feat/super-long-branch-name'), false)
  assert.ok(narrowC.includes('deepseek-reasoner │ 42%'))
  assert.equal(narrowC.includes('engineer ·'), false)
  assert.equal(narrowC.includes('ctx '), false)

  // Strict width enforcement across all widths and both layouts
  for (const layout of ['B', 'C']) {
    for (const width of [32, 40, 60, 78, 80, 100, 120]) {
      const rows = renderTopStatusBar(longCjk, {
        connected: true,
        running: true,
        spin: 1,
        turnStartedAt: 1000,
        streamStartedAt: 1000,
        streamUpdatedAt: 2000,
        streamChars: 200,
      }, width, { layout, now: 2000 })
      for (const row of rows) {
        assert.ok(visibleWidth(row) <= width, `layout=${layout} width=${width} overflowed: ${visibleWidth(row)}`)
      }
    }
  }

  // Visibility toggles: showSessionId=false, showBranch=false, showSparkline=false leave no stray separators
  const toggledTop = stripAnsi(renderTopStatusBar(longCjk, { connected: true }, 120, {
    layout: 'C',
    showSessionId: false,
    showBranch: false,
    branch: 'feat/x',
  })[0])
  assert.equal(toggledTop.includes('#12345678'), false)
  assert.equal(toggledTop.includes('feat/x'), false)
  assert.equal(toggledTop.includes('dsh-trail'), false)
  assert.equal(toggledTop.includes(' · engineer'), false)

  const toggledDiv = renderBottomDivider(longCjk, { connected: true, running: true, spin: 2 }, 120, {
    layout: 'C',
    showSparkline: false,
  })
  assert.equal(toggledDiv.ruleLabel.includes(SPARK_FRAMES[2]), false)

  // Capability none & mono theme emit zero unwanted SGR escapes
  for (const cap of ['truecolor', 'ansi256', 'basic16', 'none']) {
    const pal = paletteOf(createTheme('midnight', { capability: cap }), cap)
    const out = renderTopStatusBar(longCjk, { connected: true, running: true, spin: 0 }, 100, { layout: 'B', palette: pal })
    if (cap === 'none') {
      for (const row of out) assert.equal(/\x1b\[/.test(row), false, 'none must emit 0 SGR')
    } else if (cap === 'ansi256') {
      for (const row of out) assert.equal(/\x1b\[(?:38|48);2;/.test(row), false, 'ansi256 must emit 0 truecolor')
    }
  }
})

test('Layout C bottom divider omits unbound shortcuts, formats rebound non-Ctrl keys, and truncates CJK git branches safely', () => {
  // Explicitly unbound shortcuts omitted
  const unboundPartial = createKeymap({ 'app:prefix': false, 'tools:cycle-level': false })
  const resPartial = renderBottomDivider({}, {}, 100, { layout: 'C', showShortcuts: true, keymap: unboundPartial })
  const rightPartial = stripAnsi(resPartial.ruleRight)
  assert.doesNotMatch(rightPartial, /\^O/)
  assert.doesNotMatch(rightPartial, /\^B/)
  assert.match(rightPartial, /换行/)

  const unboundAll = createKeymap({ 'input:newline': null, 'tools:cycle-level': false, 'app:prefix': '' })
  const resAll = renderBottomDivider({}, {}, 100, { layout: 'C', keymap: unboundAll })
  assert.equal(resAll.ruleRight, '')

  // Rebound non-Ctrl keys
  const rebound = createKeymap({ 'tools:cycle-level': 'f3', 'app:prefix': 'home' })
  const resRebound = renderBottomDivider({}, {}, 100, { layout: 'C', keymap: rebound })
  const rightRebound = stripAnsi(resRebound.ruleRight)
  assert.match(rightRebound, /F3 折叠/)
  assert.match(rightRebound, /Home 分屏/)
  assert.doesNotMatch(rightRebound, /\^O|\^B/)

  // CJK git branch truncation across Layout B & Layout C
  const cjkState = makeState({
    cwd: 'D:\\repos\\dsh-trail',
    gitBranch: 'feat/中文超长分支名称🚀测试截断边界',
    title: '分支截断测试',
  })
  for (const layout of ['B', 'C']) {
    for (const width of [60, 80, 100, 120]) {
      const rows = renderTopStatusBar(cjkState, { connected: true }, width, { layout })
      for (const row of rows) {
        assert.ok(visibleWidth(row) <= width, `layout=${layout} width=${width} overflowed`)
        assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(row), false)
      }
    }
  }
})

test('status-bar formatCompactShortcut normalizes case for Ctrl+ and Shift+Enter overrides', () => {
  const km = createKeymap({ 'app:prefix': 'Ctrl+T', 'tools:cycle-level': 'Ctrl+O', 'input:newline': 'Shift+Enter' })
  const div = renderBottomDivider({ events: [], streaming: new Map() }, { connected: true, running: false }, 120, { layout: 'C', keymap: km })
  assert.equal(div.ruleRight, '⇧⏎ 换行 · ^O 折叠 · ^T 分屏')
})

test('tool-wait and >1.5s stalled streams omit stale c/s and sparkline in Layout B & C', () => {
  const toolWaitState = makeState({
    events: [{ type: 'tool/call', data: { callId: 'c-ssh', name: 'bash' } }],
  })
  const extra = {
    connected: true,
    running: true,
    spin: 2,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 186,
  }

  // Active streaming (within 1.5s): shows rate and sparkline
  const activeC = renderBottomDivider(toolWaitState, extra, 120, { layout: 'C', now: 3000 })
  assert.ok(activeC.ruleLabel.includes('运行中'))
  assert.ok(activeC.ruleLabel.includes('93c/s'))
  assert.ok(activeC.ruleLabel.includes(SPARK_FRAMES[2]))

  // Stale (>1.5s since last delta during long SSH tool wait): omits c/s and sparkline, switches Layout C verb to 工具执行中
  const staleC = renderBottomDivider(toolWaitState, extra, 120, { layout: 'C', now: 12000 })
  assert.ok(staleC.ruleLabel.includes('工具执行中'))
  assert.ok(staleC.ruleLabel.includes('11.0s'))
  assert.equal(staleC.ruleLabel.includes('c/s'), false)
  assert.equal(staleC.ruleLabel.includes(SPARK_FRAMES[2]), false)

  const staleB = renderTopStatusBar(toolWaitState, extra, 120, { layout: 'B', now: 12000 })
  const staleBPlain = stripAnsi(staleB[1])
  assert.ok(staleBPlain.includes('工具执行中'))
  assert.ok(staleBPlain.includes('11.0s'))
  assert.equal(staleBPlain.includes('c/s'), false)
  assert.equal(staleBPlain.includes(SPARK_FRAMES[2]), false)
})

test('D8: narrow <120 cols (80 & 100) surfaces active background jobs/subagents in Layout B Row 1 and Layout C divider while keeping Layout C top bar static', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const bgEvents = [
    { type: 'job/registered', data: { jobId: 'j1', kind: 'shell' } },
    { type: 'subagent/start', data: { subagentId: 'a1', name: 'auditor' } },
    { type: 'subagent/start', data: { subagentId: 'a2', name: 'verifier' } },
  ]
  const activeState = makeState({
    id: 'session-d8narrow1234',
    title: '窄屏后台任务摘要验证超长中文标题'.repeat(2),
    cwd: 'D:\\workspace\\very\\deep\\dsh-trail',
    gitBranch: 'feat/v0.5-phase1-cleanup',
    events: bgEvents,
  })
  const idleState = makeState({
    id: 'session-d8narrow1234',
    title: '窄屏后台任务摘要验证超长中文标题'.repeat(2),
    cwd: 'D:\\workspace\\very\\deep\\dsh-trail',
    gitBranch: 'feat/v0.5-phase1-cleanup',
    events: [],
  })

  for (const width of [80, 100]) {
    // Layout B Row 1 keeps active job/subagent badge visible at 80 and 100 cols
    const rowsB = renderTopStatusBar(activeState, { connected: false, running: true, spin: 1 }, width, { layout: 'B', palette: pal })
    const plainB1 = stripAnsi(rowsB[0])
    assert.equal(visibleWidth(rowsB[0]), width)
    assert.ok(plainB1.includes('\u2699\uFE0E 1 job \u00b7 2 agent'), `width=${width} Layout B Row 1 missing bg badge: ${plainB1}`)
    assert.equal(/\u2699(?!\uFE0E)/.test(rowsB[0]), false, 'gear symbol keeps U+FE0E selector')

    // Layout C top bar remains 100% static regardless of active jobs/agents or streaming ticks
    const topCIdle = renderTopStatusBar(idleState, { connected: true, running: false }, width, { layout: 'C', palette: pal })
    const topCBgIdle = renderTopStatusBar(activeState, { connected: true, running: false }, width, { layout: 'C', palette: pal })
    const topCBgRunning = renderTopStatusBar(activeState, {
      connected: true,
      running: true,
      spin: 3,
      turnStartedAt: 1000,
      streamStartedAt: 1000,
      streamUpdatedAt: 2000,
      streamChars: 240,
    }, width, { layout: 'C', palette: pal, now: 2000 })
    assert.equal(topCIdle[0], topCBgIdle[0], `width=${width} Layout C top bar must ignore bg counts`)
    assert.equal(topCIdle[0], topCBgRunning[0], `width=${width} Layout C top bar must stay static during turns`)

    // Layout C bottom divider surfaces compact bg summary when idle (both with and without lastTurnDurationMs) and when running
    const divIdleNoTurn = renderBottomDivider(activeState, { connected: true, running: false }, width, { layout: 'C', palette: pal, keymap: createKeymap() })
    assert.equal(divIdleNoTurn.ruleLabelRole, 'warning')
    assert.ok(divIdleNoTurn.ruleLabel.includes('\u2699\uFE0E 1 \u25c8 2'), `width=${width} idle divider missing bg summary: ${divIdleNoTurn.ruleLabel}`)
    assert.ok(visibleWidth(divIdleNoTurn.ruleLabel) <= width)
    assert.ok(visibleWidth(divIdleNoTurn.ruleRight) <= width)

    const divIdleWithTurn = renderBottomDivider(activeState, { connected: true, running: false, lastTurnDurationMs: 2500 }, width, { layout: 'C', palette: pal, keymap: createKeymap() })
    assert.ok(divIdleWithTurn.ruleLabel.includes('空闲 \u00b7 2.5s'))
    assert.ok(divIdleWithTurn.ruleLabel.includes('\u2699\uFE0E 1 \u25c8 2'))
    assert.ok(visibleWidth(divIdleWithTurn.ruleLabel) <= width)

    const divRunning = renderBottomDivider(activeState, {
      connected: true,
      running: true,
      spin: 2,
      turnStartedAt: 1000,
      streamStartedAt: 1000,
      streamUpdatedAt: 2000,
      streamChars: 148,
      queueSize: 1,
    }, width, { layout: 'C', palette: pal, now: 2000, keymap: createKeymap() })
    assert.ok(divRunning.ruleLabel.includes('运行中'))
    assert.ok(divRunning.ruleLabel.includes('\u2699\uFE0E 1 \u25c8 2'))
    assert.ok(visibleWidth(divRunning.ruleLabel) <= width)
    assert.equal(/\u2699(?!\uFE0E)/.test(divRunning.ruleLabel), false, 'divider gear symbol keeps U+FE0E selector')
  }

  // Jobs-only and agents-only compact badges on narrow Layout C divider
  const jobsOnly = makeState({ events: [{ type: 'job/registered', data: { jobId: 'j1' } }] })
  const agentsOnly = makeState({ events: [{ type: 'subagent/start', data: { subagentId: 'a1' } }] })
  assert.equal(renderBottomDivider(jobsOnly, { running: false }, 80, { layout: 'C' }).ruleLabel, '\u2699\uFE0E 1')
  assert.equal(renderBottomDivider(agentsOnly, { running: false }, 80, { layout: 'C' }).ruleLabel, '\u25c8 1')
})
