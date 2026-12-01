// Split-pane controller: dynamic opening, picker, new-in-split, swapping, and mouse hit-testing.
import process from 'node:process'
import { titleOf, shortCwd, shortAge } from '../render/text.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { clipFlat, clipWithEllipsis } from './width.mjs'
import { openList, closeList } from './list-layer.mjs'

export function createSplitController({
  panes,
  rpc,
  ui,
  toast,
  screen,
  workspaces,
  getFocus,
  setFocus,
  setOrientation,
  setSplit,
  syncFocusedRefs,
  isFinished,
  createPaneFor,
  openInPane,
  requestRedraw,
  getMruTimestamp = () => 0,
}) {
  const openSplit = (nextSessionId, nextOrientation = null) => {
    if (!nextSessionId) return
    if (nextOrientation === 'vertical' || nextOrientation === 'horizontal') {
      setOrientation(nextOrientation)
    }
    if (panes.length < 2) {
      const nextPane = createPaneFor(nextSessionId)
      panes.push(nextPane)
      nextPane.start()
      setSplit(true)
      setFocus(panes.length - 1)
    } else {
      const targetIdx = getFocus() === 0 ? 1 : 0
      openInPane(panes[targetIdx])(nextSessionId)
      setSplit(true)
      requestRedraw()
    }
  }

  let splitPickerLoading = false
  const openSplitPicker = async (nextOrientation = null) => {
    if (splitPickerLoading || isFinished()) return
    splitPickerLoading = true
    const focus = getFocus()
    try {
      const result = await rpc('session/list', { _request: {} })
      if (isFinished()) return
      const currentId = panes[focus]?.sessionId
      const isArchived = id => workspaces?.state?.isArchived?.(id) ?? false
      const items = (result?.items ?? [])
        .filter(item => item?.origin !== 'subagent' && !isArchived(item.sessionId))
        .sort((left, right) => {
          const leftCur = left.sessionId === currentId ? 1 : 0
          const rightCur = right.sessionId === currentId ? 1 : 0
          if (leftCur !== rightCur) return leftCur - rightCur
          return (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
        })
        .slice(0, 40)
      if (items.length === 0) {
        toast.show('没有可用于分屏的会话', { level: 'info', paneIndex: focus })
        requestRedraw()
        return
      }
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: '选择分屏会话 ' + items.length + ' 个',
        hint: '↑↓ 选 · Enter 分屏打开 · Esc 关闭',
        rows: items.map(item => ({
          label: (item.sessionId === currentId ? '[当前] ' : '')
            + clipWithEllipsis(titleOf(item), 26)
            + '  ·  '
            + shortCwd(item.cwd)
            + '  ·  '
            + shortAge(item.updatedAt),
          onEnter: () => {
            closeList(ui)
            openSplit(item.sessionId, nextOrientation)
            toast.show('已分屏打开：' + clipWithEllipsis(titleOf(item), 24), { level: 'success', paneIndex: getFocus() })
            requestRedraw()
          },
        })),
      })
      requestRedraw()
    } catch (error) {
      const msg = clipFlat(cleanInline(String(error?.message ?? error)), 48)
      toast.show('拉取会话失败：' + msg, { level: 'error', paneIndex: getFocus() })
      requestRedraw()
    } finally {
      splitPickerLoading = false
    }
  }

  const swapPanes = () => {
    const focus = getFocus()
    if (panes.length < 2) {
      toast.show('只有一格，无法对调', { level: 'warn', paneIndex: focus })
      requestRedraw()
      return
    }
    const tmp = panes[0]
    panes[0] = panes[1]
    panes[1] = tmp
    syncFocusedRefs()
    toast.show('已对调两格位置', { level: 'info', paneIndex: focus })
    requestRedraw()
  }

  const openSplitNew = async () => {
    try {
      const focus = getFocus()
      const targetCwd = panes[focus]?.state?.header?.cwd || process.cwd()
      const created = await rpc('session/create', { request: { cwd: targetCwd } })
      if (!created?.sessionId) throw new Error('Host 没有返回会话 id')
      openSplit(created.sessionId)
      toast.show('已新建分屏会话：' + clipFlat(String(created.sessionId).replace(/^session-/, ''), 8), { level: 'success', paneIndex: getFocus() })
      requestRedraw()
    } catch (error) {
      const msg = clipFlat(cleanInline(String(error?.message ?? error)), 48)
      toast.show('分屏新建失败：' + msg, { level: 'error', paneIndex: getFocus() })
      requestRedraw()
    }
  }

  let recentSwitcherLoading = false
  const openRecentSwitcher = async () => {
    if (recentSwitcherLoading || isFinished()) return
    recentSwitcherLoading = true
    const focus = getFocus()
    try {
      const result = await rpc('session/list', { _request: {} })
      if (isFinished()) return
      const currentId = panes[focus]?.sessionId
      const isArchived = id => workspaces?.state?.isArchived?.(id) ?? false
      const scoreOf = item => Math.max(Number(item?.updatedAt) || 0, Number(getMruTimestamp(item?.sessionId)) || 0)
      const items = (result?.items ?? [])
        .filter(item => item?.origin !== 'subagent' && !isArchived(item.sessionId))
        .sort((left, right) => {
          const leftCur = left.sessionId === currentId ? 1 : 0
          const rightCur = right.sessionId === currentId ? 1 : 0
          if (leftCur !== rightCur) return leftCur - rightCur
          return scoreOf(right) - scoreOf(left)
        })
        .slice(0, 40)
      if (items.length === 0) {
        toast.show('没有可切换的最近会话', { level: 'info', paneIndex: focus })
        requestRedraw()
        return
      }
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: '最近会话 · 格 ' + (focus + 1) + ' (' + items.length + ')',
        hint: panes.length > 1
          ? '↑↓ 选 · Enter 换当前格 · o/s 换另一格 · Esc 关闭'
          : '↑↓ 选 · Enter 切换 · s 分屏打开 · Esc 关闭',
        rows: items.map(item => ({
          label: (item.sessionId === currentId ? '[当前] ' : '')
            + clipWithEllipsis(titleOf(item), 26)
            + '  ·  '
            + shortCwd(item.cwd)
            + '  ·  '
            + shortAge(item.updatedAt),
          onEnter: () => {
            closeList(ui)
            openInPane(panes[getFocus()])(item.sessionId)
            toast.show('已切换当前格：' + clipWithEllipsis(titleOf(item), 24), { level: 'success', paneIndex: getFocus() })
            requestRedraw()
          },
          keystrokes: {
            ...(panes.length > 1
              ? {
                  o: () => {
                    closeList(ui)
                    openSplit(item.sessionId)
                    toast.show('已切换分屏：' + clipWithEllipsis(titleOf(item), 24), { level: 'success', paneIndex: getFocus() })
                    requestRedraw()
                  },
                }
              : {}),
            s: () => {
              closeList(ui)
              openSplit(item.sessionId)
              toast.show('已切换分屏：' + clipWithEllipsis(titleOf(item), 24), { level: 'success', paneIndex: getFocus() })
              requestRedraw()
            },
          },
        })),
      })
      requestRedraw()
    } catch (error) {
      const msg = clipFlat(cleanInline(String(error?.message ?? error)), 48)
      toast.show('拉取最近会话失败：' + msg, { level: 'error', paneIndex: getFocus() })
      requestRedraw()
    } finally {
      recentSwitcherLoading = false
    }
  }

  const paneIndexAt = (mx, my) => {
    const m = screen.layoutMetrics
    if (!m || m.paneCount <= 1) return null
    if (my < m.bodyStartRow || my > m.bodyEndRow) return null
    if (mx < m.colOffset + 1 || mx > m.colOffset + m.innerCols) return null
    if (m.orientation === 'horizontal' && Array.isArray(m.stackedBounds)) {
      const hit = m.stackedBounds.find(b => my >= b.startRow && my <= b.endRow)
      return hit ? hit.index : null
    }
    if (m.orientation === 'vertical') {
      if (Array.isArray(m.paneBounds)) {
        const hit = m.paneBounds.find(b => mx >= b.startCol && mx <= b.endCol)
        return hit ? hit.index : null
      }
      const relX = mx - m.colOffset - 1
      const stride = m.cellWidth + 3
      const idx = Math.floor(relX / stride)
      return idx >= 0 && idx < m.paneCount ? idx : null
    }
    return null
  }

  return { openSplit, openSplitPicker, swapPanes, openSplitNew, paneIndexAt, openRecentSwitcher }
}
