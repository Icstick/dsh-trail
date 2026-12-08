// Reading the cache back into a reader.
//
// The writer keeps every frame the Host sent, including the whole snapshot it
// sent when the follow started. Only the last snapshot matters: it is a complete
// state, so replaying the ones before it would refold the same events and fire
// the same side effects (a queue refresh per snapshot) for nothing.
import { cachePath, scanCacheSync } from './cache.mjs'

/**
 * Frames worth replaying, oldest first, and the cursor they were taken at.
 * Retains only the active [last snapshot .. EOF] window in memory.
 * `missing` means the writer never ran; that is not an error, it is a reader
 * with nothing to catch up on.
 */
export function readReplayFrames(file) {
  let window = []
  let total = 0
  const { bad, missing } = scanCacheSync(file, entry => {
    total += 1
    if (entry.type === 'snapshot') window = [entry]
    else window.push(entry)
  })
  if (missing || total === 0) return { frames: [], bad, missing, cursor: null }
  const cursor = window[0]?.type === 'snapshot' && typeof window[0].frame.cursor === 'number'
    ? window[0].frame.cursor
    : null
  return { frames: window, bad, missing: false, cursor }
}

/**
 * Wrap a `follow` so the first attempt replays the cache before the live stream.
 *
 * Only the first attempt: a reconnect already has a cursor, and replaying the
 * file again would rewind the reader to what it has just read. Everything the
 * replay overlaps with the live stream is dropped by the store's seq check, which
 * is the same mechanism a reconnect uses.
 */
export function withReplay({ follow, cacheRoot }) {
  return async function* followWithReplay(options) {
    let next = options
    if (options.throughSeq == null) {
      const { frames, cursor, missing } = readReplayFrames(cachePath(cacheRoot, options.sessionId))
      if (!missing && frames.length > 0) {
        for (const entry of frames) yield entry.frame
        if (cursor !== null) next = { ...options, throughSeq: cursor }
      }
    }
    yield* follow(next)
  }
}
