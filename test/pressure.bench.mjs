// Pressure: the same code paths at ten times the size a real Session reaches.
// Every case prints its measured wall time and heap, then asserts a limit far
// looser than what the machine actually did -- see the budget() comment below
// for why that band is 20x, not 3x. Memory is bounded against the file rather
// than against a delta, which a GC can drive negative.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { titleOf, shortAge, shortCwd } from '../src/render/text.mjs'
import { clipTo, padTo, visibleWidth } from '../src/ui/width.mjs'
import {
  DEFAULT_MAX_STREAMING,
  DEFAULT_MAX_STREAM_CHARS,
  DEFAULT_MAX_EVENTS,
  createSessionState,
} from '../src/session/store.mjs'
import { scanCacheSync, cachePath } from '../src/daemon/cache.mjs'
import { cacheDigest } from '../src/daemon/digest.mjs'

// Scratch files go to the OS temp dir. An earlier turn kept them inside the
// repo because "this host refuses writes to the OS Temp dir" -- mkdtemp in
// %TEMP% works on this box, and a killed run used to leave 200 MB of ndjson in
// the working tree.
const scratch = label => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-pressure-' + label + '-'))
const drop = dir => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }

const heapMB = () => process.memoryUsage().heapUsed / 1024 / 1024
const mb = bytes => bytes / 1024 / 1024
const report = (label, elapsedMs, extra = {}) => {
  const parts = ['  ' + label + ': ' + elapsedMs.toFixed(1) + ' ms',
    'heapUsed ' + heapMB().toFixed(1) + ' MB']
  for (const [key, value] of Object.entries(extra)) parts.push(key + ' ' + value)
  console.log('[pressure] ' + parts.join(' | '))
}

// What this box (i9-14900KF, Node 24) did on an idle run. The limits below are
// guards against an order-of-magnitude collapse, not a benchmark: the same case
// moves by 6x under memory pressure (100k stream frames measured at 29 ms idle
// and 175 ms with the box under load), so a 3x band was too tight to be honest.
// Twenty times idle, floored at three seconds, still trips on a real breakdown
// and every case prints its actual number either way.
const MEASURED_MS = { format: 66, ingest: 180, scan: 366, digest: 402, stream: 29 }
const budget = measured => Math.max(Math.ceil(measured * 20), 3000)
const LIMIT_FORMAT_MS = budget(MEASURED_MS.format) // 3000
const LIMIT_INGEST_MS = budget(MEASURED_MS.ingest) // 3600
const LIMIT_SCAN_MS = budget(MEASURED_MS.scan) // 7320
const LIMIT_DIGEST_MS = budget(MEASURED_MS.digest) // 8040
const LIMIT_STREAM_MS = budget(MEASURED_MS.stream) // 3000
// Reading 200 MB into one string or buffer grows the process by at least its own
// size. Repeated runs of the scanner retained 0-30 MB depending on when GC ran,
// so the bound is three times the worst of that: still under half the file, so a
// slurp trips it, and far enough above GC noise that a busy box cannot.
const LIMIT_SCAN_RETAIN_MB = 96

// ---------------------------------------------------------------- case 1: rows
// Ten times a realistic session list: 3000 rows, every one formatted for a card.
function makeRow(i) {
  const shapes = [
    { projections: { values: { title: '修复 CJK 宽度与对齐 · session ' + i } } },
    { projections: { values: { title: { title: 'Beta 任务 ' + i + ' · 归档复核' } } } },
    { projections: { values: { title: { text: '已归档会话 ' + i } } } },
    { projections: {} },
    { projections: { values: { title: '\u001b]0;evil\u0007\u001b[31m宽度 ' + i + '\u001b[0m' } } },
  ]
  const cwds = [
    'D:\\work\\中文项目\\sub-' + i,
    '/home/mio/projects/p' + i,
    'C:\\a\\b\\c\\deep\\nested\\workspace-' + i,
  ]
  return { sessionId: 'session-' + i, cwd: cwds[i % 3], updatedAt: Date.now() - i * 61_000, ...shapes[i % 5] }
}

test('3000 session rows format through the whole text path', () => {
  const rows = Array.from({ length: 3000 }, (_, i) => makeRow(i))
  const started = performance.now()
  const lines = []
  for (const row of rows) {
    const title = clipTo(titleOf(row), 36)
    const cwd = clipTo(shortCwd(row.cwd), 28)
    const age = shortAge(row.updatedAt)
    lines.push(padTo(title, 36) + '  ' + padTo(cwd, 28) + '  ' + padTo(age, 8, 'right'))
  }
  const elapsed = performance.now() - started
  report('3000 rows formatted', elapsed, { rows: lines.length })

  assert.equal(lines.length, 3000)
  for (const line of lines) {
    assert.equal(visibleWidth(line), 76, 'row is not exactly 76 columns: ' + line)
    assert.equal(line.includes('\u001b'), false, 'escape leak: ' + JSON.stringify(line))
    assert.equal(line.includes('\u0007'), false, 'BEL leak: ' + JSON.stringify(line))
  }
  assert.ok(lines.some(line => line.startsWith('(untitled)')), 'the missing-title row fell through')
  assert.ok(lines.some(line => line.includes('中文项目/sub-0')), 'shortCwd kept the last two segments')
  assert.ok(lines.some(line => line.includes('刚刚') || line.includes('分钟')), 'shortAge produced a compact age')
  assert.ok(elapsed < LIMIT_FORMAT_MS, 'formatting 3000 rows took ' + elapsed.toFixed(1) + ' ms')
})

// -------------------------------------------------------------- case 2: window
// One Session at 50k events: the store must keep a bounded sliding window and
// must not resurrect anything it trimmed.
test('50000 events keep the store window bounded and deduped', () => {
  const TOTAL = 50_000
  const state = createSessionState()
  const started = performance.now()
  for (let seq = 0; seq < TOTAL; seq += 1) {
    state.ingest({
      type: 'event',
      event: { seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'line ' + seq }] } } },
    }, { canTrim: true })
  }
  const elapsed = performance.now() - started
  report('50000 events ingested', elapsed, { kept: state.events.length, hasMore: state.hasMore })

  assert.equal(DEFAULT_MAX_EVENTS, 3000)
  assert.equal(state.events.length, DEFAULT_MAX_EVENTS, 'window is not pinned to the cap')
  assert.equal(state.hasMore, true, 'trimming must raise hasMore')
  assert.equal(state.cursor, TOTAL - 1)
  assert.equal(state.events[0].seq, TOTAL - DEFAULT_MAX_EVENTS)
  assert.equal(state.events[state.events.length - 1].seq, TOTAL - 1)

  const seqs = state.events.map(event => event.seq)
  assert.equal(new Set(seqs).size, seqs.length, 'duplicate seq survived in the window')
  for (let i = 1; i < seqs.length; i += 1) assert.equal(seqs[i], seqs[i - 1] + 1, 'window has a gap at ' + i)

  // A duplicate of a retained event is dropped, not appended.
  const live = state.ingest({ type: 'event', event: { seq: TOTAL - 5, type: 'assistant/message' } }, { canTrim: true })
  assert.equal(live.kind, 'duplicate')
  assert.equal(state.events.length, DEFAULT_MAX_EVENTS)

  // A replay of an event that was already trimmed away is refused, not re-added
  // at the tail: that is what would make a 50k Session grow without bound.
  for (const stale of [0, 1, TOTAL - DEFAULT_MAX_EVENTS - 1]) {
    const out = state.ingest({ type: 'event', event: { seq: stale, type: 'assistant/message' } }, { canTrim: true })
    assert.equal(out.kind, 'duplicate', 'trimmed seq ' + stale + ' came back')
  }
  assert.equal(state.events.length, DEFAULT_MAX_EVENTS)
  assert.deepEqual(state.events.map(event => event.seq).slice(-1), [TOTAL - 1])
  assert.ok(elapsed < LIMIT_INGEST_MS, 'ingesting 50000 events took ' + elapsed.toFixed(1) + ' ms')
})

// --------------------------------------------------------------- case 3: cache
// ~200 MB of ndjson: the scanner must stay O(1) in memory while counting every
// broken line, and the digest must agree with the count it just made.
test('a 200 MB cache file scans without loading into the heap', () => {
  const TARGET_BYTES = 200 * 1024 * 1024
  const dir = scratch('scan')
  const file = cachePath(dir, 'pressure-session')
  let written
  try {
    written = writeBigCache(file, TARGET_BYTES)
    // heapUsed for decoded strings, external for the buffers the scanner reads
    // into; a slurp shows up in one or the other.
    const retained = () => {
      const { heapUsed, external } = process.memoryUsage()
      return (heapUsed + external) / 1024 / 1024
    }
    const before = retained()
    const started = performance.now()
    let seen = 0
    const res = scanCacheSync(file, () => { seen += 1 })
    const scanMs = performance.now() - started
    const grew = Math.max(0, retained() - before)
    report('200 MB cache scanned', scanMs, {
      size: mb(written.bytes).toFixed(0) + ' MB',
      lines: written.valid + written.bad,
      bad: res.bad,
      through: (mb(written.bytes) / (scanMs / 1000)).toFixed(0) + ' MB/s',
      retained: grew.toFixed(1) + ' MB',
    })

    assert.equal(res.missing, false)
    assert.equal(res.total, written.valid, 'valid frame count drifted')
    assert.equal(res.bad, written.bad, 'broken line count drifted')
    assert.equal(seen, written.valid)
    assert.ok(written.bytes >= TARGET_BYTES, 'file is smaller than the target: ' + written.bytes)
    assert.ok(grew < LIMIT_SCAN_RETAIN_MB, 'scan retained ' + grew.toFixed(1) + ' MB of a ' + mb(written.bytes).toFixed(0) + ' MB file')
    assert.ok(scanMs < LIMIT_SCAN_MS, 'scanning 200 MB took ' + scanMs.toFixed(1) + ' ms')

    const digestStarted = performance.now()
    const digest = cacheDigest(file, 1_000_000)
    const digestMs = performance.now() - digestStarted
    report('200 MB cache digested', digestMs, { frames: digest.frames, tools: digest.tools })
    assert.ok(digestMs < LIMIT_DIGEST_MS, 'digesting 200 MB took ' + digestMs.toFixed(1) + ' ms')
    assert.equal(digest.frames, written.valid)
    assert.equal(digest.tools, written.valid, 'every valid line was a tool/call')
    assert.equal(digest.turns, 0)
    assert.equal(digest.failures, 0)
    assert.equal(digest.first, written.firstAt)
    assert.equal(digest.last, written.lastAt)
  } finally {
    drop(dir)
  }
})

const encodeLine = (at, seq, pad) =>
  JSON.stringify({ v: 1, at, type: 'event', frame: { event: { seq, type: 'tool/call', data: { name: 'tool-' + seq, pad } } } })

// Writes valid frame lines plus a known share of torn ones, in ~1 MB chunks.
function writeBigCache(file, targetBytes) {
  const pad = 'y'.repeat(880)
  const lines = []
  let bytes = 0
  let valid = 0
  let broken = 0
  let seq = 0
  let lastValidAt = 0
  const fd = fs.openSync(file, 'w')
  try {
    while (bytes < targetBytes) {
      for (let i = 0; i < 1000; i += 1) {
        const at = 1000 + seq
        if (i % 100 === 99) {
          // A writer killed mid-line: the tail never parses.
          lines.push('{"v":1,"at":' + at + ',"type":"event","frame":{"event":{"seq":' + seq)
          broken += 1
        } else {
          lines.push(encodeLine(at, seq, pad))
          valid += 1
          lastValidAt = at
        }
        seq += 1
      }
      const chunk = Buffer.from(lines.join('\n') + '\n', 'utf8')
      fs.writeSync(fd, chunk)
      bytes += chunk.length
      lines.length = 0
    }
  } finally {
    fs.closeSync(fd)
  }
  // The file ends on a torn line, so the newest timestamp a reader can see is
  // the one on the last *valid* line, not the last line written.
  return { bytes, valid, bad: broken, firstAt: 1000, lastAt: lastValidAt }
}

// ------------------------------------------------------------- case 4: streams
// 100k assistant-stream frames: unclosed attempts must not accumulate, and one
// hot attempt must stop at the character cap instead of growing the heap.
test('100k assistant-stream frames stay inside the streaming caps', () => {
  const FRAMES = 100_000
  const state = createSessionState()
  const started = performance.now()
  for (let i = 0; i < FRAMES; i += 1) {
    state.ingest({
      type: 'assistant-stream',
      frame: { type: 'chunk', attemptId: 'a' + i, chunk: { type: 'text-delta', text: 'frame ' + i } },
    })
  }
  const framesMs = performance.now() - started

  // What 100k unclosed attempts left behind: the last 20, contiguous. This is
  // one property, checked on its own -- the hot attempt below evicts one more,
  // and that is a second property with its own assertion.
  assert.equal(DEFAULT_MAX_STREAMING, 20)
  assert.equal(DEFAULT_MAX_STREAM_CHARS, 512 * 1024)
  assert.equal(state.streaming.size, DEFAULT_MAX_STREAMING, 'streaming entries exceeded the cap')
  assert.equal(state.streaming.has('a0'), false, 'the oldest attempt was never evicted')
  assert.equal(state.streaming.has('a' + (FRAMES - 1)), true, 'the newest attempt was evicted first')
  assert.equal(state.streaming.has('a' + (FRAMES - DEFAULT_MAX_STREAMING)), true, 'the oldest kept attempt is missing')
  assert.equal(state.streaming.has('a' + (FRAMES - DEFAULT_MAX_STREAMING - 1)), false, 'a trimmed attempt came back')

  // One attempt that keeps streaming long past the cap. Joining the window means
  // the oldest kept attempt above is evicted to make room.
  const chunk = 'z'.repeat(1024)
  const hotStarted = performance.now()
  for (let i = 0; i < 2048; i += 1) {
    state.ingest({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'hot', chunk: { type: 'text-delta', text: chunk } } })
  }
  const elapsed = performance.now() - started
  const hot = state.streaming.get('hot')
  report('100k stream frames', elapsed, {
    unclosed: FRAMES,
    kept: state.streaming.size,
    hotChars: hot.text.length,
    hotMs: (performance.now() - hotStarted).toFixed(1) + ' ms',
    framesMs: framesMs.toFixed(1) + ' ms',
  })

  assert.equal(state.streaming.size, DEFAULT_MAX_STREAMING, 'the hot attempt grew the window')
  assert.equal(state.streaming.has('a' + (FRAMES - DEFAULT_MAX_STREAMING)), false, 'the hot attempt did not evict the oldest kept one')
  assert.ok(state.streaming.has('hot'))
  assert.equal(hot.text.length, DEFAULT_MAX_STREAM_CHARS, 'hot attempt is not pinned at the cap')
  assert.equal(hot.done, false)
  let totalChars = 0
  for (const entry of state.streaming.values()) totalChars += entry.text.length + entry.reasoning.length
  assert.ok(totalChars <= DEFAULT_MAX_STREAMING * DEFAULT_MAX_STREAM_CHARS, 'streaming holds ' + totalChars + ' chars')
  assert.ok(elapsed < LIMIT_STREAM_MS, '100k stream frames took ' + elapsed.toFixed(1) + ' ms')
})
