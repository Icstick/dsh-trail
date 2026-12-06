// One Session, kept attached by a process that has no screen.
//
// The relay does exactly what a pane does — follow, reconnect with backoff, resume
// from a cursor — and adds one thing: every frame goes to the cache file first.
// It deliberately carries no view state: a relay that kept `createSessionState()`
// would grow without bound in a process that never draws.
import { createCacheWriter } from './cache.mjs'
import { abortableSleep } from '../connect/sleep.mjs'

const TRANSIENT_DISK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const MAX_DISK_RETRIES = 3
const DEFAULT_MAX_DISK_FAILURES = 20

// The link is not the request. A socket that is refused, reset, timed out or gone
// quiet says the transport went away, and the Host may answer fine a second later --
// so these reconnect on backoff and are never counted toward the give-up threshold.
// Counting them is what used to leave a cache relay dead for good after five
// ECONNREFUSED in 3.75s.
const TRANSIENT_LINK_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT',
  'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'EHOSTDOWN', 'EADDRNOTAVAIL',
  'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL',
  // stream.mjs raises this itself when a ping goes unanswered: the wire is dead.
  'ERR_HEARTBEAT_TIMEOUT',
])
const isLinkFailure = code => TRANSIENT_LINK_CODES.has(code)

/**
 * @param follow   same shape as followSession: ({sessionId, maxMessages, throughSeq, signal})
 * @param file     cache file this relay owns
 * @param log      one line per event worth reporting (a dropped stream, a resume)
 */
export function createRelay({
  sessionId,
  follow,
  file,
  maxMessages = 50,
  log = () => {},
  wait = abortableSleep,
  maxBackoff = 10_000,
  compactOnSnapshot = true,
  maxDiskFailures = DEFAULT_MAX_DISK_FAILURES,
  writer: injectedWriter,
}) {
  const controller = new AbortController()
  const writer = injectedWriter ?? createCacheWriter(file)
  // The resume point is the snapshot cursor, never the last event seq: it is the
  // one value the Host itself wrote as a position, and it is what a pane resumes
  // from too. Frames the Host replays after it are dropped by seq on the read side.
  let cursor = null
  let written = 0
  let failures = 0
  let diskFailures = 0
  let gaveUp = false
  let started = false
  // A stream that the Host refuses for the same reason five times in a row is not
  // coming back on its own (a subagent Session needs its parent's address; a
  // deleted one is gone). Retrying forever would turn one real error into a log
  // that never stops, which is the opposite of reporting it.
  let lastCode = null
  let repeated = 0

  let resolveDone
  const done = new Promise(resolve => {
    resolveDone = resolve
  })

  const appendWithRetry = async frame => {
    for (let attempt = 0; attempt <= MAX_DISK_RETRIES; attempt += 1) {
      try {
        await writer.append(frame)
        return { ok: true }
      } catch (error) {
        if (controller.signal.aborted) return { ok: false, aborted: true }
        const code = String(error?.code ?? '')
        if (TRANSIENT_DISK_CODES.has(code) && attempt < MAX_DISK_RETRIES) {
          try {
            await wait(Math.min(50, maxBackoff), controller.signal)
          } catch {
            if (controller.signal.aborted) return { ok: false, aborted: true }
          }
          if (controller.signal.aborted) return { ok: false, aborted: true }
          continue
        }
        return { ok: false, error }
      }
    }
    return { ok: false, error: new Error('disk write failed') }
  }

  const run = async () => {
    // Clamped once: with a maxBackoff below the first step, starting at 250 would
    // make the very first wait exceed the limit it is supposed to respect.
    let backoff = Math.min(250, maxBackoff)
    try {
      while (!controller.signal.aborted) {
        let diskError = null
        let linkDropped = false
        try {
          for await (const frame of follow({ sessionId, maxMessages, throughSeq: cursor, signal: controller.signal })) {
            const writeRes = await appendWithRetry(frame)
            if (!writeRes.ok) {
              if (writeRes.aborted || controller.signal.aborted) break
              diskError = writeRes.error
              break
            }
            diskFailures = 0
            // A snapshot is a whole state, so the one before it is dead weight — and a
            // big one (a busy Session folds 484 records into ~2 MB). Compacting after
            // the write, not before, is what keeps a long-lived cache at the size of
            // one snapshot: compacting first would leave the previous one in place
            // until the *next* reconnect.
            if (compactOnSnapshot && frame?.type === 'snapshot') {
              try {
                const result = await writer.compact()
                if (result?.dropped > 0) log('cache compacted: kept ' + result.kept + ', dropped ' + result.dropped)
              } catch (compactError) {
                log('cache compact failed: ' + String(compactError?.message ?? compactError).slice(0, 160))
              }
            }
            written += 1
            if (frame?.type === 'snapshot' && typeof frame.cursor === 'number') cursor = frame.cursor
            // Reset the backoff and consecutive refusal streak on stream progress:
            // `repeated` must only count consecutive refusals without yielding frames.
            backoff = Math.min(250, maxBackoff)
            repeated = 0
            lastCode = null
          }
        } catch (error) {
          if (controller.signal.aborted || error?.name === 'AbortError') break
          failures += 1
          const code = String(error?.code ?? '')
          log('follow dropped: ' + String(error?.message ?? error).slice(0, 160))
          // A broken link never reaches the give-up threshold: it says nothing about
          // whether the Host would answer this request, so the relay keeps dialling.
          if (isLinkFailure(code)) {
            linkDropped = true
          } else {
            // An error without a code is still an error: it compares as '' and counts
            // like any other, otherwise the one class of failure that carries no code
            // (a plain thrown Error) would retry forever and never report.
            repeated = code === lastCode ? repeated + 1 : 0
            lastCode = code
            if (repeated >= 4) {
              gaveUp = true
              log('giving up: ' + (repeated + 1) + ' identical failures (' + code + ')')
              break
            }
          }
        }
        if (diskError) {
          diskFailures += 1
          const code = String(diskError?.code ?? '')
          log('cache write failed: ' + String(diskError?.message ?? diskError).slice(0, 160))
          if (diskFailures >= maxDiskFailures) {
            gaveUp = true
            log('giving up: ' + diskFailures + ' disk write failures (' + code + ')')
            break
          }
        }
        if (controller.signal.aborted) break
        // Equal jitter, and only for a broken link: every relay in the process points
        // at the same Host, so after it comes back they would all dial on the same
        // tick. A protocol refusal is not coming back, so it keeps the exact step.
        const delay = linkDropped ? Math.round(backoff / 2 + Math.random() * (backoff / 2)) : backoff
        try {
          await wait(delay, controller.signal)
        } catch {
          if (controller.signal.aborted) break
        }
        backoff = Math.min(backoff * 2, maxBackoff)
      }
    } finally {
      await writer.close().catch(() => {})
      resolveDone({ sessionId, gaveUp, failures, written })
    }
  }

  return {
    sessionId,
    file,
    done,
    start: () => {
      if (started) return done
      started = true
      void run()
      return done
    },
    stop: () => { try { controller.abort() } catch { /* ignore */ } },
    get cursor() { return cursor },
    get written() { return written },
    get failures() { return failures },
    get gaveUp() { return gaveUp },
  }
}
