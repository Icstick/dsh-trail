// The right-hand panel, shown only at the wide breakpoint. It holds the
// numbers you want to glance at rather than read: how full the context is,
// which model is answering, how big the Session is.
import { visibleWidth } from './width.mjs'
import { breakpoint, sidePanelWidth } from './responsive.mjs'

const bar = (percent, cells) => {
  const filled = Math.max(0, Math.min(cells, Math.round((percent / 100) * cells)))
  return '\u2593'.repeat(filled) + '\u2591'.repeat(cells - filled)
}

/**
 * @returns {{ body: string[], width: number } | null} null when there is no room
 */
export function sidePanel(state, extra = {}, columns = 0) {
  if (breakpoint(columns) !== 'wide') return null
  const width = sidePanelWidth(columns)
  const inner = Math.max(8, width - 2)
  const rows = []
  const heading = text => { rows.push(''); rows.push(text) }
  const field = (label, value) => rows.push('  ' + label + ' ' + String(value).slice(0, inner - label.length - 3))

  const pressure = state.projections?.contextPressure
  heading('上下文')
  if (pressure?.contextWindow && typeof pressure.projectedTokens === 'number') {
    const percent = Math.round((pressure.projectedTokens / pressure.contextWindow) * 100)
    rows.push('  ' + bar(percent, Math.max(6, inner - 8)) + ' ' + percent + '%')
    field('tokens', pressure.projectedTokens + ' / ' + pressure.contextWindow)
  } else {
    field('tokens', '?')
  }

  heading('模型')
  const selection = state.projections?.modelSelection
  const model = selection?.next ?? selection?.lastUsed
  field('name', model?.model ?? '?')
  if (model?.reasoningEffort) field('effort', model.reasoningEffort)
  const usage = state.projections?.tokenUsage
  if (usage?.outputTokens !== undefined) field('out', usage.outputTokens)

  heading('会话')
  field('events', state.events.length)
  field('preset', state.header?.agentPreset ?? '?')
  if (extra.queueSize) field('queue', extra.queueSize)
  if (state.hasMore) field('history', '更多可加载')

  return { body: rows, width }
}

/** Total columns a pane needs when the panel is showing. */
export const panelOverhead = panel => (panel ? panel.width + 1 : 0)

export { visibleWidth }