import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFileBrowser, MAX_PREVIEW_BYTES, MAX_PREVIEW_LINES } from '../src/ui/file-browser.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
const flush = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve))
}

function makeTempDir(prefix = 'dsh-file-browser-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function hasControlChars(text) {
  const plain = stripAnsi(text)
  for (let i = 0; i < plain.length; i += 1) {
    const code = plain.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true
  }
  return false
}

test('local 3-level directory navigation, Backspace up to rootCwd, and path traversal block', () => {
  const root = makeTempDir()
  const outside = makeTempDir('dsh-outside-')
  try {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope')
    fs.mkdirSync(path.join(root, 'a', 'b', 'c'), { recursive: true })
    fs.writeFileSync(path.join(root, 'a', 'b', 'c', 'deep.txt'), 'hello deep')
    fs.writeFileSync(path.join(root, 'top.txt'), 'top')

    // initialPath escape attempt is blocked and stays at root
    const escaped = createFileBrowser({
      rootCwd: root,
      initialPath: path.join('..', path.basename(outside), 'secret.txt'),
    })
    assert.equal(escaped.currentRel, '')
    assert.equal(escaped.inPreview, false)

    const browser = createFileBrowser({ rootCwd: root })
    assert.equal(browser.currentRel, '')
    assert.deepEqual(browser.entries.map(e => e.name), ['a', 'top.txt'])

    // Drill 3 levels down: a -> b -> c -> deep.txt
    assert.equal(browser.handleKey('\r'), true)
    assert.equal(browser.currentRel, 'a')
    assert.equal(browser.handleKey('l'), true)
    assert.equal(browser.currentRel, 'a/b')
    assert.equal(browser.handleKey('\r'), true)
    assert.equal(browser.currentRel, 'a/b/c')
    assert.deepEqual(browser.entries.map(e => e.name), ['deep.txt'])

    // Open file preview, then Backspace out of preview and 3 dirs back to root
    assert.equal(browser.handleKey('\r'), true)
    assert.equal(browser.inPreview, true)
    assert.equal(browser.handleKey('\u007f'), true)
    assert.equal(browser.inPreview, false)
    assert.equal(browser.currentRel, 'a/b/c')

    assert.equal(browser.handleKey('\u007f'), true)
    assert.equal(browser.currentRel, 'a/b')
    assert.equal(browser.handleKey('h'), true)
    assert.equal(browser.currentRel, 'a')
    assert.equal(browser.handleKey('\u007f'), true)
    assert.equal(browser.currentRel, '')

    // Extra Backspace / h never escapes above rootCwd
    assert.equal(browser.handleKey('\u007f'), true)
    assert.equal(browser.currentRel, '')
    assert.equal(browser.handleKey('h'), true)
    assert.equal(browser.currentRel, '')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('hidden files, .git and node_modules are skipped by default and toggled with .', () => {
  const root = makeTempDir()
  try {
    fs.mkdirSync(path.join(root, '.git'))
    fs.mkdirSync(path.join(root, 'node_modules'))
    fs.mkdirSync(path.join(root, 'src'))
    fs.writeFileSync(path.join(root, '.hidden'), 'secret')
    fs.writeFileSync(path.join(root, 'README.md'), '# hi')

    const browser = createFileBrowser({ rootCwd: root })
    assert.deepEqual(browser.entries.map(e => e.name), ['src', 'README.md'])

    assert.equal(browser.handleKey('.'), true)
    assert.equal(browser.showHidden, true)
    assert.deepEqual(
      browser.entries.map(e => e.name),
      ['.git', 'node_modules', 'src', '.hidden', 'README.md'],
    )

    assert.equal(browser.handleKey('.'), true)
    assert.equal(browser.showHidden, false)
    assert.deepEqual(browser.entries.map(e => e.name), ['src', 'README.md'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('/ inline filter narrows entries, Enter keeps filter, Esc clears filter', () => {
  const root = makeTempDir()
  try {
    fs.writeFileSync(path.join(root, 'alpha.mjs'), 'export const a = 1\n')
    fs.writeFileSync(path.join(root, 'beta.mjs'), 'export const b = 2\n')
    fs.writeFileSync(path.join(root, 'gamma.txt'), 'hello\n')

    const browser = createFileBrowser({ rootCwd: root })
    assert.equal(browser.entries.length, 3)

    assert.equal(browser.handleKey('/'), true)
    assert.equal(browser.filtering, true)
    for (const ch of 'bet') assert.equal(browser.handleKey(ch, ch), true)
    assert.equal(browser.filter, 'bet')
    assert.deepEqual(browser.entries.map(e => e.name), ['beta.mjs'])

    // Enter finishes filter input while keeping active filter
    assert.equal(browser.handleKey('\r'), true)
    assert.equal(browser.filtering, false)
    assert.equal(browser.filter, 'bet')
    assert.deepEqual(browser.entries.map(e => e.name), ['beta.mjs'])

    // Re-enter filter mode and Esc clears filter
    assert.equal(browser.handleKey('/'), true)
    assert.equal(browser.handleKey('\u001b'), true)
    assert.equal(browser.filtering, false)
    assert.equal(browser.filter, '')
    assert.equal(browser.entries.length, 3)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('syntax preview uses highlightCodeLine, caps >2000 lines, and guards binary & >512KiB files', () => {
  const root = makeTempDir()
  try {
    fs.writeFileSync(path.join(root, 'sample.mjs'), 'const x = 42 // note\nexport default x\n')

    const manyLines = Array.from({ length: 2050 }, (_, idx) => `line_${idx + 1} = ${idx}`).join('\n')
    fs.writeFileSync(path.join(root, 'long.py'), manyLines)

    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0x89, 0x50, 0x00, 0x47, 0x41]))
    fs.writeFileSync(path.join(root, 'huge.txt'), Buffer.alloc(MAX_PREVIEW_BYTES + 64, 0x61))

    // 1. JS syntax highlighting
    const jsBrowser = createFileBrowser({ rootCwd: root, initialPath: 'sample.mjs' })
    assert.equal(jsBrowser.inPreview, true)
    const jsRendered = jsBrowser.renderLines(80, pal, { height: 10 })
    const joinedJs = jsRendered.lines.join('\n')
    assert.ok(joinedJs.includes('\x1b['), 'expected ANSI SGR syntax highlighting')
    assert.ok(stripAnsi(joinedJs).includes('1│ const x = 42 // note'))

    // 2. >2000 line truncation + scrolling
    const pyBrowser = createFileBrowser({ rootCwd: root, initialPath: 'long.py' })
    assert.equal(pyBrowser.inPreview, true)
    pyBrowser.handleKey('G')
    const pyRendered = pyBrowser.renderLines(80, pal, { height: 12 })
    const pyPlain = stripAnsi(pyRendered.lines.join('\n'))
    assert.ok(pyPlain.includes(`超过 ${MAX_PREVIEW_LINES} 行已截断（只读预览）`))
    assert.ok(!pyPlain.includes('line_2005'))
    assert.ok(pyRendered.scroll > 0)

    // 3. Binary file guard
    const binBrowser = createFileBrowser({ rootCwd: root, initialPath: 'bin.dat' })
    const binPlain = stripAnsi(binBrowser.renderLines(80, pal, { height: 10 }).lines.join('\n'))
    assert.ok(binPlain.includes('二进制文件'))

    // 4. >512 KiB guard
    const hugeBrowser = createFileBrowser({ rootCwd: root, initialPath: 'huge.txt' })
    const hugePlain = stripAnsi(hugeBrowser.renderLines(80, pal, { height: 10 }).lines.join('\n'))
    assert.ok(hugePlain.includes('512 KiB'))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('i inserts @mention (quoting spaces), y copies relPath, and width clamping holds at 50 & 100 cols', () => {
  const root = makeTempDir()
  try {
    fs.mkdirSync(path.join(root, 'dir name'))
    fs.writeFileSync(
      path.join(root, 'dir name', 'file.txt'),
      'very_long_identifier_'.repeat(8) + '\x1b[31mred\x1b[0m\n',
    )

    const mentions = []
    const copied = []
    const browser = createFileBrowser({
      rootCwd: root,
      onInsertMention: (mention, relPath) => mentions.push({ mention, relPath }),
      onCopy: relPath => copied.push(relPath),
    })

    // Directory mention & copy
    assert.equal(browser.handleKey('i'), true)
    assert.equal(browser.handleKey('y'), true)
    assert.deepEqual(mentions[0], { mention: '@"dir name/" ', relPath: 'dir name' })
    assert.equal(copied[0], 'dir name')

    // Enter directory, select file with spaces
    assert.equal(browser.handleKey('\r'), true)
    assert.equal(browser.handleKey('i'), true)
    assert.equal(browser.handleKey('y'), true)
    assert.deepEqual(mentions[1], { mention: '@"dir name/file.txt" ', relPath: 'dir name/file.txt' })
    assert.equal(copied[1], 'dir name/file.txt')

    // Open preview and check width clamping + control char sanitization at 50 & 100 cols
    assert.equal(browser.handleKey('\r'), true)
    for (const width of [50, 100]) {
      const rendered = browser.renderLines(width, pal, { height: 12 })
      for (const line of rendered.lines) {
        assert.ok(visibleWidth(line) <= width, `width ${visibleWidth(line)} > ${width}`)
        assert.equal(hasControlChars(line), false, 'control chars leaked: ' + JSON.stringify(line))
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('remote mode uses fileReferences/list only, shows remote badge, and refuses read on Enter', async () => {
  const rpcCalls = []
  const notices = []
  const mentions = []
  const copied = []

  const browser = createFileBrowser({
    rootCwd: '/nonexistent-remote-path',
    isLocal: false,
    sessionId: 'sess-remote-1',
    remoteDebounceMs: 0,
    rpc: async (method, params) => {
      rpcCalls.push({ method, params })
      const all = [
        { path: 'src/app.mjs', kind: 'file' },
        { path: 'docs/my guide.md', kind: 'file' },
        { path: 'src/ui', kind: 'directory' },
      ]
      const q = String(params?.query ?? '').toLowerCase()
      return q ? all.filter(item => item.path.toLowerCase().includes(q)) : all
    },
    onNotify: (msg, level) => notices.push({ msg, level }),
    onInsertMention: (mention, relPath) => mentions.push({ mention, relPath }),
    onCopy: relPath => copied.push(relPath),
  })

  await flush()
  assert.equal(rpcCalls[0].method, 'fileReferences/list')
  assert.deepEqual(rpcCalls[0].params, { agentId: 'sess-remote-1', query: '' })
  assert.equal(browser.entries.length, 3)

  const out50 = browser.renderLines(50, pal, { height: 12 })
  assert.ok(out50.title.includes('· 远端（只列不读）'))
  assert.ok(stripAnsi(out50.lines[0]).includes('· 远端（只列不读）'))
  for (const line of out50.lines) assert.ok(visibleWidth(line) <= 50)

  // Enter refuses reading remote file contents cleanly
  assert.equal(browser.handleKey('\r'), true)
  assert.equal(browser.inPreview, false)
  assert.deepEqual(notices[0], {
    msg: '远端会话仅支持浏览与插入路径，无法读取文件内容',
    level: 'warn',
  })

  // / filter triggers remote query and i/y work on filtered item
  assert.equal(browser.handleKey('/'), true)
  for (const ch of 'guide') assert.equal(browser.handleKey(ch, ch), true)
  assert.equal(browser.handleKey('\r'), true)
  await flush()

  assert.equal(browser.entries.length, 1)
  assert.equal(browser.handleKey('i'), true)
  assert.equal(browser.handleKey('y'), true)
  assert.deepEqual(mentions[0], { mention: '@"docs/my guide.md" ', relPath: 'docs/my guide.md' })
  assert.equal(copied[0], 'docs/my guide.md')
})

test('createFileBrowser implements non-session Pane contract directly with scrollBy, setCwd, and re-entrant start/stop', () => {
  const rootA = makeTempDir('dsh-pane-a-')
  const rootB = makeTempDir('dsh-pane-b-')
  try {
    for (let i = 0; i < 30; i += 1) {
      fs.writeFileSync(path.join(rootA, `file-${String(i).padStart(2, '0')}.txt`), String(i))
    }
    fs.writeFileSync(path.join(rootB, 'only-b.md'), '# B')

    let updates = 0
    let splitPromoted = 0
    let closed = 0
    const pane = createFileBrowser({
      id: 'files-test',
      cwd: rootA,
      onUpdate: p => {
        assert.equal(p, pane)
        updates += 1
      },
      onPromoteSplit: () => { splitPromoted += 1 },
      onClose: () => { closed += 1 },
    })

    assert.equal(pane.kind, 'files')
    assert.equal(pane.id, 'files-test')
    assert.equal(pane.sessionId, null)
    assert.equal(pane.acceptsPrompt, false)
    assert.equal(pane.cwd, rootA)
    assert.equal(pane.state, null)
    assert.deepEqual(pane.extra, { connected: true, running: false, note: '' })
    assert.equal(pane.scroll, 0)
    assert.ok(pane.title.includes('文件浏览'))

    // Re-entrant start()
    pane.start()
    pane.start()
    const first = pane.renderLines(80, pal, { height: 10 })
    assert.equal(first.scroll, 0)
    assert.equal(pane.scroll, 0)

    // Wheel scrollBy moves viewport freely without moving cursor
    assert.equal(pane.scrollBy(-4), 4)
    const scrolled = pane.renderLines(80, pal, { height: 10 })
    assert.equal(scrolled.scroll, 4)
    assert.equal(pane.cursor, 0)

    assert.equal(pane.handleKey('G'), true)
    const bottom = pane.renderLines(80, pal, { height: 10 })
    assert.ok(bottom.scroll > 0)
    assert.equal(pane.scroll, bottom.scroll)

    assert.equal(pane.handleKey('s'), true)
    assert.equal(splitPromoted, 1)

    pane.setCwd(rootB)
    assert.equal(pane.cwd, path.resolve(rootB))
    assert.equal(pane.scroll, 0)
    const bOut = pane.renderLines(80, pal, { height: 10 })
    assert.ok(stripAnsi(bOut.lines.join('\n')).includes('only-b.md'))

    assert.equal(pane.handleKey('q'), true)
    assert.equal(closed, 1)
    assert.ok(updates > 0)

    pane.stop()
    pane.start()
    assert.equal(pane.entries.length, 1)
    pane.stop()
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true })
    fs.rmSync(rootB, { recursive: true, force: true })
  }
})
