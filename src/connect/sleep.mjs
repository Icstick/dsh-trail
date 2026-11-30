// Abort-aware, timer-unref'd sleep helper shared by reconnect loops.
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
    timer.unref?.()
    signal?.addEventListener?.('abort', done, { once: true })
  })
}
