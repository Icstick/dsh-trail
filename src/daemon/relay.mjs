// One Session, kept attached by a process that has no screen.
//
// The relay does exactly what a pane does — follow, reconnect with backoff, resume
// from a cursor — and adds one thing: every frame goes to the cache file first.
// It deliberately carries no view state: a relay that kept `createSessionState()`
// would grow without bound in a process that never draws.
import { appendFrame, compact } from './cache.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * @param follow   same shape as followSession: ({sessionId, maxMessages, throughSeq, signal})
 * @param file     cache file this relay owns
 * @param log      one line per event worth reporting (a dropped stream, a resume)
 */
export function createRelay({ sessionId, follow, file, maxMessages = 200, log = () => {}, wait = sleep, maxBackoff = 10_000, compactOnSnapshot = true }) {
  const controller = new AbortController()
  // The resume point is the snapshot cursor, never the last event seq: it is the
  // one value the Host itself wrote as a position, and it is what a pane resumes
  // from too. Frames the Host replays after it are dropped by seq on the read side.
  let cursor = null
  let written = 0
  let failures = 0
  // A stream that the Host refuses for the same reason five times in a row is not
  // coming back on its own (a subagent Session needs its parent's address; a
  // deleted one is gone). Retrying forever would turn one real error into a log
  // that never stops, which is the opposite of reporting it.
  let lastCode = null
  let repeated = 0

  const run = async () => {
    // Clamped once: with a maxBackoff below the first step, starting at 250 would
    // make the very first wait exceed the limit it is supposed to respect.
    let backoff = Math.min(250, maxBackoff)
    while (!controller.signal.aborted) {
      try {
        for await (const frame of follow({ sessionId, maxMessages, throughSeq: cursor, signal: controller.signal })) {
          appendFrame(file, frame)
          // A snapshot is a whole state, so the one before it is dead weight — and a
          // big one (a busy Session folds 484 records into ~2 MB). Compacting after
          // the write, not before, is what keeps a long-lived cache at the size of
          // one snapshot: compacting first would leave the previous one in place
          // until the *next* reconnect.
          if (compactOnSnapshot && frame?.type === 'snapshot') {
            const result = compact(file)
            if (result.dropped > 0) log('cache compacted: kept ' + result.kept + ', dropped ' + result.dropped)
          }
          written += 1
          if (frame?.type === 'snapshot' && typeof frame.cursor === 'number') cursor = frame.cursor
          // Reset the backoff on progress, under the same clamp as the start: a
          // stream that delivers one frame and drops again must not wait longer
          // than a caller asked it to.
          backoff = Math.min(250, maxBackoff)
        }
      } catch (error) {
        if (controller.signal.aborted || error?.name === 'AbortError') break
        failures += 1
        const code = String(error?.code ?? '')
        // An error without a code is still an error: it compares as '' and counts
        // like any other, otherwise the one class of failure that carries no code
        // (a plain thrown Error) would retry forever and never report.
        repeated = code === lastCode ? repeated + 1 : 0
        lastCode = code
        log('follow dropped: ' + String(error?.message ?? error).slice(0, 160))
        if (repeated >= 4) {
          log('giving up: ' + (repeated + 1) + ' identical failures (' + code + ')')
          break
        }
      }
      if (controller.signal.aborted) break
      await wait(backoff)
      backoff = Math.min(backoff * 2, maxBackoff)
    }
  }

  return {
    sessionId,
    file,
    start: () => { void run() },
    stop: () => { try { controller.abort() } catch {} },
    get cursor() { return cursor },
    get written() { return written },
    get failures() { return failures },
  }
}
