import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MAX_PANEL_FILE_BYTES,
  resolveSafePanelPath,
  readSafeTextFile,
  formatByteCount,
  normalizePanelKey,
  popLastGrapheme,
  extractPrintableFilterInput,
  createScrollViewport,
  createPanelFrame,
} from '../src/ui/panel-base.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const PALETTE = paletteOf(null, 'basic16')

function makeTempDir(prefix = 'dsh-panel-base-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('resolveSafePanelPath enforces lexical containment and realpathSync symlink boundary', t => {
  const root = makeTempDir('dsh-pb-root-')
  const outside = makeTempDir('dsh-pb-out-')
  try {
    fs.mkdirSync(path.join(root, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(root, 'sub', 'ok.txt'), 'ok', 'utf8')
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret', 'utf8')

    const ok = resolveSafePanelPath(root, 'sub/ok.txt')
    assert.ok(ok)
    assert.equal(ok.rel, 'sub/ok.txt')
    assert.equal(resolveSafePanelPath(root, '../outside.txt'), null)
    assert.equal(resolveSafePanelPath(root, path.join(outside, 'secret.txt')), null)

    try {
      fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape-link.txt'), 'file')
    } catch (err) {
      t.skip(`symlink unavailable (${err.code ?? err.message})`)
      return
    }
    assert.equal(resolveSafePanelPath(root, 'escape-link.txt'), null)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('readSafeTextFile guards missing, directory, size limit, binary NUL, and empty text', () => {
  const root = makeTempDir('dsh-pb-read-')
  try {
    fs.mkdirSync(path.join(root, 'dir'))
    fs.writeFileSync(path.join(root, 'empty.txt'), '', 'utf8')
    fs.writeFileSync(path.join(root, 'ok.txt'), 'hello\nworld', 'utf8')
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0x41, 0x00, 0x42]))
    fs.writeFileSync(path.join(root, 'huge.txt'), Buffer.alloc(MAX_PANEL_FILE_BYTES + 1, 0x61))

    assert.equal(readSafeTextFile(path.join(root, 'missing.txt')).reason, 'stat-error')
    assert.equal(readSafeTextFile(path.join(root, 'dir')).reason, 'not-file')
    assert.equal(readSafeTextFile(path.join(root, 'bin.dat')).reason, 'binary')
    const huge = readSafeTextFile(path.join(root, 'huge.txt'))
    assert.equal(huge.ok, false)
    assert.equal(huge.reason, 'too-large')
    assert.equal(huge.size, MAX_PANEL_FILE_BYTES + 1)

    const empty = readSafeTextFile(path.join(root, 'empty.txt'))
    assert.deepEqual(empty, { ok: true, text: '', bytes: 0, isEmpty: true })

    const ok = readSafeTextFile(path.join(root, 'ok.txt'))
    assert.deepEqual(ok, { ok: true, text: 'hello\nworld', bytes: 11, isEmpty: false })

    assert.equal(formatByteCount(512), '512 B')
    assert.equal(formatByteCount(1536), '1.5 KiB')
    assert.equal(formatByteCount(2 * 1024 * 1024), '2 MiB')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('normalizePanelKey delegates terminal sequences through keymap.normalizeKey and normalizes aliases', () => {
  assert.equal(normalizePanelKey('\u001bOA', '\u001bOA'), 'up')
  assert.equal(normalizePanelKey('\u001bOB', '\u001bOB'), 'down')
  assert.equal(normalizePanelKey('\u001b[1~', '\u001b[1~'), 'home')
  assert.equal(normalizePanelKey('\u001b[4~', '\u001b[4~'), 'end')
  assert.equal(normalizePanelKey('\u001b[13u', '\u001b[13u'), 'enter')
  assert.equal(normalizePanelKey('\u001b[27u', '\u001b[27u'), 'esc')
  assert.equal(normalizePanelKey('Tab', '\t'), 'tab')
  assert.equal(normalizePanelKey('Backspace', '\u007f'), 'backspace')
  assert.equal(normalizePanelKey('PgUp', '\u001b[5~'), 'pgup')
  assert.equal(normalizePanelKey('PgDn', '\u001b[6~'), 'pgdn')
  assert.equal(normalizePanelKey('', 'j'), 'j')

  assert.equal(popLastGrapheme('ab👍🏽'), 'ab')
  assert.equal(extractPrintableFilterInput('a', 'a\x1b[31m'), '')
  assert.equal(extractPrintableFilterInput('a', 'a'), 'a')
  assert.equal(extractPrintableFilterInput('\r', '\r'), '')
})

test('createScrollViewport supports cursor-following windows, group headers, and free wheel scrolling', () => {
  const vp = createScrollViewport(4)
  assert.equal(vp.scroll, 0)

  // Cursor-following scrolls down when selectedRow leaves bottom
  let win = vp.syncListWindow({ totalRows: 10, viewportRows: 4, selectedRow: 6, headerRow: 5 })
  assert.deepEqual(win, { scroll: 3, start: 3, end: 7 })

  // Scrolling back up reveals the preceding group header when headerRow === selectedRow - 1
  win = vp.syncListWindow({ totalRows: 10, viewportRows: 4, selectedRow: 2, headerRow: 1 })
  assert.deepEqual(win, { scroll: 1, start: 1, end: 5 })

  // Free wheel scroll: negative delta moves down, positive delta moves up, and cursor-follow pauses
  assert.equal(vp.scrollListBy(-4, 10, 4), 5)
  assert.equal(vp.followCursor, false)
  win = vp.syncListWindow({ totalRows: 10, viewportRows: 4, selectedRow: 1, headerRow: 0 })
  assert.deepEqual(win, { scroll: 5, start: 5, end: 9 })

  assert.equal(vp.scrollListBy(2, 10, 4), 3)
  vp.requestFollowCursor()
  win = vp.syncListWindow({ totalRows: 10, viewportRows: 4, selectedRow: 1, headerRow: 0 })
  assert.deepEqual(win, { scroll: 0, start: 0, end: 4 })
})

test('createPanelFrame clamps widths, paints header/filter/divider/footer, and highlights selected or matched rows', () => {
  const frame = createPanelFrame(36, PALETTE, { focused: true })
  const hdr = frame.header('Very Long Title That Should Clip Cleanly At Width 36')
  const bar = frame.filterBar('app', true, 2)
  const div = frame.divider()
  const ftr = frame.footer('Enter 打开 · q 关闭')
  const selRow = frame.listRow({
    marker: '▸ ',
    plainRow: '▸ src/app.mjs',
    styledBody: 'src/app.mjs',
    selected: true,
    query: 'app',
  })
  const matchRow = frame.listRow({
    marker: '  ',
    plainRow: '  src/app.mjs',
    styledBody: 'src/app.mjs',
    selected: false,
    query: 'app',
  })

  const lines = frame.assemble({
    headerLines: [hdr, bar, div],
    bodyLines: [selRow, matchRow],
    footerLines: [ftr],
    height: 6,
  })
  assert.equal(lines.length, 6)
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 36)
  }
  assert.ok(stripAnsi(lines[1]).includes('/ app▏  (2)'))
  assert.ok(lines[2].includes('─'))
  assert.ok(lines[3].includes('\x1b['))
  assert.ok(lines[4].includes('\x1b['))
})
