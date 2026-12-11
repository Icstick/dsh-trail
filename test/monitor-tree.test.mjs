import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMonitorTree, flattenMonitorTree, DEFAULT_RECENT_DONE_MS } from '../src/session/monitor-tree.mjs'
import { TREE_BRANCH, TREE_LAST, THIN_RAIL } from '../src/render/symbols.mjs'

test('buildMonitorTree constructs parent-child subagent trees, guards cycles, and enforces status precedence & sorting', () => {
  const now = 1_000_000
  const rawSessions = [
    { sessionId: 'idle-old', title: 'Idle Old', updatedAt: now - 100_000, running: false },
    { sessionId: 'done-recent', title: 'Done Recent', updatedAt: now - 5_000, running: false },
    { sessionId: 'done-stale', title: 'Done Stale', updatedAt: now - DEFAULT_RECENT_DONE_MS - 5000, running: false },
    { sessionId: 'run-main', title: 'Main Runner', updatedAt: now - 2_000, running: true },
    {
      sessionId: 'sub-pending',
      title: 'Sub Pending',
      origin: 'subagent',
      parentSessionId: 'run-main',
      updatedAt: now - 1_000,
      running: true,
    },
    {
      sessionId: 'sub-err',
      title: 'Sub Error',
      origin: 'subagent',
      parentSessionId: 'run-main',
      updatedAt: now - 3_000,
      running: false,
    },
    {
      sessionId: 'sub-orphan',
      title: 'Orphan Sub',
      origin: 'subagent',
      parentSessionId: 'missing-parent',
      updatedAt: now - 4_000,
      running: true,
    },
    // Cycle pair: cyc-a <-> cyc-b
    {
      sessionId: 'cyc-a',
      title: 'Cycle A',
      origin: 'subagent',
      parentSessionId: 'cyc-b',
      updatedAt: now - 50_000,
      running: false,
    },
    {
      sessionId: 'cyc-b',
      title: 'Cycle B',
      origin: 'subagent',
      parentSessionId: 'cyc-a',
      updatedAt: now - 60_000,
      running: false,
    },
    { sessionId: 'archived-s', title: 'Archived', updatedAt: now, running: true },
    { sessionId: 'pinned-idle', title: 'Pinned Idle', updatedAt: now - 90_000, running: false },
    { sessionId: 'pending-root', title: 'Pending Root', updatedAt: now - 80_000, running: false },
  ]

  const pendingBySession = new Map([
    ['pending-root', [{ event: 'approval/request', request: { toolName: 'bash' } }]],
    ['sub-pending', { hasPending: true, count: 1, toolName: 'write_file' }],
  ])

  const summariesBySession = new Map([
    ['sub-err', { lastStatus: 'error', lastError: 'boom', running: false }],
    ['done-recent', { lastStatus: 'done', completedAt: now - 10_000 }],
    ['done-stale', { lastStatus: 'done', completedAt: now - DEFAULT_RECENT_DONE_MS - 1 }],
    ['run-main', { running: true, currentTool: 'grep_search', contextPercent: 42 }],
  ])

  const tree = buildMonitorTree(rawSessions, {
    archivedIds: new Set(['archived-s']),
    pendingBySession,
    summariesBySession,
    watchedIds: ['run-main'],
    pinnedIds: ['pinned-idle'],
    now,
  })

  // Archived excluded; sub-pending & sub-err attached under run-main; cyc-a & cyc-b do not loop
  const rootIds = tree.map(n => n.id)
  assert.equal(rootIds.includes('archived-s'), false)
  assert.equal(rootIds.includes('sub-pending'), false)
  assert.equal(rootIds.includes('sub-err'), false)
  assert.equal(rootIds.includes('sub-orphan'), true)
  assert.ok(rootIds.includes('cyc-a') || rootIds.includes('cyc-b'), 'cycle breaks cleanly with at least one root')

  // Sort order: pending-root (hasPending) -> pinned-idle (isPinned) -> run-main (running, newer) -> sub-orphan (running, older) -> done-recent -> ...
  assert.equal(rootIds[0], 'pending-root')
  assert.equal(rootIds[1], 'pinned-idle')
  assert.equal(rootIds[2], 'run-main')
  assert.equal(rootIds[3], 'sub-orphan')

  const pendingRoot = tree.find(n => n.id === 'pending-root')
  assert.equal(pendingRoot.status, 'pending')
  assert.equal(pendingRoot.pendingTool, 'bash')

  const mainNode = tree.find(n => n.id === 'run-main')
  assert.equal(mainNode.status, 'running')
  assert.equal(mainNode.isWatched, true)
  assert.equal(mainNode.currentTool, 'grep_search')
  assert.equal(mainNode.contextPercent, 42)
  assert.deepEqual(mainNode.children.map(c => c.id), ['sub-pending', 'sub-err'])
  assert.equal(mainNode.children[0].status, 'pending')
  assert.equal(mainNode.children[1].status, 'error')
  assert.equal(mainNode.children[1].lastError, 'boom')

  assert.equal(tree.find(n => n.id === 'done-recent').status, 'done')
  assert.equal(tree.find(n => n.id === 'done-stale').status, 'idle')
  assert.equal(tree.find(n => n.id === 'idle-old').status, 'idle')
})

test('buildMonitorTree status precedence: pending > error > running > done > idle', () => {
  const now = 500_000
  const tree = buildMonitorTree([
    { sessionId: 's1', title: 'Both Pending And Error', running: true, updatedAt: now },
    { sessionId: 's2', title: 'Error While Not Running', running: false, updatedAt: now },
    { sessionId: 's3', title: 'Error Field With Running', running: true, updatedAt: now },
  ], {
    pendingBySession: { s1: 1 },
    summariesBySession: {
      s1: { lastStatus: 'error', lastError: 'err', running: true },
      s2: { lastStatus: 'error', lastError: 'err2', running: false },
      s3: { lastError: 'old err', running: true },
    },
    now,
  })
  assert.equal(tree.find(n => n.id === 's1').status, 'pending')
  assert.equal(tree.find(n => n.id === 's2').status, 'error')
  assert.equal(tree.find(n => n.id === 's3').status, 'running')
})

test('flattenMonitorTree preserves ancestors on child filter match and builds tree prefixes', () => {
  const now = 1_000_000
  const tree = buildMonitorTree([
    { sessionId: 'p1', title: 'Alpha Parent', cwd: 'D:\\work\\alpha', running: true, updatedAt: now },
    { sessionId: 'c1', title: 'Beta Child', origin: 'subagent', parentSessionId: 'p1', running: true, updatedAt: now },
    { sessionId: 'c2', title: 'Gamma Child', origin: 'subagent', parentSessionId: 'p1', running: false, updatedAt: now - 1000 },
    { sessionId: 'gc1', title: 'DeepLeaf', origin: 'subagent', parentSessionId: 'c1', running: true, updatedAt: now },
    { sessionId: 'p2', title: 'Unrelated Root', cwd: '/tmp/other', running: false, updatedAt: now - 5000 },
  ], { now })

  const all = flattenMonitorTree(tree)
  assert.deepEqual(all.map(r => r.node.id), ['p1', 'c1', 'gc1', 'c2', 'p2'])
  assert.equal(all[0].treePrefix, '')
  assert.equal(all[1].treePrefix, `${TREE_BRANCH} `)
  assert.equal(all[2].treePrefix, `${THIN_RAIL} ${TREE_LAST} `)
  assert.equal(all[3].treePrefix, `${TREE_LAST} `)

  // Filtering by grandchild 'DeepLeaf' keeps p1 -> c1 -> gc1 and drops c2, p2
  const filtered = flattenMonitorTree(tree, { query: 'deepleaf' })
  assert.deepEqual(filtered.map(r => r.node.id), ['p1', 'c1', 'gc1'])
  assert.equal(filtered[0].depth, 0)
  assert.equal(filtered[1].depth, 1)
  assert.equal(filtered[1].treePrefix, `${TREE_LAST} `)
  assert.equal(filtered[2].depth, 2)

  // Windows path slash folding in query
  const cwdFiltered = flattenMonitorTree(tree, { query: 'work/alpha' })
  assert.deepEqual(cwdFiltered.map(r => r.node.id), ['p1'])
})
