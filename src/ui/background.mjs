// Classify and render background system/harness/observation injections so
// they never masquerade as genuine user turns in the transcript.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { renderUserText } from '../render/text.mjs'
import { clipFlat, clipTo, visibleWidth, wrap } from './width.mjs'

// Labels for the collapsed background-injection cards. The protocol tags this
// module matches (运行状态, [work-state], [acp:observation]) are grammar, not
// copy, and stay in their regexes below.
const LABELS = Object.freeze({
  statusSnapshot: '状态快照',
  statusUpdate: '状态更新',
  expandHint: '（/details system full 展开）',
  observation: '观测',
  observationRecord: '观测记录',
  systemInjection: '系统注入',
  systemMessage: '系统消息',
})

const WORK_STATE_TAG_RE = /^\[work-state(?:\s[^\]]*|\s*\|[^\]]*)?\]/i
const WORK_STATE_HARNESS_RE = /^运行状态[（(]harness/i
const WORK_STATE_KEY_RE = /^(?:goal|next|decided|open|handoff)\s*:/gim
const OBS_TAG_RE = /^\[acp:observation(?:\s[^\]]*|\s*\|[^\]]*)?\]/i
const SYS_TAG_RE = /^\[(?:system|harness|hook|context|memory|auto-inject|acp:[a-z0-9_-]+)(?:\s[^\]]*|\s*\|[^\]]*)?\]/i
// Harness blocks that arrive as explicit XML-ish protocol tags rather than [brackets]:
// <system-reminder>, <deja-recall>, <goal_round>, ... — never match raw HTML/XSS like <img> or <script>.
const ANGLE_TAG_RE = /^<(?:system(?:-reminder|_reminder|-instruction|_instruction|-message|_message|-prompt|_prompt)?|deja[-_]recall|goal[-_]round|runtime[-_]context|harness|hook|context|memory|auto-inject|work[-_]state|observation|acp:[a-z0-9_-]+)(?:\s[^>]*)?>/i

const WORK_STATE_META = new Set(['work-state', 'work_state'])
const OBS_META = new Set(['observation', 'acp:observation'])
const SYS_META = new Set(['system', 'harness', 'hook', 'context', 'memory', 'auto-inject', 'cron', 'heartbeat'])

const extractRawText = event => {
  const fromUser = renderUserText(event)
  if (fromUser) return fromUser
  if (event?.type === 'agent/inbox/spliced') {
    const parts = []
    const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted : []
    for (const entry of inserted) {
      if (typeof entry?.text === 'string' && entry.text.trim()) parts.push(entry.text)
      const content = Array.isArray(entry?.content) ? entry.content : []
      for (const block of content) {
        if (block?.type === 'text' && block.text != null) parts.push(String(block.text))
      }
    }
    return stripTerminalControls(parts.join('\n'), { preserveNewlines: true }).trim()
  }
  const content = event?.data?.message?.content ?? event?.data?.content
  if (Array.isArray(content)) {
    const parts = content.filter(b => b?.type === 'text' && b.text != null).map(b => String(b.text))
    return stripTerminalControls(parts.join('\n'), { preserveNewlines: true }).trim()
  }
  if (typeof event?.data?.text === 'string') {
    return stripTerminalControls(event.data.text, { preserveNewlines: true }).trim()
  }
  return ''
}

// The harness marks where a "user" message really came from. Reading it is the
// only reliable way to tell a person from a plugin: the injected ones are shaped
// exactly like user messages, and several of them (system-reminder, deja-recall)
// carry no [tag] prefix at all, so content heuristics miss them.
const sourceOf = event => {
  const source = event?.data?.source
  if (typeof source === 'string') return { kind: source, form: '' }
  if (source && typeof source === 'object' && typeof source.kind === 'string') {
    return { kind: source.kind, form: typeof source.form === 'string' ? source.form : '' }
  }
  return null
}

/** Kinds that come from a person; everything else is harness or plugin output. */
const HUMAN_KINDS = new Set(['user'])

export const sourceLabelOf = event => {
  const source = sourceOf(event)
  if (!source) return ''
  const form = source.form ? ':' + source.form : ''
  return source.kind + form
}

/** Raw text of an event, whichever shape it arrived in (user message or inbox splice). */
export const rawTextOf = event => extractRawText(event)

const collectMetadataTags = event => {
  const tags = []
  const pushTag = value => {
    if (typeof value === 'string' && value.trim()) tags.push(value.trim().toLowerCase())
  }
  const data = event?.data
  if (data && typeof data === 'object') {
    pushTag(data.source)
    pushTag(data.origin)
    pushTag(data.kind)
    pushTag(data.role)
    if (data.message && typeof data.message === 'object') {
      pushTag(data.message.source)
      pushTag(data.message.origin)
      pushTag(data.message.kind)
      pushTag(data.message.role)
    }
    if (Array.isArray(data.inserted)) {
      for (const entry of data.inserted) {
        if (!entry || typeof entry !== 'object') continue
        pushTag(entry.source)
        pushTag(entry.origin)
        pushTag(entry.kind)
        pushTag(entry.role)
      }
    }
  }
  return tags
}

const countWorkStateKeys = text => {
  const matches = text.match(WORK_STATE_KEY_RE)
  if (!matches) return 0
  return new Set(matches.map(m => m.replace(/:$/, '').trim().toLowerCase())).size
}

export function parseWorkState(text) {
  const clean = stripTerminalControls(String(text ?? ''), { preserveNewlines: true }).trim()
  if (!clean) return null
  const stripped = clean
    .replace(/^\s*\[work-state[^\]]*\]\s*/i, '')
    .replace(/^\s*运行状态[（(]harness[^）)]*[）)]\s*/i, '')

  const fields = { goal: '', next: '', decided: '', open: '', handoff: '' }
  let activeKey = null
  let matchedCount = 0

  for (const rawLine of stripped.split('\n')) {
    const m = rawLine.match(/^\s*(goal|next|decided|open|handoff)\s*:\s*(.*)$/i)
    if (m) {
      activeKey = m[1].toLowerCase()
      matchedCount += 1
      const val = m[2].trim()
      fields[activeKey] = fields[activeKey] ? fields[activeKey] + ' ' + val : val
    } else if (activeKey && rawLine.trim()) {
      fields[activeKey] = fields[activeKey] ? fields[activeKey] + ' ' + rawLine.trim() : rawLine.trim()
    }
  }

  return matchedCount > 0 ? fields : null
}

const classifyByContent = clean => {
  const trimmed = clean.trimStart()
  if (!trimmed) return 'user'
  if (WORK_STATE_TAG_RE.test(trimmed) || WORK_STATE_HARNESS_RE.test(trimmed) || countWorkStateKeys(trimmed) >= 2) {
    return 'work-state'
  }
  if (OBS_TAG_RE.test(trimmed)) return 'observation'
  if (SYS_TAG_RE.test(trimmed)) return 'system'
  if (ANGLE_TAG_RE.test(trimmed)) return 'system'
  return 'user'
}

export function classifyInboxOrUserEvent(event) {
  if (!event || typeof event !== 'object') return 'user'
  const source = sourceOf(event)
  if (source) {
    const kind = source.kind.toLowerCase()
    if (HUMAN_KINDS.has(kind)) return 'user'
    if (WORK_STATE_META.has(kind) || kind === 'plugin:dsh-work-continuity') return 'work-state'
    if (OBS_META.has(kind)) return 'observation'
    if (kind.startsWith('plugin:')) return 'system'
    return 'system'
  }
  const tags = collectMetadataTags(event)
  for (const tag of tags) {
    if (WORK_STATE_META.has(tag)) return 'work-state'
    if (OBS_META.has(tag)) return 'observation'
  }
  const clean = extractRawText(event)
  const contentKind = classifyByContent(clean)
  if (contentKind !== 'user') return contentKind
  for (const tag of tags) {
    if (SYS_META.has(tag)) return 'system'
  }
  return 'user'
}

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
  const text = extractRawText(event)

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
