// Slash commands router: dispatches to view, workspace, queue, and session handlers.
import { cleanInline } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipWithEllipsis, visibleWidth } from './width.mjs'
import { runViewCommand, extractCodeBlocks, extractEventCodeBlocks, extractStreamingCodeBlocks } from './cmd-view.mjs'
import { runWorkspace } from './cmd-workspace.mjs'
import { runQueue } from './cmd-queue.mjs'
import { runSessionCommand } from './cmd-session.mjs'

export { extractCodeBlocks, extractEventCodeBlocks, extractStreamingCodeBlocks }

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

/**
 * @returns {Promise<boolean>} true when the text was a command this module handled
 */
export async function runCommand(text, ctx) {
  const { exit } = ctx
  const subCtx = { ...ctx, formatNoteError, notifyNote }

  if (text === '/quit' || text === '/exit') { exit(); return true }
  if (text === '/home') {
    if (typeof ctx.goHome === 'function') ctx.goHome()
    else exit('home')
    return true
  }

  if (await runViewCommand(text, subCtx)) return true
  if (await runWorkspace(text, subCtx)) return true
  if (await runQueue(text, subCtx)) return true
  if (await runSessionCommand(text, subCtx)) return true
  return false
}
