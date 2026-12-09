// Render background system/harness/observation injections so they never
// masquerade as genuine user turns in the transcript.
//
// Classification lives in session/classify.mjs: it is a protocol question, not a
// rendering one, and ui/export-md.mjs (a pure formatter the core library may use)
// was pulling this whole renderer in just to ask it. Re-exported here so the
// existing importers keep their import path.
import { classifyInboxOrUserEvent, parseWorkState, sourceLabelOf, sourceOf } from '../session/classify.mjs'
import { rawTextOf } from '../render/text.mjs'
import { clipFlat, clipTo, visibleWidth, wrap } from './width.mjs'
import { defineLabels } from '../i18n.mjs'

export { classifyInboxOrUserEvent, parseWorkState, sourceLabelOf, rawTextOf }

// Labels for the collapsed background-injection cards. The protocol tags this
// module matches (运行状态, [work-state], [acp:observation]) are grammar, not copy;
// they live in session/classify.mjs next to the patterns that test for them.
const LABELS = defineLabels('background', {
  statusSnapshot: '状态快照',
  statusUpdate: '状态更新',
  expandHint: '（/details system full 展开）',
  observation: '观测',
  observationRecord: '观测记录',
  systemInjection: '系统注入',
  systemMessage: '系统消息',
})
// Injections that arrive on every single turn and never say anything new. In the
// collapsed view they are pure noise; `full` still shows them.
const AMBIENT_SOURCE_KINDS = new Set([
  'plugin:deja',
  'plugin:dsh-time-ink',
  'plugin:dsh-adaptive-context',
  'skill-catalog',
])

export const isAmbientInjection = event => {
  const source = sourceOf(event)
  return Boolean(source && AMBIENT_SOURCE_KINDS.has(source.kind.toLowerCase()))
}

export function renderBackgroundEvent(event, { mode = 'collapsed', width = 80, palette = null } = {}) {
  if (mode === 'hidden') return []
  if (mode !== 'full' && isAmbientInjection(event)) return []
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 80
  const muted = palette?.systemMuted || palette?.dim || ''
  const reset = palette?.reset || ''
  const paint = line => (muted && reset ? muted + line + reset : line)
  const hasRichMuted = Boolean(reset && (palette?.systemMuted || palette?.reasoning))
  const paintCollapsed = (tag, line) => {
    if (!hasRichMuted) return paint(line)
    const prefix = '  \u2514 ' + tag + ' \u00b7 '
    if (!line.startsWith(prefix)) return paint(line)
    const rest = line.slice(prefix.length)
    const borderCol = palette.border || muted
    const tagCol = palette.reasoning || muted
    const wrapSeg = (col, seg) => (seg && col ? col + seg + reset : seg)
    return (
      wrapSeg(borderCol, '  \u2514 ') +
      wrapSeg(tagCol, tag) +
      wrapSeg(borderCol, ' \u00b7 ') +
      wrapSeg(muted, rest)
    )
  }

  const kind = classifyInboxOrUserEvent(event)
  const text = rawTextOf(event)

  if (kind === 'work-state') {
    const ws = parseWorkState(text)
    if (mode === 'full') {
      const out = [paint(clipTo('  \u2514 ' + LABELS.statusSnapshot, safeWidth))]
      const indent = safeWidth > 4 ? '    ' : (safeWidth > 2 ? '  ' : '')
      const wrapW = Math.max(1, safeWidth - indent.length)
      if (ws) {
        for (const k of ['goal', 'next', 'decided', 'open', 'handoff']) {
          if (!ws[k]) continue
          for (const wrapped of wrap(k + ': ' + ws[k], wrapW)) {
            out.push(paint(clipTo(indent + wrapped, safeWidth)))
          }
        }
      } else {
        for (const wrapped of wrap(text, wrapW)) {
          out.push(paint(clipTo(indent + wrapped, safeWidth)))
        }
      }
      return out
    }
    const fallbackLine = text.replace(/^\s*\[work-state[^\]]*\]\s*/i, '').replace(/^\s*运行状态[（(]harness[^）)]*[）)]\s*/i, '').split('\n').find(l => l.trim()) ?? LABELS.statusUpdate
    const summaryRaw = ws?.goal || ws?.next || fallbackLine
    const prefix = '  \u2514 ' + LABELS.statusSnapshot + ' \u00b7 '
    const suffix = safeWidth >= 60 ? LABELS.expandHint : ''
    const budget = Math.max(0, safeWidth - visibleWidth(prefix) - visibleWidth(suffix))
    const summary = budget > 0 ? clipFlat(summaryRaw, budget) : ''
    const raw = prefix + summary + suffix
    const line = safeWidth > 0 ? clipTo(raw, safeWidth) : raw
    return [paintCollapsed(LABELS.statusSnapshot, line)]
  }

  if (kind === 'observation') {
    const idMatch = text.match(/^\s*\[acp:observation[^\]]*\bid=([^\s|\]]+)/i)
    const tail = idMatch ? ' \u00b7 #' + idMatch[1].slice(-6) : ''
    const body = text.replace(/^\s*\[acp:observation[^\]]*\]\s*/i, '').trim()
    if (mode === 'full') {
      const out = [paint(clipTo('  \u2514 ' + LABELS.observation + tail, safeWidth))]
      const indent = safeWidth > 4 ? '    ' : (safeWidth > 2 ? '  ' : '')
      const wrapW = Math.max(1, safeWidth - indent.length)
      for (const wrapped of wrap(body || text, wrapW)) {
        out.push(paint(clipTo(indent + wrapped, safeWidth)))
      }
      return out
    }
    const prefix = '  \u2514 ' + LABELS.observation + ' \u00b7 '
    const showTail = Boolean(tail && !(safeWidth > 0 && visibleWidth(prefix) + visibleWidth(tail) + 4 > safeWidth))
    const effectiveTail = showTail ? tail : ''
    const budget = Math.max(0, safeWidth - visibleWidth(prefix) - visibleWidth(effectiveTail))
    const core = budget > 0 ? clipFlat(body || LABELS.observationRecord, budget) : ''
    const raw = prefix + core + effectiveTail
    const line = safeWidth > 0 ? clipTo(raw, safeWidth) : raw
    return [paintCollapsed(LABELS.observation, line)]
  }

  const label = sourceLabelOf(event) || LABELS.systemInjection
  const body = text.replace(/^\s*\[[^\]]+\]\s*/, '').trim() || text.trim()
  if (mode === 'full') {
    const out = [paint(clipTo('  \u2514 ' + label, safeWidth))]
    const indent = safeWidth > 4 ? '    ' : (safeWidth > 2 ? '  ' : '')
    const wrapW = Math.max(1, safeWidth - indent.length)
    for (const wrapped of wrap(body || text, wrapW)) {
      out.push(paint(clipTo(indent + wrapped, safeWidth)))
    }
    return out
  }
  const prefix = '  \u2514 ' + label + ' \u00b7 '
  const budget = Math.max(0, safeWidth - visibleWidth(prefix))
  const summary = budget > 0 ? clipFlat(body || LABELS.systemMessage, budget) : ''
  const raw = prefix + summary
  const line = safeWidth > 0 ? clipTo(raw, safeWidth) : raw
  return [paintCollapsed(label, line)]
}
