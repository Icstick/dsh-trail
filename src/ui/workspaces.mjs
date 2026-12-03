// Workspaces: the Host's registry of directories, which Sessions belong to each,
// and the two global sets that ride along with it (archived, pinned).
//
// The list is only available as a stream, so one subscription feeds both the
// workspace picker and the archived filter.

export function createWorkspaceState() {
  const state = { items: [], archived: new Set(), pinned: [], loaded: false }
  const applyValue = value => {
    if (Array.isArray(value?.items)) state.items = value.items
    if (Array.isArray(value?.archivedSessionIds)) state.archived = new Set(value.archivedSessionIds)
    if (Array.isArray(value?.pinnedSessionIds)) state.pinned = value.pinnedSessionIds
    // Once a baseline (or a replace) lands, the archived set is a fact. Until
    // then an empty set means "unknown", not "nothing is archived" -- a caller
    // that cannot tell the two apart shows archived rows as if they were live.
    state.loaded = true
  }
  return {
    get items() { return state.items },
    get archived() { return state.archived },
    get pinned() { return state.pinned },
    get loaded() { return state.loaded },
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
export function startWorkspaces({ openStream, BASE, cookie, authority, onChange = () => {}, wait }) {
  const state = createWorkspaceState()
  const stopController = new AbortController()
  // unref'd and abort-aware: a pending backoff must never block exit or delay stop().
  const sleep = wait ?? ((ms, signal) => new Promise(resolve => {
    if (signal?.aborted) { resolve(); return }
    let timer = null
    const done = () => {
      if (timer !== null) { clearTimeout(timer); timer = null }
      signal?.removeEventListener?.('abort', done)
      resolve()
    }
    timer = setTimeout(done, ms)
    timer.unref?.()
    signal?.addEventListener?.('abort', done, { once: true })
  }))
  let stopped = false
  let current = null
  const streamOpts = signal => ({
    base: BASE,
    cookie,
    ...(authority === undefined ? {} : { authority }),
    endpoint: 'workspace/follow',
    args: {},
    signal,
  })
  void (async () => {
    let backoff = 250
    while (!stopped) {
      const controller = new AbortController()
      current = controller
      let dropped = false
      try {
        for await (const frame of openStream(streamOpts(controller.signal))) {
          if (state.ingest(frame)) onChange(state)
          backoff = 250
        }
        dropped = !stopped
      } catch {
        dropped = !stopped
      }
      if (stopped) break
      if (dropped) onChange(state)
      await sleep(backoff, stopController.signal)
      backoff = Math.min(backoff * 2, 10_000)
    }
  })()
  return {
    state,
    stop: () => {
      stopped = true
      try { stopController.abort() } catch {}
      try { current?.abort() } catch {}
    },
  }
}

/**
 * One-shot read for callers that live outside a session view (the picker).
 * Returns whatever the baseline said, and gives up quietly: a filter that cannot
 * be fetched must not stop the list from being shown.
 */
/**
 * The archived set, plus whether it is a fact.
 *
 * Every surface that hides archived Sessions needs the same two things, and
 * the dangerous failure is the quiet one: an empty set looks exactly like
 * "nothing is archived", so a timed-out read used to list archived Sessions as
 * if they were live. Callers pass `known` through to the reader instead of
 * guessing.
 *
 * @returns {Promise<{archived: Set<string>, known: boolean}>}
 */
export async function readArchivedSet({ openStream, BASE, cookie, authority, timeoutMs = 2500 }) {
  if (typeof openStream !== 'function') return { archived: new Set(), known: false }
  try {
    const state = await readWorkspaces({ openStream, BASE, cookie, authority, timeoutMs })
    return { archived: state.archived, known: Boolean(state.loaded) }
  } catch {
    return { archived: new Set(), known: false }
  }
}

export async function readWorkspaces({ openStream, BASE, cookie, authority, timeoutMs = 2500 }) {
  const state = createWorkspaceState()
  const abort = new AbortController()
  const timer = setTimeout(() => { try { abort.abort() } catch {} }, timeoutMs)
  try {
    const streamOpts = {
      base: BASE,
      cookie,
      ...(authority === undefined ? {} : { authority }),
      endpoint: 'workspace/follow',
      args: {},
      signal: abort.signal,
    }
    for await (const frame of openStream(streamOpts)) {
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
