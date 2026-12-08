// Which kind of thing an inbox splice actually is: a person speaking, a work-state
// snapshot, an observation, or plain harness noise.
//
// This lives in session/ rather than ui/ because it is a protocol question, not a
// rendering one — and because `ui/export-md.mjs` (a pure formatter the core library
// may use) was pulling the whole background renderer in just to ask it.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { rawTextOf } from '../render/text.mjs'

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

// The harness marks where a "user" message really came from. Reading it is the
// only reliable way to tell a person from a plugin: the injected ones are shaped
// exactly like user messages, and several of them (system-reminder, deja-recall)
// carry no [tag] prefix at all, so content heuristics miss them.
export const sourceOf = event => {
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
  const clean = rawTextOf(event)
  const contentKind = classifyByContent(clean)
  if (contentKind !== 'user') return contentKind
  for (const tag of tags) {
    if (SYS_META.has(tag)) return 'system'
  }
  return 'user'
}