import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  selectRecentActivity,
  parseGitStatusPorcelainV2,
  resolveGitStatusSummary,
  refreshGitStatusSummary,
  clearGitStatusCache,
  formatGitStatusText,
} from '../src/ui/session-metrics.mjs'

test('selectRecentActivity uses WeakMap watermark cache, handles append & truncation, and extracts Top 5 files + 4 tool outcomes', () => {
  assert.deepEqual(selectRecentActivity(null), { recentFiles: [], recentTools: [] })
  assert.deepEqual(selectRecentActivity({ events: [] }), { recentFiles: [], recentTools: [] })

  const events = [
    {
      seq: 1,
      type: 'tool/call',
      data: {
        callId: 'c1',
        name: 'edit_file',
        arguments: { file_path: 'src/a.mjs', old_string: 'x', new_string: 'x\ny' },
      },
    },
    { seq: 2, type: 'tool/result', data: { callId: 'c1', isError: false } },
    {
      seq: 3,
      type: 'tool/call',
      data: { callId: 'c2', name: 'bash', arguments: { command: 'npm test' } },
    },
    { seq: 4, type: 'tool/result', data: { callId: 'c2', isError: true } },
    {
      seq: 5,
      type: 'tool/ptc-dispatch',
      data: { name: 'write_file', arguments: { path: 'src/b.mjs', content: 'line1\nline2\n' }, isError: false },
    },
  ]

  const state = { events }
  const first = selectRecentActivity(state)
  assert.equal(first.recentFiles.length, 2)
  assert.equal(first.recentFiles[0].path, 'src/b.mjs')
  assert.equal(first.recentFiles[1].path, 'src/a.mjs')
  assert.equal(first.recentTools.length, 3)
  assert.deepEqual(first.recentTools.map(t => ({ verb: t.verb, ok: t.ok })), [
    { verb: 'edit', ok: true },
    { verb: 'bash', ok: false },
    { verb: 'edit', ok: true },
  ])

  // Append-only incremental update reuses WeakMap cache
  events.push(
    { seq: 6, type: 'tool/call', data: { callId: 'c3', name: 'write_file', arguments: { path: 'src/c.mjs', content: '1' } } },
    { seq: 7, type: 'tool/result', data: { callId: 'c3', isError: false } },
    { seq: 8, type: 'tool/call', data: { callId: 'c4', name: 'write_file', arguments: { path: 'src/d.mjs', content: '1' } } },
    { seq: 9, type: 'tool/result', data: { callId: 'c4', isError: false } },
    { seq: 10, type: 'tool/call', data: { callId: 'c5', name: 'write_file', arguments: { path: 'src/e.mjs', content: '1' } } },
    { seq: 11, type: 'tool/result', data: { callId: 'c5', isError: false } },
    { seq: 12, type: 'tool/call', data: { callId: 'c6', name: 'write_file', arguments: { path: 'src/f.mjs', content: '1' } } },
    { seq: 13, type: 'tool/result', data: { callId: 'c6', isError: false } },
  )

  const second = selectRecentActivity(state)
  assert.equal(second.recentFiles.length, 5, 'default maxFiles = 5')
  assert.deepEqual(second.recentFiles.map(f => f.path), [
    'src/f.mjs', 'src/e.mjs', 'src/d.mjs', 'src/c.mjs', 'src/b.mjs',
  ])
  assert.equal(second.recentTools.length, 4, 'default maxTools = 4')

  // In-place truncation resets cache cleanly
  events.length = 2
  events[0] = { seq: 100, type: 'tool/call', data: { callId: 'x1', name: 'grep_search', arguments: { pattern: 'foo' } } }
  events[1] = { seq: 101, type: 'tool/result', data: { callId: 'x1', isError: false } }
  const afterTruncate = selectRecentActivity(state)
  assert.equal(afterTruncate.recentFiles.length, 0)
  assert.equal(afterTruncate.recentTools.length, 1)
  assert.equal(afterTruncate.recentTools[0].verb, 'grep')
})

test('parseGitStatusPorcelainV2 parses branch, modified/renamed/unmerged, untracked, and detached HEAD', () => {
  const dirty = parseGitStatusPorcelainV2([
    '# branch.oid 0123456789abcdef',
    '# branch.head dev',
    '1 M. N... 100644 100644 100644 a b src/a.mjs',
    '2 R. N... 100644 100644 100644 a b R100 src/new.mjs\tsrc/old.mjs',
    'u UU N... 100644 100644 100644 100644 a b c src/conflict.mjs',
    '? untracked.txt',
    '! ignored.log',
  ].join('\n'))

  assert.deepEqual(dirty, {
    branch: 'dev',
    modified: 3,
    untracked: 1,
    dirty: true,
    dirtyText: 'dev (M3 ?1)',
  })

  const clean = parseGitStatusPorcelainV2([
    '# branch.oid 0123456789abcdef',
    '# branch.head main',
  ].join('\n'))
  assert.deepEqual(clean, {
    branch: 'main',
    modified: 0,
    untracked: 0,
    dirty: false,
    dirtyText: 'main',
  })

  const detached = parseGitStatusPorcelainV2([
    '# branch.oid deadbeef12345678',
    '# branch.head (detached)',
    '? extra.md',
  ].join('\n'))
  assert.equal(detached.branch, 'deadbee')
  assert.equal(detached.dirtyText, 'deadbee (?1)')

  assert.equal(parseGitStatusPorcelainV2(''), null)
  assert.equal(formatGitStatusText('dev', 3, 1), 'dev (M3 ?1)')
  assert.equal(formatGitStatusText('dev', 0, 0), 'dev')
})

test('resolveGitStatusSummary returns null for non-local, caches TTL, and probes real temp git repo', async t => {
  clearGitStatusCache()
  assert.equal(resolveGitStatusSummary('D:\\repo', { isLocal: false }), null)
  assert.equal(resolveGitStatusSummary('', { isLocal: true }), null)

  // Async SWR with lookup injection & onUpdate callback
  const updates = []
  let resolveLookup = null
  const pendingPromise = new Promise(resolve => { resolveLookup = resolve })
  const initial = resolveGitStatusSummary('/tmp/fake-repo-v07', {
    isLocal: true,
    now: 1000,
    lookup: () => pendingPromise,
    onUpdate: summary => updates.push(summary),
  })
  assert.equal(initial, null, 'non-blocking on cold cache')

  resolveLookup('# branch.head feat/v07\n1 .M N... 100644 100644 100644 a b f.mjs\n? q.txt\n')
  await pendingPromise
  await new Promise(resolve => setImmediate(resolve))

  assert.equal(updates.length, 1)
  assert.equal(updates[0].dirtyText, 'feat/v07 (M1 ?1)')

  const cached = resolveGitStatusSummary('/tmp/fake-repo-v07', {
    isLocal: true,
    now: 2000,
    cacheTtlMs: 5000,
    lookup: () => { throw new Error('should use cached entry') },
  })
  assert.equal(cached.dirtyText, 'feat/v07 (M1 ?1)')

  // Real isolated temp git repo
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-metrics-git-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const git = args => execFileSync('git', args, { cwd: dir, windowsHide: true, encoding: 'utf8' })
  git(['init', '-b', 'dev'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Tester'])
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'v1\n', 'utf8')
  git(['add', 'tracked.txt'])
  git(['commit', '-m', 'init'])

  const cleanSummary = await refreshGitStatusSummary(dir, { isLocal: true, now: 3000 })
  assert.equal(cleanSummary.branch, 'dev')
  assert.equal(cleanSummary.dirty, false)
  assert.equal(cleanSummary.dirtyText, 'dev')

  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'v2\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'new.txt'), 'untracked\n', 'utf8')
  const dirtySummary = await refreshGitStatusSummary(dir, { isLocal: true, now: 4000 })
  assert.equal(dirtySummary.dirtyText, 'dev (M1 ?1)')
})
