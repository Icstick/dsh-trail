// Shared full-screen raw-mode lifecycle and sliding-viewport clamping
// primitives reused by Home, Picker, and ListLayer.

/**
 * Enter alternate screen + raw stdin mode, run `fn`, and always restore terminal
 * raw mode, resize handler, listeners, and alternate screen in `finally`.
 */
export async function withRawScreen({
  stdin,
  screen,
  onResize = null,
  pendingReplay = '',
}, fn) {
  const wasRaw = Boolean(stdin?.isRaw)
  let entered = false
  let closed = false
  let dataHandler = null

  try {
    screen.enter()
    entered = true
    if (typeof onResize === 'function') screen.onResize = onResize
    if (typeof stdin?.setRawMode === 'function') stdin.setRawMode(true)
    stdin?.resume?.()
    stdin?.setEncoding?.('utf8')

    return await fn({
      attachData(handler) {
        if (dataHandler) stdin?.off?.('data', dataHandler)
        dataHandler = handler
        if (dataHandler) stdin?.on?.('data', dataHandler)
      },
      replayPending(handler = dataHandler) {
        if (!pendingReplay) return
        const replay = pendingReplay
        pendingReplay = ''
        queueMicrotask(() => {
          if (!closed) handler?.(replay)
        })
      },
    })
  } finally {
    closed = true
    if (dataHandler) stdin?.off?.('data', dataHandler)
    try {
      if (typeof stdin?.setRawMode === 'function') stdin.setRawMode(wasRaw)
    } catch {}
    stdin?.pause?.()
    screen.onResize = null
    if (entered) {
      screen.exit()
      entered = false
    }
  }
}

/**
 * Temporarily leave alternate screen + raw stdin mode to run an external
 * interactive process (e.g. $VISUAL / $EDITOR), then restore raw mode, resize
 * handler, and alternate screen in `finally`.
 */
export async function withSuspendedScreen({
  stdin = null,
  screen = null,
  onResize = undefined,
} = {}, fn) {
  const wasRaw = Boolean(stdin?.isRaw)
  const wasPaused = typeof stdin?.isPaused === 'function' ? stdin.isPaused() : false
  const prevOnResize = screen ? screen.onResize : null

  if (screen) screen.onResize = null
  try {
    if (typeof stdin?.setRawMode === 'function') stdin.setRawMode(false)
  } catch {}
  stdin?.pause?.()
  screen?.exit?.()

  try {
    return typeof fn === 'function' ? await fn() : undefined
  } finally {
    screen?.enter?.()
    screen?.invalidate?.()
    if (screen) screen.onResize = onResize ?? prevOnResize
    try {
      if (typeof stdin?.setRawMode === 'function') stdin.setRawMode(wasRaw)
    } catch {}
    if (!wasPaused) stdin?.resume?.()
  }
}

/**
 * Clamp `index` and `scrollOffset` within `[0, length)` so the active row
 * remains visible inside `[scrollOffset, scrollOffset + viewSize)`.
 *
 * Accepts either `(listObject, viewSize, defaultViewSize)` (mutating `index`
 * and `scrollOffset` in place) or `(length, index, scrollOffset, viewSize)`.
 */
export function clampViewport(targetOrLength, viewSizeOrIndex = 12, scrollOrDefault = 0, explicitViewSize = 12) {
  if (typeof targetOrLength === 'number') {
    const len = Math.max(0, Math.floor(targetOrLength) || 0)
    if (len === 0) return { index: 0, scrollOffset: 0 }
    const size = Math.max(1, Math.floor(Number(explicitViewSize) || 12))
    const rawIdx = Number.isFinite(viewSizeOrIndex) ? Math.floor(viewSizeOrIndex) : 0
    const index = Math.max(0, Math.min(len - 1, rawIdx))
    let scrollOffset = Number.isInteger(scrollOrDefault) ? scrollOrDefault : 0
    if (index < scrollOffset) scrollOffset = index
    if (index >= scrollOffset + size) scrollOffset = index - size + 1
    const maxOffset = Math.max(0, len - size)
    scrollOffset = Math.max(0, Math.min(maxOffset, scrollOffset))
    return { index, scrollOffset }
  }

  const target = targetOrLength
  const len = Array.isArray(target?.rows) ? target.rows.length : (Math.max(0, Math.floor(Number(target?.length) || 0)))
  const fallback = Number(scrollOrDefault) || 12
  const size = Math.max(1, Math.floor(Number(viewSizeOrIndex) || fallback))
  const res = clampViewport(len, target?.index, target?.scrollOffset, size)
  if (target && typeof target === 'object') {
    target.index = res.index
    target.scrollOffset = res.scrollOffset
  }
  return res
}
