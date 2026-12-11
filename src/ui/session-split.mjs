// Split-pane controller: picker, new-in-split, recent switcher, and mouse hit-testing
// backed by PaneManager and src/session/session-index.mjs.
import process from 'node:process'
import { shortCwd, shortAge } from '../render/text.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { buildSessionIndex, sortSessions } from '../session/session-index.mjs'
import { clipFlat, clipWithEllipsis } from './width.mjs'
import { openList, closeList } from './list-layer.mjs'
import { defineLabels } from '../i18n.mjs'

// Split-pane toasts and pickers.
const LABELS = defineLabels('sessionSplit', {
  noSessions: '没有可用于分屏的会话',
  pickTitlePrefix: '选择分屏会话 ',
  pickTitleSuffix: ' 个',
  pickHint: '↑↓ 选 · Enter 分屏打开 · Esc 关闭',
  currentTag: '[当前] ',
  openedPrefix: '已分屏打开：',
  fetchFailed: '拉取会话失败：',
  onlyOnePane: '只有一格，无法对调',
  swapped: '已对调两格位置',
  missingSessionId: 'Host 没有返回会话 id',
  createdPrefix: '已新建分屏会话：',
  createFailed: '分屏新建失败：',
  noRecent: '没有可切换的最近会话',
  recentTitlePrefix: '最近会话 · 格 ',
  recentTitleMid: ' (',
  recentTitleSuffix: ')',
  recentHintBoth: '↑↓ 选 · Enter 换当前格 · o/s 换另一格 · Esc 关闭',
  recentHintOne: '↑↓ 选 · Enter 切换 · s 分屏打开 · Esc 关闭',
  switchedPrefix: '已切换当前格：',
  switchedSplitPrefix: '已切换分屏：',
  recentFetchFailed: '拉取最近会话失败：',
})

function archivedSetOf(items, workspaces) {
  const isArchived = id => workspaces?.state?.isArchived?.(id) ?? false
  const archived = new Set()
  for (const item of items) {
    if (item?.sessionId && isArchived(item.sessionId)) archived.add(item.sessionId)
  }
  return archived
}

export function createSplitController({
  panes,
  rpc,
  ui,
  toast,
  screen,
  workspaces,
  pinStore = null,
  isPinned = null,
  isFinished,
  requestRedraw,
}) {
  const checkPinned = id => (typeof isPinned === 'function' ? Boolean(isPinned(id)) : Boolean(pinStore?.has?.(id)))
  const openSplit = (nextSessionId, nextOrientation = null) => panes.openSplit(nextSessionId, nextOrientation)
  const openToolSplit = (toolPane, nextOrientation = null) => panes.openToolSplit(toolPane, nextOrientation)

  let splitPickerLoading = false
  const openSplitPicker = async (nextOrientation = null) => {
    if (splitPickerLoading || isFinished()) return
    splitPickerLoading = true
    const focus = panes.focus
    try {
      const result = await rpc('session/list', { _request: {} })
      if (isFinished()) return
      const currentId = panes.activeSessionPane()?.sessionId ?? null
      const rawItems = Array.isArray(result?.items) ? result.items : []
      const { entries } = buildSessionIndex(rawItems, { archived: archivedSetOf(rawItems, workspaces) })
      const items = sortSessions(entries)
        .sort((left, right) => (left.id === currentId ? 1 : 0) - (right.id === currentId ? 1 : 0))
        .slice(0, 40)
      if (items.length === 0) {
        toast.show(LABELS.noSessions, { level: 'info', paneIndex: focus })
        requestRedraw()
        return
      }
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: LABELS.pickTitlePrefix + items.length + LABELS.pickTitleSuffix,
        hint: LABELS.pickHint,
        filterable: true,
        rows: items.map(entry => ({
          label: (entry.id === currentId ? LABELS.currentTag : '')
            + clipWithEllipsis(entry.title, 26)
            + '  ·  '
            + shortCwd(entry.cwd)
            + '  ·  '
            + shortAge(entry.updatedAt),
          onEnter: () => {
            closeList(ui)
            openSplit(entry.id, nextOrientation)
            toast.show(LABELS.openedPrefix + clipWithEllipsis(entry.title, 24), { level: 'success', paneIndex: panes.focus })
            requestRedraw()
          },
        })),
      })
      requestRedraw()
    } catch (error) {
      const msg = clipFlat(cleanInline(String(error?.message ?? error)), 48)
      toast.show(LABELS.fetchFailed + msg, { level: 'error', paneIndex: panes.focus })
      requestRedraw()
    } finally {
      splitPickerLoading = false
    }
  }

  const swapPanes = () => {
    const focus = panes.focus
    if (!panes.swapPanes()) {
      toast.show(LABELS.onlyOnePane, { level: 'warn', paneIndex: focus })
      requestRedraw()
      return
    }
    toast.show(LABELS.swapped, { level: 'info', paneIndex: focus })
    requestRedraw()
  }

  const openSplitNew = async () => {
    try {
      const focus = panes.focus
      const targetCwd = panes.activeSessionPane()?.state?.header?.cwd || panes.panes[focus]?.cwd || process.cwd()
      const created = await rpc('session/create', { request: { cwd: targetCwd } })
      if (!created?.sessionId) throw new Error(LABELS.missingSessionId)
      openSplit(created.sessionId)
      toast.show(LABELS.createdPrefix + clipFlat(String(created.sessionId).replace(/^session-/, ''), 8), { level: 'success', paneIndex: panes.focus })
      requestRedraw()
    } catch (error) {
      const msg = clipFlat(cleanInline(String(error?.message ?? error)), 48)
      toast.show(LABELS.createFailed + msg, { level: 'error', paneIndex: panes.focus })
      requestRedraw()
    }
  }

  let recentSwitcherLoading = false
  const openRecentSwitcher = async () => {
    if (recentSwitcherLoading || isFinished()) return
    recentSwitcherLoading = true
    const focus = panes.focus
    try {
      const result = await rpc('session/list', { _request: {} })
      if (isFinished()) return
      const currentId = panes.activeSessionPane()?.sessionId ?? null
      const rawItems = Array.isArray(result?.items) ? result.items : []
      const { entries } = buildSessionIndex(rawItems, { archived: archivedSetOf(rawItems, workspaces) })
      const scoreOf = entry => Math.max(Number(entry?.updatedAt) || 0, Number(panes.getMruTimestamp(entry?.id)) || 0)
      const items = sortSessions(entries)
        .sort((left, right) => {
          const leftCur = left.id === currentId ? 1 : 0
          const rightCur = right.id === currentId ? 1 : 0
          if (leftCur !== rightCur) return leftCur - rightCur
          const leftPin = checkPinned(left.id) ? 1 : 0
          const rightPin = checkPinned(right.id) ? 1 : 0
          if (leftPin !== rightPin) return rightPin - leftPin
          return scoreOf(right) - scoreOf(left)
        })
        .slice(0, 40)
      if (items.length === 0) {
        toast.show(LABELS.noRecent, { level: 'info', paneIndex: focus })
        requestRedraw()
        return
      }
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: LABELS.recentTitlePrefix + (focus + 1) + LABELS.recentTitleMid + items.length + LABELS.recentTitleSuffix,
        hint: panes.count > 1 ? LABELS.recentHintBoth : LABELS.recentHintOne,
        filterable: true,
        rows: items.map(entry => ({
          label: (entry.id === currentId ? LABELS.currentTag : '')
            + (checkPinned(entry.id) ? '★ ' : '')
            + clipWithEllipsis(entry.title, 26)
            + '  ·  '
            + shortCwd(entry.cwd)
            + '  ·  '
            + shortAge(entry.updatedAt),
          onEnter: () => {
            closeList(ui)
            panes.retargetPane(panes.focusedPane, entry.id)
            toast.show(LABELS.switchedPrefix + clipWithEllipsis(entry.title, 24), { level: 'success', paneIndex: panes.focus })
            requestRedraw()
          },
          keystrokes: {
            ...(panes.count > 1
              ? {
                  o: () => {
                    closeList(ui)
                    openSplit(entry.id)
                    toast.show(LABELS.switchedSplitPrefix + clipWithEllipsis(entry.title, 24), { level: 'success', paneIndex: panes.focus })
                    requestRedraw()
                  },
                }
              : {}),
            s: () => {
              closeList(ui)
              openSplit(entry.id)
              toast.show(LABELS.switchedSplitPrefix + clipWithEllipsis(entry.title, 24), { level: 'success', paneIndex: panes.focus })
              requestRedraw()
            },
          },
        })),
      })
      requestRedraw()
    } catch (error) {
      const msg = clipFlat(cleanInline(String(error?.message ?? error)), 48)
      toast.show(LABELS.recentFetchFailed + msg, { level: 'error', paneIndex: panes.focus })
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

  return { openSplit, openToolSplit, openSplitPicker, swapPanes, openSplitNew, paneIndexAt, openRecentSwitcher }
}
