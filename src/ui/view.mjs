// Turn session state into logical lines. One renderer, reused by the plain-text
// tail and the full-screen view so both show the same thing.
import { renderUserText } from '../render/text.mjs'
import { paletteOf } from './palette.mjs'
import { renderEvent } from './render-events.mjs'
import { firstLine, clip } from '../render/text-utils.mjs'
import { breakpoint } from './responsive.mjs'
import { visibleWidth, clipTo, charWidth } from './width.mjs'

/** Keep the tail of a string within a display budget, never splitting a glyph. */
const tailOf = (text, budget) => {
  const glyphs = [...String(text)]
  let out = ''
  let width = 0
  const limit = Math.max(1, budget - 2)
  for (let index = glyphs.length - 1; index >= 0; index -= 1) {
    const size = charWidth(glyphs[index].codePointAt(0))
    if (width + size > limit) break
    out = glyphs[index] + out
    width += size
  }
  return '\u2026 ' + out
}


export function buildLines(state, { width, details, theme }) {
  const C = paletteOf(theme)
  const level = category => details?.[category] ?? 'summary'
  const lines = []
  const push = (text, color) => lines.push(color ? color + text + C.reset : text)
  // State that has to survive between events: a run of collapsed tool results
  // shares one hint, and a decision names the tool its request named.
  const ctx = {
    push, C, level, width,
    state: { collapsedHintShown: false, toolStarted: new Map() },
    approvalTools: new Map(),
  }

  for (const event of state.events) {
    const userText = renderUserText(event)
    if (userText) {
      // A left rule and a blank line above make the turn boundary readable at a
      // glance; without it every message runs into the previous answer.
      push('', null)
      userText.split('\n').forEach((line, index) => {
        push('\u258e ' + (index === 0 ? '\u276f ' : '  ') + line, C.user)
      })
      push('', null)
      continue
    }
    renderEvent(event, ctx)
  }

  // Text still arriving on the wire is drawn after the committed history.
  const streamMode = level('reasoning')
  for (const [, entry] of state.streaming ?? []) {
    if (entry.done) continue
    if (entry.text) for (const line of entry.text.split('\n')) push('  ' + line, C.assistant)
    if (entry.reasoning && streamMode !== 'hidden') {
      push('  \u2726 ' + (streamMode === 'full' ? entry.reasoning.trimEnd() : firstLine(entry.reasoning)), C.reasoning)
    }
  }
  return lines
}




/** Command list shown above the input line; at most eight rows. */
export function completionLines(ui, color) {
  const list = ui.completions ?? []
  if (list.length === 0) return []
  return list.slice(0, 8).map((item, index) => {
    const cursor = index === ui.completionIndex ? '\u25b8 ' : '  '
    const name = item.text.padEnd(22)
    return '  ' + cursor + name + item.description
  })
}

/**
 * Three zones, like the TUIs people compare us to: identity on the left, running
 * state on the right, note appended. With a width the two sides are pushed apart;
 * without one it degrades to a single joined line.
 */
export function statusBar(state, extra, width = 0) {
  const left = []
  const right = []
  // Below the narrow threshold only what you cannot infer from the screen stays:
  // whether you are connected and whether something is running.
  const narrow = width > 0 && breakpoint(width) === 'narrow'
  left.push(extra.connected ? '\u25cf 已连接' : '\u25cb 断开')
  left.push(String(state.header?.id ?? '').replace('session-', '').slice(0, 8))
  if (!narrow) {
    left.push(state.events.length + ' 条')
    const selection = state.projections?.modelSelection
    const model = selection?.next ?? selection?.lastUsed
    if (model?.model) left.push(model.model)
    if (state.header?.agentPreset) left.push(state.header.agentPreset)
  }

  const pressure = state.projections?.contextPressure
  // Both numbers, or neither: a Host that reports the window before the first
  // measurement used to turn this into "ctx NaN%".
  if (!narrow && pressure?.contextWindow && typeof pressure.projectedTokens === 'number') {
    const percent = Math.round((pressure.projectedTokens / pressure.contextWindow) * 100)
    right.push('ctx ' + percent + '%')
  }
  if (extra.queueSize > 0) right.push('队列 ' + extra.queueSize)
  if (!narrow && state.hasMore) right.push('更多历史')
  if (extra.running) right.push('\u27f3 运行中')
  // A note is a toast, not a report: keep it short so the identity on the left
  // is not squeezed out by a sentence that was never meant for a status bar.
  if (extra.note) right.push(clip(extra.note, 40))

  let leftText = left.join(' · ')
  let rightText = right.join(' · ')
  if (!width) return leftText + ' · ' + rightText
  // The right zone carries running state, so it always survives; the identity on
  // the left gives way when the terminal is narrow. If even the right side is
  // wider than the terminal (a long note), it is cut from the left so the tail —
  // which is where the newest state lives — stays visible.
  const rightBudget = Math.max(4, width - 8)
  if (visibleWidth(rightText) > rightBudget) rightText = tailOf(rightText, rightBudget)
  const room = Math.max(4, width - visibleWidth(rightText) - 2)
  // Drop whole fields rather than characters: "deepseek-flash" cut to "deeps"
  // reads as corruption, while leaving the model name off reads as "no room".
  // Connection state and the session id are never dropped.
  while (left.length > 2 && visibleWidth(left.join(' · ')) > room) left.pop()
  leftText = left.join(' · ')
  if (visibleWidth(leftText) > room) leftText = clipTo(leftText, room)
  const gap = Math.max(1, width - visibleWidth(leftText) - visibleWidth(rightText))
  return leftText + ' '.repeat(gap) + rightText
}
