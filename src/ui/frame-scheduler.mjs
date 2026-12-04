/**
 * Coalesces rapid redraw requests within a frame budget (`budgetMs`) while
 * letting urgent interactive updates paint on the very next tick.
 */
export function createFrameScheduler(drawFn, {
  budgetMs = 16,
  now = () => performance.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  setImmediateFn = setImmediate,
  clearImmediateFn = clearImmediate,
} = {}) {
  let immediateHandle = null
  let timerHandle = null
  let lastDrawAt = null
  let disposed = false

  const clearPendingImmediate = () => {
    if (immediateHandle !== null) {
      clearImmediateFn(immediateHandle)
      immediateHandle = null
    }
  }

  const clearPendingTimer = () => {
    if (timerHandle !== null) {
      clearTimer(timerHandle)
      timerHandle = null
    }
  }

  const runDraw = () => {
    immediateHandle = null
    timerHandle = null
    if (disposed) return
    lastDrawAt = now()
    drawFn()
  }

  const request = (opts = {}) => {
    if (disposed) return
    const urgent = Boolean(opts?.urgent)
    if (urgent) {
      clearPendingTimer()
      if (immediateHandle === null) {
        immediateHandle = setImmediateFn(runDraw)
      }
      return
    }
    if (immediateHandle !== null) return
    const elapsed = lastDrawAt === null ? Infinity : (now() - lastDrawAt)
    if (lastDrawAt === null || elapsed >= budgetMs) {
      clearPendingTimer()
      immediateHandle = setImmediateFn(runDraw)
      return
    }
    if (timerHandle === null) {
      const delay = Math.max(1, Math.ceil(budgetMs - elapsed))
      timerHandle = setTimer(runDraw, delay)
      timerHandle?.unref?.()
    }
  }

  const markDrawn = () => {
    lastDrawAt = now()
  }

  const flush = () => {
    if (disposed || (immediateHandle === null && timerHandle === null)) return
    clearPendingImmediate()
    clearPendingTimer()
    lastDrawAt = now()
    drawFn()
  }

  const dispose = () => {
    disposed = true
    clearPendingImmediate()
    clearPendingTimer()
  }

  return { request, markDrawn, flush, dispose }
}
