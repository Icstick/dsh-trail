// Scrolling the viewport and pulling older history in behind it.
export function createScrolling({ panes, screen, getFocus, isSplit, redraw }) {
  // Positive lines = look further back (scroll up).
  const scrollBy = (lines, targetIndex = null) => {
    const paneList = Array.isArray(panes) ? panes : (panes?.panes ?? [])
    const focusIdx = typeof getFocus === 'function' ? getFocus() : (panes?.focus ?? 0)
    const focus = (typeof targetIndex === 'number' && paneList[targetIndex]) ? targetIndex : focusIdx
    const pane = paneList[focus]
    if (!pane) return
    if (pane.acceptsPrompt === false || typeof pane.renderLines === 'function') {
      if (typeof pane.scrollBy === 'function') pane.scrollBy(lines)
      else pane.scroll = Math.max(0, (pane.scroll ?? 0) - lines)
      redraw()
      return
    }
    const splitOn = typeof isSplit === 'function' ? isSplit() : Boolean(panes?.split)
    const visibleIndex = splitOn ? focus : 0
    const metrics = screen.paneMetrics?.[visibleIndex]
    const paneRows = metrics?.total ?? screen.paneTotals?.[visibleIndex] ?? screen.lastTotal ?? 0
    const bodyRows = Math.max(1, metrics?.bodyRows ?? screen.lastBody ?? 1)
    const max = Math.max(0, paneRows - bodyRows)
    if (typeof pane.scrollBy === 'function') {
      pane.scrollBy(lines, { max })
    } else {
      pane.scroll = Math.min(max, Math.max(0, (pane.scroll ?? 0) + lines))
      // At the top of what is loaded, ask the pane for the page before it. The
      // pane owns fetching and dedupe; this module only decides when to ask.
      if (lines > 0 && pane.scroll >= max && pane.state?.hasMore) void pane.loadOlder()
    }
    redraw()
  }

  return { scrollBy }
}
