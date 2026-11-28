// The right-hand panel, shown only at the wide breakpoint. It holds the
// numbers you want to glance at rather than read: how full the context is,
// which model is answering, how big the Session is, and latest work-state.
import { visibleWidth, clipFlat, clipTo } from './width.mjs'
import { breakpoint, sidePanelWidth } from './responsive.mjs'
import { renderUserText, shortCwd } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { classifyInboxOrUserEvent, parseWorkState } from './background.mjs'

const bar = (percent, cells) => {
  const filled = Math.max(0, Math.min(cells, Math.round((percent / 100) * cells)))
  return '\u2593'.repeat(filled) + '\u2591'.repeat(cells - filled)
}

const extractLatestWorkState = events => {
  if (!Array.isArray(events)) return null
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (classifyInboxOrUserEvent(event) !== 'work-state') continue
    let text = renderUserText(event)
    if (!text && event?.type === 'agent/inbox/spliced') {
      const parts = []
      for (const entry of event.data?.inserted ?? []) {
        if (typeof entry?.text === 'string') parts.push(entry.text)
        for (const b of entry?.content ?? []) if (b?.type === 'text' && b.text != null) parts.push(String(b.text))
      }
      text = stripTerminalControls(parts.join('\n'), { preserveNewlines: true })
    }
    const ws = parseWorkState(text)
    if (ws && (ws.goal || ws.next)) return ws
  }
  return null
}

/**
 * @returns {{ body: string[], width: number } | null} null when there is no room
 */
export function sidePanel(state, extra = {}, columns = 0, { palette = null, sidepanelWorkState = true, maxRows = 0 } = {}) {
  if (breakpoint(columns) !== 'wide') return null
  const width = sidePanelWidth(columns)
  const inner = Math.max(8, width - 3)
  const C = palette && palette.reset ? palette : null
  const rows = []

  const heading = text => {
    if (rows.length > 0) rows.push('')
    const title = clipFlat(text, inner)
    rows.push(C ? (C.heading || C.bold || '') + title + C.reset : title)
  }

  const field = (label, value) => {
    const cleanLabel = clipFlat(label, Math.max(1, inner - 4))
    const prefix = '  ' + cleanLabel + ' '
    const budget = Math.max(1, inner - visibleWidth(prefix))
    const cleanVal = clipFlat(String(value ?? ''), budget)
    const plain = clipTo(prefix + cleanVal, width - 2)
    if (C) {
      const labelCol = C.dim || ''
      const valCol = C.assistantText || C.assistant || ''
      rows.push((labelCol ? labelCol + prefix + C.reset : prefix) + (valCol ? valCol + cleanVal + C.reset : cleanVal))
    } else {
      rows.push(plain)
    }
  }

  const pressure = state?.projections?.contextPressure
  heading('上下文')
  if (pressure?.contextWindow && typeof pressure.projectedTokens === 'number') {
    const percent = Math.round((pressure.projectedTokens / pressure.contextWindow) * 100)
    const barText = bar(percent, Math.max(6, inner - 8)) + ' ' + percent + '%'
    const line = clipTo('  ' + barText, width - 2)
    if (C) {
      const col = percent >= 90 ? (C.error || '') : percent >= 70 ? (C.warning || '') : (C.accent || C.success || '')
      rows.push(col ? '  ' + col + line.slice(2) + C.reset : line)
    } else {
      rows.push(line)
    }
    field('tokens', pressure.projectedTokens + ' / ' + pressure.contextWindow)
  } else {
    field('tokens', '?')
  }

  heading('模型')
  const selection = state?.projections?.modelSelection
  const model = selection?.next ?? selection?.lastUsed
  field('name', model?.model ?? '?')
  if (model?.reasoningEffort) field('effort', model.reasoningEffort)
  const usage = state?.projections?.tokenUsage
  if (usage?.outputTokens !== undefined) field('out', usage.outputTokens)

  heading('会话')
  if (state?.header?.cwd) field('cwd', shortCwd(state.header.cwd))
  field('events', state?.events?.length ?? 0)
  field('preset', state?.header?.agentPreset ?? '?')
  if (extra?.queueSize) field('queue', extra.queueSize)
  if (state?.hasMore) field('history', '更多可加载')

  if (sidepanelWorkState !== false) {
    const ws = extractLatestWorkState(state?.events)
    if (ws) {
      heading('当前进展')
      if (ws.goal) field('goal', ws.goal)
      if (ws.next) field('next', ws.next)
    }
  }

  const body = maxRows > 0 && rows.length > maxRows
    ? rows.filter(r => r !== '').slice(0, maxRows)
    : rows

  return { body, width }
}

/** Total columns a pane needs when the panel is showing. */
export const panelOverhead = panel => (panel ? panel.width + 1 : 0)

export { visibleWidth }
