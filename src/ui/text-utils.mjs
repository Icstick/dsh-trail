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
