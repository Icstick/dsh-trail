// Painting the session view: split panes, status bars and the layer stack.
import { buildUnits, createUnitCache, resolveTimingStats } from './view.mjs'
import { visibleWidth, clipFlat, clipTo } from './width.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { sidePanel } from './sidepanel.mjs'
import { renderTopStatusBar, renderBottomDivider } from './status-bar.mjs'
import { paletteOf } from './palette.mjs'
import { dimPalette } from './dim.mjs'
import { artPackOf } from './art-pack.mjs'
import { DEFAULTS as DETAIL_DEFAULTS } from './detail.mjs'
import { normalizeStatusBarLayout, normalizeProcessStyle } from '../config.mjs'

// Wording for split-pane chrome, the composer placeholder and toast notes.
const LABELS = Object.freeze({
  prefixHelp: '  w 焦点 · o 分屏 · r 最近 · z 全屏 · |/- 方向 · </>|= 比例 · s 换位 · n 新格 · h 主页 · x 关格 · Esc',
  splitVertical: '上下分屏',
  splitHorizontal: '左右分屏',
  composerPlaceholder: '输入消息 · @ 文件 · / 命令 · Tab 补全',
  noSearchResults: '当前没有活跃的搜索结果',
  hitPrefix: '命中 ',
  noCodeBlocks: '当前没有可选代码块',
  messageHasNoBlocks: '当前消息没有代码块',
  blockPickedPrefix: '已选代码块 #',
  blockPickedSuffix: '（/copy 复制）',
})
import { classifyInboxOrUserEvent } from './background.mjs'
import { titleOf, eventText } from '../render/text.mjs'
import { renderEmptySessionArt, resolveMascotPose } from './ascii-art.mjs'
import { computeVerticalPaneWidths, computeHorizontalPaneHeights, DEFAULT_SPLIT_RATIO } from './screen.mjs'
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
    statusBarLayout = 'C',
    processStyle = 2,
    showSessionId = true,
    showBranch = true,
    showSparkline = true,
    mascotMode = 'idle',
    splitRatio = DEFAULT_SPLIT_RATIO,
    getTheme = null,
    getOuterBorder = null,
    getAsciiArt = null,
    getStatusBarLayout = null,
    getProcessStyle = null,
    getShowSessionId = null,
    getShowBranch = null,
    getShowSparkline = null,
    getMascotMode = null,
    isLocalHost = true,
    getIsLocalHost = null,
    activePanel = null,
    getActivePanel = null,
    getActiveSessionPane = null,
    version = '0.4.0',
    hasPendingFor = null,
  } = ctx

  const currentTheme = () => (typeof getTheme === 'function' ? getTheme() : theme)
  const currentCap = () => capability ?? currentTheme()?.capability
  const currentPalette = () => paletteOf(currentTheme(), currentCap())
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
  const curStatusBarLayout = () => normalizeStatusBarLayout(typeof getStatusBarLayout === 'function' ? getStatusBarLayout() : statusBarLayout)
  const curProcessStyle = () => normalizeProcessStyle(typeof getProcessStyle === 'function' ? getProcessStyle() : processStyle)
  const isShowSessionIdOn = () => (typeof getShowSessionId === 'function' ? getShowSessionId() !== false : showSessionId !== false)
  const isShowBranchOn = () => (typeof getShowBranch === 'function' ? getShowBranch() !== false : showBranch !== false)
  const isShowSparklineOn = () => (typeof getShowSparkline === 'function' ? getShowSparkline() !== false : showSparkline !== false)
  const isLocalHostOn = () => (typeof getIsLocalHost === 'function' ? getIsLocalHost() !== false : isLocalHost !== false)
  const curActivePanel = () => (typeof getActivePanel === 'function' ? getActivePanel() : (activePanel ?? null))
  const isToolPane = pane => Boolean(pane && (pane.kind === 'files' || pane.kind === 'git'))
  const curSessionPane = () => {
    if (typeof getActiveSessionPane === 'function') return getActiveSessionPane()
    const cur = panes[ctx.focus()]
    if (cur && !isToolPane(cur)) return cur
    return panes.find(p => p && !isToolPane(p)) ?? cur ?? null
  }
  const fallbackCaches = new WeakMap()
  const fallbackFolded = new WeakMap()
  let lastTitle = null

  const foldedFor = (pane, isFocused = false) => {
    if (pane?.folded instanceof Set) return pane.folded
    if (isFocused) return ui?.folded ?? null
    if (!pane || typeof pane !== 'object') return null
    let set = fallbackFolded.get(pane)
    if (!set) {
      set = new Set()
      fallbackFolded.set(pane, set)
    }
    return set
  }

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
    if (isToolPane(pane)) return cleanInline(String(pane?.title ?? ''))
    const t = titleOf(pane?.state)
    return t && t !== '(untitled)' ? t : String(pane?.state?.header?.title ?? '')
  }

  /**
   * The width one pane's transcript gets, given the current layout.
   * `bodyPalette` is the palette the caller is about to paint the body with
   * (the dimmed one while a modal is open); the side panel sits on that same
   * surface, so it is measured and coloured with it too.
   */
  const bodyWidth = (bodyPalette = null) => {
    const { columns: rawWidth, rows: rawRows } = screen.size()
    const borderOn = isOuterBorderOn()
    const width = borderOn ? rawWidth - 2 : rawWidth
    const rows = borderOn ? rawRows - 2 : rawRows
    const pal = bodyPalette ?? currentPalette()
    if (curActivePanel()) {
      const each = Math.max(1, width)
      return { each, widths: [each], panel: null, visible: [] }
    }
    const visible = ctx.split() ? panes : [panes[ctx.focus()]].filter(Boolean)
    const statusPane = curSessionPane()
    const statusState = ctx.state() ?? statusPane?.state ?? null
    const statusExtra = ctx.extra() ?? statusPane?.extra ?? null
    const rawMascot = curMascotMode()
    const mascotPose = (artPackOf(pal) === 'atelier' ? isAsciiArtOn() : rawMascot !== 'idle')
      ? resolveMascotPose({ mode: rawMascot, running: Boolean(statusExtra?.running) })
      : null
    // The side panel only earns its space when there is one pane and a wide
    // terminal; splitting already spends the width on a second transcript.
    const topBarRows = curStatusBarLayout() === 'B' ? 2 : 1
    const singleSession = visible.length === 1 && !isToolPane(visible[0])
    const panel = singleSession && statusState
      ? sidePanel(statusState, statusExtra, width, {
        palette: pal,
        sidepanelWorkState,
        maxRows: Math.max(4, rows - topBarRows - 2),
        ...(mascotPose ? { mascotPose, capability: currentCap() } : {}),
      })
      : null
    let each
    let widths
    if (visible.length <= 1) {
      const overhead = panel ? panel.width + 2 : 0
      each = Math.max(1, width - overhead)
      widths = [each]
    } else if (ctx.orientation() === 'horizontal') {
      each = Math.max(1, width)
      widths = visible.map(() => each)
    } else {
      widths = computeVerticalPaneWidths(width, visible.length, curRatio())
      const focusedIdx = Math.min(visible.length - 1, Math.max(0, ctx.focus()))
      each = Math.max(1, widths[focusedIdx] ?? widths[0] ?? 1)
    }
    return { each, widths, panel, visible }
  }

  const wrapWidthFor = (paneIdx, widths, visible, each) => {
    if (visible.length > 1 && ctx.orientation() !== 'horizontal') {
      const w = widths?.[paneIdx] ?? widths?.[0] ?? 1
      return paneIdx === visible.length - 1 ? Math.max(1, w - 1) : Math.max(1, w)
    }
    return each
  }

  const hasVisibleText = value =>
    typeof value === 'string' && stripTerminalControls(value, { preserveNewlines: true }).trim().length > 0

  const CONTENT_EVENT_TYPES = new Set([
    'assistant/message',
    'turn/error',
    'agent/error',
    'tool/call',
    'tool/result',
    'tool/ptc-dispatch',
    'job/registered',
    'job/settled',
    'subagent/start',
    'subagent/end',
    'approval/asked',
    'approval/decided',
    'approval/policy',
  ])

  const hasContent = pane => {
    if (!pane?.state) return false
    const events = pane.state.events ?? []
    if (events.some(event =>
      CONTENT_EVENT_TYPES.has(event?.type) ||
      ((event?.type === 'user/message' || event?.type === 'agent/inbox/spliced') && classifyInboxOrUserEvent(event) === 'user')
    )) return true
    const reasoningHidden = (details?.values?.reasoning ?? DETAIL_DEFAULTS.reasoning) === 'hidden'
    for (const entry of pane?.state?.streaming?.values?.() ?? []) {
      if (!entry || entry.done) continue
      if (hasVisibleText(entry.text)) return true
      if (!reasoningHidden && hasVisibleText(entry.reasoning)) return true
    }
    return false
  }

  const draw = () => {
    const pal = currentPalette()
    const activeTheme = currentTheme()
    const borderOn = isOuterBorderOn()
    const focus = ctx.focus()
    const { columns: rawColumns, rows: rawRows } = screen.size()
    const columns = borderOn ? rawColumns - 2 : rawColumns
    const rows = borderOn ? rawRows - 2 : rawRows
    const ratio = curRatio()
    const rawMascot = curMascotMode()
    const layoutMode = curStatusBarLayout()
    const topBarRows = layoutMode === 'B' ? 2 : 1
    const now = Date.now()

    // Layers are resolved before the transcript so a modal can dim it in the same
    // pass — painting the body twice per frame would cost more than the depth is
    // worth. Everything that sits on the surface behind the card (transcript and
    // side panel) paints with the dimmed palette; the card, the top bar, the
    // dividers and the composer keep the bright one.
    const toastLine = toast?.render?.(columns, pal) ?? null
    const prefixLabel = keymap.label('app:prefix')
    const prefixHintText = ctx.prefix()
      ? ('[' + prefixLabel + LABELS.prefixHelp + ']')
      : ''
    const extraNote = cleanInline(ctx.extra()?.note ?? '')
    const notePill = !toastLine && !prefixHintText && extraNote
      ? ((pal.reset ? ((pal.statusPillBg || pal.surfacePopup || '') + (pal.info || pal.accent || '')) : '')
        + clipTo(' \u2022 ' + extraNote + ' ', columns, { ellipsis: '\u2026' })
        + (pal.reset || ''))
      : null
    const effectiveToast = toastLine ?? (prefixHintText
      ? ((pal.reset ? ((pal.statusBg || '') + (pal.accent || pal.statusFg || '')) : '')
        + clipTo(prefixHintText, columns)
        + (pal.reset || ''))
      : notePill)
    const inputLines = String(ui.input ?? '').split('\n').length
    const contentRows = Math.max(1, rows - topBarRows)
    const baseChrome = 2 + (effectiveToast ? 1 : 0)
    const maxInputRows = Math.min(8, Math.max(1, Math.min(Math.floor(contentRows * 0.35), contentRows - baseChrome)))
    const inputExtra = Math.max(0, Math.min(inputLines, maxInputRows) - 1)
    const maxRows = Math.max(1, contentRows - baseChrome - 2 - inputExtra)
    const layerEntries = layers.entries
      ? layers.entries({ width: columns, maxRows, palette: pal, panes, split: ctx.split() })
      : undefined
    const bodyPal = (layerEntries ?? []).some(entry => entry.modal) ? dimPalette(pal) : null
    // Measured after the layers: a modal card takes rows off the body, and the
    // side panel has to be rendered with the palette the body is drawn with.
    const { each, widths, panel, visible } = bodyWidth(bodyPal)
    const layerInput = layerEntries ?? layers.lines()
    const layerRowsCount = typeof screen.layerRows === 'function'
      ? screen.layerRows(layerInput, columns, contentRows, baseChrome, inputExtra).length
      : (Array.isArray(layerInput) ? layerInput.length : 0)
    const totalBodyRows = Math.max(1, contentRows - baseChrome - layerRowsCount - inputExtra)

    const statusPane = curSessionPane()
    const emptyFallbackState = { header: {}, projections: {}, events: [], streaming: new Map() }
    const statusState = ctx.state() ?? statusPane?.state ?? emptyFallbackState
    const statusExtra = ctx.extra() ?? statusPane?.extra ?? {}
    const topBarLines = renderTopStatusBar(statusState, statusExtra, columns, {
      layout: layoutMode,
      palette: pal,
      sessionId: statusPane?.sessionId,
      showSessionId: isShowSessionIdOn(),
      showBranch: isShowBranchOn(),
      showSparkline: isShowSparklineOn(),
      isLocalHost: isLocalHostOn(),
      now,
    })
    const divider = renderBottomDivider(statusState, statusExtra, columns, {
      layout: layoutMode,
      palette: pal,
      showSparkline: isShowSparklineOn(),
      ui,
      keymap,
      now,
    })
    const ruleRight = (toastLine && prefixHintText) ? prefixHintText : divider.ruleRight
    const cursorVal = typeof cursor === 'function' ? cursor() : (cursor ?? ui.cursor)
    const promptStr = ui.editing ? '\u270e ' : ui.steer ? '\u21e2 ' : '\u276f '
    const placeholderStr = (!ui.editing && !ui.steer) ? '输入消息 · @ 文件 · / 命令 · Tab 补全' : ''

    const panelObj = curActivePanel()
    if (panelObj) {
      const panelRes = typeof panelObj.renderLines === 'function'
        ? panelObj.renderLines(columns, bodyPal ?? pal, { height: totalBodyRows, focused: true })
        : { lines: [], scroll: 0 }
      const panelLines = Array.isArray(panelRes)
        ? panelRes
        : (Array.isArray(panelRes?.lines) ? panelRes.lines : [])
      const running = Boolean(statusExtra?.running)
      const anyRunning = running || panes.some(pane => Boolean(pane?.extra?.running))
      screen.setProgress?.(anyRunning ? 3 : 0)
      const fTitle = cleanInline(String(panelObj.title ?? panelRes?.title ?? '')) || paneTitle(statusPane)
      const nextTitle = 'dsh-trail' + (fTitle ? ' \u00b7 ' + (running ? '\u27f3 ' : '') + fTitle : '')
      if (nextTitle !== lastTitle) {
        lastTitle = nextTitle
        screen.setTitle?.(nextTitle)
      }
      screen.scrollFromBottom = 0
      screen.draw(panelLines, {
        align: 'top',
        transientTail: 0,
        turnLines: [],
        side: null,
        outerBorder: borderOn,
        outerTitle: 'dsh-trail',
        outerBadge: 'dsh-trail v' + version,
        topBarLines,
        input: ui.input,
        cursor: cursorVal,
        prompt: promptStr,
        placeholder: placeholderStr,
        ruleLabel: divider.ruleLabel,
        ruleRight,
        ruleLabelRole: divider.ruleLabelRole,
        composing: ui.steer,
        toast: effectiveToast,
        palette: pal,
        theme: activeTheme,
        capability: currentCap(),
        modalDim: Boolean(bodyPal),
        ...(layerEntries ? { layerEntries } : { layerLines: layers.lines() }),
      })
      return
    }

    const effectiveOuterBorder = Boolean(borderOn) && columns >= 30 && rows >= 8
    const innerBodyRows = Math.max(1, totalBodyRows - (effectiveOuterBorder ? 2 : 0))
    const horizHeights = (visible.length > 1 && ctx.orientation() === 'horizontal')
      ? computeHorizontalPaneHeights(innerBodyRows, visible.length, ratio)
      : null

    const rendered = visible.map((pane, idx) => {
      const paneWidth = wrapWidthFor(idx, widths, visible, each)
      const isFocused = pane === panes[focus]
      let paneBodyRows = innerBodyRows
      if (visible.length > 1) {
        if (horizHeights) {
          const h = horizHeights[idx] ?? innerBodyRows
          paneBodyRows = h >= 2 ? h - 1 : h
        } else {
          paneBodyRows = innerBodyRows >= 2 ? innerBodyRows - 1 : innerBodyRows
        }
      }
      if (isToolPane(pane)) {
        const res = typeof pane.renderLines === 'function'
          ? pane.renderLines(paneWidth, bodyPal ?? pal, { height: paneBodyRows, focused: isFocused })
          : { lines: [], scroll: 0 }
        const rawLines = Array.isArray(res) ? res : (Array.isArray(res?.lines) ? res.lines : [])
        const lines = rawLines.length < paneBodyRows
          ? [...rawLines, ...Array.from({ length: paneBodyRows - rawLines.length }, () => '')]
          : rawLines.slice(0, paneBodyRows)
        return {
          id: pane.id,
          sessionId: pane.sessionId ?? null,
          title: paneTitle(pane),
          running: false,
          spin: undefined,
          elapsedMs: null,
          hasPending: false,
          lines,
          turnLines: [],
          scroll: 0,
          transientTail: 0,
        }
      }
      const content = hasContent(pane)
      let lines = []
      let transientTail = 0
      const turnLines = []
      if (content) {
        const units = buildUnits(pane.state, {
          width: paneWidth,
          details: details.values,
          theme: activeTheme,
          capability: currentCap(),
          palette: bodyPal ?? undefined,
          folded: foldedFor(pane, isFocused),
          anchor: isFocused ? ui.anchor : null,
          processStyle: curProcessStyle(),
          spin: pane.extra?.spin,
          now,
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
      }
      if (!content || lines.length === 0) {
        transientTail = 0
        turnLines.length = 0
        const pose = resolveMascotPose({ mode: rawMascot, running: Boolean(pane.extra?.running) })
        lines = renderEmptySessionArt(paneWidth, bodyPal ?? pal, { asciiArt: isAsciiArtOn(), capability: currentCap(), pose, maxRows: paneBodyRows })
      }
      const paneTiming = resolveTimingStats(pane.state, pane.extra, now)
      return {
        sessionId: pane.sessionId,
        title: paneTitle(pane),
        running: Boolean(pane.extra?.running),
        spin: pane.extra?.spin,
        elapsedMs: paneTiming.running ? paneTiming.elapsedMs : paneTiming.lastTurnDurationMs,
        hasPending: Boolean(hasPendingFor?.(pane.sessionId)),
        lines,
        turnLines,
        scroll: pane.scroll ?? 0,
        transientTail,
      }
    })

    const focusedPane = panes[focus]
    const fTitle = paneTitle(focusedPane) || paneTitle(statusPane)
    const running = Boolean(focusedPane?.extra?.running ?? statusExtra?.running)
    const anyRunning = running || panes.some(pane => Boolean(pane?.extra?.running))
    // Tell the terminal itself, not just the status line: one spinner in the tab
    // beats a caption nobody looks at while a long turn runs.
    screen.setProgress?.(anyRunning ? 3 : 0)
    const nextTitle = 'dsh-trail' + (fTitle ? ' \u00b7 ' + (running ? '\u27f3 ' : '') + fTitle : '')
    if (nextTitle !== lastTitle) {
      lastTitle = nextTitle
      screen.setTitle?.(nextTitle)
    }

    // Title bar right side: strictly static window chrome decoupled from live
    // status/title/spinner so outer border rows stay cache-stable across ticks.
    const outerBadge = panes.length > 1
      ? ((ctx.orientation() === 'horizontal' ? LABELS.splitVertical : LABELS.splitHorizontal) + ' \u00b7 ' + prefixLabel)
      : ('dsh-trail v' + version)

    screen.drawPanes({
      panes: rendered,
      focusIndex: focus,
      side: panel,
      orientation: ctx.orientation(),
      splitRatio: ratio,
      outerBorder: borderOn,
      outerTitle: 'dsh-trail',
      outerBadge,
      topBarLines,
      input: ui.input,
      cursor: cursorVal,
      prompt: promptStr,
      placeholder: placeholderStr,
      ruleLabel: divider.ruleLabel,
      ruleRight,
      ruleLabelRole: divider.ruleLabelRole,
      composing: ui.steer,
      toast: effectiveToast,
      palette: pal,
      theme: activeTheme,
      capability: currentCap(),
      transientTail: visible.length === 1 ? (rendered[0]?.transientTail ?? 0) : 0,
      ...(layerEntries ? { layerEntries } : { layerLines: layers.lines() }),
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
    if (!pane || !pane.state || isToolPane(pane)) return { pane: null, each: 20, units: [] }
    const { each, widths, visible } = bodyWidth()
    const visibleIdx = visible.indexOf(pane)
    const wrapW = wrapWidthFor(visibleIdx >= 0 ? visibleIdx : 0, widths, visible, each)
    const units = buildUnits(pane.state, {
      width: wrapW,
      details: details.values,
      theme: currentTheme(),
      capability: currentCap(),
      folded: foldedFor(pane, true),
      processStyle: curProcessStyle(),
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
    if (!pane || !pane.state || isToolPane(pane)) return false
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

  const unitMatchesId = (unit, id) =>
    Boolean(unit && id && (unit.id === id || (Array.isArray(unit.memberIds) && unit.memberIds.includes(id))))

  /**
   * Move the anchor by `delta` units (-1 older, +1 newer) and follow it with the
   * viewport. With no anchor yet, start from the newest unit, so the first
   * Ctrl+P lands on the message just above the tail.
   */
  const moveAnchor = delta => {
    const { each, units } = visibleUnits()
    if (units.length === 0) return null
    const current = ui.anchor ? units.findIndex(unit => unitMatchesId(unit, ui.anchor)) : units.length
    const next = Math.min(units.length - 1, Math.max(0, current + delta))
    ui.anchor = units[next].id
    if (ui.selectedCodeBlock && ui.selectedCodeBlock.unitId !== ui.anchor) ui.selectedCodeBlock = null
    scrollToUnit(units, next, each)
    return ui.anchor
  }

  const jumpToUnit = id => {
    const { each, units } = visibleUnits()
    const index = units.findIndex(unit => unitMatchesId(unit, id))
    if (index < 0) return false
    ui.anchor = units[index].id
    if (ui.selectedCodeBlock && ui.selectedCodeBlock.unitId !== ui.anchor) ui.selectedCodeBlock = null
    return scrollToUnit(units, index, each)
  }

  const jumpToSeq = seq => {
    const focused = panes[ctx.focus()]
    const pane = (focused && focused.state && !isToolPane(focused)) ? focused : curSessionPane()
    if (!pane || !pane.state) return false
    const { each, widths, visible } = bodyWidth()
    const visibleIdx = visible.indexOf(pane)
    const wrapW = wrapWidthFor(visibleIdx >= 0 ? visibleIdx : 0, widths, visible, each)
    const units = buildUnits(pane.state, {
      width: wrapW,
      details: details.values,
      theme: currentTheme(),
      capability: currentCap(),
      folded: foldedFor(pane, true),
      processStyle: curProcessStyle(),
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
      toast?.show?.(LABELS.noSearchResults, { level: 'info', paneIndex: ctx.focus() })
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
    toast?.show?.(LABELS.hitPrefix + (nextIdx + 1) + '/' + len + ' (#' + hit.seq + ')', { level: 'info', paneIndex: ctx.focus() })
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
      toast?.show?.(LABELS.noCodeBlocks, { level: 'info', paneIndex: ctx.focus() })
      return null
    }
    let targetUnitIdx = ui.anchor ? units.findIndex(u => unitMatchesId(u, ui.anchor)) : -1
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
      toast?.show?.(LABELS.messageHasNoBlocks, { level: 'info', paneIndex: ctx.focus() })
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
    toast?.show?.(LABELS.blockPickedPrefix + nextBlock + '/' + blocks.length + LABELS.blockPickedSuffix, { level: 'info', paneIndex: ctx.focus() })
    return ui.selectedCodeBlock
  }

  return {
    draw,
    jumpToSeq,
    moveAnchor,
    jumpToUnit,
    bodyWidth,
    jumpSearch,
    cycleCodeBlock,
    getStatusBarLayout: curStatusBarLayout,
    getProcessStyle: curProcessStyle,
    getShowSessionId: isShowSessionIdOn,
    getShowBranch: isShowBranchOn,
    getShowSparkline: isShowSparklineOn,
  }
}
