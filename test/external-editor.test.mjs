import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { withSuspendedScreen } from '../src/ui/raw-screen.mjs'
import { parseEditorCommand, openExternalEditor } from '../src/ui/external-editor.mjs'

test('withSuspendedScreen suspends and restores raw mode, resize handler, and screen even on error', async () => {
  const events = []
  const prevResize = () => {}
  const stdin = {
    isRaw: true,
    setRawMode(val) {
      events.push(`raw:${val}`)
      stdin.isRaw = val
    },
    pause() { events.push('pause') },
    resume() { events.push('resume') },
  }
  const screen = {
    onResize: prevResize,
    exit() { events.push('screen.exit') },
    enter() { events.push('screen.enter') },
    invalidate() { events.push('screen.invalidate') },
  }

  const res = await withSuspendedScreen({ stdin, screen }, async () => {
    events.push('fn')
    assert.equal(stdin.isRaw, false)
    assert.equal(screen.onResize, null)
    return 42
  })
  assert.equal(res, 42)
  assert.equal(stdin.isRaw, true)
  assert.equal(screen.onResize, prevResize)
  assert.deepEqual(events, [
    'raw:false',
    'pause',
    'screen.exit',
    'fn',
    'screen.enter',
    'screen.invalidate',
    'raw:true',
    'resume',
  ])

  // Error path still restores
  events.length = 0
  await assert.rejects(
    () => withSuspendedScreen({ stdin, screen }, async () => { throw new Error('editor boom') }),
    /editor boom/,
  )
  assert.equal(stdin.isRaw, true)
  assert.equal(screen.onResize, prevResize)
  assert.ok(events.includes('screen.enter'))
  assert.ok(events.includes('raw:true'))
})

test('parseEditorCommand tokenizes quoted paths, args, and preserves Windows backslashes', () => {
  assert.deepEqual(parseEditorCommand(''), { cmd: '', args: [] })
  assert.deepEqual(parseEditorCommand('nvim -n'), { cmd: 'nvim', args: ['-n'] })
  assert.deepEqual(
    parseEditorCommand('"C:\\Program Files\\Microsoft VS Code\\Code.exe" --wait --new-window'),
    { cmd: 'C:\\Program Files\\Microsoft VS Code\\Code.exe', args: ['--wait', '--new-window'] },
  )
  assert.deepEqual(
    parseEditorCommand("'subl' -w"),
    { cmd: 'subl', args: ['-w'] },
  )
  assert.deepEqual(
    parseEditorCommand('C:\\Tools\\edit.exe --flag\\ value'),
    { cmd: 'C:\\Tools\\edit.exe', args: ['--flag value'] },
  )
})

test('openExternalEditor uses $VISUAL/$EDITOR fallback, writes 0o600 .md file, normalizes CRLF, strips controls, and cleans up', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ext-editor-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

  const seenSpawns = []
  const writeModes = []
  let capturedTmpPath = ''

  const wrappedFs = {
    writeFileSync(filePath, content, opts) {
      writeModes.push(opts?.mode)
      capturedTmpPath = filePath
      return fs.writeFileSync(filePath, content, opts)
    },
    readFileSync(filePath, enc) {
      return fs.readFileSync(filePath, enc)
    },
    unlinkSync(filePath) {
      return fs.unlinkSync(filePath)
    },
  }

  // 1. VISUAL takes precedence over EDITOR; simulates editor writing CRLF + ANSI controls
  const res1 = await openExternalEditor({
    initialText: 'hello',
    env: { VISUAL: '"C:\\My Editor\\ed.exe" --wait', EDITOR: 'nano' },
    platform: 'win32',
    tmpDir,
    fsImpl: wrappedFs,
    stdin: { isRaw: false, setRawMode() {}, pause() {}, resume() {} },
    screen: { onResize: null, enter() {}, exit() {}, invalidate() {} },
    spawnSyncImpl: (cmd, args, opts) => {
      seenSpawns.push({ cmd, args, opts })
      const file = args[args.length - 1]
      assert.equal(file.endsWith('.md'), true)
      assert.equal(fs.existsSync(file), true)
      fs.writeFileSync(file, 'line1\r\nline2\x1b[31m\x1b]2;evil\x07\r\n', 'utf8')
      return { status: 0 }
    },
  })

  assert.equal(res1.ok, true)
  assert.equal(res1.changed, true)
  assert.equal(res1.text, 'line1\nline2\n')
  assert.equal(writeModes[0], 0o600)
  assert.equal(seenSpawns[0].cmd, 'C:\\My Editor\\ed.exe')
  assert.equal(seenSpawns[0].args[0], '--wait')
  assert.equal(seenSpawns[0].opts.stdio, 'inherit')
  assert.equal(fs.existsSync(capturedTmpPath), false, 'temp .md file must be unlinked')

  // 2. Fallback to platform default when VISUAL/EDITOR unset & non-zero exit cleanup
  const res2 = await openExternalEditor({
    initialText: 'same',
    env: {},
    platform: 'linux',
    tmpDir,
    stdin: null,
    screen: null,
    spawnSyncImpl: (cmd, args) => {
      seenSpawns.push({ cmd, args })
      capturedTmpPath = args[args.length - 1]
      return { status: 1 }
    },
  })
  assert.equal(res2.ok, false)
  assert.equal(res2.reason, 'non-zero-exit')
  assert.equal(res2.status, 1)
  assert.equal(seenSpawns[1].cmd, 'vi')
  assert.equal(fs.existsSync(capturedTmpPath), false, 'temp .md file must be unlinked even on non-zero exit')
})
