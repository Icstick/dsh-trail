import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createGitPanel, parsePorcelainV2, parseGitLog } from '../src/ui/git-panel.mjs'
import { createGitPane } from '../src/ui/git-pane.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const COLOR_PALETTE = paletteOf(null, 'basic16')

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function runGitSync(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.fail('Timed out waiting for condition')
}

describe('parsePorcelainV2', () => {
  it('parses branch metadata, staged, unstaged, renames, unmerged, untracked, skips ignored, and strips control chars', () => {
    const sample = [
      '# branch.oid 0123456789abcdef',
      '# branch.head feat/\x1b[31mcolored\x1b[0m-branch',
      '# branch.upstream origin/main\x1b]0;evil\x07',
      '# branch.ab +3 -2',
      '1 M. N... 100644 100644 100644 aaa bbb src/staged.mjs',
      '1 .M N... 100644 100644 100644 aaa bbb src/unstaged file.mjs',
      '1 MM N... 100644 100644 100644 aaa bbb src/both.mjs',
      '2 R. N... 100644 100644 100644 aaa bbb R100 src/new name.mjs\tsrc/old name.mjs',
      'u UU N... 100644 100644 100644 100644 aaa bbb ccc src/\x1b[33mconflict.mjs',
      '? untracked/\x1b[2Jfile.txt',
      '! ignored.log',
    ].join('\n')

    const parsed = parsePorcelainV2(sample)
    assert.equal(parsed.branch.oid, '0123456789abcdef')
    assert.equal(parsed.branch.head, 'feat/colored-branch')
    assert.equal(parsed.branch.upstream, 'origin/main')
    assert.equal(parsed.branch.ahead, 3)
    assert.equal(parsed.branch.behind, 2)

    assert.equal(parsed.staged.length, 3)
    assert.deepEqual(
      parsed.staged.map(e => ({ path: e.path, origPath: e.origPath, code: e.code })),
      [
        { path: 'src/staged.mjs', origPath: null, code: 'M' },
        { path: 'src/both.mjs', origPath: null, code: 'M' },
        { path: 'src/new name.mjs', origPath: 'src/old name.mjs', code: 'R' },
      ],
    )

    assert.equal(parsed.unstaged.length, 3)
    assert.deepEqual(
      parsed.unstaged.map(e => ({ path: e.path, code: e.code, unmerged: e.unmerged })),
      [
        { path: 'src/unstaged file.mjs', code: 'M', unmerged: false },
        { path: 'src/both.mjs', code: 'M', unmerged: false },
        { path: 'src/conflict.mjs', code: 'U', unmerged: true },
      ],
    )

    assert.deepEqual(parsed.untracked.map(e => e.path), ['untracked/file.txt'])
  })

  it('decodes git-quoted paths and strips embedded control characters', () => {
    const sample = '? "dir/esc\\033[31mfile.txt"\n'
    const parsed = parsePorcelainV2(sample)
    assert.deepEqual(parsed.untracked.map(e => e.path), ['dir/escfile.txt'])
  })
})

describe('parseGitLog', () => {
  it('parses unit-separator formatted git log entries and strips control sequences', () => {
    const raw = [
      'abc1234\x1f2 hours ago\x1fAlice\x1b[31m\x1f\x1b]0;title\x07feat: add \x1b[32mgit\x1b[0m panel',
      'def5678\x1fyesterday\x1fBob\x1ffix: handle spaces & tabs\tcleanly',
      'malformed-line',
    ].join('\n')

    const commits = parseGitLog(raw)
    assert.equal(commits.length, 2)
    assert.deepEqual(commits[0], {
      hash: 'abc1234',
      relTime: '2 hours ago',
      author: 'Alice',
      subject: 'feat: add git panel',
    })
    assert.deepEqual(commits[1], {
      hash: 'def5678',
      relTime: 'yesterday',
      author: 'Bob',
      subject: 'fix: handle spaces & tabs cleanly',
    })
  })
})

describe('createGitPanel remote and security guards', () => {
  it('never invokes git in remote mode (!isLocal) and renders clear notice', async () => {
    let gitCalls = 0
    let closed = false
    let splitPromoted = false
    const panel = createGitPanel({
      cwd: '/remote/repo',
      isLocal: false,
      runGit: () => {
        gitCalls += 1
        throw new Error('runGit must not be called when isLocal is false')
      },
      onClose: () => { closed = true },
      onPromoteSplit: () => { splitPromoted = true },
    })

    await panel.refresh()
    panel.handleKey('Tab')
    panel.handleKey('\r')
    panel.handleKey('r')
    panel.setCwd('/remote/other')

    const frame = panel.renderLines(80, COLOR_PALETTE, { height: 12 })
    assert.equal(gitCalls, 0)
    assert.ok(frame.title.includes('· 远端（只读不可用）'))
    const plain = frame.lines.map(stripAnsi).join('\n')
    assert.ok(plain.includes('Git 面板仅支持本机回环工作区'))
    for (const line of frame.lines) {
      assert.ok(visibleWidth(line) <= 80)
    }

    assert.equal(panel.handleKey('s'), true)
    assert.equal(splitPromoted, true)
    assert.equal(panel.handleKey('q'), true)
    assert.equal(closed, true)
  })

  it('guards untracked preview against binary files, >512 KiB files, and path traversal', async () => {
    const tmpDir = makeTempDir('dsh-trail-git-guard-')
    try {
      fs.writeFileSync(path.join(tmpDir, 'binary.bin'), Buffer.from([0x41, 0x00, 0x42, 0x43]))
      fs.writeFileSync(path.join(tmpDir, 'huge.txt'), 'a'.repeat(512 * 1024 + 10))

      const panel = createGitPanel({
        cwd: tmpDir,
        autoLoad: false,
        runGit: async args => {
          if (args[0] === 'status') {
            return [
              '# branch.oid (initial)',
              '# branch.head main',
              '? binary.bin',
              '? huge.txt',
              '? ../escape.txt',
            ].join('\n')
          }
          if (args[0] === 'log') return ''
          throw new Error('Unexpected git command: ' + args.join(' '))
        },
      })

      await panel.refresh()
      await panel.openDiff()
      let frame = panel.renderLines(80, COLOR_PALETTE, { height: 12 })
      assert.ok(frame.lines.map(stripAnsi).join('\n').includes('二进制文件'))

      panel.handleKey('Backspace')
      panel.handleKey('j')
      await panel.openDiff()
      frame = panel.renderLines(80, COLOR_PALETTE, { height: 12 })
      assert.ok(frame.lines.map(stripAnsi).join('\n').includes('512 KiB'))

      panel.handleKey('h')
      panel.handleKey('j')
      await panel.openDiff()
      frame = panel.renderLines(80, COLOR_PALETTE, { height: 12 })
      assert.ok(frame.lines.map(stripAnsi).join('\n').includes('路径越界'))
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('rejects untracked preview of a symlink that escapes the repository', async t => {
    const repoDir = makeTempDir('dsh-trail-git-symlink-')
    const outsideDir = makeTempDir('dsh-trail-git-outside-')
    try {
      fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP-SECRET-OUTSIDE\n')
      fs.writeFileSync(path.join(repoDir, 'inside.txt'), 'inside-content\n')
      try {
        fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(repoDir, 'link.txt'), 'file')
      } catch (err) {
        t.skip(`此环境无法创建符号链接（${err.code ?? err.message}），跳过逃逸用例`)
        return
      }

      const panel = createGitPanel({
        cwd: repoDir,
        autoLoad: false,
        runGit: async args => {
          if (args[0] === 'status') {
            return [
              '# branch.oid (initial)',
              '# branch.head main',
              '? link.txt',
              '? inside.txt',
            ].join('\n')
          }
          if (args[0] === 'log') return ''
          throw new Error('Unexpected git command: ' + args.join(' '))
        },
      })

      await panel.refresh()
      await panel.openDiff()
      assert.equal(panel.mode, 'diff')
      const escaped = panel.renderLines(80, COLOR_PALETTE, { height: 12 }).lines.map(stripAnsi).join('\n')
      assert.ok(escaped.includes('路径越界'), 'a symlink escaping the repo must be rejected')
      assert.ok(!escaped.includes('TOP-SECRET-OUTSIDE'), 'outside content must not be rendered')

      panel.leaveDiff()
      panel.handleKey('j')
      await panel.openDiff()
      const inside = panel.renderLines(80, COLOR_PALETTE, { height: 12 }).lines.map(stripAnsi).join('\n')
      assert.ok(inside.includes('+inside-content'), 'in-repo untracked files must still preview')
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('caps diff preview at 2000 lines', async () => {
    const longDiff = [
      '--- a/big.txt',
      '+++ b/big.txt',
      '@@ -1,1 +1,2100 @@',
      ...Array.from({ length: 2100 }, (_, i) => `+line ${i + 1}`),
    ].join('\n')

    const panel = createGitPanel({
      cwd: '.',
      autoLoad: false,
      runGit: async args => {
        if (args[0] === 'status') {
          return '# branch.head main\n1 .M N... 100644 100644 100644 a b big.txt\n'
        }
        if (args[0] === 'log') return ''
        if (args[0] === 'diff') return longDiff
        throw new Error('Unexpected git command')
      },
    })

    await panel.refresh()
    await panel.openDiff()
    panel.handleKey('G')
    const frame = panel.renderLines(80, COLOR_PALETTE, { height: 20 })
    const plain = frame.lines.map(stripAnsi).join('\n')
    assert.ok(plain.includes('前 2000 行'))
    assert.ok(!plain.includes('+line 2050'))
  })
})

describe('createGitPanel & createGitPane real git repository integration', () => {
  it('loads branch, status groups, 20 commits, colored diff, tab toggle, refresh, copy, non-git dir, and pane adapter', async () => {
    const repoDir = makeTempDir('dsh-trail-git-repo-')
    const nonGitDir = makeTempDir('dsh-trail-nongit-')
    try {
      runGitSync(repoDir, ['init'])
      runGitSync(repoDir, ['config', 'user.name', 'Test User'])
      runGitSync(repoDir, ['config', 'user.email', 'test@example.com'])

      fs.writeFileSync(path.join(repoDir, 'staged.txt'), 'alpha\nbeta\n')
      fs.writeFileSync(path.join(repoDir, 'unstaged.txt'), 'one\ntwo\n')
      runGitSync(repoDir, ['add', 'staged.txt', 'unstaged.txt'])
      runGitSync(repoDir, ['commit', '-m', 'initial files'])

      for (let i = 1; i <= 21; i += 1) {
        runGitSync(repoDir, ['commit', '--allow-empty', '-m', `commit #${i}`])
      }

      // Create staged, unstaged, and untracked changes
      fs.writeFileSync(path.join(repoDir, 'staged.txt'), 'alpha\nbeta-staged\n')
      runGitSync(repoDir, ['add', 'staged.txt'])
      fs.writeFileSync(path.join(repoDir, 'unstaged.txt'), 'one\ntwo-modified\n')
      fs.writeFileSync(path.join(repoDir, 'untracked.txt'), 'hello untracked\nsecond line\n')

      const copied = []
      let updates = 0
      let closed = 0
      let promoted = 0
      const panel = createGitPanel({
        cwd: repoDir,
        autoLoad: false,
        onUpdate: () => { updates += 1 },
        onCopy: val => copied.push(val),
        onClose: () => { closed += 1 },
        onPromoteSplit: () => { promoted += 1 },
      })

      await panel.refresh()
      assert.ok(updates >= 1)
      assert.ok(panel.branch.head.length > 0)
      assert.deepEqual(panel.staged.map(e => e.path), ['staged.txt'])
      assert.deepEqual(panel.unstaged.map(e => e.path), ['unstaged.txt'])
      assert.deepEqual(panel.untracked.map(e => e.path), ['untracked.txt'])
      assert.equal(panel.commits.length, 20)
      assert.equal(panel.commits[0].subject, 'commit #21')

      // Render status list across widths + NO_COLOR
      for (const w of [28, 60, 100]) {
        const frame = panel.renderLines(w, COLOR_PALETTE, { height: 14, focused: true })
        for (const line of frame.lines) {
          assert.ok(visibleWidth(line) <= w, `line exceeded width ${w}: ${stripAnsi(line)}`)
        }
      }
      const noColorFrame = panel.renderLines(80, null, { height: 14 })
      assert.ok(!noColorFrame.lines.some(l => l.includes('\x1b')))

      // Copy selected status file path ('staged.txt')
      assert.equal(panel.handleKey('y'), true)
      assert.equal(copied.at(-1), 'staged.txt')

      // Open colored diff for staged.txt
      assert.equal(panel.handleKey('\r'), true)
      await waitFor(() => panel.mode === 'diff' && panel.renderLines(80, COLOR_PALETTE, { height: 20 }).lines.some(l => stripAnsi(l).includes('beta-staged')))
      const stagedDiffFrame = panel.renderLines(80, COLOR_PALETTE, { height: 20 })
      assert.ok(stagedDiffFrame.lines.some(l => /\x1b\[[0-9;]*m/.test(l)), 'expected SGR color sequences in diff')
      assert.ok(stagedDiffFrame.lines.map(stripAnsi).join('\n').includes('+beta-staged'))
      for (const line of stagedDiffFrame.lines) {
        assert.ok(visibleWidth(line) <= 80)
      }

      // Esc leaves diff view without closing panel
      assert.equal(panel.handleKey('\u001b'), true)
      assert.equal(panel.mode, 'list')
      assert.equal(closed, 0)

      // Navigate down to untracked.txt and preview diff
      panel.handleKey('j') // unstaged.txt
      panel.handleKey('j') // untracked.txt
      assert.equal(panel.handleKey('l'), true)
      assert.equal(panel.mode, 'diff')
      const untrackedDiff = panel.renderLines(80, COLOR_PALETTE, { height: 20 }).lines.map(stripAnsi).join('\n')
      assert.ok(untrackedDiff.includes('+hello untracked'))
      assert.equal(panel.handleKey('h'), true)
      assert.equal(panel.mode, 'list')

      // Modify unstaged.txt and refresh via 'r' key
      fs.writeFileSync(path.join(repoDir, 'unstaged.txt'), 'one\ntwo-refreshed\n')
      assert.equal(panel.handleKey('r'), true)
      panel.handleKey('g')
      panel.handleKey('j') // unstaged.txt
      await panel.openDiff()
      await waitFor(() => panel.renderLines(80, COLOR_PALETTE, { height: 20 }).lines.map(stripAnsi).join('\n').includes('two-refreshed'))
      assert.equal(panel.handleKey('Backspace'), true)

      // Tab toggles to commits tab
      assert.equal(panel.handleKey('\t'), true)
      assert.equal(panel.tab, 'commits')
      assert.equal(panel.handleKey('y'), true)
      assert.equal(copied.at(-1), panel.commits[0].hash)

      // Open commit diff (git show --stat --patch)
      await panel.openDiff()
      await waitFor(() => panel.mode === 'diff' && panel.renderLines(80, COLOR_PALETTE, { height: 20 }).lines.map(stripAnsi).join('\n').includes('commit #21'))
      assert.equal(panel.handleKey('Backspace'), true)

      // Promote split and close
      assert.equal(panel.handleKey('s'), true)
      assert.equal(promoted, 1)
      assert.equal(panel.handleKey('q'), true)
      assert.equal(closed, 1)

      // Non-git directory handling
      const nonGitPanel = createGitPanel({ cwd: nonGitDir, autoLoad: false })
      await nonGitPanel.refresh()
      const nonGitFrame = nonGitPanel.renderLines(80, COLOR_PALETTE, { height: 12 })
      assert.ok(nonGitFrame.title.includes('非仓库'))
      assert.ok(nonGitFrame.lines.map(stripAnsi).join('\n').includes('当前目录不是 Git 仓库'))

      // createGitPane contract test
      let paneUpdates = 0
      const pane = createGitPane({
        id: 'git-test-pane',
        cwd: repoDir,
        onUpdate: p => {
          paneUpdates += 1
          assert.equal(p, pane)
        },
      })
      assert.equal(pane.kind, 'git')
      assert.equal(pane.id, 'git-test-pane')
      assert.equal(pane.sessionId, null)
      assert.equal(pane.cwd, repoDir)
      assert.equal(pane.state, null)
      assert.deepEqual(pane.extra, { connected: true, running: false, note: '' })
      assert.equal(pane.scroll, 0)

      await pane.start()
      assert.ok(paneUpdates >= 1)
      assert.ok(pane.title.startsWith('Git · '))
      const paneFrame = pane.renderLines(70, COLOR_PALETTE, { height: 15, focused: true })
      assert.ok(Array.isArray(paneFrame.lines))
      assert.equal(typeof paneFrame.title, 'string')
      assert.equal(typeof paneFrame.subtitle, 'string')
      assert.equal(pane.handleKey('\t'), true)

      pane.setCwd(nonGitDir)
      assert.equal(pane.cwd, nonGitDir)
      await waitFor(() => pane.title.includes('非仓库'))

      const countBeforeStop = paneUpdates
      pane.stop()
      await pane.refresh()
      assert.equal(paneUpdates, countBeforeStop)
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true })
      fs.rmSync(nonGitDir, { recursive: true, force: true })
    }
  })
})
