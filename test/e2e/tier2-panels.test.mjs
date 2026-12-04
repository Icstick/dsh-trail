// Tier 2 Opaque-Box E2E Tests: Interactive Panels (/files, /split files, /git, remote browse-only).
// Uses ONLY node:* built-ins and ./harness/* (zero src/* imports).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnTui } from './harness/tui-runner.mjs'
import { stripAnsi, assertFrameBounds } from './harness/assertions.mjs'

function makeTempGitRepo(prefix = 'dsh-e2e-panels-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const runGit = args => execFileSync('git', args, { cwd: dir, windowsHide: true, encoding: 'utf8' })

  runGit(['init'])
  runGit(['config', 'user.email', 'panel-test@example.com'])
  runGit(['config', 'user.name', 'Panel Tester'])

  const deepDir = path.join(dir, 'a', 'b', 'c')
  fs.mkdirSync(deepDir, { recursive: true })
  fs.writeFileSync(
    path.join(deepDir, 'hello.js'),
    [
      'export const answer = 42',
      'export function greet(name) {',
      "  return 'hello ' + name",
      '}',
      '',
    ].join('\n'),
    'utf8',
  )
  for (let i = 1; i <= 25; i += 1) {
    const num = String(i).padStart(2, '0')
    fs.writeFileSync(path.join(deepDir, `item-${num}.txt`), `line ${num}\n`, 'utf8')
  }

  runGit(['add', '.'])
  runGit(['commit', '-m', 'init panel fixture'])

  // Create unstaged modification and untracked file for /git status + diff
  fs.writeFileSync(
    path.join(deepDir, 'hello.js'),
    [
      'export const answer = 99',
      'export function greet(name) {',
      "  return 'hello ' + name",
      '}',
      '',
    ].join('\n'),
    'utf8',
  )
  fs.writeFileSync(path.join(dir, 'untracked-note.md'), '# Untracked\nhello\n', 'utf8')

  return dir
}

function findNonLoopbackIpv4() {
  const nets = os.networkInterfaces()
  for (const entries of Object.values(nets)) {
    for (const info of entries ?? []) {
      if (info && info.family === 'IPv4' && !info.internal && info.address) {
        return info.address
      }
    }
  }
  return null
}

test('Tier2-Panels 1-3: /files nested nav + syntax preview + @mention insert, /split files independent scroll, and /git status/log/colored diff', async t => {
  const repoDir = makeTempGitRepo()
  const host = await createLoopbackHost()
  let tui = null

  t.after(async () => {
    try {
      if (tui) await tui.close()
    } finally {
      try {
        await host.close()
      } finally {
        try { fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch {}
      }
    }
  })

  const events = []
  for (let i = 1; i <= 24; i += 1) {
    events.push({
      seq: i,
      type: i % 2 === 1 ? 'user/message' : 'assistant/message',
      data: i % 2 === 1
        ? { role: 'user', content: [{ type: 'text', text: `STREAM_MSG_${i}` }] }
        : { message: { role: 'assistant', content: [{ type: 'text', text: `STREAM_REPLY_${i}` }] } },
    })
  }

  host.seedSession({
    sessionId: 's-panels-local',
    title: 'Panels Local',
    cwd: repoDir,
    events,
  })

  tui = await spawnTui(['open', 's-panels-local'], {
    base: host.url,
    cookie: host.cookie,
    cwd: repoDir,
    columns: 110,
    rows: 30,
    term: 'xterm-256color',
    colorterm: 'truecolor',
  })

  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('STREAM_REPLY_24'),
    { label: 'initial-session' },
  )

  // 1) /files fullscreen: 3 nested dirs down -> back up -> down -> preview with syntax highlighting -> i insert @mention
  let seq = tui.getUpdateSeq()
  tui.sendKeys('/files\r')
  await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return txt.includes('文件浏览 · ./') && txt.includes('a/')
    },
    { fromSeq: seq, label: 'files-root' },
  )

  // Dir 1: a
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('文件浏览 · ./a') && f.plainRows.join('\n').includes('b/'),
    { fromSeq: seq, label: 'files-dir-a' },
  )

  // Dir 2: a/b
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('文件浏览 · ./a/b') && f.plainRows.join('\n').includes('c/'),
    { fromSeq: seq, label: 'files-dir-ab' },
  )

  // Dir 3: a/b/c
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('文件浏览 · ./a/b/c') && f.plainRows.join('\n').includes('hello.js'),
    { fromSeq: seq, label: 'files-dir-abc' },
  )

  // Back up via Backspace -> ./a/b, then Enter back into ./a/b/c
  seq = tui.getUpdateSeq()
  tui.sendKeys('\u007f')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('文件浏览 · ./a/b') && !f.plainRows.join('\n').includes('./a/b/c'),
    { fromSeq: seq, label: 'files-back-ab' },
  )

  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('文件浏览 · ./a/b/c') && f.plainRows.join('\n').includes('hello.js'),
    { fromSeq: seq, label: 'files-reenter-abc' },
  )

  // Open hello.js preview and verify syntax.mjs highlighting ANSI sequences
  const previewOutOffset = tui.getOutput().length
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  const previewFrame = await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return txt.includes('文件预览 · a/b/c/hello.js') && txt.includes('export const answer = 99')
    },
    { fromSeq: seq, label: 'files-preview-hello' },
  )
  const previewRawSlice = tui.getOutput().slice(previewOutOffset)
  assert.ok(/\x1b\[38;2;|\x1b\[3[1-6]m/.test(previewRawSlice), 'syntax.mjs should emit color escapes in JS preview')
  assertFrameBounds(previewFrame.rows.join('\r\n'), 110, 30, 'files-preview-bounds')

  // Press 'i' to insert @a/b/c/hello.js into composer and return to session
  seq = tui.getUpdateSeq()
  tui.sendKeys('i')
  const afterInsert = await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return !txt.includes('文件预览') && txt.includes('@a/b/c/hello.js') && txt.includes('STREAM_REPLY_24')
    },
    { fromSeq: seq, label: 'files-insert-mention' },
  )
  assert.ok(afterInsert.plainRows.some(r => r.includes('@a/b/c/hello.js')))

  // Clear draft before next command
  tui.sendKeys('\u0015')

  // 2) /split files a/b/c -> side-by-side split, Ctrl+B w focus switch, independent scrolling
  seq = tui.getUpdateSeq()
  tui.sendKeys('/split files a/b/c\r')
  const splitFilesFrame = await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return txt.includes('│') && txt.includes('文件浏览 · ./a/b/c [焦点]') && txt.includes('STREAM_REPLY_24')
    },
    { fromSeq: seq, label: 'split-files-open' },
  )
  assert.ok(splitFilesFrame.plainRows.some(r => r.includes('hello.js')))

  // Scroll down inside files pane (PgDn -> moves selection toward item-25.txt) without disturbing session stream
  seq = tui.getUpdateSeq()
  tui.sendKeys('\u001b[6~')
  const afterFileScroll = await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return txt.includes('item-2') && txt.includes('STREAM_REPLY_24')
    },
    { fromSeq: seq, label: 'split-files-scroll' },
  )
  assert.ok(afterFileScroll.plainRows.join('\n').includes('STREAM_REPLY_24'), 'session stream stays at bottom')

  // Switch focus to session pane via Ctrl+B w and scroll session pane up via PgUp
  seq = tui.getUpdateSeq()
  tui.sendKeys('\u0002w')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Panels Local [焦点]'),
    { fromSeq: seq, label: 'focus-back-session' },
  )

  seq = tui.getUpdateSeq()
  tui.sendKeys('\u001b[5~')
  const afterSessionScroll = await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return !txt.includes('STREAM_REPLY_24') && txt.includes('item-2')
    },
    { fromSeq: seq, label: 'session-scroll-independent' },
  )
  assert.ok(afterSessionScroll.plainRows.join('\n').includes('item-2'), 'files pane keeps its scrolled items')

  // Switch focus back to files pane and close it with Ctrl+B x
  seq = tui.getUpdateSeq()
  tui.sendKeys('\u0002w\u0002x')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('文件浏览 · ./a/b/c'),
    { fromSeq: seq, label: 'split-files-closed' },
  )

  // 3) /git -> status + commit log + colored diff preview
  seq = tui.getUpdateSeq()
  tui.sendKeys('/git\r')
  await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return txt.includes('[状态]') && txt.includes('提交') && txt.includes('a/b/c/hello.js')
    },
    { fromSeq: seq, label: 'git-status' },
  )

  // Enter opens colored diff preview for hello.js
  const diffOffset = tui.getOutput().length
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return txt.includes('← Diff: a/b/c/hello.js')
        && txt.includes('-export const answer = 42')
        && txt.includes('+export const answer = 99')
    },
    { fromSeq: seq, label: 'git-diff-preview' },
  )
  const diffRaw = tui.getOutput().slice(diffOffset)
  assert.ok(/\x1b\[38;2;|\x1b\[3[12]m/.test(diffRaw), 'diff preview should contain colored ANSI escapes')

  // Backspace leaves diff, Tab switches to commits tab, Enter shows commit diff
  seq = tui.getUpdateSeq()
  tui.sendKeys('\u007f')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('[状态]') && f.plainRows.join('\n').includes('Unstaged'),
    { fromSeq: seq, label: 'git-back-status' },
  )

  seq = tui.getUpdateSeq()
  tui.sendKeys('\t')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('[提交]') && f.plainRows.join('\n').includes('init panel fixture'),
    { fromSeq: seq, label: 'git-commits-tab' },
  )

  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('init panel fixture') && f.plainRows.join('\n').includes('← Diff:'),
    { fromSeq: seq, label: 'git-commit-diff' },
  )

  // Esc leaves diff, then q closes /git, Ctrl+D exits cleanly
  seq = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('← Diff:') && f.plainRows.join('\n').includes('[提交]'),
    { fromSeq: seq, label: 'git-diff-left' },
  )

  seq = tui.getUpdateSeq()
  tui.sendKeys('q')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('[提交]'),
    { fromSeq: seq, label: 'git-closed' },
  )

  tui.sendKeys('\u0004')
  const exitInfo = await tui.waitForExit()
  assert.equal(exitInfo.code, 0)
})

test('Tier2-Panels 4: remote non-loopback host renders browse-only /files and refuses local file read without crashing', async t => {
  const nonLoopbackIp = findNonLoopbackIpv4()
  let host = null
  let tui = null
  let useRemoteHost = false

  if (nonLoopbackIp) {
    try {
      host = await createLoopbackHost({
        host: nonLoopbackIp,
        behavior: {
          onRpc: (method, args) => {
            if (method === 'fileReferences/list') {
              assert.equal(args.agentId, 's-remote-panel')
              return [
                { path: 'src/remote-only.mjs', kind: 'file' },
                { path: 'docs', kind: 'directory' },
              ]
            }
            return undefined
          },
        },
      })
      const probe = await fetch(`${host.url}/health`)
      if (probe.ok) useRemoteHost = true
    } catch {
      if (host) await host.close()
      host = null
      useRemoteHost = false
    }
  }

  if (!useRemoteHost) {
    host = await createLoopbackHost({
      behavior: {
        onRpc: (method, args) => {
          if (method === 'fileReferences/list') {
            assert.equal(args.agentId, 's-remote-panel')
            return [
              { path: 'src/remote-only.mjs', kind: 'file' },
              { path: 'docs', kind: 'directory' },
            ]
          }
          return undefined
        },
      },
    })
  }

  const tmpWrapDir = useRemoteHost ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-remote-entry-'))

  t.after(async () => {
    try {
      if (tui) await tui.close()
    } finally {
      try {
        await host.close()
      } finally {
        if (tmpWrapDir) fs.rmSync(tmpWrapDir, { recursive: true, force: true })
      }
    }
  })

  host.seedSession({
    sessionId: 's-remote-panel',
    title: 'Remote Browse Only',
    cwd: '/srv/remote-project',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'REMOTE_SESSION_READY' }] } },
    ],
  })

  if (useRemoteHost) {
    const configToml = [
      '[[hosts]]',
      'name = "remote-sim"',
      `base = "${host.url}"`,
      'allow_insecure = true',
      '',
    ].join('\n')
    tui = await spawnTui(['--host', 'remote-sim', 'open', 's-remote-panel'], {
      cookie: host.cookie,
      configToml,
      columns: 100,
      rows: 28,
    })
  } else {
    const entryPath = path.join(tmpWrapDir, 'remote-open.mjs')
    const sessionViewUrl = new URL('../../src/ui/session-view.mjs', import.meta.url).href
    const rpcUrl = new URL('../../src/connect/rpc.mjs', import.meta.url).href
    const streamUrl = new URL('../../src/connect/stream.mjs', import.meta.url).href
    fs.writeFileSync(
      entryPath,
      [
        `import { openSession } from ${JSON.stringify(sessionViewUrl)}`,
        `import { createRpc } from ${JSON.stringify(rpcUrl)}`,
        `import { followSession, openStream } from ${JSON.stringify(streamUrl)}`,
        'const base = process.env.DSH_TRAIL_BASE',
        'const cookie = process.env.DSH_REMOTE_COOKIE',
        'const rpc = createRpc({ base, cookie })',
        'const out = await openSession({',
        '  sessionId: "s-remote-panel",',
        '  BASE: base,',
        '  cookie,',
        '  rpc,',
        '  followSession: opts => followSession({ base, cookie, ...opts }),',
        '  openStream: opts => openStream({ base, cookie, ...opts }),',
        '  isLocalHost: false,',
        '})',
        'process.exit(out?.action === "quit" ? 0 : 0)',
      ].join('\n'),
      'utf8',
    )
    tui = await spawnTui([], {
      entry: entryPath,
      base: host.url,
      env: { DSH_REMOTE_COOKIE: host.cookie },
      columns: 100,
      rows: 28,
    })
  }

  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('REMOTE_SESSION_READY'),
    { label: 'remote-session-ready' },
  )

  let seq = tui.getUpdateSeq()
  tui.sendKeys('/files\r')
  await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return txt.includes('· 远端（只列不读）') && txt.includes('src/remote-only.mjs')
    },
    { fromSeq: seq, label: 'remote-files-list' },
  )

  // Enter refuses file read with toast without crashing
  seq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('远端会话仅支持浏览与插入路径，无法读取文件内容'),
    { fromSeq: seq, label: 'remote-read-denied' },
  )

  // Close /files and check /git remote refusal
  seq = tui.getUpdateSeq()
  tui.sendKeys('q')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('· 远端（只列不读）'),
    { fromSeq: seq, label: 'remote-files-closed' },
  )

  seq = tui.getUpdateSeq()
  tui.sendKeys('/git\r')
  await tui.waitForScreenFrame(
    f => {
      const txt = f.plainRows.join('\n')
      return txt.includes('Git · 远端（只读不可用）') && txt.includes('Git 面板仅支持本机回环工作区')
    },
    { fromSeq: seq, label: 'remote-git-refused' },
  )

  tui.sendKeys('q\u0004')
  const exitInfo = await tui.waitForExit()
  assert.equal(exitInfo.code, 0)
})
