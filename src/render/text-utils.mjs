// Small text helpers shared by the renderers.

/** First line of a possibly multi-line string, trimmed. */
export function firstLine(text) {
  return String(text ?? '').split('\n')[0].trim()
}

/** Collapse whitespace and cut to a maximum length with an ellipsis. */
export function clip(text, max) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max - 1) + '\u2026' : flat
}

/** Compact duration: 42ms, 1.2s, 3m04s, 1h12m. */
export function formatDuration(ms) {
  const value = Math.max(0, Math.round(ms ?? 0))
  if (value < 1000) return value + 'ms'
  if (value < 60000) return (Math.round(value / 100) / 10).toFixed(1) + 's'
  const seconds = Math.round(value / 1000)
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm' + String(seconds % 60).padStart(2, '0') + 's'
  const minutes = Math.floor(seconds / 60)
  return Math.floor(minutes / 60) + 'h' + String(minutes % 60).padStart(2, '0') + 'm'
}

/** One-line description of a tool call: its name plus the most human field. */
export function toolSummary(data) {
  const raw = data?.arguments
  let args = raw
  if (typeof raw === 'string') {
    try { args = JSON.parse(raw) } catch { args = null }
  }
  const name = data?.name ?? data?.toolName ?? 'tool'
  const hint = args && typeof args === 'object'
    ? (args.description ?? args.command ?? args.path ?? args.query ?? '')
    : (typeof raw === 'string' ? clip(raw, 60) : '')
  return name + (hint ? ' · ' + clip(hint, 80) : '')
}
