// Scrolling the viewport and pulling older history in behind it.
export function createScrolling({ panes, screen, getFocus, isSplit, redraw }) {
  // Positive lines = look further back (bigger distance from the bottom).
  const scrollBy = lines => {
    const focus = getFocus()
    const pane = panes[focus]
    if (!pane) return
    const visibleIndex = isSplit() ? focus : 0
    const paneRows = screen.paneTotals?.[visibleIndex] ?? screen.lastTotal ?? 0
    const max = Math.max(0, paneRows - (screen.lastBody ?? 1))
    pane.scroll = Math.min(max, Math.max(0, (pane.scroll ?? 0) + lines))
    // At the top of what is loaded, ask the pane for the page before it. The
    // pane owns fetching and dedupe; this module only decides when to ask.
    if (pane.scroll >= max && pane.state.hasMore) void pane.loadOlder()
    redraw()
  }

  return { scrollBy }
}
