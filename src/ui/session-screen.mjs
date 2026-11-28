// Painting the session view: split panes, status bars and the layer stack.
import { buildUnits, statusBar, createUnitCache } from './view.mjs'
import { visibleWidth } from './width.mjs'
import { sidePanel } from './sidepanel.mjs'
import { paletteOf } from './palette.mjs'
import { classifyInboxOrUserEvent } from './background.mjs'
import { titleOf } from '../render/text.mjs'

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
    sidepanelWorkState = true,
  } = ctx

  const cap = capability ?? theme?.capability
  const pal = paletteOf(theme, cap)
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
    const { columns: width, rows } = screen.size()
    const visible = ctx.split() ? panes : [panes[ctx.focus()]].filter(Boolean)
    // The side panel only earns its space when there is one pane and a wide
    // terminal; splitting already spends the width on a second transcript.
    const panel = visible.length === 1
      ? sidePanel(ctx.state(), ctx.extra(), width, {
        palette: pal,
        sidepanelWorkState,
        maxRows: Math.max(6, rows - 4),
      })
      : null
    let each
    if (visible.length <= 1) {
      const overhead = panel ? panel.width + 2 : 0
      each = Math.max(20, width - overhead)
    } else if (ctx.orientation() === 'horizontal') {
      each = Math.max(20, width)
    } else {
      each = Math.max(20, Math.floor((width - (visible.length - 1) * 3) / visible.length))
    }
    return { each, panel, visible }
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

  const wordmark = width => {
    const art = ['', '', 'dsh-trail', '\u2500'.repeat(12), 'attach to a running DSH host', '', '直接输入开始新会话', '输入 @ 引用文件/目录 · /new 选择工作区']
    return art.map(line => ' '.repeat(Math.max(0, Math.floor((width - visibleWidth(line)) / 2))) + line)
  }

  const draw = () => {
    const focus = ctx.focus()
    const { each, panel, visible } = bodyWidth()
    const { columns, rows } = screen.size()

    const rendered = visible.map(pane => {
      const content = hasContent(pane)
      let lines
      let transientTail = 0
      if (content) {
        const units = buildUnits(pane.state, {
          width: each,
          details: details.values,
          theme,
          capability: cap,
          folded: ui.folded,
          anchor: ui.anchor,
          syntaxHighlight,
          codeBlockPrefix,
          cache: cacheFor(pane),
        })
        const lastUnit = units[units.length - 1]
        transientTail = (lastUnit?.cacheable === false || lastUnit?.transient) ? lastUnit.lines.length : 0
        lines = units.flatMap(unit => unit.lines)
      } else {
        lines = wordmark(each)
      }
      const isFocused = pane === panes[focus]
      const paneStatusBudget = Math.max(1, each - (isFocused ? 2 : 0))
      const paneStatusBase = statusBar(pane.state, pane.extra, paneStatusBudget, { palette: pal })
      const statusReset = pal.reset ? ((pal.statusBg || '') + (pal.statusFg || '')) : ''
      const focusMark = isFocused
        ? (pal.reset ? statusReset + ' \u25c0' + pal.reset : ' \u25c0')
        : ''
      return {
        sessionId: pane.sessionId,
        title: paneTitle(pane),
        lines,
        status: paneStatusBase + focusMark,
        scroll: pane.scroll ?? 0,
        transientTail,
      }
    })

    const toastLine = toast?.render?.(columns, pal) ?? null
    const inputLines = String(ui.input ?? '').split('\n').length
    const baseChrome = 3 + (toastLine ? 1 : 0)
    const maxInputRows = Math.min(8, Math.max(1, Math.min(Math.floor(rows * 0.35), rows - baseChrome)))
    const inputExtra = Math.max(0, Math.min(inputLines, maxInputRows) - 1)
    const maxRows = Math.max(1, rows - baseChrome - 2 - inputExtra)
    const layerEntries = layers.entries
      ? layers.entries({ width: columns, maxRows, palette: pal, panes, split: ctx.split() })
      : undefined

    const prefixLabel = keymap.label('app:prefix')
    const hint = ctx.prefix()
      ? '  [' + prefixLabel + ' \u2026 w 焦点 · o 分屏 · z 全屏 · | 左右 · - 上下 · x 关格 · Esc 取消]'
      : (panes.length > 1 ? '  [' + prefixLabel + ' 前缀]' : '')
    const suffix = (panes.length > 1 ? ' \u25c0' : '') + hint
    const budget = Math.max(20, columns - visibleWidth(suffix) - 1)
    const baseStatus = statusBar(ctx.state(), ctx.extra(), budget, { palette: pal })
    const statusLine = pal.reset
      ? baseStatus + (pal.statusBg || '') + (pal.statusFg || '') + suffix + pal.reset
      : baseStatus + suffix

    const cursorVal = typeof cursor === 'function' ? cursor() : (cursor ?? ui.cursor)
    const ruleLabel = ui.editing ? '\u270e 编辑排队项' : ui.steer ? '\u21e2 插话模式' : ''

    const focusedPane = panes[focus]
    const fTitle = paneTitle(focusedPane)
    const running = Boolean(focusedPane?.extra?.running)
    const nextTitle = 'dsh-trail' + (fTitle ? ' \u00b7 ' + (running ? '\u27f3 ' : '') + fTitle : '')
    if (nextTitle !== lastTitle) {
      lastTitle = nextTitle
      screen.setTitle?.(nextTitle)
    }

    screen.drawPanes({
      panes: rendered,
      focusIndex: focus,
      side: panel,
      orientation: ctx.orientation(),
      input: ui.input,
      cursor: cursorVal,
      prompt: ui.editing ? '\u270e ' : ui.steer ? '\u21e2 ' : '\u276f ',
      placeholder: (!ui.editing && !ui.steer) ? '输入消息 · @ 引用文件或目录 · /new 选工作区 · /help 帮助' : '',
      ruleLabel,
      composing: ui.steer,
      toast: toastLine,
      palette: pal,
      theme,
      capability: cap,
      transientTail: visible.length === 1 ? (rendered[0]?.transientTail ?? 0) : 0,
      ...(layerEntries ? { layerEntries } : { layerLines: layers.lines() }),
      status: statusLine,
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
    const { each } = bodyWidth()
    const units = buildUnits(pane.state, {
      width: each,
      details: details.values,
      theme,
      capability: cap,
      folded: ui.folded,
      syntaxHighlight,
      codeBlockPrefix,
      cache: cacheFor(pane),
    }).filter(unit => unit.lines.length > 0)
    return { pane, each, units }
  }

  /** Put unit `index` at the top of the viewport. */
  const scrollToUnit = (units, index) => {
    const pane = panes[ctx.focus()]
    if (!pane) return false
    const { each } = bodyWidth()
    let rowsBefore = 0
    for (let position = 0; position < index; position += 1) {
      for (const line of units[position].lines) rowsBefore += screen.rowsOf(line, each).length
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
    const { units } = visibleUnits()
    if (units.length === 0) return null
    const current = ui.anchor ? units.findIndex(unit => unit.id === ui.anchor) : units.length
    const next = Math.min(units.length - 1, Math.max(0, current + delta))
    ui.anchor = units[next].id
    scrollToUnit(units, next)
    return ui.anchor
  }

  const jumpToUnit = id => {
    const { units } = visibleUnits()
    const index = units.findIndex(unit => unit.id === id)
    if (index < 0) return false
    ui.anchor = id
    return scrollToUnit(units, index)
  }

  const jumpToSeq = seq => {
    const pane = panes[ctx.focus()]
    if (!pane) return false
    const { each } = bodyWidth()
    const units = buildUnits(pane.state, {
      width: each,
      details: details.values,
      theme,
      capability: cap,
      folded: ui.folded,
      syntaxHighlight,
      codeBlockPrefix,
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
    for (let index = 0; index < lineIndex; index += 1) rowsBefore += screen.rowsOf(lines[index], each).length
    const { total, bodyRows } = focusedMetrics()
    const max = Math.max(0, total - bodyRows)
    pane.scroll = Math.min(max, Math.max(0, max - rowsBefore))
    return true
  }

  return { draw, jumpToSeq, moveAnchor, jumpToUnit, bodyWidth }
}
