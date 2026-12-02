// Abort-aware sleep helper shared by reconnect loops.
//
// The timer is deliberately NOT unref'd. Unref'ing it means "do not keep the
// process alive for this", which reads fine for a background backoff but breaks
// the moment something awaits it: under node --test the loop has nothing else
// holding it open, so the process exits with the await still pending and the
// test is reported as cancelledByParent. An await has to be able to complete;
// a caller that genuinely wants to be abandoned should not be awaiting.
export function abortableSleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    let settled = false
    let timer = null
    const done = () => {
      if (settled) return
      settled = true
      if (timer !== null) { clearTimeout(timer); timer = null }
      signal?.removeEventListener?.('abort', done)
      resolve()
    }
    timer = setTimeout(done, ms)
    signal?.addEventListener?.('abort', done, { once: true })
  })
}
