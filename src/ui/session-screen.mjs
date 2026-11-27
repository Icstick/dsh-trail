// Painting the session view: split panes, status bars and the layer stack.
import { buildLines, statusBar } from './view.mjs'
import { visibleWidth } from './width.mjs'

export function createScreenView(ctx) {
  const { screen, keymap, details, theme, panes, layers, ui } = ctx

  return () => {
    const focus = ctx.focus()
    const split = ctx.split()
    const width = screen.size().columns
    const visible = split ? panes : [panes[focus]]
    const each = Math.max(20, Math.floor((width - (visible.length - 1)) / visible.length))
    if (process.env.TRAIL_DEBUG) {
      const probe = buildLines(panes[focus].state, { width: Math.max(20, width), details: details.values, theme })
      process.stderr.write('[dbg] events=' + panes[focus].state.events.length + ' lines=' + probe.length
        + ' layers=' + layers.lines().length + ' visible=' + visible.length + '\n')
    }
    const rendered = visible.map(pane => ({
      lines: buildLines(pane.state, { width: each, details: details.values, theme }),
      status: statusBar(pane.state, pane.extra, each) + (pane === panes[focus] ? ' \u25c0' : ''),
      scroll: pane.scroll ?? 0,
    }))
    const prefixLabel = keymap.label('app:prefix')
    const hint = ctx.prefix()
      ? '  [' + prefixLabel + ' \u2026 w 焦点 · o 分屏 · z 全屏 · | 左右 · - 上下 · x 关格 · Esc 取消]'
      : (panes.length > 1 ? '  [' + prefixLabel + ' 前缀]' : '')
    screen.drawPanes({
      panes: rendered,
      orientation: ctx.orientation(),
      input: ui.input,
      prompt: ui.steer ? '\u21e2 ' : '\u276f ',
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
