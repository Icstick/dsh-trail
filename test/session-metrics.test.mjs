import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isFiniteNumber,
  isEpochSkewed,
  safeElapsedMs,
  resolveContextPressure,
  resolveTimingStats,
  selectEventActivity,
  countActiveBackground,
  hasActiveToolCall,
  selectSessionMetrics,
  clearGitBranchCache,
  refreshGitBranch,
  resolveGitBranch,
} from '../src/ui/session-metrics.mjs'

test('safeElapsedMs and isEpochSkewed guard 1970-epoch vs wall-clock timestamps', () => {
  assert.equal(isFiniteNumber(0), true)
  assert.equal(isFiniteNumber(Number.NaN), false)
  assert.equal(isEpochSkewed(1000, 1_700_000_000_000), true)
  assert.equal(isEpochSkewed(1000, 5000), false)
  assert.equal(safeElapsedMs(1000, null, 1_700_000_000_000), null)
  assert.equal(safeElapsedMs(1000, null, 3500), 2500)
  assert.equal(safeElapsedMs(5000, 3000, null), 0)
})

test('selectEventActivity memoizes incrementally by events watermark and resets on truncation/replacement', () => {
  let readsOfMid = 0
  const ev0 = { type: 'tool/call', data: { callId: 'c1' } }
  const ev1 = { type: 'job/registered', data: { jobId: 'j1' } }
  const ev2 = { type: 'subagent/start', data: { subagentId: 'a1' } }
  const events = [ev0, ev1, ev2]
  Object.defineProperty(events, 1, {
    enumerable: true,
    configurable: true,
    get() {
      readsOfMid += 1
      return ev1
    },
  })
  const st = { events, streaming: new Map() }

  assert.deepEqual(selectEventActivity(st), { jobs: 1, agents: 1, hasActiveTool: true })
  assert.equal(readsOfMid, 1)

  // Repeated queries at the same watermark perform zero re-scans of middle elements
  assert.deepEqual(countActiveBackground(st), { jobs: 1, agents: 1 })
  assert.equal(hasActiveToolCall(st), true)
  assert.equal(readsOfMid, 1)

  // Appending new events scans only the appended tail without re-reading index 1
  events.push({ type: 'tool/result', data: { message: { toolCallId: 'c1' } } })
  assert.deepEqual(selectEventActivity(st), { jobs: 1, agents: 1, hasActiveTool: false })
  assert.equal(readsOfMid, 1, 'incremental append must not re-scan index 1')

  // In-place truncation resets and recomputes cleanly
  events.length = 0
  assert.deepEqual(selectEventActivity(st), { jobs: 0, agents: 0, hasActiveTool: false })
})

test('selectSessionMetrics unifies context, timing, background counts, and Layout B/C toolsRunning', () => {
  const st = {
    events: [
      { type: 'tool/call', data: { callId: 'c1' } },
      { type: 'job/registered', data: { jobId: 'j1' } },
    ],
    projections: { contextPressure: { projectedTokens: 90, contextWindow: 100 } },
    streaming: new Map(),
  }

  // Actively streaming tokens -> toolsRunning is false so status shows 运行中 + rate/sparkline
  const streamingMetrics = selectSessionMetrics(st, {
    running: true,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 100,
  }, 2500)
  assert.equal(streamingMetrics.contextPressure.highWatermark, 'critical')
  assert.equal(streamingMetrics.timing.activelyStreaming, true)
  assert.equal(streamingMetrics.toolsRunning, false)
  assert.deepEqual(streamingMetrics.bgCounts, { jobs: 1, agents: 0 })

  // Stalled (>1.5s since delta) while tool/job active -> toolsRunning flips true
  const stalledMetrics = selectSessionMetrics(st, {
    running: true,
    turnStartedAt: 1000,
    streamStartedAt: 1000,
    streamUpdatedAt: 2000,
    streamChars: 100,
  }, 5000)
  assert.equal(stalledMetrics.timing.activelyStreaming, false)
  assert.equal(stalledMetrics.toolsRunning, true)

  // Idle -> toolsRunning is always false
  const idleMetrics = selectSessionMetrics(st, { running: false, lastTurnDurationMs: 1200 }, 5000)
  assert.equal(idleMetrics.toolsRunning, false)
  assert.equal(resolveContextPressure(st).percent, 90)
  assert.equal(resolveTimingStats(st, { running: false, lastTurnDurationMs: 1200 }, 5000).lastTurnDurationMs, 1200)
})

test('resolveGitBranch performs zero sync disk I/O on render hot path, refreshes asynchronously stale-while-revalidate, and supports test lookup injection', async () => {
  clearGitBranchCache()
  const root = mkdtempSync(join(tmpdir(), 'dsh-metrics-git-'))
  try {
    const repo = join(root, 'repo')
    const sub = join(repo, 'packages', 'ui')
    mkdirSync(join(repo, '.git', 'worktrees', 'wt1'), { recursive: true })
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/async-git\n')

    // Cold render-path lookup returns null synchronously and triggers background refresh
    let notified = null
    assert.equal(resolveGitBranch(repo, { now: 1000, onUpdate: branch => { notified = branch } }), null)
    // Concurrent refresh coalesces cleanly
    const [b1, b2] = await Promise.all([
      refreshGitBranch(repo, { now: 1000 }),
      refreshGitBranch(sub, { now: 1000 }),
    ])
    assert.equal(b1, 'feat/async-git')
    assert.equal(b2, 'feat/async-git')
    assert.equal(notified, 'feat/async-git')
    assert.equal(resolveGitBranch(repo, { now: 1500 }), 'feat/async-git')
    assert.equal(resolveGitBranch(sub, { now: 1500 }), 'feat/async-git')

    // Stale-while-revalidate: past TTL returns stale branch while refreshing asynchronously
    writeFileSync(join(repo, '.git', 'HEAD'), 'a1b2c3d4e5f678901234567890abcdef12345678\n')
    let updatedTo = null
    assert.equal(resolveGitBranch(repo, { now: 5000, onUpdate: branch => { updatedTo = branch } }), 'feat/async-git')
    // Wait briefly for background async refresh to land
    for (let i = 0; i < 40 && updatedTo === null; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.equal(updatedTo, 'a1b2c3d')
    assert.equal(resolveGitBranch(repo, { now: 5100 }), 'a1b2c3d')

    // Backward clock returns null and refreshes
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/clock-reset\n')
    assert.equal(resolveGitBranch(repo, { now: 1000 }), null)
    assert.equal(await refreshGitBranch(repo, { now: 1000 }), 'clock-reset')

    // Deterministic synchronous test lookup injection
    clearGitBranchCache()
    let calls = 0
    assert.equal(resolveGitBranch(repo, { now: 1000, lookup: () => { calls += 1; return 'injected-branch' } }), 'injected-branch')
    assert.equal(resolveGitBranch(repo, { now: 2000, lookup: () => { calls += 1; return 'changed' } }), 'injected-branch')
    assert.equal(calls, 1)
    assert.equal(resolveGitBranch(repo, { now: 5000, lookup: () => { calls += 1; return 'changed' } }), 'changed')
    assert.equal(calls, 2)

    // Worktree & broken worktree & isLocal=false
    const wt = join(root, 'wt')
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(repo, '.git', 'worktrees', 'wt1', 'HEAD'), 'ref: refs/heads/wt-branch\n')
    writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'wt1')}\n`)
    assert.equal(await refreshGitBranch(wt, { now: 5000 }), 'wt-branch')
    assert.equal(resolveGitBranch(wt, { isLocal: false, now: 5000 }), null)

    const brokenWt = join(repo, 'packages', 'broken-wt')
    mkdirSync(brokenWt, { recursive: true })
    writeFileSync(join(brokenWt, '.git'), 'gitdir: ./nonexistent\n')
    assert.equal(await refreshGitBranch(brokenWt, { now: 5000 }), null)
  } finally {
    clearGitBranchCache()
    rmSync(root, { recursive: true, force: true })
  }
})
