// Painting the session view: split panes, status bars and the layer stack.
import { buildUnits, statusBar, createUnitCache } from './view.mjs'
import { visibleWidth, clipFlat } from './width.mjs'
import { sidePanel } from './sidepanel.mjs'
import { paletteOf } from './palette.mjs'
import { dimPalette } from './dim.mjs'
import { artPackOf } from './art-pack.mjs'
import { classifyInboxOrUserEvent } from './background.mjs'
import { titleOf, eventText } from '../render/text.mjs'
import { renderEmptySessionArt, resolveMascotPose } from './ascii-art.mjs'
import { computeVerticalPaneWidths, DEFAULT_SPLIT_RATIO } from './screen.mjs'
import { extractEventCodeBlocks, extractStreamingCodeBlocks } from './cmd-view.mjs'

export function createScreenView(ctx) {
  const {
    screen,
    keymap,
    details,
    theme,
    capability,
    panes,
    layers,
    ui,
    toast = null,
    cursor = null,
    getUnitCache = null,
    unitCache = null,
    syntaxHighlight = true,
    codeBlockPrefix = true,
    codeBlockNumbers = true,
    sidepanelWorkState = true,
    outerBorder = false,
    asciiArt = true,
    mascotMode = 'idle',
    splitRatio = DEFAULT_SPLIT_RATIO,
    getTheme = null,
    getOuterBorder = null,
    getAsciiArt = null,
    getMascotMode = null,
    hasPendingFor = null,
  } = ctx

  const cap = capability ?? theme?.capability
  const currentTheme = () => (typeof getTheme === 'function' ? getTheme() : theme)
  const currentPalette = () => paletteOf(currentTheme(), cap)
  const curRatio = () => (typeof splitRatio === 'function' ? splitRatio() : (Number.isFinite(splitRatio) ? splitRatio : DEFAULT_SPLIT_RATIO))
  const curMascotMode = () => (typeof getMascotMode === 'function' ? getMascotMode() : (mascotMode ?? 'idle'))
  const showCodeNumbers = codeBlockNumbers !== false
  const isOuterBorderOn = () => {
    const enabled = typeof getOuterBorder === 'function' ? Boolean(getOuterBorder()) : Boolean(outerBorder)
    if (!enabled) return false
    const { columns, rows } = screen.size()
    return columns >= 30 && rows >= 8
  }
  const isAsciiArtOn = () => (typeof getAsciiArt === 'function' ? getAsciiArt() !== false : asciiArt !== false)
  const fallbackCaches = new WeakMap()
  let lastTitle = null

  const cacheFor = pane => {
    if (typeof getUnitCache === 'function') {
      const got = getUnitCache(pane)
      if (got) return got
    }
    if (unitCache && panes.length <= 1 && !ctx.split?.()) return unitCache
    if (!pane || typeof pane !== 'object') return unitCache ?? null
    let c = fallbackCaches.get(pane)
    if (!c) {
      c = createUnitCache()
      fallbackCaches.set(pane, c)
    }
    return c
  }

  const paneTitle = pane => {
    const pTitle = pane?.state?.projections?.values?.title
    if (pTitle) {
      const t = titleOf(pane.state)
      if (t && t !== '(untitled)') return t
    }
    return String(pane?.state?.header?.title ?? '')
  }

  /** The width one pane's transcript gets, given the current layout. */
  const bodyWidth = () => {
    const { columns: rawWidth, rows: rawRows } = screen.size()
    const borderOn = isOuterBorderOn()
    const width = borderOn ? rawWidth - 2 : rawWidth
    const rows = borderOn ? rawRows - 2 : rawRows
    const pal = currentPalette()
    const visible = ctx.split() ? panes : [panes[ctx.focus()]].filter(Boolean)
    const rawMascot = curMascotMode()
    const mascotPose = (artPackOf(pal) === 'atelier' ? isAsciiArtOn() : rawMascot !== 'idle')
      ? resolveMascotPose({ mode: rawMascot, running: Boolean(ctx.extra?.()?.running) })
      : null
    // The side panel only earns its space when there is one pane and a wide
    // terminal; splitting already spends the width on a second transcript.
    const panel = visible.length === 1
      ? sidePanel(ctx.state(), ctx.extra(), width, {
        palette: pal,
        sidepanelWorkState,
        maxRows: Math.max(6, rows - 4),
        ...(mascotPose ? { mascotPose, capability: cap } : {}),
      })
      : null
    let each
    let widths
    if (visible.length <= 1) {
      const overhead = panel ? panel.width + 2 : 0
      each = Math.max(20, width - overhead)
      widths = [each]
    } else if (ctx.orientation() === 'horizontal') {
      each = Math.max(20, width)
      widths = visible.map(() => each)
    } else {
      widths = computeVerticalPaneWidths(width, visible.length, curRatio())
      const focusedIdx = Math.min(visible.length - 1, Math.max(0, ctx.focus()))
      each = Math.max(20, widths[focusedIdx] ?? widths[0] ?? 20)
    }
    return { each, widths, panel, visible }
  }

  const wrapWidthFor = (paneIdx, widths, visible, each) => {
    if (visible.length > 1 && ctx.orientation() !== 'horizontal') {
      const w = widths?.[paneIdx] ?? widths?.[0] ?? 20
      return paneIdx === visible.length - 1 ? Math.max(20, w - 1) : Math.max(20, w)
    }
    return each
  }

  const hasContent = pane => {
    const events = pane?.state?.events ?? []
    if (events.some(event =>
      event?.type === 'assistant/message' ||
      ((event?.type === 'user/message' || event?.type === 'agent/inbox/spliced') && classifyInboxOrUserEvent(event) === 'user')
    )) return true
    for (const entry of pane?.state?.streaming?.values?.() ?? []) {
      if (entry && !entry.done && (entry.text || entry.reasoning)) return true
    }
    return false
  }

  const draw = () => {
    const pal = currentPalette()
    const activeTheme = currentTheme()
    const borderOn = isOuterBorderOn()
    const focus = ctx.focus()
    const { each, widths, panel, visible } = bodyWidth()
    const { columns: rawColumns, rows: rawRows } = screen.size()
    const columns = borderOn ? rawColumns - 2 : rawColumns
    const rows = borderOn ? rawRows - 2 : rawRows
    const ratio = curRatio()
    const rawMascot = curMascotMode()

    // Layers are resolved before the transcript so a modal can dim it in the same
    // pass — painting the body twice per frame would cost more than the depth is
    // worth. The card itself keeps the bright palette.
    const toastLine = toast?.render?.(columns, pal) ?? null
    const inputLines = String(ui.input ?? '').split('\n').length
    const baseChrome = 3 + (toastLine ? 1 : 0)
    const maxInputRows = Math.min(8, Math.max(1, Math.min(Math.floor(rows * 0.35), rows - baseChrome)))
    const inputExtra = Math.max(0, Math.min(inputLines, maxInputRows) - 1)
    const maxRows = Math.max(1, rows - baseChrome - 2 - inputExtra)
    const layerEntries = layers.entries
      ? layers.entries({ width: columns, maxRows, palette: pal, panes, split: ctx.split() })
      : undefined
    const bodyPal = (layerEntries ?? []).some(entry => entry.modal) ? dimPalette(pal) : null

    const rendered = visible.map((pane, idx) => {
      const paneWidth = wrapWidthFor(idx, widths, visible, each)
      const isFocused = pane === panes[focus]
      const content = hasContent(pane)
      let lines
      let transientTail = 0
      const turnLines = []
      if (content) {
        const units = buildUnits(pane.state, {
          width: paneWidth,
          details: details.values,
          theme: activeTheme,
          capability: cap,
          palette: bodyPal ?? undefined,
          folded: ui.folded,
          anchor: ui.anchor,
          syntaxHighlight,
          codeBlockPrefix,
          codeBlockNumbers: showCodeNumbers,
          selectedCodeBlock: isFocused ? (ui.selectedCodeBlock ?? null) : null,
          searchQuery: (isFocused && ui.search?.query) ? ui.search.query : '',
          cache: cacheFor(pane),
        })
        const lastUnit = units[units.length - 1]
        transientTail = (lastUnit?.cacheable === false || lastUnit?.transient) ? lastUnit.lines.length : 0
        lines = units.flatMap(unit => unit.lines)
        // Where each turn begins, in transcript lines: the edge gutter marks them so
        // a long scroll still answers "which turn am I looking at".
        let offset = 0
        for (const unit of units) {
          if (unit.kind === 'user' && unit.lines.length > 0) {
            // The unit may open with the blank that separates it from the previous
            // turn; the tick belongs on the message, not on the gap above it.
            turnLines.push(offset + (unit.lines[0] === '' ? 1 : 0))
          }
          offset += unit.lines.length
        }
      } else {
        const pose = resolveMascotPose({ mode: rawMascot, running: Boolean(pane.extra?.running) })
        lines = renderEmptySessionArt(paneWidth, bodyPal ?? pal, { asciiArt: isAsciiArtOn(), capability: cap, pose })
      }
      const paneStatusBudget = Math.max(1, paneWidth - (isFocused ? 2 : 0))
      const paneStatusBase = statusBar(pane.state, pane.extra, paneStatusBudget, { palette: pal })
      const statusReset = pal.reset ? ((pal.statusBg || '') + (pal.statusFg || '')) : ''
      const focusMark = isFocused
        ? (pal.reset ? statusReset + ' \u25c0' + pal.reset : ' \u25c0')
        : ''
      return {
        sessionId: pane.sessionId,
        title: paneTitle(pane),
        running: Boolean(pane.extra?.running),
        hasPending: Boolean(hasPendingFor?.(pane.sessionId)),
        lines,
        turnLines,
        status: paneStatusBase + focusMark,
        scroll: pane.scroll ?? 0,
        transientTail,
      }
    })

    const prefixLabel = keymap.label('app:prefix')
    const hint = ctx.prefix()
      ? '  [' + prefixLabel + '  w 焦点 · o 分屏 · r 最近 · z 全屏 · |/- 方向 · </>|= 比例 · s 换位 · n 新格 · h 主页 · x 关格 · Esc]'
      : (panes.length > 1 ? '  [' + prefixLabel + ']' : '')
    const suffix = (panes.length > 1 ? ' \u25c0' : '') + hint
    const budget = Math.max(20, columns - visibleWidth(suffix) - 1)
    const baseStatus = statusBar(ctx.state(), ctx.extra(), budget, { palette: pal })
    const statusLine = pal.reset
      ? baseStatus + (pal.statusBg || '') + (pal.statusFg || '') + suffix + pal.reset
      : baseStatus + suffix
    // The title bar needs the segments packed, not spread across the full width:
    // a width of 0 tells statusBar to join them without padding.
    const packedStatus = statusBar(ctx.state(), ctx.extra(), 0, { palette: pal })
    const topStatus = pal.reset
      ? packedStatus + (pal.statusBg || '') + (pal.statusFg || '') + suffix + pal.reset
      : packedStatus + suffix

    const cursorVal = typeof cursor === 'function' ? cursor() : (cursor ?? ui.cursor)
    const searchLabel = ui.search?.query
      ? '搜索 "' + clipFlat(ui.search.query, 14) + '" '
        + (ui.search.matches?.length ? ((ui.search.index + 1) + '/' + ui.search.matches.length) : '0')
        + ' · F3/Alt+G 跳转 · Esc 清除'
      : ''
    const ruleLabel = ui.editing ? '\u270e 编辑排队项' : ui.steer ? '\u21e2 插话模式' : searchLabel

    const focusedPane = panes[focus]
    const fTitle = paneTitle(focusedPane)
    const running = Boolean(focusedPane?.extra?.running)
    // Tell the terminal itself, not just the status line: one spinner in the tab
    // beats a caption nobody looks at while a long turn runs.
    screen.setProgress?.(running ? 3 : 0)
    const nextTitle = 'dsh-trail' + (fTitle ? ' \u00b7 ' + (running ? '\u27f3 ' : '') + fTitle : '')
    if (nextTitle !== lastTitle) {
      lastTitle = nextTitle
      screen.setTitle?.(nextTitle)
    }

    const outerBadge = panes.length > 1
      ? (ctx.orientation() === 'horizontal' ? '上下分屏' : '左右分屏')
      : (fTitle || '')

    screen.drawPanes({
      panes: rendered,
      focusIndex: focus,
      side: panel,
      orientation: ctx.orientation(),
      splitRatio: ratio,
      outerBorder: borderOn,
      outerTitle: 'dsh-trail',
      outerBadge,
      input: ui.input,
      cursor: cursorVal,
      prompt: ui.editing ? '\u270e ' : ui.steer ? '\u21e2 ' : '\u276f ',
      placeholder: (!ui.editing && !ui.steer) ? '输入消息 · @ 文件 · / 命令 · Tab 补全' : '',
      ruleLabel,
      composing: ui.steer,
      toast: toastLine,
      palette: pal,
      theme: activeTheme,
      capability: cap,
      transientTail: visible.length === 1 ? (rendered[0]?.transientTail ?? 0) : 0,
      ...(layerEntries ? { layerEntries } : { layerLines: layers.lines() }),
      status: statusLine,
      // With an outer border the status goes into the title bar: the top edge is
      // always visible and the bottom row goes back to being content.
      statusInTop: borderOn,
      topStatus: borderOn ? topStatus : undefined,
    })
  }

  const focusedMetrics = () => {
    const visibleIndex = ctx.split() ? ctx.focus() : 0
    const metrics = screen.paneMetrics?.[visibleIndex]
    const total = metrics?.total ?? screen.paneTotals?.[visibleIndex] ?? screen.lastTotal ?? 0
    const bodyRows = Math.max(1, metrics?.bodyRows ?? screen.lastBody ?? 1)
    return { total, bodyRows }
  }

  /** Units of the focused pane that drew something, with the width they drew at. */
  const visibleUnits = () => {
    const pane = panes[ctx.focus()]
    if (!pane) return { pane: null, each: 20, units: [] }
    const { each, widths, visible } = bodyWidth()
    const visibleIdx = visible.indexOf(pane)
    const wrapW = wrapWidthFor(visibleIdx >= 0 ? visibleIdx : 0, widths, visible, each)
    const units = buildUnits(pane.state, {
      width: wrapW,
      details: details.values,
      theme: currentTheme(),
      capability: cap,
      folded: ui.folded,
      syntaxHighlight,
      codeBlockPrefix,
      codeBlockNumbers: showCodeNumbers,
      cache: cacheFor(pane),
    }).filter(unit => unit.lines.length > 0)
    return { pane, each: wrapW, units }
  }

  /** Put unit `index` at the top of the viewport. */
  const scrollToUnit = (units, index, wrapWidth = null) => {
    const pane = panes[ctx.focus()]
    if (!pane) return false
    const { each, widths, visible } = bodyWidth()
    const visibleIdx = visible.indexOf(pane)
    const wrapW = wrapWidth ?? wrapWidthFor(visibleIdx >= 0 ? visibleIdx : 0, widths, visible, each)
    let rowsBefore = 0
    for (let position = 0; position < index; position += 1) {
      for (const line of units[position].lines) rowsBefore += screen.rowsOf(line, wrapW).length
    }
    const { total, bodyRows } = focusedMetrics()
    const max = Math.max(0, total - bodyRows)
    pane.scroll = Math.min(max, Math.max(0, max - rowsBefore))
    return true
  }

  /**
   * Move the anchor by `delta` units (-1 older, +1 newer) and follow it with the
   * viewport. With no anchor yet, start from the newest unit, so the first
   * Ctrl+P lands on the message just above the tail.
   */
  const moveAnchor = delta => {
    const { each, units } = visibleUnits()
    if (units.length === 0) return null
    const current = ui.anchor ? units.findIndex(unit => unit.id === ui.anchor) : units.length
    const next = Math.min(units.length - 1, Math.max(0, current + delta))
    ui.anchor = units[next].id
    if (ui.selectedCodeBlock && ui.selectedCodeBlock.unitId !== ui.anchor) ui.selectedCodeBlock = null
    scrollToUnit(units, next, each)
    return ui.anchor
  }

  const jumpToUnit = id => {
    const { each, units } = visibleUnits()
    const index = units.findIndex(unit => unit.id === id)
    if (index < 0) return false
    ui.anchor = id
    if (ui.selectedCodeBlock && ui.selectedCodeBlock.unitId !== ui.anchor) ui.selectedCodeBlock = null
    return scrollToUnit(units, index, each)
  }

  const jumpToSeq = seq => {
    const pane = panes[ctx.focus()]
    if (!pane) return false
    const { each, widths, visible } = bodyWidth()
    const visibleIdx = visible.indexOf(pane)
    const wrapW = wrapWidthFor(visibleIdx >= 0 ? visibleIdx : 0, widths, visible, each)
    const units = buildUnits(pane.state, {
      width: wrapW,
      details: details.values,
      theme: currentTheme(),
      capability: cap,
      folded: ui.folded,
      syntaxHighlight,
      codeBlockPrefix,
      codeBlockNumbers: showCodeNumbers,
      cache: cacheFor(pane),
    })
    const lines = units.flatMap(unit => unit.lines)
    let lineIndex = 0
    let found = false
    for (const unit of units) {
      if (typeof unit.event?.seq === 'number' && unit.event.seq >= seq) { found = true; break }
      lineIndex += unit.lines.length
    }
    if (!found) return false
    let rowsBefore = 0
    for (let index = 0; index < lineIndex; index += 1) rowsBefore += screen.rowsOf(lines[index], wrapW).length
    const { total, bodyRows } = focusedMetrics()
    const max = Math.max(0, total - bodyRows)
    pane.scroll = Math.min(max, Math.max(0, max - rowsBefore))
    return true
  }

  const jumpSearch = (delta = 1) => {
    const matches = ui.search?.matches
    if (!Array.isArray(matches) || matches.length === 0) {
      toast?.show?.('当前没有活跃的搜索结果', { level: 'info', paneIndex: ctx.focus() })
      return false
    }
    const len = matches.length
    const cur = typeof ui.search.index === 'number' ? ui.search.index : -1
    const nextIdx = (((cur + delta) % len) + len) % len
    ui.search.index = nextIdx
    const hit = matches[nextIdx]
    ui.anchor = hit.unitId
    if (ui.selectedCodeBlock && ui.selectedCodeBlock.unitId !== ui.anchor) ui.selectedCodeBlock = null
    jumpToSeq(hit.seq)
    toast?.show?.('命中 ' + (nextIdx + 1) + '/' + len + ' (#' + hit.seq + ')', { level: 'info', paneIndex: ctx.focus() })
    return true
  }

  const blocksForUnit = (pane, unit) => {
    if (!unit) return []
    if (unit.id === 'stream') {
      return extractStreamingCodeBlocks(pane?.state)
    }
    return extractEventCodeBlocks(unit.event)
  }

  const cycleCodeBlock = (delta = 1) => {
    const { pane, each, units } = visibleUnits()
    if (!pane || units.length === 0) {
      toast?.show?.('当前没有可选代码块', { level: 'info', paneIndex: ctx.focus() })
      return null
    }
    let targetUnitIdx = ui.anchor ? units.findIndex(u => u.id === ui.anchor) : -1
    let blocks = targetUnitIdx >= 0 ? blocksForUnit(pane, units[targetUnitIdx]) : []
    if (blocks.length === 0) {
      for (let i = units.length - 1; i >= 0; i -= 1) {
        const candidate = blocksForUnit(pane, units[i])
        if (candidate.length > 0) {
          targetUnitIdx = i
          blocks = candidate
          break
        }
      }
    }
    if (blocks.length === 0 || targetUnitIdx < 0) {
      toast?.show?.('当前消息没有代码块', { level: 'info', paneIndex: ctx.focus() })
      return null
    }
    const unit = units[targetUnitIdx]
    ui.anchor = unit.id
    scrollToUnit(units, targetUnitIdx, each)
    const prevIdx = ui.selectedCodeBlock?.unitId === unit.id
      ? (ui.selectedCodeBlock.blockIndex ?? ui.selectedCodeBlock.index ?? 0)
      : 0
    const nextBlock = prevIdx > 0
      ? ((((prevIdx - 1 + delta) % blocks.length) + blocks.length) % blocks.length) + 1
      : (delta < 0 ? blocks.length : 1)
    ui.selectedCodeBlock = { unitId: unit.id, blockIndex: nextBlock }
    toast?.show?.('已选代码块 #' + nextBlock + '/' + blocks.length + '（/copy 复制）', { level: 'info', paneIndex: ctx.focus() })
    return ui.selectedCodeBlock
  }

  return { draw, jumpToSeq, moveAnchor, jumpToUnit, bodyWidth, jumpSearch, cycleCodeBlock }
}
