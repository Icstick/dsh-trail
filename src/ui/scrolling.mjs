// Scrolling the viewport and pulling older history in behind it.
import { createSessionState } from '../session/store.mjs'

export function createScrolling({ rpc, panes, screen, getFocus, isSplit, redraw, requestRedraw }) {
  const loadOlder = async pane => {
    if (pane.loadingOlder || !pane.state.hasMore) return
    pane.loadingOlder = true
    try {
      const oldest = pane.state.events[0]?.seq
      const page = await rpc('session/page', { request: {
        address: { kind: 'session', sessionId: pane.sessionId },
        ...(oldest === undefined ? {} : { beforeSeq: oldest }),
        maxMessages: 60,
      } })
      const records = (page?.records ?? []).map(record => record.event ?? record)
      const added = pane.state.prepend(records)
      pane.state.setHasMore(page?.hasMore ?? false)
      pane.scroll += added
      pane.extra.note = added > 0 ? '载入 ' + added + ' 条更早' : '没有更早的记录了'
    } catch (error) {
      pane.extra.note = '载入失败：' + String(error?.message ?? error).slice(0, 40)
    } finally {
      pane.loadingOlder = false
      requestRedraw()
    }
  }

  // Positive lines = look further back (bigger distance from the bottom).
  const scrollBy = lines => {
    const focus = getFocus()
    const pane = panes[focus]
    if (!pane) return
    const visibleIndex = isSplit() ? focus : 0
    const paneRows = screen.paneTotals?.[visibleIndex] ?? screen.lastTotal ?? 0
    const max = Math.max(0, paneRows - (screen.lastBody ?? 1))
    pane.scroll = Math.min(max, Math.max(0, (pane.scroll ?? 0) + lines))
    if (pane.scroll >= max && pane.state.hasMore) void loadOlder(pane)
    redraw()
  }

  return { loadOlder, scrollBy }
}
