// Turn session state into logical lines. One renderer, reused by the plain-text
// tail and the full-screen view so both show the same thing.
import { renderUserText } from '../render/text.mjs'
import { paletteOf } from './palette.mjs'
import { renderEvent } from './render-events.mjs'
import { firstLine, clip } from '../render/text-utils.mjs'
import { S } from '../render/symbols.mjs'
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


/** What kind of thing a unit is, from the event type that produced it. */
const KIND_OF = type => {
  if (type === 'user/message') return 'user'
  if (type === 'assistant/message') return 'assistant'
  if (type === 'tool/call' || type === 'tool/ptc-dispatch') return 'tool'
  if (type === 'tool/result') return 'result'
  if (String(type ?? '').startsWith('job/')) return 'job'
  if (String(type ?? '').startsWith('approval/')) return 'approval'
  if (type === 'turn/error' || type === 'agent/error') return 'error'
  if (String(type ?? '').startsWith('subagent/')) return 'subagent'
  return 'other'
}

/**
 * The transcript as units: one per event, each with an id, the event it came
 * from, and the lines it drew. Folding, jumping and copying all need a handle on
 * a single message; a flat string array cannot give one.
 *
 * The lines are exactly what buildLines has always produced -- that is what
 * test/view-units.test.mjs pins.
 */
export function buildUnits(state, { width, details, theme, folded = null, anchor = null }) {
  const C = paletteOf(theme)
  const level = category => details?.[category] ?? 'summary'
  const units = []
  let lines = []
  const push = (text, color) => lines.push(color ? color + text + C.reset : text)
  // State that has to survive between events: a run of collapsed tool results
  // shares one hint, and a decision names the tool its request named.
  const ctx = {
    push, C, level, width,
    state: { collapsedHintShown: false, toolStarted: new Map() },
    approvalTools: new Map(),
  }

  state.events.forEach((event, index) => {
    lines = []
    units.push({ id: 'e' + (event?.seq ?? index), kind: KIND_OF(event?.type), event, lines })
    const userText = renderUserText(event)
    if (userText) {
      // A left rule and a blank line above make the turn boundary readable at a
      // glance; without it every message runs into the previous answer.
      push('', null)
      userText.split('\n').forEach((line, position) => {
        push('\u258e ' + (position === 0 ? '\u276f ' : '  ') + line, C.user)
      })
      push('', null)
      return
    }
    renderEvent(event, ctx)
  })

  // Text still arriving on the wire is drawn after the committed history.
  const streamLines = []
  const streamMode = level('reasoning')
  for (const [, entry] of state.streaming ?? []) {
    if (entry.done) continue
    if (entry.text) for (const line of entry.text.split('\n')) streamLines.push(C.assistant + '  ' + line + C.reset)
    if (entry.reasoning && streamMode !== 'hidden') {
      streamLines.push(C.reasoning + '  ' + S.reasoning + ' ' + (streamMode === 'full' ? entry.reasoning.trimEnd() : firstLine(entry.reasoning)) + C.reset)
    }
  }
  if (streamLines.length > 0) units.push({ id: 'stream', kind: 'stream', lines: streamLines })

  // The anchored unit is the one the reader is standing on: marking it here keeps
  // the marker aligned with the same wrap everything else uses.
  if (anchor) {
    const unit = units.find(entry => entry.id === anchor && entry.lines.length > 0)
    if (unit) {
      unit.anchored = true
      unit.lines[0] = C.bold + '\u25b8 ' + C.reset + unit.lines[0]
    }
  }

  // Folding happens after the fact: the event still rendered (the collapsed-hint
  // bookkeeping depends on that), and only then is its output swapped for a hint.
  if (folded && folded.size > 0) {
    for (const unit of units) {
      if (!folded.has(unit.id) || unit.lines.length === 0) continue
      unit.folded = true
      unit.lines = [C.dim + '  \u2934 已折叠 ' + unit.lines.length + ' 行（/unfold 展开）' + C.reset]
    }
  }
  return units
}

export function buildLines(state, options) {
  return buildUnits(state, options).flatMap(unit => unit.lines)
}

/**
 * Id of the newest unit that actually drew something. "The last event" is often
 * turn/end or a log line, and folding one of those looks like nothing happened.
 */
export function lastVisibleUnitId(state, options = {}) {
  const units = buildUnits(state, { width: options.width ?? 120, details: options.details, theme: options.theme })
  for (let index = units.length - 1; index >= 0; index -= 1) {
    if (units[index].lines.length > 0) return units[index].id
  }
  return null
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
  // A dot says connected; the word cost four columns and told nobody anything
  // they could act on. The event count went the same way: it is not a decision.
  left.push(extra.connected ? '\u25cf' : '\u25cb 断开')
  left.push(String(state.header?.id ?? '').replace('session-', '').slice(0, 8))
  if (!narrow) {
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
