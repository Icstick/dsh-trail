// Slash commands router: dispatches to view, workspace, queue, and session handlers.
import { formatNoteError, notifyNote } from './cmd-helpers.mjs'
import { extractCodeBlocks, extractEventCodeBlocks, extractStreamingCodeBlocks } from '../render/code-blocks.mjs'
import { runViewCommand } from './cmd-view.mjs'
import { runCodeChangesCommand } from './cmd-code-changes.mjs'
import { runWorkspace } from './cmd-workspace.mjs'
import { runQueue } from './cmd-queue.mjs'
import { runSessionCommand } from './cmd-session.mjs'
import { runSidebar } from './cmd-sidebar.mjs'

export {
  formatNoteError,
  notifyNote,
  extractCodeBlocks,
  extractEventCodeBlocks,
  extractStreamingCodeBlocks,
}

/**
 * @returns {Promise<boolean>} true when the text was a command this module handled
 */
export async function runCommand(text, ctx) {
  const { exit } = ctx

  if (text === '/quit' || text === '/exit') { exit(); return true }
  if (text === '/home') {
    if (typeof ctx.goHome === 'function') ctx.goHome()
    else exit('home')
    return true
  }

  if (await runViewCommand(text, ctx)) return true
  if (await runCodeChangesCommand(text, ctx)) return true
  if (await runSidebar(text, ctx)) return true
  if (await runWorkspace(text, ctx)) return true
  if (await runQueue(text, ctx)) return true
  if (await runSessionCommand(text, ctx)) return true
  return false
}
