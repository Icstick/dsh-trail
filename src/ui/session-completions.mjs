// Completion for the composer: `@` file/directory mentions (Host RPC `fileReferences/list`
// with local workspace fallback) and `/` commands.
import { completionFor } from './commands.mjs'
import {
  extractAtMention,
  isExplicitOsPath,
  listLocalFileCandidates,
  buildCompletionItemsFromCandidates,
} from './file-reference.mjs'

/** The `@token` at the end of the composer, or null when there is not one. */
export function trailingFileToken(input) {
  const match = /(^|\s)@([^\s@]*)$/u.exec(String(input ?? ''))
  if (!match) return null
  return { prefix: input.slice(0, match.index + match[1].length), raw: match[2] }
}

export function createCompletions(ui, opts = {}) {
  const {
    rpc = null,
    getSessionId = null,
    getCwd = null,
    getWorkspaces = null,
    onUpdate = null,
  } = opts ?? {}

  let reqCounter = 0

  const clampIndex = () => {
    if (!Number.isInteger(ui.completionIndex) || ui.completionIndex < 0 || ui.completionIndex >= ui.completions.length) {
      ui.completionIndex = 0
    }
  }

  const cursorPos = () => (typeof ui.cursor === 'number' && Number.isFinite(ui.cursor)
    ? ui.cursor
    : String(ui.input ?? '').length)

  const refresh = () => {
    const myReq = ++reqCounter
    const mention = extractAtMention(ui.input, cursorPos())
    if (mention) {
      const baseCwd = getCwd?.() || '.'
      const localCands = listLocalFileCandidates(mention.raw, baseCwd)
      ui.completions = buildCompletionItemsFromCandidates(localCands, mention)
      clampIndex()

      const sessionId = typeof getSessionId === 'function' ? getSessionId() : null
      if (typeof rpc === 'function' && sessionId && !isExplicitOsPath(mention.raw)) {
        Promise.resolve(rpc('fileReferences/list', { agentId: sessionId, query: mention.raw }))
          .then(remote => {
            if (myReq !== reqCounter) return
            if (!Array.isArray(remote)) return
            const nowMention = extractAtMention(ui.input, cursorPos())
            if (!nowMention || nowMention.raw !== mention.raw || nowMention.tokenStart !== mention.tokenStart) return
            const items = buildCompletionItemsFromCandidates(
              remote.map(item => ({
                path: String(item?.path ?? ''),
                kind: item?.kind === 'directory' ? 'directory' : 'file',
                osSep: '/',
              })),
              nowMention,
            )
            ui.completions = items
            clampIndex()
            onUpdate?.()
          })
          .catch(() => {})
      }
      return
    }

    const wsItems = typeof getWorkspaces === 'function' ? getWorkspaces() : undefined
    const sessionId = typeof getSessionId === 'function' ? getSessionId() : undefined
    const modelChoices = Array.isArray(ui?.modelChoices) ? ui.modelChoices : undefined
    ui.completions = completionFor(ui.input, { workspaces: wsItems, sessionId, modelChoices })
    clampIndex()
  }

  return { refresh, invalidate: () => { reqCounter++ } }
}
