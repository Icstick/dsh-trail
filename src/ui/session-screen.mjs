// Painting the session view: split panes, status bars and the layer stack.
import { buildLines, statusBar } from './view.mjs'

import { visibleWidth } from './width.mjs'
import { sidePanel, panelOverhead } from './sidepanel.mjs'

export function createScreenView(ctx) {
  const { screen, keymap, details, theme, panes, layers, ui } = ctx

  return () => {
    const focus = ctx.focus()
    const split = ctx.split()
    const width = screen.size().columns
    const visible = split ? panes : [panes[focus]]
    // The side panel only earns its space when there is one pane and a wide
    // terminal; splitting already spends the width on a second transcript.
    const panel = visible.length === 1 ? sidePanel(ctx.state(), ctx.extra(), width) : null
    const each = Math.max(20, Math.floor((width - (visible.length - 1)) / visible.length) - panelOverhead(panel))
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
        ? buildLines(pane.state, { width: each, details: details.values, theme, folded: ui.folded })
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
}