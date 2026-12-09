import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  PASTE_START,
  PASTE_END,
  isPrintable,
  graphemeBounds,
  clampCursor,
  prevGrapheme,
  nextGrapheme,
  lineStart,
  lineEnd,
  prevWordStart,
  windowSlice,
  editLineKey,
  createLineEditor,
  findPasteEscape,
  createPasteWatchdog,
  createInputProcessor,
} from '../src/ui/input-editor.mjs'
import { withRawScreen, clampViewport } from '../src/ui/raw-screen.mjs'
import { visibleWidth } from '../src/ui/width.mjs'

test('grapheme helpers handle ZWJ emoji, CJK, and multiline bounds accurately', () => {
  const family = '👨\u200d👩\u200d👧'
  const text = 'a' + family + '\n中 b'
  const bounds = graphemeBounds(text)
  assert.deepEqual(bounds, [0, 1, 1 + family.length, 2 + family.length, 3 + family.length, 4 + family.length, 5 + family.length])
  // Mid-cluster cursor snaps back to cluster start
  assert.equal(clampCursor(3, text), 1)
  assert.equal(clampCursor(NaN, text), text.length)
  assert.equal(prevGrapheme(text, 1 + family.length), 1)
  assert.equal(nextGrapheme(text, 1), 1 + family.length)

  const line2Pos = 2 + family.length
  assert.equal(lineStart(text, line2Pos + 2), line2Pos)
  assert.equal(lineEnd(text, 0), 1 + family.length)
  assert.equal(prevWordStart('foo bar  ', 9), 4)
  assert.equal(prevWordStart('foo\nbar', 4), 3)

  assert.equal(isPrintable('a'), true)
  assert.equal(isPrintable('中'), true)
  assert.equal(isPrintable('\u001b'), false)
  assert.equal(isPrintable('\u007f'), false)
  assert.equal(isPrintable('\u009b'), false)
  assert.equal(isPrintable(''), false)
})

test('windowSlice keeps CJK/ZWJ cursor inside narrow horizontal sliding window', () => {
  const text = '第一段中文内容👨‍👩‍👧末尾'
  const fit = windowSlice('abc', 2, 10, 0)
  assert.deepEqual(fit, { shown: 'abc', cursorCols: 2, viewStartSeg: 0 })

  const narrow1 = windowSlice(text, text.length, 1, 0)
  assert.equal(narrow1.shown, '\u2026')

  const winEnd = windowSlice(text, text.length, 10, 0)
  assert.ok(visibleWidth(winEnd.shown) <= 10)
  assert.ok(winEnd.shown.startsWith('\u2026'))
  assert.ok(winEnd.cursorCols <= 10)

  const winStart = windowSlice(text, 0, 10, winEnd.viewStartSeg)
  assert.ok(visibleWidth(winStart.shown) <= 10)
  assert.equal(winStart.viewStartSeg, 0)
  assert.equal(winStart.cursorCols, 0)
})

test('editLineKey and createLineEditor handle single-line and multiline editing uniformly', () => {
  const emptyHome = editLineKey('', 0, '\u001b[H', { multiline: true, emptyHomeEndPassesThrough: true })
  assert.equal(emptyHome.matched, false)

  const mlKill = editLineKey('a\nb', 1, '\u000b', { multiline: true })
  assert.equal(mlKill.changed, true)
  assert.equal(mlKill.text, 'ab')

  const ed = createLineEditor('hi')
  assert.equal(ed.handleKey('\u001b[D'), true)
  assert.equal(ed.cursor, 1)
  assert.equal(ed.handleKey('X'), true)
  assert.equal(ed.text, 'hXi')
  assert.equal(ed.handleKey('\u0017'), true)
  assert.equal(ed.text, 'i')
  assert.equal(ed.handleKey('\u007f'), false)
  ed.setText('a👨‍👩‍👧', 3)
  assert.equal(ed.cursor, 1)
})

test('createInputProcessor handles holdIncompleteCsi + escFlushMs async flush and stuck-paste escape', async () => {
  const flushed = []
  let pasting = false
  const feed = createInputProcessor({
    holdIncompleteCsi: true,
    escFlushMs: 15,
    rawPaste: true,
    emitPasteBoundaries: true,
    isPasting: () => pasting,
    onFlush: evs => flushed.push(...evs),
  })

  // Split CSI arrives before flush window
  assert.deepEqual(feed('\u001b['), [])
  assert.deepEqual(feed('A'), [{ type: 'key', key: '\u001b[A' }])

  // Incomplete SS3 flushes on timer when nothing follows
  assert.deepEqual(feed('\u001bO'), [])
  await new Promise(r => setTimeout(r, 35))
  assert.deepEqual(flushed, [{ type: 'key', key: '\u001bO' }])
  flushed.length = 0

  // Stuck paste with trailing lone Esc breaks out on flush window
  const startEvs = feed(PASTE_START + 'abc')
  assert.deepEqual(startEvs, [{ type: 'paste-start' }, { type: 'paste', text: 'abc' }])
  pasting = true
  assert.deepEqual(feed('\u001b'), [])
  await new Promise(r => setTimeout(r, 35))
  pasting = false
  assert.deepEqual(flushed, [{ type: 'paste-end', reason: 'escape' }, { type: 'key', key: '\u001b' }])

  // Clean bracketed paste marker
  assert.deepEqual(feed(PASTE_START + 'ok' + PASTE_END), [
    { type: 'paste-start' },
    { type: 'paste', text: 'ok' },
    { type: 'paste-end', reason: 'marker' },
  ])
  feed.dispose()

  assert.equal(findPasteEscape('hello\u001b[31m', { trailingEsc: true }), -1)
  assert.equal(findPasteEscape('hello\u001b', { trailingEsc: false }), -1)
  assert.equal(findPasteEscape('hello\u001b', { trailingEsc: true }), 5)
})

test('createPasteWatchdog arms and clears cleanly', async () => {
  let fired = 0
  const wd = createPasteWatchdog({ timeoutMs: 15, onExpire: () => { fired += 1 } })
  wd.arm()
  wd.clear()
  await new Promise(r => setTimeout(r, 35))
  assert.equal(fired, 0)
  wd.arm()
  await new Promise(r => setTimeout(r, 35))
  assert.equal(fired, 1)
})

test('withRawScreen manages rawMode, replay, and cleanup on error; clampViewport clamps both signatures', async () => {
  const stdin = new EventEmitter()
  stdin.isRaw = true
  stdin.setRawMode = v => { stdin.isRaw = Boolean(v) }
  stdin.resume = () => {}
  stdin.pause = () => {}
  stdin.setEncoding = () => {}

  const screen = {
    entered: 0,
    exited: 0,
    onResize: null,
    enter() { this.entered += 1 },
    exit() { this.exited += 1 },
  }

  const seen = []
  const res = await withRawScreen({ stdin, screen, onResize: () => {}, pendingReplay: 'x' }, ({ attachData, replayPending }) =>
    new Promise(resolve => {
      attachData(chunk => {
        seen.push(chunk)
        if (chunk === 'x') resolve('ok')
      })
      replayPending()
    }))
  assert.equal(res, 'ok')
  assert.deepEqual(seen, ['x'])
  assert.equal(screen.entered, 1)
  assert.equal(screen.exited, 1)
  assert.equal(screen.onResize, null)
  assert.equal(stdin.isRaw, true)
  assert.equal(stdin.listenerCount('data'), 0)

  await assert.rejects(() => withRawScreen({ stdin, screen }, () => {
    throw new Error('boom')
  }), /boom/)
  assert.equal(screen.exited, 2)
  assert.equal(stdin.isRaw, true)

  assert.deepEqual(clampViewport(0, 5, 3, 10), { index: 0, scrollOffset: 0 })
  assert.deepEqual(clampViewport(20, 15, 0, 5), { index: 15, scrollOffset: 11 })
  const listObj = { rows: [1, 2, 3, 4, 5], index: 4, scrollOffset: 0 }
  clampViewport(listObj, 3)
  assert.deepEqual({ index: listObj.index, scrollOffset: listObj.scrollOffset }, { index: 4, scrollOffset: 2 })
})
