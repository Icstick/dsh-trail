// Shared command note formatting and toast/legacy-note dispatch helpers.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { clipWithEllipsis, visibleWidth } from './width.mjs'

/**
 * Strip terminal controls from an error message, prefix it, and clip to `maxCols`
 * display columns (CJK-aware).
 */
export function formatNoteError(prefix, error, maxCols = 60) {
  const raw = error instanceof Error ? error.message : (error?.message ?? error ?? '')
  const cleanPrefix = stripTerminalControls(String(prefix ?? ''), { preserveNewlines: false })
    .replace(/\s+/gu, ' ')
    .trimStart()
  const cleanMsg = cleanInline(raw)
  if (!Number.isFinite(maxCols) || maxCols <= 0) return cleanPrefix + cleanMsg
  const budget = maxCols - visibleWidth(cleanPrefix)
  if (budget <= 0) return clipWithEllipsis(cleanPrefix + cleanMsg, maxCols)
  return cleanPrefix + (cleanMsg ? clipWithEllipsis(cleanMsg, budget) : '')
}

/**
 * Dispatch a sanitized single-line status note to `ctx.toast.show` when present,
 * falling back to `ctx.extra.note` + `ctx.noteTimer()` for headless/legacy callers.
 */
export function notifyNote(ctx, message, { level = 'info', durationMs } = {}) {
  const clean = cleanInline(message)
  if (typeof ctx?.toast?.show === 'function') {
    const opts = { level, paneIndex: ctx.paneIndex ?? null }
    if (durationMs !== undefined) opts.durationMs = durationMs
    ctx.toast.show(clean, opts)
    return clean
  }
  if (ctx?.extra) ctx.extra.note = clean
  ctx?.noteTimer?.()
  return clean
}
