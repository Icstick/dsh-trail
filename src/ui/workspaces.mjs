// Workspaces: the Host's registry of directories, which Sessions belong to each,
// and the two global sets that ride along with it (archived, pinned).
//
// The list is only available as a stream, so one subscription feeds both the
// workspace picker and the archived filter.

export function createWorkspaceState() {
  const state = { items: [], archived: new Set(), pinned: [] }
  const applyValue = value => {
    if (Array.isArray(value?.items)) state.items = value.items
    if (Array.isArray(value?.archivedSessionIds)) state.archived = new Set(value.archivedSessionIds)
    if (Array.isArray(value?.pinnedSessionIds)) state.pinned = value.pinnedSessionIds
  }
  return {
    get items() { return state.items },
    get archived() { return state.archived },
    get pinned() { return state.pinned },
    isArchived: sessionId => state.archived.has(sessionId),
    /** @returns true when something visible changed */
    ingest(frame) {
      if (!frame || typeof frame.type !== 'string') return false
      if (frame.type === 'baseline' || frame.type === 'replace') { applyValue(frame.value); return true }
      if (frame.type === 'upsert') {
        const id = frame.workspace?.workspaceId
        if (!id) return false
        state.items = [...state.items.filter(item => item.workspaceId !== id), frame.workspace]
        return true
      }
      if (frame.type === 'remove') {
        const id = frame.workspaceId ?? frame.value?.workspaceId
        if (!id) return false
        state.items = state.items.filter(item => item.workspaceId !== id)
        return true
      }
      return false
    },
  }
}

/**
 * Follow the registry for the life of the view, with the same backoff the panes
 * use. A Host restart used to leave this stream dead, which emptied every
 * workspace panel until the whole client was restarted.
 */
export function startWorkspaces({ openStream, BASE, cookie, onChange = () => {}, wait }) {
  const state = createWorkspaceState()
  // unref'd: a pending backoff must never be the reason the process stays alive
  // after the view is gone.
  const sleep = wait ?? (ms => new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  }))
  let stopped = false
  let current = null
  void (async () => {
    let backoff = 250
    while (!stopped) {
      const controller = new AbortController()
      current = controller
      let dropped = false
      try {
        for await (const frame of openStream({ base: BASE, cookie, endpoint: 'workspace/follow', args: {}, signal: controller.signal })) {
          if (state.ingest(frame)) onChange(state)
          backoff = 250
        }
        dropped = !stopped
      } catch {
        dropped = !stopped
      }
      if (stopped) break
      if (dropped) onChange(state)
      await sleep(backoff)
      backoff = Math.min(backoff * 2, 10_000)
    }
  })()
  return {
    state,
    stop: () => {
      stopped = true
      try { current?.abort() } catch {}
    },
  }
}

/**
 * One-shot read for callers that live outside a session view (the picker).
 * Returns whatever the baseline said, and gives up quietly: a filter that cannot
 * be fetched must not stop the list from being shown.
 */
export async function readWorkspaces({ openStream, BASE, cookie, timeoutMs = 2500 }) {
  const state = createWorkspaceState()
  const abort = new AbortController()
  const timer = setTimeout(() => { try { abort.abort() } catch {} }, timeoutMs)
  try {
    for await (const frame of openStream({ base: BASE, cookie, endpoint: 'workspace/follow', args: {}, signal: abort.signal })) {
      const changed = state.ingest(frame)
      if (frame?.type === 'baseline' || (changed && state.items.length > 0)) break
    }
  } catch (error) {
    if (error?.name !== 'AbortError' && error?.code !== 'gateway/cancelled') throw error
  } finally {
    clearTimeout(timer)
    try { abort.abort() } catch {}
  }
  return state
}
