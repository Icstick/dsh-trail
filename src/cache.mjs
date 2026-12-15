// A frame cache on disk: the cheapest way to keep a Session "attached" after the
// terminal is gone. One JSON object per line, appended by whoever is following
// the Session, replayed into a store by whoever opens it later.
//
// The cache is not a second source of truth: it holds the same snapshot / event /
// assistant-stream frames the Host sent, and the store already dedupes by seq.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ensurePrivateDir, ensurePrivateFile } from './private-fs.mjs'

export const CACHE_VERSION = 1
export const MAX_LINE_BYTES = 16 * 1024 * 1024
const CHUNK_BYTES = 64 * 1024

/** Cache file for one Session under a root directory. */
export function cachePath(root, sessionId) {
  return path.join(root, String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_') + '.ndjson')
}

/**
 * One line for one frame. Timestamps are ours (the Host's seq is in the frame),
 * so a reader can tell "what happened while the terminal was closed".
 */
export function encodeFrame(frame, at = Date.now()) {
  const kind = frame?.type
  if (!kind) return null
  const { type, ...rest } = frame
  return JSON.stringify({ v: CACHE_VERSION, at, type, frame: rest })
}

export function decodeLine(line) {
  if (line == null) return null
  let text
  if (Buffer.isBuffer(line)) {
    if (line.byteLength > MAX_LINE_BYTES) return null
    text = line.toString('utf8').trim()
  } else {
    const raw = typeof line === 'string' ? line : String(line)
    if (raw.length > MAX_LINE_BYTES || Buffer.byteLength(raw, 'utf8') > MAX_LINE_BYTES) return null
    text = raw.trim()
  }
  if (!text) return null
  let parsed
  try { parsed = JSON.parse(text) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (typeof parsed.type !== 'string' || parsed.type.length === 0) return null
  if (!parsed.frame || typeof parsed.frame !== 'object' || Array.isArray(parsed.frame)) return null
  const at = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? parsed.at : 0
  return { at, type: parsed.type, frame: { ...parsed.frame, type: parsed.type } }
}

const MAX_APPEND_CACHE_ENTRIES = 1024
const verifiedDirs = new Set()
const verifiedFiles = new Set()
const filePosCache = new Map()

function touchBoundedSet(set, key) {
  if (set.has(key)) return
  if (set.size >= MAX_APPEND_CACHE_ENTRIES) {
    set.delete(set.values().next().value)
  }
  set.add(key)
}

function setFilePosCache(resolvedFile, size, ino) {
  if (filePosCache.has(resolvedFile)) filePosCache.delete(resolvedFile)
  else if (filePosCache.size >= MAX_APPEND_CACHE_ENTRIES) {
    filePosCache.delete(filePosCache.keys().next().value)
  }
  filePosCache.set(resolvedFile, { size, ino })
}

function invalidateAppendCache(file) {
  const resolvedFile = path.resolve(file)
  verifiedFiles.delete(resolvedFile)
  filePosCache.delete(resolvedFile)
}

function isAsciiWhitespaceOnly(buf) {
  for (let i = 0; i < buf.byteLength; i += 1) {
    const b = buf[i]
    if (b !== 0x20 && b !== 0x09 && b !== 0x0d && b !== 0x0a) return false
  }
  return true
}

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(SLEEP_BUF, 0, 0, ms)
}

function sleepAsync(ms) {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve()
}

function isWinTransientRenameError(error, platform = process.platform) {
  return platform === 'win32'
    && (error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'EBUSY')
}

function renameWithRetrySync(src, dst, {
  platform = process.platform,
  renameSync = fs.renameSync,
  sleep = sleepSync,
  maxAttempts = 5,
  baseDelayMs = 4,
} = {}) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      renameSync(src, dst)
      return
    } catch (error) {
      if (!isWinTransientRenameError(error, platform) || attempt >= maxAttempts - 1) {
        throw error
      }
      sleep(baseDelayMs * (2 ** attempt))
    }
  }
}

async function renameWithRetryAsync(src, dst, {
  platform = process.platform,
  rename = fs.promises.rename,
  sleep = sleepAsync,
  maxAttempts = 5,
  baseDelayMs = 4,
} = {}) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await rename(src, dst)
      return
    } catch (error) {
      if (!isWinTransientRenameError(error, platform) || attempt >= maxAttempts - 1) {
        throw error
      }
      await sleep(baseDelayMs * (2 ** attempt))
    }
  }
}

/**
 * Shared stateful raw-Buffer line & byte-offset scanner fed by both sync and
 * async chunk readers so line framing, MAX_LINE_BYTES caps, and offset tracking
 * live in one place.
 */
function createLineChunkScanner(onLine, onOversized) {
  let fileOffset = 0
  let lineStartOffset = 0
  let lineChunks = []
  let lineBytes = 0
  let lineTooLong = false

  const appendSegment = (view, start, end) => {
    const segLen = end - start
    if (!lineTooLong) {
      if (lineBytes + segLen > MAX_LINE_BYTES) {
        lineTooLong = true
        lineChunks = []
      } else if (segLen > 0) {
        lineChunks.push(Buffer.from(view.subarray(start, end)))
      }
    }
    lineBytes += segLen
    return segLen
  }

  const emitLine = endOffset => {
    if (lineTooLong) {
      onOversized?.(lineStartOffset, endOffset)
    } else if (lineChunks.length > 0) {
      const rawLine = lineChunks.length === 1 ? lineChunks[0] : Buffer.concat(lineChunks)
      onLine(rawLine, lineStartOffset, endOffset)
    }
    lineChunks = []
    lineBytes = 0
    lineTooLong = false
    fileOffset = endOffset
    lineStartOffset = endOffset
  }

  const pushChunk = (buf, bytesRead) => {
    const view = bytesRead === buf.length ? buf : buf.subarray(0, bytesRead)
    let pos = 0
    while (pos < bytesRead) {
      const nl = view.indexOf(0x0a, pos)
      if (nl === -1) {
        fileOffset += appendSegment(view, pos, bytesRead)
        pos = bytesRead
      } else {
        const segLen = appendSegment(view, pos, nl)
        emitLine(fileOffset + segLen + 1)
        pos = nl + 1
      }
    }
  }

  const finish = () => {
    emitLine(fileOffset)
  }

  return { pushChunk, finish }
}

/**
 * O(1)-memory synchronous 64 KiB raw-Buffer line & byte-offset scanner.
 * Never loads the entire file into V8 heap and never retains > MAX_LINE_BYTES.
 */
function scanFileLinesSync(file, onLine, onOversized) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
  } catch (error) {
    if (error?.code === 'ENOENT') return { missing: true }
    throw error
  }
  const buf = Buffer.allocUnsafe(CHUNK_BYTES)
  const scanner = createLineChunkScanner(onLine, onOversized)

  try {
    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null)
      if (bytesRead === 0) break
      scanner.pushChunk(buf, bytesRead)
    }
    scanner.finish()
    return { missing: false }
  } finally {
    fs.closeSync(fd)
  }
}

async function scanFileLinesAsync(file, onLine, onOversized, signal) {
  let fh
  try {
    fh = await fs.promises.open(file, 'r')
  } catch (error) {
    if (error?.code === 'ENOENT') return { missing: true }
    throw error
  }
  const buf = Buffer.allocUnsafe(CHUNK_BYTES)
  const scanner = createLineChunkScanner(onLine, onOversized)

  try {
    while (true) {
      signal?.throwIfAborted()
      const { bytesRead } = await fh.read(buf, 0, buf.length, null)
      if (bytesRead === 0) break
      scanner.pushChunk(buf, bytesRead)
    }
    scanner.finish()
    return { missing: false }
  } finally {
    await fh.close()
  }
}

/**
 * Streamingly scan valid frames in a cache file with O(1) scanner overhead.
 */
export function scanCacheSync(file, onEntry) {
  let total = 0
  let bad = 0
  const { missing } = scanFileLinesSync(
    file,
    rawLine => {
      if (isAsciiWhitespaceOnly(rawLine)) return
      const decoded = decodeLine(rawLine)
      if (decoded === null) {
        bad += 1
        return
      }
      total += 1
      onEntry?.(decoded)
    },
    () => { bad += 1 },
  )
  if (missing) return { total: 0, bad: 0, missing: true }
  return { total, bad, missing: false }
}

/** Same line limits as replay, yielding between chunks for interactive searches. */
export async function scanCacheAsync(file, onEntry, signal) {
  let bad = 0
  const { missing } = await scanFileLinesAsync(file, line => {
    if (isAsciiWhitespaceOnly(line)) return
    const entry = decodeLine(line)
    if (entry) onEntry(entry)
    else bad++
  }, () => { bad++ }, signal)
  return { missing, bad }
}

/** Append one frame; creates the directory when needed. Returns the path. */
export function appendFrame(file, frame, at = Date.now()) {
  const line = encodeFrame(frame, at)
  if (line === null) return null

  const dir = path.dirname(file)
  const resolvedDir = path.resolve(dir)
  const resolvedFile = path.resolve(file)

  if (!verifiedDirs.has(resolvedDir)) {
    ensurePrivateDir(dir)
    touchBoundedSet(verifiedDirs, resolvedDir)
  }

  let fd
  try {
    fd = fs.openSync(file, 'a+', 0o600)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    verifiedDirs.delete(resolvedDir)
    invalidateAppendCache(resolvedFile)
    ensurePrivateDir(dir)
    touchBoundedSet(verifiedDirs, resolvedDir)
    fd = fs.openSync(file, 'a+', 0o600)
  }

  try {
    const st = fs.fstatSync(fd)
    const cached = filePosCache.get(resolvedFile)
    const posMatches = cached !== undefined && st.size === cached.size && st.ino === cached.ino
    if (!posMatches) invalidateAppendCache(resolvedFile)

    const needsPermCheck = !verifiedFiles.has(resolvedFile)
      || (process.platform !== 'win32' && (st.mode & 0o077) !== 0)
    if (needsPermCheck) {
      ensurePrivateFile(file)
      touchBoundedSet(verifiedFiles, resolvedFile)
    }

    // A writer killed mid-line leaves half a JSON object behind. Appending on top of
    // it would glue the next frame to the fragment, and the whole line would fail to
    // parse: one bad byte would cost every frame written after the restart.
    let needsNewline = false
    if (st.size > 0 && !posMatches) {
      const last = Buffer.allocUnsafe(1)
      fs.readSync(fd, last, 0, 1, st.size - 1)
      needsNewline = last[0] !== 0x0a
    }

    const payload = Buffer.from((needsNewline ? '\n' : '') + line + '\n', 'utf8')
    writeAllSync(fd, payload, payload.byteLength)
    setFilePosCache(resolvedFile, st.size + payload.byteLength, st.ino)
  } catch (error) {
    invalidateAppendCache(resolvedFile)
    throw error
  } finally {
    fs.closeSync(fd)
  }
  return file
}

function writeAllSync(fd, buffer, length) {
  let offset = 0
  while (offset < length) {
    const n = fs.writeSync(fd, buffer, offset, length - offset)
    if (n <= 0) throw new Error('short synchronous write')
    offset += n
  }
}

async function writeAllAsync(fh, buffer, length = buffer.byteLength) {
  let offset = 0
  while (offset < length) {
    const { bytesWritten } = await fh.write(buffer, offset, length - offset)
    if (bytesWritten <= 0) throw new Error('short async write')
    offset += bytesWritten
  }
}

function createCompactionTracker() {
  let validTotal = 0
  let validBeforeLastSnapshot = 0
  let keptFromLastSnapshot = 0
  let lastSnapshotOffset = null

  const onLine = (rawLine, lineStartOffset) => {
    if (isAsciiWhitespaceOnly(rawLine)) return
    const decoded = decodeLine(rawLine)
    if (decoded === null) return
    if (decoded.type === 'snapshot') {
      validBeforeLastSnapshot = validTotal
      lastSnapshotOffset = lineStartOffset
      keptFromLastSnapshot = 1
      validTotal += 1
    } else {
      if (lastSnapshotOffset !== null) keptFromLastSnapshot += 1
      validTotal += 1
    }
  }

  const plan = missing => {
    if (missing) return { skip: true, result: { kept: 0, dropped: 0, missing: true } }
    if (lastSnapshotOffset === null || (validBeforeLastSnapshot === 0 && lastSnapshotOffset === 0)) {
      return { skip: true, result: { kept: validTotal, dropped: 0, missing: false } }
    }
    return {
      skip: false,
      offset: lastSnapshotOffset,
      result: { kept: keptFromLastSnapshot, dropped: validBeforeLastSnapshot, missing: false },
    }
  }

  return { onLine, plan }
}

function prepareCompactionStaging(file) {
  ensurePrivateDir(path.dirname(file))
  return `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
}

/**
 * Keep the cache from growing without bound: drop everything before the last
 * snapshot, which is a complete state on its own. Uses O(1)-memory byte-offset
 * scanning and chunked copy into a unique 0o600 staging file before rename.
 */
export function compact(file, options = {}) {
  const tracker = createCompactionTracker()
  const { missing } = scanFileLinesSync(file, tracker.onLine, () => {})
  const plan = tracker.plan(missing)
  if (plan.skip) {
    if (missing) invalidateAppendCache(file)
    return plan.result
  }

  invalidateAppendCache(file)
  const staging = prepareCompactionStaging(file)
  let srcFd = null
  let dstFd = null
  try {
    dstFd = fs.openSync(staging, 'wx', 0o600)
    ensurePrivateFile(staging)
    srcFd = fs.openSync(file, 'r')
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES)
    let readPos = plan.offset
    while (true) {
      const bytesRead = fs.readSync(srcFd, chunk, 0, chunk.length, readPos)
      if (bytesRead === 0) break
      writeAllSync(dstFd, chunk, bytesRead)
      readPos += bytesRead
    }
    fs.closeSync(srcFd)
    srcFd = null
    fs.closeSync(dstFd)
    dstFd = null
    renameWithRetrySync(staging, file, options)
    ensurePrivateFile(file)
    invalidateAppendCache(file)
  } catch (error) {
    if (srcFd !== null) { try { fs.closeSync(srcFd) } catch { /* ignore */ } }
    if (dstFd !== null) { try { fs.closeSync(dstFd) } catch { /* ignore */ } }
    try { fs.unlinkSync(staging) } catch { /* ignore */ }
    throw error
  }

  return plan.result
}

/**
 * Async O(1)-memory byte-offset compaction for long-running relay loops.
 */
export async function compactAsync(file, options = {}) {
  const tracker = createCompactionTracker()
  const { missing } = await scanFileLinesAsync(file, tracker.onLine, () => {})
  const plan = tracker.plan(missing)
  if (plan.skip) {
    if (missing) invalidateAppendCache(file)
    return plan.result
  }

  invalidateAppendCache(file)
  const staging = prepareCompactionStaging(file)
  let srcFh = null
  let dstFh = null
  try {
    dstFh = await fs.promises.open(staging, 'wx', 0o600)
    ensurePrivateFile(staging)
    srcFh = await fs.promises.open(file, 'r')
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES)
    let readPos = plan.offset
    while (true) {
      const { bytesRead } = await srcFh.read(chunk, 0, chunk.length, readPos)
      if (bytesRead === 0) break
      await writeAllAsync(dstFh, chunk, bytesRead)
      readPos += bytesRead
    }
    await srcFh.close()
    srcFh = null
    await dstFh.close()
    dstFh = null
    await renameWithRetryAsync(staging, file, options)
    ensurePrivateFile(file)
    invalidateAppendCache(file)
  } catch (error) {
    if (srcFh !== null) { try { await srcFh.close() } catch { /* ignore */ } }
    if (dstFh !== null) { try { await dstFh.close() } catch { /* ignore */ } }
    try { await fs.promises.unlink(staging) } catch { /* ignore */ }
    throw error
  }

  return plan.result
}

/**
 * Persistent lazy-open async cache writer. Holds one fd across frames and
 * explicitly closes it before compacting to avoid open-inode / rename conflicts.
 */
export function createCacheWriter(file) {
  let fh = null
  let queue = Promise.resolve()

  const serialize = fn => {
    const run = queue.then(fn, fn)
    queue = run.catch(() => {})
    return run
  }

  const closeHandle = async () => {
    const current = fh
    fh = null
    if (current) await current.close()
  }

  const ensureOpen = async () => {
    if (fh) return fh
    invalidateAppendCache(file)
    ensurePrivateDir(path.dirname(file))
    ensurePrivateFile(file)
    const handle = await fs.promises.open(file, 'a+', 0o600)
    ensurePrivateFile(file)
    try {
      const { size } = await handle.stat()
      if (size > 0) {
        const last = Buffer.allocUnsafe(1)
        await handle.read(last, 0, 1, size - 1)
        if (last[0] !== 0x0a) await writeAllAsync(handle, Buffer.from('\n', 'utf8'))
      }
    } catch (error) {
      try { await handle.close() } catch { /* ignore */ }
      throw error
    }
    fh = handle
    return fh
  }

  const append = (frame, at = Date.now()) => {
    const line = encodeFrame(frame, at)
    if (line === null) return Promise.resolve(null)
    return serialize(async () => {
      const handle = await ensureOpen()
      try {
        await writeAllAsync(handle, Buffer.from(line + '\n', 'utf8'))
      } catch (error) {
        try { await closeHandle() } catch { /* ignore */ }
        throw error
      }
      return file
    })
  }

  return {
    append,
    write: append,
    flush: () => serialize(async () => {
      if (!fh) return
      try {
        await fh.sync()
      } catch (error) {
        if (error?.code !== 'EINVAL' && error?.code !== 'EBADF') throw error
      }
    }),
    compact: () => serialize(async () => {
      await closeHandle()
      return await compactAsync(file)
    }),
    close: () => serialize(async () => {
      await closeHandle()
      invalidateAppendCache(file)
    }),
  }
}

/**
 * Frames in the order they were written, with a count of lines that could not be
 * read (a truncated tail is normal when the writer died mid-line).
 */
export function readCache(file) {
  const frames = []
  const { bad, missing } = scanCacheSync(file, entry => {
    frames.push(entry)
  })
  if (missing) return { frames: [], bad: 0, missing: true }
  return { frames, bad, missing: false }
}
