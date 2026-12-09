// Exclusive PaneManager: owns panes, focus, split, orientation, splitRatio, activePanel,
// MRU timestamps, and prefix state. All add/remove/focus/swap/retarget/close transitions run
// through here and invoke a centralized cleanup callback so editing/anchor/toast never leak.
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  SPLIT_RATIO_STEP,
  MIN_VERTICAL_PANE_WIDTH,
  MIN_HORIZONTAL_PANE_HEIGHT,
} from './screen.mjs'

/** Single canonical predicate for Session vs non-Session (files/git) Panes. */
export function isSessionPane(pane) {
  return Boolean(pane)
    && pane.acceptsPrompt !== false
    && (pane.kind === undefined || pane.kind === 'session')
}

/** Single canonical predicate for non-Session tool Panes. */
export function isToolPane(pane) {
  return Boolean(pane) && !isSessionPane(pane)
}

/**
 * Create an exclusive PaneManager that owns the active Pane list, layout state,
 * MRU history, and centralized focus/close/swap/retarget cleanup invariants.
 */
export function createPaneManager({
  initialPanes = [],
  orientation = 'vertical',
  splitRatio = DEFAULT_SPLIT_RATIO,
  createPaneFor = null,
  onClearCache = null,
  onCleanup = null,
  onChange = null,
  now = Date.now,
} = {}) {
  const clock = typeof now === 'function' ? now : Date.now
  const internalPanes = Array.isArray(initialPanes) ? [...initialPanes] : []
  let panesView = Object.freeze([...internalPanes])
  const refreshView = () => {
    panesView = Object.freeze([...internalPanes])
  }

  let focus = 0
  let split = internalPanes.length > 1
  let currentOrientation = orientation === 'horizontal' ? 'horizontal' : 'vertical'
  let currentRatio = typeof splitRatio === 'number' && Number.isFinite(splitRatio)
    ? splitRatio
    : DEFAULT_SPLIT_RATIO
  let activePanel = null
  let prefix = false
  const mru = new Map()
  for (const p of internalPanes) {
    if (p?.sessionId) mru.set(p.sessionId, clock())
  }
  let lastSessionPane = internalPanes.find(isSessionPane) ?? internalPanes[0] ?? null

  const touchMru = (sessionId, ts = clock()) => {
    if (!sessionId) return
    mru.set(sessionId, ts)
  }

  const getMruTimestamp = sessionId => (sessionId ? (mru.get(sessionId) ?? 0) : 0)

  const activeSessionPane = () => {
    const cur = internalPanes[focus]
    if (isSessionPane(cur)) return cur
    if (lastSessionPane && internalPanes.includes(lastSessionPane) && isSessionPane(lastSessionPane)) {
      return lastSessionPane
    }
    return internalPanes.find(isSessionPane) ?? internalPanes[0] ?? null
  }

  const runCleanup = payload => {
    onCleanup?.(payload)
  }

  const notifyChange = reason => {
    onChange?.({ reason, manager })
  }

  const setFocus = (index, { preserveInput = false } = {}) => {
    if (!Number.isInteger(index) || index < 0 || index >= internalPanes.length) return false
    const prevFocus = focus
    const prevPane = internalPanes[prevFocus] ?? null
    const prevSession = activeSessionPane()
    focus = index
    const nextPane = internalPanes[focus] ?? null
    const nextSession = activeSessionPane()
    if (isSessionPane(nextPane)) lastSessionPane = nextPane
    if (nextSession?.sessionId) touchMru(nextSession.sessionId)
    const switchedSession = isSessionPane(prevPane) && isSessionPane(nextPane) && prevPane !== nextPane
    runCleanup({
      reason: 'focus',
      prevFocus,
      focus,
      prevPane,
      nextPane,
      prevSession,
      nextSession,
      switchedSession,
      clearAnchor: switchedSession,
      clearEditing: switchedSession,
      clearInput: !preserveInput && switchedSession,
      clearToastPane: prevFocus !== index ? prevFocus : null,
    })
    notifyChange('focus')
    return true
  }

  const focusNext = () => {
    if (internalPanes.length <= 1) return false
    return setFocus((focus + 1) % internalPanes.length)
  }

  const syncFocusedRefs = () => {
    const prevSession = lastSessionPane
    const prevSessionId = prevSession?.sessionId ?? null
    const nextSession = activeSessionPane()
    if (nextSession && isSessionPane(nextSession)) lastSessionPane = nextSession
    const nextSessionId = nextSession?.sessionId ?? null
    const sessionChanged = prevSession !== nextSession || prevSessionId !== nextSessionId
    runCleanup({
      reason: 'sync',
      focus,
      prevSession,
      nextSession,
      prevSessionId,
      nextSessionId,
      clearAnchor: sessionChanged,
      clearEditing: sessionChanged,
      clearInput: false,
      clearToastPane: null,
    })
  }

  const retargetPane = (paneOrIndex, nextSessionId) => {
    const idx = paneOrIndex == null
      ? focus
      : (typeof paneOrIndex === 'number' ? paneOrIndex : internalPanes.indexOf(paneOrIndex))
    if (idx < 0 || idx >= internalPanes.length) return null
    const pane = internalPanes[idx]
    const prevSessionId = pane?.sessionId ?? null
    if (nextSessionId) touchMru(nextSessionId)

    if (!isSessionPane(pane)) {
      if (typeof createPaneFor !== 'function') return null
      try { pane.stop?.() } catch {}
      const nextPane = createPaneFor(nextSessionId)
      internalPanes[idx] = nextPane
      refreshView()
      nextPane.start?.()
      if (focus === idx) lastSessionPane = nextPane
      runCleanup({
        reason: 'retarget',
        focus,
        prevPane: pane,
        nextPane,
        prevSessionId,
        nextSessionId,
        nextSession: activeSessionPane(),
        clearAnchor: focus === idx,
        clearEditing: focus === idx,
        clearInput: false,
        clearToastPane: idx,
      })
      notifyChange('retarget')
      return nextPane
    }

    onClearCache?.(pane)
    pane.folded?.clear?.()
    pane.retarget?.(nextSessionId)
    const isActive = internalPanes[focus] === pane || activeSessionPane() === pane
    if (isActive) lastSessionPane = pane
    runCleanup({
      reason: 'retarget',
      focus,
      prevPane: pane,
      nextPane: pane,
      prevSessionId,
      nextSessionId,
      nextSession: activeSessionPane(),
      clearAnchor: isActive,
      clearEditing: isActive,
      clearInput: isActive,
      clearToastPane: idx,
      forceSearchReset: internalPanes[focus] === pane,
    })
    notifyChange('retarget')
    return pane
  }

  const openSplit = (nextSessionId, nextOrientation = null) => {
    if (!nextSessionId) return null
    if (nextOrientation === 'vertical' || nextOrientation === 'horizontal') {
      currentOrientation = nextOrientation
    }
    if (internalPanes.length < 2) {
      if (typeof createPaneFor !== 'function') return null
      const nextPane = createPaneFor(nextSessionId)
      internalPanes.push(nextPane)
      refreshView()
      nextPane.start?.()
      split = true
      setFocus(internalPanes.length - 1)
      return nextPane
    }
    const targetIdx = focus === 0 ? 1 : 0
    const targetPane = internalPanes[targetIdx]
    if (isSessionPane(targetPane)) {
      retargetPane(targetIdx, nextSessionId)
    } else if (typeof createPaneFor === 'function') {
      try { targetPane?.stop?.() } catch {}
      const nextPane = createPaneFor(nextSessionId)
      internalPanes[targetIdx] = nextPane
      refreshView()
      nextPane.start?.()
      touchMru(nextSessionId)
      syncFocusedRefs()
      runCleanup({
        reason: 'open-split',
        focus,
        prevPane: targetPane,
        nextPane,
        nextSession: activeSessionPane(),
        clearAnchor: false,
        clearEditing: false,
        clearInput: false,
        clearToastPane: targetIdx,
      })
    }
    split = true
    notifyChange('open-split')
    return internalPanes[targetIdx]
  }

  const openToolSplit = (toolPane, nextOrientation = null) => {
    if (!toolPane) return null
    if (nextOrientation === 'vertical' || nextOrientation === 'horizontal') {
      currentOrientation = nextOrientation
    }
    if (internalPanes.length < 2) {
      internalPanes.push(toolPane)
      refreshView()
      toolPane.start?.()
      split = true
      setFocus(internalPanes.length - 1)
      return toolPane
    }
    let targetIdx = focus === 0 ? 1 : 0
    const sessionCount = internalPanes.filter(isSessionPane).length
    if (isSessionPane(internalPanes[targetIdx]) && sessionCount <= 1) {
      const nonSessionIdx = internalPanes.findIndex(p => !isSessionPane(p))
      if (nonSessionIdx >= 0) targetIdx = nonSessionIdx
    }
    const replaced = internalPanes[targetIdx]
    try { replaced?.stop?.() } catch {}
    internalPanes[targetIdx] = toolPane
    refreshView()
    toolPane.start?.()
    split = true
    setFocus(targetIdx)
    return toolPane
  }

  const swapPanes = () => {
    if (internalPanes.length < 2) return false
    const prevSession = activeSessionPane()
    const tmp = internalPanes[0]
    internalPanes[0] = internalPanes[1]
    internalPanes[1] = tmp
    refreshView()
    const nextSession = activeSessionPane()
    if (nextSession && isSessionPane(nextSession)) lastSessionPane = nextSession
    // Swapping always clears anchor (BUG-T3-2), even if both panes watch the same sessionId.
    runCleanup({
      reason: 'swap',
      focus,
      prevSession,
      nextSession,
      clearAnchor: true,
      clearEditing: prevSession !== nextSession,
      clearInput: false,
      clearToastPane: null,
    })
    notifyChange('swap')
    return true
  }

  const closePane = (target = focus) => {
    if (target && target === activePanel) {
      try { activePanel.stop?.() } catch {}
      activePanel = null
      runCleanup({
        reason: 'close-panel',
        focus,
        closedPane: target,
        clearAnchor: false,
        clearEditing: false,
        clearInput: false,
        clearToastPane: null,
      })
      notifyChange('close-panel')
      return { closed: true, kind: 'panel', closedPane: target, wasSession: false }
    }
    const closedIndex = typeof target === 'number' ? target : internalPanes.indexOf(target)
    if (closedIndex < 0 || closedIndex >= internalPanes.length) {
      return { closed: false, reason: 'not-found' }
    }
    if (internalPanes.length <= 1) {
      return { closed: false, reason: 'last-pane' }
    }
    const prevSession = activeSessionPane()
    const [closed] = internalPanes.splice(closedIndex, 1)
    refreshView()
    try { closed?.stop?.() } catch {}
    focus = Math.min(closedIndex, internalPanes.length - 1)
    if (internalPanes.length === 1) split = false
    const nextSession = activeSessionPane()
    if (nextSession && isSessionPane(nextSession)) lastSessionPane = nextSession
    const wasSession = isSessionPane(closed)
    runCleanup({
      reason: 'close',
      closedIndex,
      closedPane: closed,
      wasSession,
      focus,
      prevSession,
      nextSession,
      clearAnchor: true,
      clearEditing: true,
      clearInput: wasSession,
      clearToastPane: closedIndex,
    })
    notifyChange('close')
    return { closed: true, kind: 'pane', closedIndex, closedPane: closed, wasSession }
  }

  const openPanel = panel => {
    if (!panel) return null
    if (activePanel && activePanel !== panel) {
      try { activePanel.stop?.() } catch {}
    }
    activePanel = panel
    panel.start?.()
    notifyChange('open-panel')
    return panel
  }

  const closePanel = () => {
    if (!activePanel) return false
    const prev = activePanel
    try { prev.stop?.() } catch {}
    activePanel = null
    runCleanup({
      reason: 'close-panel',
      focus,
      closedPane: prev,
      clearAnchor: false,
      clearEditing: false,
      clearInput: false,
      clearToastPane: null,
    })
    notifyChange('close-panel')
    return true
  }

  const promotePanel = (panel = activePanel) => {
    if (!panel || activePanel !== panel) return false
    activePanel = null
    openToolSplit(panel)
    return true
  }

  const setOrientation = (nextOrientation, { ensureSplit = false } = {}) => {
    currentOrientation = nextOrientation === 'horizontal' ? 'horizontal' : 'vertical'
    if (ensureSplit && internalPanes.length > 1) split = true
    notifyChange('orientation')
    return currentOrientation
  }

  const setSplit = nextSplit => {
    split = internalPanes.length > 1 ? Boolean(nextSplit) : false
    notifyChange('split')
    return split
  }

  const toggleSplit = () => setSplit(!split)

  const adjustSplitRatio = (delta = SPLIT_RATIO_STEP, { columns = 80, rows = 24, outerBorder = false } = {}) => {
    if (!split || internalPanes.length < 2) {
      return { ok: false, reason: 'no-split', ratio: currentRatio }
    }
    const borderOn = Boolean(outerBorder) && columns >= 30 && rows >= 8
    const innerCols = borderOn ? columns - 2 : columns
    const innerRows = borderOn ? rows - 2 : rows
    const avail = currentOrientation === 'horizontal'
      ? Math.max(1, innerRows - 5)
      : Math.max(1, innerCols - 3)
    const minBound = currentOrientation === 'horizontal' ? MIN_HORIZONTAL_PANE_HEIGHT : MIN_VERTICAL_PANE_WIDTH
    if (avail <= minBound * 2) {
      return { ok: false, reason: 'too-narrow', ratio: currentRatio }
    }
    const next = clampSplitRatio(currentRatio + delta, avail, minBound)
    currentRatio = Math.round(next * 1000) / 1000
    notifyChange('split-ratio')
    return { ok: true, ratio: currentRatio }
  }

  const resetSplitRatio = () => {
    if (!split || internalPanes.length < 2) {
      return { ok: false, reason: 'no-split', ratio: currentRatio }
    }
    currentRatio = DEFAULT_SPLIT_RATIO
    notifyChange('split-ratio')
    return { ok: true, ratio: currentRatio }
  }

  const stopAll = () => {
    try { activePanel?.stop?.() } catch {}
    activePanel = null
    for (const pane of internalPanes) {
      try { pane?.stop?.() } catch {}
    }
  }

  const manager = {
    get panes() { return panesView },
    get count() { return internalPanes.length },
    get focus() { return focus },
    get focusedPane() { return internalPanes[focus] ?? null },
    get split() { return split },
    get orientation() { return currentOrientation },
    get splitRatio() { return currentRatio },
    get activePanel() { return activePanel },
    get prefix() { return prefix },
    set prefix(value) { prefix = Boolean(value) },
    get state() { return activeSessionPane()?.state ?? null },
    get extra() { return activeSessionPane()?.extra ?? null },
    get mru() { return mru },
    activeSessionPane,
    touchMru,
    getMruTimestamp,
    setFocus,
    focusNext,
    syncFocusedRefs,
    retargetPane,
    openSplit,
    openToolSplit,
    swapPanes,
    closePane,
    openPanel,
    closePanel,
    promotePanel,
    setOrientation,
    setSplit,
    toggleSplit,
    adjustSplitRatio,
    resetSplitRatio,
    stopAll,
  }

  return manager
}
