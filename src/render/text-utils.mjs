// Small text helpers shared by the renderers.
import { stripTerminalControls } from './sanitize.mjs'

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Strip terminal controls, collapse whitespace to single spaces, and trim. */
export function cleanInline(value, fallback = '') {
  const clean = stripTerminalControls(String(value ?? ''), { preserveNewlines: false })
    .replace(/\s+/gu, ' ')
    .trim()
  return clean || fallback
}

/** Normalize a filesystem path for case-insensitive, trailing-slash-free comparison. */
export function normPath(p) {
  return String(p ?? '').replace(/[\\/]+$/u, '').toLowerCase()
}

/** First line of a possibly multi-line string, stripped of terminal controls and trimmed. */
export function firstLine(text) {
  return stripTerminalControls(text, { preserveNewlines: true }).split('\n')[0].trim()
}

/** Strip controls, collapse whitespace and cut to a maximum grapheme length with an ellipsis. */
export function clip(text, max) {
  const clean = stripTerminalControls(text, { preserveNewlines: false }).replace(/\s+/g, ' ').trim()
  if (!(max > 0)) return ''
  if (max === Infinity) return clean
  const limit = Math.floor(max)
  if (!(limit > 0)) return ''

  let head = ''
  let count = 0
  for (const { segment } of GRAPHEME_SEGMENTER.segment(clean)) {
    count += 1
    if (count <= limit - 1) {
      head += segment
    } else if (count > limit) {
      return head + '\u2026'
    }
  }
  return clean
}

/** Compact duration: 42ms, 1.2s, 3m04s, 1h12m. */
export function formatDuration(ms) {
  if (ms === null || ms === undefined || typeof ms === 'boolean') return '0ms'
  const n = Number(ms)
  if (!Number.isFinite(n)) return '0ms'
  const value = Math.max(0, Math.round(n))
  if (value < 1000) return value + 'ms'
  if (value < 59950) return (Math.round(value / 100) / 10).toFixed(1) + 's'
  const seconds = Math.round(value / 1000)
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm' + String(seconds % 60).padStart(2, '0') + 's'
  const minutes = Math.floor(seconds / 60)
  return Math.floor(minutes / 60) + 'h' + String(minutes % 60).padStart(2, '0') + 'm'
}

const firstCleanInline = (candidates, fallback = '') => {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue
    const clean = stripTerminalControls(candidate, { preserveNewlines: false })
      .replace(/\s+/g, ' ')
      .trim()
    if (clean) return clean
  }
  return fallback
}

const firstClipped = (candidates, max) => {
  for (const candidate of candidates) {
    const clipped = clip(candidate, max)
    if (clipped) return clipped
  }
  return ''
}

/** One-line description of a tool call: its name plus the most human field. */
export function toolSummary(data) {
  const raw = data?.arguments
  let args = raw
  if (typeof raw === 'string') {
    try { args = JSON.parse(raw) } catch { args = null }
  }
  const name = firstCleanInline([data?.name, data?.toolName], 'tool')
  // Order is "the most human field first": a description says what the call is
  // FOR, a command says how, a path/pattern says where. A real tool/ptc-dispatch
  // carries its arguments here, and read/write/grep use file_path/pattern rather
  // than path — without those two the nested call rendered as a bare tool name.
  const hint = args && typeof args === 'object'
    ? firstClipped([args.description, args.command, args.file_path, args.pattern, args.path, args.query], 80)
    : (typeof raw === 'string' ? clip(raw, 60) : '')
  return name + (hint ? ' · ' + hint : '')
}
