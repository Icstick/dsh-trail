// The resident half of the cache: one relay per Session, started together and
// stopped together. Nothing here allocates a Session state — see relay.mjs.
import { cachePath, compact } from './cache.mjs'
import { createRelay } from './relay.mjs'

// Session ids are long and all start the same way: the tail is what tells two
// relays apart in a log.
const short = id => String(id).replace(/^session-/, '').slice(0, 8).padEnd(8)

/**
 * @param sessions  Session ids to keep attached, in the order given
 * @param follow    (({sessionId, maxMessages, throughSeq, signal}) => AsyncIterable)
 * @param root      cache directory (CACHE_DIR unless a test says otherwise)
 * @param signal    aborted when the process is asked to stop
 */
export function serve({ sessions, follow, root, signal, log = () => {}, maxMessages = 50, wait, compactOnStart = true, onDone }) {
  if (!Array.isArray(sessions) || sessions.length === 0) throw new Error('serve: at least one --session <id> is required')
  const relays = sessions.map(sessionId => {
    const file = cachePath(root, sessionId)
    if (compactOnStart) {
      try {
        const result = compact(file)
        if (!result.missing && result.dropped > 0) log('[' + short(sessionId) + '] cache compacted: kept ' + result.kept + ', dropped ' + result.dropped)
      } catch (error) {
        log('[' + short(sessionId) + '] cache compact failed: ' + String(error?.message ?? error).slice(0, 160))
      }
    }
    return createRelay({
      sessionId, follow, file, maxMessages, wait,
      log: message => log('[' + short(sessionId) + '] ' + message),
    })
  })
  for (const relay of relays) relay.start()
  const stop = () => { for (const relay of relays) relay.stop() }
  signal?.addEventListener('abort', stop, { once: true })
  if (signal?.aborted) stop()
  const done = Promise.all(relays.map(relay => relay.done)).then(results => {
    const summary = {
      allGaveUp: results.length > 0 && results.every(result => result.gaveUp),
      anyGaveUp: results.some(result => result.gaveUp),
      results,
    }
    try { onDone?.(summary) } catch { /* ignore */ }
    return summary
  })
  done.finally(() => { signal?.removeEventListener('abort', stop) })
  log('serving ' + relays.length + ' session(s) into ' + root)
  return { relays, stop, done }
}
