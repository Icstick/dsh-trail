// Scrolling the viewport and pulling older history in behind it.
export function createScrolling({ panes, screen, getFocus, isSplit, redraw }) {
  // Positive lines = look further back (bigger distance from the bottom).
  const scrollBy = (lines, targetIndex = null) => {
    const focus = (typeof targetIndex === 'number' && panes[targetIndex]) ? targetIndex : getFocus()
    const pane = panes[focus]
    if (!pane) return
    const visibleIndex = isSplit() ? focus : 0
    const metrics = screen.paneMetrics?.[visibleIndex]
    const paneRows = metrics?.total ?? screen.paneTotals?.[visibleIndex] ?? screen.lastTotal ?? 0
    const bodyRows = Math.max(1, metrics?.bodyRows ?? screen.lastBody ?? 1)
    const max = Math.max(0, paneRows - bodyRows)
    pane.scroll = Math.min(max, Math.max(0, (pane.scroll ?? 0) + lines))
    // At the top of what is loaded, ask the pane for the page before it. The
    // pane owns fetching and dedupe; this module only decides when to ask.
    if (lines > 0 && pane.scroll >= max && pane.state.hasMore) void pane.loadOlder()
    redraw()
  }

  return { scrollBy }
}
