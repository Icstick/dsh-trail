// The cache is the only durable thing between a closed terminal and the next
// attach, so its format has to survive a half-written last line.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MAX_LINE_BYTES,
  cachePath,
  encodeFrame,
  decodeLine,
  appendFrame,
  readCache,
  compact,
  compactAsync,
  scanCacheSync,
  createCacheWriter,
} from '../src/daemon/cache.mjs'
import { cacheDigest } from '../src/daemon/digest.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-cache-'))

test('a session id becomes a safe file name', () => {
  assert.equal(cachePath('/x', 'session-a1'), path.join('/x', 'session-a1.ndjson'))
  assert.equal(cachePath('/x', 'a/b:c'), path.join('/x', 'a_b_c.ndjson'))
})

test('a frame round-trips through its line', () => {
  const line = encodeFrame({ type: 'event', event: { seq: 7, type: 'assistant/message' } }, 1000)
  const decoded = decodeLine(line)
  assert.equal(decoded.type, 'event')
  assert.equal(decoded.at, 1000)
  assert.deepEqual(decoded.frame, { type: 'event', event: { seq: 7, type: 'assistant/message' } })
})

test('a frame without a type is not written', () => {
  assert.equal(encodeFrame({ foo: 1 }), null)
  assert.equal(decodeLine('{"v":1}'), null)
  assert.equal(decodeLine('not json'), null)
})

test('appending then reading gives the frames back in order', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-1')
  appendFrame(file, { type: 'snapshot', cursor: 3 }, 10)
  appendFrame(file, { type: 'event', event: { seq: 4 } }, 20)
  const { frames, bad } = readCache(file)
  assert.equal(bad, 0)
  assert.deepEqual(frames.map(frame => frame.type), ['snapshot', 'event'])
  assert.deepEqual(frames.map(frame => frame.at), [10, 20])
})

test('a half-written last line is reported, not thrown', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-2')
  appendFrame(file, { type: 'event', event: { seq: 1 } }, 5)
  fs.appendFileSync(file, '{"v":1,"at":6,"type":"ev')
  const { frames, bad } = readCache(file)
  assert.equal(frames.length, 1)
  assert.equal(bad, 1)
})

test('a missing cache reads as empty, not as an error', () => {
  const { frames, missing } = readCache(cachePath(tmp(), 'never-written'))
  assert.deepEqual(frames, [])
  assert.equal(missing, true)
})
// A writer that was killed mid-line must not cost the frames written after the
// restart: appending onto a half line would glue them to the fragment, and the
// whole line would fail to parse.
test('a torn last line does not swallow the frame written after the restart', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-3')
  appendFrame(file, { type: 'event', event: { seq: 1 } }, 5)
  fs.appendFileSync(file, '{"v":1,"at":6,"type":"ev')
  appendFrame(file, { type: 'event', event: { seq: 2 } }, 7)
  const { frames, bad } = readCache(file)
  assert.equal(bad, 1)
  assert.deepEqual(frames.map(frame => frame.frame.event.seq), [1, 2])
})

// Compaction keeps the cache from growing without bound: a snapshot is a whole
// state, so everything before the last one is already folded into it.
test('compaction drops everything before the last snapshot', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-4')
  appendFrame(file, { type: 'snapshot', cursor: 1 }, 1)
  appendFrame(file, { type: 'event', event: { seq: 2 } }, 2)
  appendFrame(file, { type: 'snapshot', cursor: 3 }, 3)
  appendFrame(file, { type: 'event', event: { seq: 4 } }, 4)
  const result = compact(file)
  assert.deepEqual(result, { kept: 2, dropped: 2, missing: false })
  const { frames } = readCache(file)
  assert.deepEqual(frames.map(frame => frame.type), ['snapshot', 'event'])
  assert.equal(frames[0].frame.cursor, 3)
})

test('compaction of a single snapshot keeps it and writes nothing', () => {
  const dir = tmp()
  const file = cachePath(dir, 'session-5')
  appendFrame(file, { type: 'snapshot', cursor: 9 }, 1)
  appendFrame(file, { type: 'event', event: { seq: 10 } }, 2)
  assert.deepEqual(compact(file), { kept: 2, dropped: 0, missing: false })
  assert.equal(readCache(file).frames.length, 2)
})

test('compaction does not mistake a missing file for an empty one', () => {
  assert.deepEqual(compact(cachePath(tmp(), 'never-written')), { kept: 0, dropped: 0, missing: true })
})

test('UT-SEC-13: decodeLine rejects arrays, non-object frame, invalid at, and >16 MiB lines', () => {
  assert.equal(decodeLine('[]'), null)
  assert.equal(decodeLine('{"v":1,"type":"event"}'), null)
  assert.equal(decodeLine('{"v":1,"type":"event","frame":"str"}'), null)
  assert.equal(decodeLine('{"v":1,"type":"event","frame":[]}'), null)
  assert.equal(decodeLine('{"v":1,"type":"","frame":{}}'), null)

  const badAt = decodeLine('{"v":1,"at":null,"type":"event","frame":{"event":{"seq":1}}}')
  assert.equal(badAt.at, 0)

  const overBuf = Buffer.alloc(MAX_LINE_BYTES + 1, 0x61)
  assert.equal(decodeLine(overBuf), null)
  const overStr = 'a'.repeat(MAX_LINE_BYTES + 1)
  assert.equal(decodeLine(overStr), null)
})

test('UT-SEC-05: cache files enforce 0o700 dir and 0o600 file permissions on POSIX', () => {
  const base = tmp()
  const sub = path.join(base, 'caches')
  const file = cachePath(sub, 'perm-session')
  appendFrame(file, { type: 'snapshot', cursor: 1 }, 10)
  appendFrame(file, { type: 'snapshot', cursor: 2 }, 20)
  const res = compact(file)
  assert.deepEqual(res, { kept: 1, dropped: 1, missing: false })
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(sub).mode & 0o777, 0o700)
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  }
  const leftovers = fs.readdirSync(sub).filter(name => name.includes('.tmp'))
  assert.deepEqual(leftovers, [])
})

test('UT-SEC-13: oversized >16 MiB line is skipped by scanCacheSync, readCache, compact, and compactAsync', async () => {
  const dir = tmp()
  const file = cachePath(dir, 'oversized')
  appendFrame(file, { type: 'snapshot', cursor: 1 }, 10)
  appendFrame(file, { type: 'event', event: { seq: 2 } }, 20)

  const huge = Buffer.alloc(MAX_LINE_BYTES + 64, 0x78)
  const fd = fs.openSync(file, 'a')
  try {
    fs.writeSync(fd, huge)
    fs.writeSync(fd, Buffer.from('\n', 'utf8'))
  } finally {
    fs.closeSync(fd)
  }

  appendFrame(file, { type: 'snapshot', cursor: 5 }, 30)
  appendFrame(file, { type: 'event', event: { seq: 6 } }, 40)

  const seen = []
  const scan = scanCacheSync(file, entry => seen.push(entry))
  assert.equal(scan.missing, false)
  assert.equal(scan.total, 4)
  assert.equal(scan.bad, 1)

  const readRes = readCache(file)
  assert.equal(readRes.bad, 1)
  assert.equal(readRes.frames.length, 4)

  const compactRes = compact(file)
  assert.deepEqual(compactRes, { kept: 2, dropped: 2, missing: false })
  const afterSync = readCache(file)
  assert.equal(afterSync.bad, 0)
  assert.deepEqual(afterSync.frames.map(e => e.type), ['snapshot', 'event'])

  // Also verify compactAsync on a fresh multi-snapshot file
  const asyncFile = cachePath(dir, 'oversized-async')
  appendFrame(asyncFile, { type: 'snapshot', cursor: 1 }, 10)
  const fd2 = fs.openSync(asyncFile, 'a')
  try {
    fs.writeSync(fd2, huge)
    fs.writeSync(fd2, Buffer.from('\n', 'utf8'))
  } finally {
    fs.closeSync(fd2)
  }
  appendFrame(asyncFile, { type: 'snapshot', cursor: 9 }, 50)
  const asyncRes = await compactAsync(asyncFile)
  assert.deepEqual(asyncRes, { kept: 1, dropped: 1, missing: false })
  const afterAsync = readCache(asyncFile)
  assert.equal(afterAsync.bad, 0)
  assert.equal(afterAsync.frames[0].frame.cursor, 9)
})

test('UT-SEC-13: createCacheWriter lazy-opens, repairs missing newline, compacts cleanly, and closes fd', async () => {
  const dir = tmp()
  const file = cachePath(dir, 'writer-session')
  const writer = createCacheWriter(file)

  // Invalid frame without type must not open/create file
  const invalid = await writer.append({ noType: true })
  assert.equal(invalid, null)
  assert.equal(fs.existsSync(file), false)

  // Seed torn line without trailing newline
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, '{"v":1,"at":1,"type":"ev')

  await writer.append({ type: 'snapshot', cursor: 1 }, 10)
  await writer.append({ type: 'event', event: { seq: 2 } }, 20)
  await writer.append({ type: 'snapshot', cursor: 3 }, 30)
  await writer.flush()

  // Compact closes handle before renaming and next append reopens cleanly
  const compacted = await writer.compact()
  assert.deepEqual(compacted, { kept: 1, dropped: 2, missing: false })

  await writer.append({ type: 'event', event: { seq: 4 } }, 40)
  await writer.close()
  await writer.close() // idempotent

  const { frames, bad } = readCache(file)
  assert.equal(bad, 0)
  assert.deepEqual(frames.map(e => e.type), ['snapshot', 'event'])
  assert.equal(frames[0].frame.cursor, 3)
  assert.equal(frames[1].frame.event.seq, 4)
})

test('UT-SEC-13: cacheDigest validates positive finite timestamps in streaming scan', () => {
  const dir = tmp()
  const file = cachePath(dir, 'digest-edge')
  appendFrame(file, { type: 'event', event: { seq: 1, type: 'turn/start' } }, 0)
  assert.equal(cacheDigest(file, 1000), null)

  appendFrame(file, { type: 'event', event: { seq: 2, type: 'tool/call' } }, 500)
  const d = cacheDigest(file, 1500)
  assert.deepEqual(d, {
    first: 500,
    last: 500,
    age: 1000,
    frames: 2,
    turns: 1,
    tools: 1,
    failures: 0,
  })
})

test('UT-SEC-13: compact and compactAsync drop garbage and oversized prefix before the first valid snapshot', async () => {
  const dir = tmp()
  const huge = Buffer.alloc(MAX_LINE_BYTES + 64, 0x78)

  const syncFile = cachePath(dir, 'prefix-sync')
  fs.mkdirSync(dir, { recursive: true })
  const fd1 = fs.openSync(syncFile, 'w')
  try {
    fs.writeSync(fd1, Buffer.from('corrupt-prefix-line\n', 'utf8'))
    fs.writeSync(fd1, huge)
    fs.writeSync(fd1, Buffer.from('\n', 'utf8'))
  } finally {
    fs.closeSync(fd1)
  }
  appendFrame(syncFile, { type: 'snapshot', cursor: 11 }, 10)
  appendFrame(syncFile, { type: 'event', event: { seq: 12 } }, 20)

  assert.equal(readCache(syncFile).bad, 2)
  const syncRes = compact(syncFile)
  assert.deepEqual(syncRes, { kept: 2, dropped: 0, missing: false })
  const afterSync = readCache(syncFile)
  assert.equal(afterSync.bad, 0)
  assert.deepEqual(afterSync.frames.map(e => e.type), ['snapshot', 'event'])
  assert.equal(afterSync.frames[0].frame.cursor, 11)

  const asyncFile = cachePath(dir, 'prefix-async')
  const fd2 = fs.openSync(asyncFile, 'w')
  try {
    fs.writeSync(fd2, Buffer.from('torn-prefix', 'utf8'))
    fs.writeSync(fd2, Buffer.from('\n', 'utf8'))
    fs.writeSync(fd2, huge)
    fs.writeSync(fd2, Buffer.from('\n', 'utf8'))
  } finally {
    fs.closeSync(fd2)
  }
  appendFrame(asyncFile, { type: 'snapshot', cursor: 21 }, 30)
  appendFrame(asyncFile, { type: 'event', event: { seq: 22 } }, 40)

  assert.equal(readCache(asyncFile).bad, 2)
  const asyncRes = await compactAsync(asyncFile)
  assert.deepEqual(asyncRes, { kept: 2, dropped: 0, missing: false })
  const afterAsync = readCache(asyncFile)
  assert.equal(afterAsync.bad, 0)
  assert.deepEqual(afterAsync.frames.map(e => e.type), ['snapshot', 'event'])
  assert.equal(afterAsync.frames[0].frame.cursor, 21)
})

test('compact and compactAsync retry Windows transient rename errors (EPERM/EACCES/EBUSY)', async () => {
  const dir = tmp()
  const syncFile = cachePath(dir, 'win-retry-sync')
  appendFrame(syncFile, { type: 'snapshot', cursor: 1 }, 10)
  appendFrame(syncFile, { type: 'snapshot', cursor: 2 }, 20)

  let syncCalls = 0
  const syncSleeps = []
  const syncRes = compact(syncFile, {
    platform: 'win32',
    sleep: ms => syncSleeps.push(ms),
    renameSync: (src, dst) => {
      syncCalls += 1
      if (syncCalls === 1) throw Object.assign(new Error('locked'), { code: 'EPERM' })
      if (syncCalls === 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      fs.renameSync(src, dst)
    },
  })
  assert.deepEqual(syncRes, { kept: 1, dropped: 1, missing: false })
  assert.equal(syncCalls, 3)
  assert.deepEqual(syncSleeps, [4, 8])
  assert.equal(readCache(syncFile).frames[0].frame.cursor, 2)

  // Non-transient error does not retry even on win32
  appendFrame(syncFile, { type: 'snapshot', cursor: 3 }, 30)
  let nonTransientCalls = 0
  assert.throws(
    () => compact(syncFile, {
      platform: 'win32',
      sleep: () => { throw new Error('must not sleep') },
      renameSync: () => {
        nonTransientCalls += 1
        throw Object.assign(new Error('cross-device'), { code: 'EXDEV' })
      },
    }),
    err => err?.code === 'EXDEV',
  )
  assert.equal(nonTransientCalls, 1)

  // Async retry succeeds after transient EACCES and cleans staging on persistent EBUSY
  const asyncFile = cachePath(dir, 'win-retry-async')
  appendFrame(asyncFile, { type: 'snapshot', cursor: 10 }, 10)
  appendFrame(asyncFile, { type: 'snapshot', cursor: 11 }, 20)
  let asyncCalls = 0
  const asyncSleeps = []
  const asyncRes = await compactAsync(asyncFile, {
    platform: 'win32',
    sleep: async ms => { asyncSleeps.push(ms) },
    rename: async (src, dst) => {
      asyncCalls += 1
      if (asyncCalls === 1) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      await fs.promises.rename(src, dst)
    },
  })
  assert.deepEqual(asyncRes, { kept: 1, dropped: 1, missing: false })
  assert.equal(asyncCalls, 2)
  assert.deepEqual(asyncSleeps, [4])

  appendFrame(asyncFile, { type: 'snapshot', cursor: 12 }, 30)
  let exhaustedCalls = 0
  await assert.rejects(
    () => compactAsync(asyncFile, {
      platform: 'win32',
      maxAttempts: 3,
      sleep: async () => {},
      rename: async () => {
        exhaustedCalls += 1
        throw Object.assign(new Error('still busy'), { code: 'EBUSY' })
      },
    }),
    err => err?.code === 'EBUSY',
  )
  assert.equal(exhaustedCalls, 3)
  assert.deepEqual(fs.readdirSync(dir).filter(name => name.endsWith('.tmp')), [])
})

test('appendFrame invalidates cached position and permissions across compaction, rotation, truncation, and dir removal', async () => {
  const dir = tmp()
  const sub = path.join(dir, 'nested')
  const file = cachePath(sub, 'rotate-session')

  // Warm appends avoid per-frame lstat/stat/chmod calls
  appendFrame(file, { type: 'snapshot', cursor: 1 }, 10)
  const origLstat = fs.lstatSync
  const origStat = fs.statSync
  const origChmod = fs.chmodSync
  let statOrChmodCalls = 0
  fs.lstatSync = (...args) => { statOrChmodCalls += 1; return origLstat(...args) }
  fs.statSync = (...args) => { statOrChmodCalls += 1; return origStat(...args) }
  fs.chmodSync = (...args) => { statOrChmodCalls += 1; return origChmod(...args) }
  try {
    for (let seq = 2; seq <= 20; seq += 1) {
      appendFrame(file, { type: 'event', event: { seq } }, seq * 10)
    }
    assert.equal(statOrChmodCalls, 0, 'warm appendFrame should not invoke stat/lstat/chmod')
  } finally {
    fs.lstatSync = origLstat
    fs.statSync = origStat
    fs.chmodSync = origChmod
  }

  // Compaction (sync & async) resets cached position cleanly
  appendFrame(file, { type: 'snapshot', cursor: 21 }, 210)
  const syncCompacted = compact(file)
  assert.deepEqual(syncCompacted, { kept: 1, dropped: 20, missing: false })
  appendFrame(file, { type: 'event', event: { seq: 22 } }, 220)
  assert.deepEqual(readCache(file).frames.map(f => f.type), ['snapshot', 'event'])

  appendFrame(file, { type: 'snapshot', cursor: 23 }, 230)
  const asyncCompacted = await compactAsync(file)
  assert.deepEqual(asyncCompacted, { kept: 1, dropped: 2, missing: false })
  appendFrame(file, { type: 'event', event: { seq: 24 } }, 240)
  assert.deepEqual(readCache(file).frames.map(f => f.frame.cursor ?? f.frame.event?.seq), [23, 24])

  // External log rotation to another file + pre-seeded torn replacement
  const rotated = file + '.1'
  fs.renameSync(file, rotated)
  fs.writeFileSync(file, '{"v":1,"at":1,"type":"ev')
  appendFrame(file, { type: 'event', event: { seq: 25 } }, 250)
  const afterRotate = readCache(file)
  assert.equal(afterRotate.bad, 1)
  assert.deepEqual(afterRotate.frames.map(f => f.frame.event.seq), [25])

  // External truncation & deletion
  fs.truncateSync(file, 0)
  appendFrame(file, { type: 'snapshot', cursor: 26 }, 260)
  assert.deepEqual(readCache(file).frames.map(f => f.frame.cursor), [26])

  fs.unlinkSync(file)
  appendFrame(file, { type: 'snapshot', cursor: 27 }, 270)
  assert.deepEqual(readCache(file).frames.map(f => f.frame.cursor), [27])

  // Directory deletion resets dir verification cache and recreates dir cleanly
  fs.rmSync(sub, { recursive: true, force: true })
  appendFrame(file, { type: 'snapshot', cursor: 28 }, 280)
  assert.deepEqual(readCache(file).frames.map(f => f.frame.cursor), [28])
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(sub).mode & 0o777, 0o700)
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  }
})


