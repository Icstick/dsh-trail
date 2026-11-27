// A frame cache on disk: the cheapest way to keep a Session "attached" after the
// terminal is gone. One JSON object per line, appended by whoever is following
// the Session, replayed into a store by whoever opens it later.
//
// The cache is not a second source of truth: it holds the same snapshot / event /
// assistant-stream frames the Host sent, and the store already dedupes by seq.
import fs from 'node:fs'
import path from 'node:path'

export const CACHE_VERSION = 1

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
  const text = String(line ?? '').trim()
  if (!text) return null
  let parsed
  try { parsed = JSON.parse(text) } catch { return null }
  if (!parsed || typeof parsed.type !== 'string') return null
  return { at: parsed.at ?? 0, type: parsed.type, frame: { type: parsed.type, ...(parsed.frame ?? {}) } }
}

/** True when the file is empty or its last byte is a newline. */
function endsAtLineBreak(file) {
  let size
  try { size = fs.statSync(file).size } catch { return true }
  if (size === 0) return true
  const fd = fs.openSync(file, 'r')
  try {
    const last = Buffer.alloc(1)
    fs.readSync(fd, last, 0, 1, size - 1)
    return last[0] === 0x0a
  } finally { fs.closeSync(fd) }
}

/** Append one frame; creates the directory when needed. Returns the path. */
export function appendFrame(file, frame, at = Date.now()) {
  const line = encodeFrame(frame, at)
  if (line === null) return null
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // A writer killed mid-line leaves half a JSON object behind. Appending on top of
  // it would glue the next frame to the fragment, and the whole line would fail to
  // parse: one bad byte would cost every frame written after the restart.
  if (!endsAtLineBreak(file)) fs.appendFileSync(file, '\n')
  fs.appendFileSync(file, line + '\n')
  return file
}

/**
 * Keep the cache from growing without bound: drop everything before the last
 * snapshot, which is a complete state on its own. Returns what was kept and what
 * went, so a caller can log it.
 */
export function compact(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return { kept: 0, dropped: 0, missing: true } }
  const kept = []
  const lines = text.split('\n').filter(line => line.trim())
  for (const line of lines) {
    const decoded = decodeLine(line)
    if (decoded !== null) kept.push({ line, type: decoded.type })
  }
  let start = 0
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    if (kept[index].type === 'snapshot') { start = index; break }
  }
  const survive = kept.slice(start).map(entry => entry.line)
  const dropped = kept.length - survive.length
  if (dropped > 0) {
    // Written beside the file and renamed over it: a reader that opens the cache
    // while this runs sees either the old file or the new one, never a half of
    // each. The relay calls this whenever a snapshot arrives, which is also when
    // the reader is most likely to be catching up.
    const staging = file + '.tmp'
    fs.writeFileSync(staging, survive.join('\n') + '\n')
    fs.renameSync(staging, file)
  }
  return { kept: survive.length, dropped, missing: false }
}

/**
 * Frames in the order they were written, with a count of lines that could not be
 * read (a truncated tail is normal when the writer died mid-line).
 */
export function readCache(file) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return { frames: [], bad: 0, missing: true } }
  const frames = []
  let bad = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const decoded = decodeLine(line)
    if (decoded === null) { bad += 1; continue }
    frames.push(decoded)
  }
  return { frames, bad, missing: false }
}
