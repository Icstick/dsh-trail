// Painting the session view: split panes, status bars and the layer stack.
import { buildLines, buildUnits, statusBar } from './view.mjs'

import { visibleWidth } from './width.mjs'
import { sidePanel, panelOverhead } from './sidepanel.mjs'

export function createScreenView(ctx) {
  const { screen, keymap, details, theme, panes, layers, ui } = ctx

  /** The width one pane's transcript gets, given the current layout. */
  const bodyWidth = () => {
    const width = screen.size().columns
    const visible = ctx.split() ? panes : [panes[ctx.focus()]]
    // The side panel only earns its space when there is one pane and a wide
    // terminal; splitting already spends the width on a second transcript.
    const panel = visible.length === 1 ? sidePanel(ctx.state(), ctx.extra(), width) : null
    return {
      each: Math.max(20, Math.floor((width - (visible.length - 1)) / visible.length) - panelOverhead(panel)),
      panel,
      visible,
    }
  }

  const draw = () => {
    const focus = ctx.focus()
    const { each, panel, visible } = bodyWidth()
    // A Session with no conversation yet shows a wordmark instead of an empty
    // transcript, so the first screen is not a blank rectangle.
    const hasContent = pane => pane.state.events.some(event =>
      event.type === 'assistant/message' || event.type === 'user/message' || event.type === 'agent/inbox/spliced')
    const wordmark = width => {
      const art = ['', '', 'dsh-trail', '\u2500'.repeat(12), 'attach to a running DSH host', '', '直接输入开始新会话']
      return art.map(line => ' '.repeat(Math.max(0, Math.floor((width - line.length) / 2))) + line)
    }
    const rendered = visible.map(pane => ({
      lines: hasContent(pane)
        ? buildLines(pane.state, { width: each, details: details.values, theme, folded: ui.folded, anchor: ui.anchor })
        : wordmark(each),
      status: statusBar(pane.state, pane.extra, each) + (pane === panes[focus] ? ' \u25c0' : ''),
      scroll: pane.scroll ?? 0,
    }))
    const prefixLabel = keymap.label('app:prefix')
    const hint = ctx.prefix()
      ? '  [' + prefixLabel + ' \u2026 w 焦点 · o 分屏 · z 全屏 · | 左右 · - 上下 · x 关格 · Esc 取消]'
      : (panes.length > 1 ? '  [' + prefixLabel + ' 前缀]' : '')
    screen.drawPanes({
      panes: rendered,
      side: panel,
      orientation: ctx.orientation(),
      input: ui.input,
      prompt: ui.editing ? '\u270e ' : ui.steer ? '\u21e2 ' : '\u276f ',
      composing: ui.steer,
      layerLines: layers.lines(),
      status: (() => {
        const suffix = (panes.length > 1 ? ' \u25c0' : '') + hint
        const budget = Math.max(20, screen.size().columns - visibleWidth(suffix) - 1)
        return statusBar(ctx.state(), ctx.extra(), budget) + suffix
      })(),
    })
  }

  /**
   * Put the first unit at or after `seq` at the top of the viewport. The scroll
   * value is a distance from the bottom in *wrapped* rows, so the lines before
   * the target have to be measured the way the screen measures them -- rowsOf()
   * is the same memo the screen draws from.
   * @returns true when the target exists and the viewport moved
   */
  /** Units of the focused pane that drew something, with the width they drew at. */
  const visibleUnits = () => {
    const pane = panes[ctx.focus()]
    if (!pane) return { pane: null, each: 20, units: [] }
    const { each } = bodyWidth()
    const units = buildUnits(pane.state, {
      width: each, details: details.values, theme, folded: ui.folded,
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
    const max = Math.max(0, (screen.lastTotal ?? 0) - (screen.lastBody ?? 1))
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
    const units = buildUnits(pane.state, { width: each, details: details.values, theme, folded: ui.folded })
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
    const max = Math.max(0, (screen.lastTotal ?? 0) - (screen.lastBody ?? 1))
    pane.scroll = Math.min(max, Math.max(0, max - rowsBefore))
    return true
  }

  return { draw, jumpToSeq, moveAnchor, jumpToUnit }
}
