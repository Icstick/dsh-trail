// Completion popup layer (priority 40): Tab LCP/chaining, Shift+Tab cycling, Enter/Esc.
import { normalizeKey } from './keymap.mjs'
import { completionLines } from './view.mjs'
import { applyCompletion, longestCommonPrefix } from './commands.mjs'

export function createCompletionLayer({ ui, refreshCompletions, requestRedraw, submit }) {
  return {
    id: 'completion',
    priority: 40,
    lines: layerCtx => completionLines(ui, layerCtx),
    handleKey: rawKey => {
      if (!Array.isArray(ui.completions) || ui.completions.length === 0) return false
      const key = normalizeKey(rawKey)
      const size = ui.completions.length

      if (key === '\u001b[A' || key === '\u001b[B') {
        const step = key === '\u001b[A' ? -1 : 1
        const cur = Number.isInteger(ui.completionIndex) ? ui.completionIndex : 0
        ui.completionIndex = ((cur + step) % size + size) % size
        requestRedraw()
        return true
      }

      if (key === '\t' || key === '\u001b[Z') {
        const cur = Number.isInteger(ui.completionIndex) && ui.completionIndex >= 0 && ui.completionIndex < size
          ? ui.completionIndex
          : 0
        if (key === '\u001b[Z') {
          ui.completionIndex = ((cur - 1) % size + size) % size
          requestRedraw()
          return true
        }
        const picked = ui.completions[cur]
        if (picked) {
          if (size > 1 && picked.source !== 'at') {
            const lcp = longestCommonPrefix(ui.completions.map(c => c.replace))
            if (lcp.length > ui.input.length) {
              ui.input = lcp
              ui.cursor = lcp.length
              refreshCompletions()
              requestRedraw()
              return true
            }
          }
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = typeof picked.nextCursor === 'number' ? picked.nextCursor : next.length
          if (picked.source === 'at' && picked.kind === 'directory') {
            refreshCompletions()
          } else if (picked.source === 'at') {
            ui.completions = []
            ui.completionIndex = 0
          } else if (next.endsWith(' ')) {
            refreshCompletions()
          } else {
            ui.completions = []
            ui.completionIndex = 0
          }
        }
        requestRedraw()
        return true
      }

      if (key === '\r' || key === '\n') {
        const cur = Number.isInteger(ui.completionIndex) && ui.completionIndex >= 0 && ui.completionIndex < size
          ? ui.completionIndex
          : 0
        const picked = ui.completions[cur]
        if (picked?.source === 'at') {
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = typeof picked.nextCursor === 'number' ? picked.nextCursor : next.length
          if (picked.kind === 'directory') {
            refreshCompletions()
          } else {
            ui.completions = []
            ui.completionIndex = 0
          }
          requestRedraw()
          return true
        }
        if (picked) {
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = next.length
        }
        ui.completions = []
        ui.completionIndex = 0
        void submit()
        return true
      }

      if (key === '\u001b') {
        ui.completions = []
        ui.completionIndex = 0
        requestRedraw()
        return true
      }

      return false
    },
  }
}
