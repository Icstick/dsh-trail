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

/** Append one frame; creates the directory when needed. Returns the path. */
export function appendFrame(file, frame, at = Date.now()) {
  const line = encodeFrame(frame, at)
  if (line === null) return null
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, line + '\n')
  return file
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
