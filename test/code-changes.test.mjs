import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { extractCodeBlockEntries, extractCodeBlocks } from '../src/render/code-blocks.mjs'
import {
  collectSessionCodeBlocks,
  collectSessionChanges,
  runCodeChangesCommand,
} from '../src/ui/cmd-code-changes.mjs'
import { createGitPanel } from '../src/ui/git-panel.mjs'
import { handleListKey } from '../src/ui/list-layer.mjs'

const flush = async (rounds = 10) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

test('extractCodeBlockEntries preserves metadata/preview while extractCodeBlocks remains 100% compatible', () => {
  const md = [
    'Intro text',
    '```js',
    '',
    'const x = 1\t// tab kept\x1b[31m',
    'console.log(x)',
    '```',
    '~~~python',
    'def greet():',
    '    return "hi"',
    '~~~',
  ].join('\n')

  const entries = extractCodeBlockEntries(md)
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0], {
    lang: 'js',
    code: '\nconst x = 1\t// tab kept\nconsole.log(x)',
    preview: 'const x = 1 // tab kept',
  })
  assert.deepEqual(entries[1], {
    lang: 'python',
    code: 'def greet():\n    return "hi"',
    preview: 'def greet():',
  })
  assert.deepEqual(extractCodeBlocks(md), entries.map(e => e.code))
})

test('/code collects events + streaming blocks, filters with /, copies on Enter, and jumps on g', async () => {
  const state = {
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'show code' }] } },
      {
        seq: 2,
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: '```ts\nconst a = 1\n```' }] } },
      },
      { seq: 3, type: 'turn/end' },
    ],
    streaming: new Map([
      ['s1', { done: false, turn: 2, text: '```py\nprint("live")\n```' }],
    ]),
  }

  const blocks = collectSessionCodeBlocks(state)
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].lang, 'py')
  assert.equal(blocks[0].turnIndex, 2)
  assert.equal(blocks[1].lang, 'ts')
  assert.equal(blocks[1].seq, 2)

  const ui = { list: null, input: '', cursor: 0 }
  const copied = []
  const jumped = []
  const notes = []

  const handled = await runCodeChangesCommand('/code', {
    state,
    ui,
    redraw: () => {},
    notifyNote: (_ctx, msg, opts) => notes.push({ msg, level: opts?.level }),
    copy: text => { copied.push(text); return { ok: true, bytes: text.length, channel: 'system' } },
    jumpToSeq: seq => { jumped.push(seq); return true },
  })
  assert.equal(handled, true)
  assert.ok(ui.list)
  assert.equal(ui.list.filterable, true)
  assert.equal(ui.list.rows.length, 2)

  // Live / filter to 'const a'
  assert.equal(handleListKey(ui, '/'), true)
  for (const ch of 'const') assert.equal(handleListKey(ui, ch), true)
  assert.equal(ui.list.rows.length, 1)

  // Enter copies filtered code block
  assert.equal(handleListKey(ui, '\r'), true)
  assert.deepEqual(copied, ['const a = 1'])
  assert.equal(ui.list, null)

  // Reopen /code and verify j moves cursor down while g triggers jump via handleListKey
  await runCodeChangesCommand('/code', {
    state, ui, redraw: () => {},
    notifyNote: (_ctx, msg, opts) => notes.push({ msg, level: opts?.level }),
    jumpToSeq: seq => { jumped.push(seq); return true },
  })
  assert.equal(ui.list.rows.length, 2)
  assert.equal(ui.list.index, 0)
  assert.equal(handleListKey(ui, 'j'), true)
  assert.equal(ui.list.index, 1, 'j moves cursor down to committed ts block')
  assert.deepEqual(jumped, [], 'j does not trigger jump')
  assert.equal(handleListKey(ui, 'g'), true)
  assert.deepEqual(jumped, [2], 'g triggers jumpToSeq via handleListKey')
})

test('/changes pairs tool/call+tool/result and tool/ptc-dispatch, supporting Enter/d diff, s split, and i @mention', async () => {
  const state = {
    header: { cwd: 'D:\\repo\\proj' },
    events: [
      { seq: 1, type: 'turn/start' },
      {
        seq: 2,
        type: 'tool/call',
        data: { callId: 'c1', name: 'edit_file', arguments: { file_path: 'D:\\repo\\proj\\src\\a.mjs' } },
      },
      {
        seq: 3,
        type: 'tool/result',
        data: { callId: 'c1', diff: '@@ -1,1 +1,4 @@\n-old\n+n1\n+n2\n+n3\n+n4\n' },
      },
      {
        seq: 4,
        type: 'tool/ptc-dispatch',
        data: { name: 'write_file', arguments: { path: 'src/b.mjs', content: 'x\ny\n' } },
      },
    ],
  }

  const changes = collectSessionChanges(state)
  assert.equal(changes.length, 2)
  assert.equal(changes[0].path, 'src/b.mjs')
  assert.equal(changes[1].path, 'src/a.mjs')
  assert.equal(changes[1].additions, 4)
  assert.equal(changes[1].deletions, 1)

  const ui = { list: null, input: 'check', cursor: 5 }
  const diffs = []
  const splits = []
  const notes = []

  const ctx = {
    state,
    ui,
    redraw: () => {},
    notifyNote: (_ctx, msg) => notes.push(msg),
    openChangesGitDiff: async p => { diffs.push(p) },
    openChangesGitSplit: async p => { splits.push(p) },
  }

  await runCodeChangesCommand('/changes', ctx)
  assert.ok(ui.list)
  assert.equal(ui.list.rows.length, 2)

  // Enter -> openChangesGitDiff
  assert.equal(handleListKey(ui, '\r'), true)
  await flush()
  assert.deepEqual(diffs, ['src/b.mjs'])

  // d -> openChangesGitDiff
  await runCodeChangesCommand('/changes', ctx)
  assert.equal(handleListKey(ui, 'd'), true)
  await flush()
  assert.deepEqual(diffs, ['src/b.mjs', 'src/b.mjs'])

  // s -> openChangesGitSplit
  await runCodeChangesCommand('/changes', ctx)
  assert.equal(handleListKey(ui, 's'), true)
  await flush()
  assert.deepEqual(splits, ['src/b.mjs'])

  // i -> inserts @src/b.mjs into composer
  await runCodeChangesCommand('/changes', ctx)
  assert.equal(handleListKey(ui, 'i'), true)
  assert.equal(ui.input, 'check @src/b.mjs ')
})

test('gitPanel.openDiffForPath coalesces refresh, normalizes Windows paths, and handles no-diff gracefully', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-git-openpath-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const git = args => execFileSync('git', args, { cwd: dir, windowsHide: true, encoding: 'utf8' })
  git(['init'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Tester'])
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'file.mjs'), 'const v = 1\n', 'utf8')
  git(['add', '.'])
  git(['commit', '-m', 'init'])
  fs.writeFileSync(path.join(dir, 'src', 'file.mjs'), 'const v = 2\n', 'utf8')

  const notices = []
  const panel = createGitPanel({
    cwd: dir,
    isLocal: true,
    autoLoad: false,
    onNotify: (msg, level) => notices.push({ msg, level }),
  })
  t.after(() => panel.stop())

  // Start refresh and immediately call openDiffForPath with Windows backslashes to verify coalescing
  const refreshPromise = panel.refresh()
  const res = await panel.openDiffForPath('src\\file.mjs')
  await refreshPromise

  assert.equal(res.ok, true)
  assert.equal(panel.mode, 'diff')
  assert.equal(panel.tab, 'status')

  // No-diff path returns gracefully with info notice
  const missing = await panel.openDiffForPath('src\\nonexistent.mjs')
  assert.equal(missing.ok, false)
  assert.equal(missing.reason, 'no-diff')
  assert.ok(notices.some(n => n.level === 'info'))
})
