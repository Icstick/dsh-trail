// Read-only `/monitor` panel conforming to the shared non-session Pane seam.
// Strictly read-only (docs/adr/0003): never invokes mutation RPCs; delegates
// navigation and pin toggles to injected host callbacks.
import { CHECK, S } from '../render/symbols.mjs'
import { shortAge } from '../render/text.mjs'
import { formatDuration } from '../render/text-utils.mjs'
import { spinGlyph, spinPhase } from './spin.mjs'
import { clipFlat, clipTo, visibleWidth } from './width.mjs'
import {
  cleanPanelLine,
  createPanelFrame,
  createScrollViewport,
  extractPrintableFilterInput,
  normalizePanelKey,
  popLastGrapheme,
} from './panel-base.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('monitorPanel', {
  title: '并行监控',
  tasksTitle: '并行任务中心',
  tasksEmpty: '暂无活跃或刚完成的任务',
  taskCounts: (p, e, r, d) => '待答 ' + p + ' · 报错 ' + e + ' · 运行中 ' + r + ' · 刚完成 ' + d,
  titleCompact: '并行',
  empty: '暂无活跃或历史会话',
  noMatch: '无匹配会话（Esc 清除筛选）',
  loading: '正在加载会话…',
  loadError: '加载失败：',
  pendingTag: '待答',
  runningTag: '运行中',
  errorTag: '报错',
  doneTag: '刚完成',
  idleTag: '空闲',
  watchedTag: '当前',
  summaryCounts: (total, running, pending) =>
    total + ' 会话' + (running > 0 ? ' · 运行 ' + running : '') + (pending > 0 ? ' · 待答 ' + pending : ''),
  hintCompact: 'Enter 切 · s 分屏 · p Pin · i 收件箱 · / 筛',
  hintFull: '↑↓ 选 · Enter 切换 · s 分屏 · p Pin · i 收件箱 · / 筛选 · r 刷新 · q 关',
})

let nextMonitorPaneSeq = 0
const taskOrder = ['pending', 'error', 'running', 'done']

/**
 * Create a read-only parallel monitor Pane (`kind: 'monitor'`, `acceptsPrompt: false`).
 */
export function createMonitorPanel(options = {}) {
  const {
    id = null,
    store: rawStore = null,
    monitorStore = null,
    getRows: injectedGetRows = null,
    compact = false,
    tasks = false,
    now = Date.now,
    onUpdate = () => {},
    onSwitchSession = null,
    onSplitSession = null,
    onTogglePin: rawOnTogglePin = null,
    pinStore = null,
    onOpenInbox = null,
    onPromoteSplit = null,
    onClose = null,
    onNotify = null,
  } = options && typeof options === 'object' ? options : {}

  const store = rawStore ?? monitorStore ?? null
  const onTogglePin = typeof rawOnTogglePin === 'function'
    ? rawOnTogglePin
    : (pinStore && typeof pinStore.toggle === 'function' ? targetId => pinStore.toggle(targetId) : null)

  const clock = typeof now === 'function' ? now : Date.now
  const paneId = id ? String(id) : `monitor-${++nextMonitorPaneSeq}`
  const listViewport = createScrollViewport(16)
  const extra = { connected: true, running: false, note: '' }

  let filter = ''
  let filtering = false
  let cursor = 0
  let started = false
  let stopped = false
  let pane = null

  const touch = () => {
    if (stopped || !pane) return
    try { onUpdate(pane) } catch {}
  }

  const monitorRows = query => {
    if (store && typeof store.getRows === 'function') {
      const rows = store.getRows(query)
      return Array.isArray(rows) ? rows : []
    }
    if (typeof injectedGetRows === 'function') {
      const rows = injectedGetRows(query)
      return Array.isArray(rows) ? rows : []
    }
    return []
  }

  let selectedTaskId = null
  const currentRows = () => {
    if (!tasks) return monitorRows(filter)
    const needle = filter.trim().toLowerCase()
    return monitorRows('').filter(({ node, filterText }) =>
      taskOrder.includes(node.status) && (!needle ||
        [filterText, node.title, node.id, node.resultPreview].join(' ').toLowerCase().includes(needle)))
      .sort(({ node: a }, { node: b }) => taskOrder.indexOf(a.status) - taskOrder.indexOf(b.status)
        || Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt)
  }

  const clampCursor = (rows = currentRows()) => {
    if (tasks && selectedTaskId) {
      const index = rows.findIndex(row => row.node.id === selectedTaskId)
      if (index >= 0 && index !== cursor) {
        cursor = index
        listViewport.requestFollowCursor()
      }
    }
    if (rows.length === 0) {
      cursor = 0
      return 0
    }
    cursor = Math.max(0, Math.min(rows.length - 1, cursor))
    return cursor
  }

  const selectedRow = () => {
    const rows = currentRows()
    clampCursor(rows)
    return rows[cursor] ?? null
  }

  const selectedNode = () => selectedRow()?.node ?? null

  const moveCursor = delta => {
    const rows = currentRows()
    clampCursor(rows)
    if (rows.length === 0) {
      cursor = 0
      listViewport.reset()
      return
    }
    listViewport.pendingBottom = false
    listViewport.requestFollowCursor()
    cursor = Math.max(0, Math.min(rows.length - 1, cursor + Math.trunc(Number(delta) || 0)))
    if (tasks) selectedTaskId = rows[cursor].node.id
    listViewport.syncListWindow({
      totalRows: rows.length,
      viewportRows: listViewport.lastViewportRows,
      selectedRow: cursor,
    })
  }

  const getTitle = (rows = currentRows()) => {
    const base = tasks ? LABELS.tasksTitle : compact ? LABELS.titleCompact : LABELS.title
    return rows.length > 0 ? `${base} (${rows.length})` : base
  }

  const getSubtitle = (rows = currentRows()) => {
    if (store?.error) return LABELS.loadError + cleanPanelLine(store.error)
    if (rows.length === 0 && store?.loading) return LABELS.loading
    if (tasks) return LABELS.taskCounts(...taskOrder.map(status => rows.filter(row => row.node.status === status).length))
    let runningCount = 0
    let pendingCount = 0
    for (const row of rows) {
      if (row?.node?.running) runningCount += 1
      if (row?.node?.hasPending) pendingCount += 1
    }
    return LABELS.summaryCounts(rows.length, runningCount, pendingCount)
  }

  const refresh = () => {
    if (stopped) return Promise.resolve([])
    if (store && typeof store.refreshNow === 'function') {
      return Promise.resolve(store.refreshNow()).then(() => {
        touch()
        return currentRows()
      })
    }
    touch()
    return Promise.resolve(currentRows())
  }

  const handleFilterKey = (key, rawKey) => {
    if (key === 'esc') {
      filtering = false
      filter = ''
      selectedTaskId = null
      cursor = 0
      listViewport.reset()
      touch()
      return true
    }
    if (key === 'enter') {
      filtering = false
      touch()
      return true
    }
    if (key === 'backspace') {
      if (filter.length > 0) {
        filter = popLastGrapheme(filter)
        selectedTaskId = null
        cursor = 0
        listViewport.reset()
        touch()
      }
      return true
    }
    if (key === 'up') {
      moveCursor(-1)
      touch()
      return true
    }
    if (key === 'down') {
      moveCursor(1)
      touch()
      return true
    }
    if (key === 'pgup') {
      moveCursor(-Math.max(1, listViewport.lastViewportRows - 1))
      touch()
      return true
    }
    if (key === 'pgdn') {
      moveCursor(Math.max(1, listViewport.lastViewportRows - 1))
      touch()
      return true
    }
    const clean = extractPrintableFilterInput(key, rawKey)
    if (clean) {
      filter += clean
      selectedTaskId = null
      cursor = 0
      listViewport.reset()
      touch()
      return true
    }
    return false
  }

  const handleKey = (normKey, rawKey) => {
    const key = normalizePanelKey(normKey, rawKey)
    if (!key) return false

    if (filtering) {
      return handleFilterKey(key, rawKey)
    }

    if (key === 'j' || key === 'down') {
      moveCursor(1)
      touch()
      return true
    }
    if (key === 'k' || key === 'up') {
      moveCursor(-1)
      touch()
      return true
    }
    const pageStep = Math.max(1, listViewport.lastViewportRows - 1)
    if (key === 'pgdn') {
      moveCursor(pageStep)
      touch()
      return true
    }
    if (key === 'pgup') {
      moveCursor(-pageStep)
      touch()
      return true
    }
    if (key === 'g' || key === 'home') {
      selectedTaskId = null
      cursor = 0
      listViewport.reset()
      touch()
      return true
    }
    if (key === 'G' || key === 'end') {
      const rows = currentRows()
      if (rows.length > 0) {
        cursor = rows.length - 1
        if (tasks) selectedTaskId = rows[cursor].node.id
        listViewport.requestFollowCursor()
        listViewport.syncListWindow({
          totalRows: rows.length,
          viewportRows: listViewport.lastViewportRows,
          selectedRow: cursor,
        })
      }
      touch()
      return true
    }
    if (key === '/') {
      selectedTaskId = null
      filtering = true
      touch()
      return true
    }
    if (key === 'enter') {
      const node = selectedNode()
      if (node) onSwitchSession?.(node.id, node)
      return true
    }
    if (key === 's') {
      const node = selectedNode()
      if (node && typeof onSplitSession === 'function') {
        onSplitSession(node.id, node)
      } else {
        onPromoteSplit?.()
      }
      return true
    }
    if (key === 'p') {
      const node = selectedNode()
      if (node) {
        onTogglePin?.(node.id, node)
        store?.reconcile?.()
        touch()
      }
      return true
    }
    if (key === 'i') {
      onOpenInbox?.()
      return true
    }
    if (key === 'r') {
      void refresh()
      return true
    }
    if (key === 'esc' || key === 'q') {
      if (filter) {
        filter = ''
        selectedTaskId = null
        filtering = false
        cursor = 0
        listViewport.reset()
        touch()
        return true
      }
      onClose?.()
      return true
    }
    return false
  }

  const statusGlyphFor = (node, colors, nowTs) => {
    const { warnCol, errCol, accentCol, successCol, mutedCol, C } = colors
    if (node.status === 'pending') {
      return { glyph: S.approval, col: warnCol || errCol }
    }
    if (node.status === 'error') {
      return { glyph: S.error, col: errCol }
    }
    if (node.status === 'running') {
      const spin = spinGlyph(spinPhase(nowTs))
      return { glyph: spin, col: (C?.info || accentCol) }
    }
    if (node.status === 'done') {
      return { glyph: CHECK, col: successCol }
    }
    return { glyph: '○', col: mutedCol }
  }

  const detailMetaFor = (node, isCompactMode) => {
    if (node.hasPending) {
      return {
        text: node.pendingTool ? `${LABELS.pendingTag}:${node.pendingTool}` : LABELS.pendingTag,
        role: 'warn',
      }
    }
    if (node.status === 'error') {
      return {
        text: node.lastError ? `${LABELS.errorTag}:${node.lastError}` : LABELS.errorTag,
        role: 'err',
      }
    }
    if (node.currentTool) {
      return {
        text: isCompactMode ? node.currentTool : `${S.tool} ${node.currentTool}`,
        role: 'tool',
      }
    }
    if (node.status === 'running') {
      return { text: LABELS.runningTag, role: 'info' }
    }
    if (node.status === 'done') {
      return { text: LABELS.doneTag, role: 'success' }
    }
    return { text: '', role: 'muted' }
  }

  const renderLines = (width = 80, palette = null, { height = 24, focused = true } = {}) => {
    const safeH = Math.max(1, Math.floor(Number(height) || 24))
    const frame = createPanelFrame(width, palette, { focused })
    const { safeW, colors, fit, paint } = frame
    const { C, mutedCol, accentCol, headingCol, warnCol, errCol, successCol, borderCol } = colors
    const isCompactMode = compact || safeW <= 42
    const nowTs = clock()

    const rows = currentRows()
    clampCursor(rows)

    const title = getTitle(rows)
    const subtitle = getSubtitle(rows)
    const headerLines = [frame.header(title, headingCol)]

    if (filtering || filter) {
      if (safeH >= 4) headerLines.push(frame.filterBar(filter, filtering, rows.length))
    } else if (!isCompactMode && safeH >= 5) {
      headerLines.push(fit(paint(mutedCol, cleanPanelLine(subtitle))))
    }

    if (safeH >= headerLines.length + 3) {
      headerLines.push(frame.divider())
    }

    const showFooter = safeH >= headerLines.length + 2
    const footerLines = showFooter
      ? [frame.footer(isCompactMode ? LABELS.hintCompact : LABELS.hintFull)]
      : []

    const bodyH = Math.max(1, safeH - headerLines.length - footerLines.length)
    listViewport.setViewportRows(bodyH)

    let bodyLines = []
    let activeScroll = 0
    const query = filter.trim()

    if (rows.length === 0) {
      let emptyText = '  ' + (tasks ? LABELS.tasksEmpty : LABELS.empty)
      if (store?.error) emptyText = '  ' + LABELS.loadError + cleanPanelLine(store.error)
      else if (filter) emptyText = '  ' + LABELS.noMatch
      else if (store?.loading) emptyText = '  ' + LABELS.loading
      bodyLines = [fit(paint(store?.error ? errCol : mutedCol, emptyText))]
      listViewport.reset()
    } else {
      const win = listViewport.syncListWindow({
        totalRows: rows.length,
        viewportRows: bodyH,
        selectedRow: cursor,
      })
      activeScroll = win.scroll

      for (let i = win.start; i < win.end; i += 1) {
        const row = rows[i]
        const node = row.node
        const isSelected = i === cursor
        const marker = isSelected ? (focused ? '▸ ' : '› ') : '  '
        const treePrefix = tasks ? '' : cleanPanelLine(row.treePrefix)
        const { glyph, col: statusCol } = statusGlyphFor(node, colors, nowTs)
        const pinText = node.isPinned ? '★ ' : ''
        const watchText = !isCompactMode && node.isWatched ? `[${LABELS.watchedTag}] ` : ''
        const titleText = cleanPanelLine(node.title || '#' + node.id.slice(0, 6))

        const meta = detailMetaFor(node, isCompactMode)
        if (tasks) {
          const elapsed = node.status === 'running' && Number.isFinite(node.turnStartedAt)
            ? Math.max(0, nowTs - node.turnStartedAt)
            : node.status === 'done' || node.status === 'error' ? node.lastTurnDurationMs : null
          meta.text = [node.status === 'running' && node.currentTool ? LABELS.runningTag : '',
            meta.text, Number.isFinite(elapsed) ? formatDuration(elapsed) : '', node.resultPreview].filter(Boolean).join(' ')
        }
        const ctxPart = node.contextPercent !== null ? `${node.contextPercent}%` : ''
        const agePart = shortAge(node.updatedAt)

        const suffixParts = []
        const detailWidth = tasks ? Math.floor(safeW * 0.45) : isCompactMode ? 12 : 24
        if (meta.text) suffixParts.push(clipFlat(meta.text, detailWidth))
        if (!isCompactMode && ctxPart) suffixParts.push(`ctx ${ctxPart}`)
        else if (isCompactMode && !meta.text && ctxPart) suffixParts.push(ctxPart)
        if (agePart) suffixParts.push(agePart)

        const suffixPlain = suffixParts.length > 0 ? '  ' + suffixParts.join(' · ') : ''
        const leftFixedW = visibleWidth(marker) + visibleWidth(treePrefix) + visibleWidth(glyph) + 1 + visibleWidth(pinText) + visibleWidth(watchText)
        const maxTitleW = Math.max(4, safeW - leftFixedW - Math.min(visibleWidth(suffixPlain), Math.floor(safeW * 0.45)))
        const clippedTitle = clipFlat(titleText, maxTitleW)
        const remainingW = Math.max(0, safeW - leftFixedW - visibleWidth(clippedTitle))
        const clippedSuffix = remainingW > 3 && suffixPlain
          ? clipTo(suffixPlain, remainingW, { ellipsis: '…' })
          : ''

        const plainRow = `${marker}${treePrefix}${glyph} ${pinText}${watchText}${clippedTitle}${clippedSuffix}`

        const metaColor = meta.role === 'warn'
          ? warnCol
          : meta.role === 'err'
            ? errCol
            : meta.role === 'success'
              ? successCol
              : meta.role === 'tool'
                ? (C?.tool || accentCol)
                : meta.role === 'info'
                  ? (C?.info || accentCol)
                  : mutedCol

        const styledSuffixParts = []
        if (meta.text) styledSuffixParts.push(paint(metaColor, clipFlat(meta.text, detailWidth)))
        if (!isCompactMode && ctxPart) styledSuffixParts.push(paint(mutedCol, `ctx ${ctxPart}`))
        else if (isCompactMode && !meta.text && ctxPart) styledSuffixParts.push(paint(mutedCol, ctxPart))
        if (agePart) styledSuffixParts.push(paint(mutedCol, agePart))

        const styledSuffix = clippedSuffix
          ? (styledSuffixParts.length > 0 ? '  ' + styledSuffixParts.join(paint(borderCol, ' · ')) : '')
          : ''

        const styledPrefix = (treePrefix ? paint(borderCol, treePrefix) : '')
          + paint(statusCol, glyph)
          + ' '
          + (pinText ? paint(warnCol, pinText) : '')
          + (watchText ? paint(accentCol, watchText) : '')
        const styledTitle = isSelected ? paint(accentCol, clippedTitle) : clippedTitle
        const styledBody = styledPrefix + styledTitle + styledSuffix

        bodyLines.push(frame.listRow({
          marker,
          plainRow,
          styledBody,
          selected: isSelected,
          query,
          highlightSelectedOnlyWhenFocused: true,
        }))
      }
    }

    const lines = frame.assemble({
      headerLines,
      bodyLines,
      footerLines,
      height: safeH,
    })

    return {
      lines,
      scroll: activeScroll,
      title,
      subtitle,
    }
  }

  const start = () => {
    if (started && !stopped) return
    stopped = false
    started = true
    store?.setActive?.(true, paneId)
    void store?.start?.()
  }

  const stop = () => {
    started = false
    stopped = true
    store?.setActive?.(false, paneId)
  }

  const scrollBy = delta => {
    const rows = currentRows()
    const next = listViewport.scrollListBy(delta, rows.length)
    touch()
    return next
  }

  pane = {
    kind: 'monitor',
    id: paneId,
    sessionId: null,
    acceptsPrompt: false,
    state: null,
    extra,
    get compact() { return Boolean(compact) },
    get filter() { return filter },
    get filtering() { return filtering },
    get cursor() { return cursor },
    get rows() { return currentRows() },
    get selected() { return selectedNode() },
    get scroll() { return listViewport.scroll },
    set scroll(value) {
      const n = Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0
      listViewport.setFreeScroll(n, currentRows().length)
    },
    get title() { return getTitle() },
    get subtitle() { return getSubtitle() },
    getTitle,
    getSubtitle,
    start,
    stop,
    dispose: stop,
    refresh,
    renderLines,
    handleKey,
    scrollBy,
    notify: (msg, level) => onNotify?.(msg, level),
  }

  return pane
}
