// Completion for the composer: `@` paths and `/` commands. The view only asks
// for a refresh; what belongs in the list lives here.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { completionFor } from './commands.mjs'

export function createCompletions(ui) {
  /** `@` paths: list the current directory (and its subdirectories) matching the tail. */
  const fileCompletions = raw => {
    const expanded = raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : raw
    const dir = expanded.endsWith('/') || expanded.endsWith('\\') || expanded === '' ? (expanded || '.') : path.dirname(expanded)
    const stem = expanded.endsWith('/') || expanded.endsWith('\\') || expanded === '' ? '' : path.basename(expanded)
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.name.toLowerCase().startsWith(stem.toLowerCase()))
        .slice(0, 12)
        .map(entry => {
          const joined = path.join(dir, entry.name)
          const shown = joined.startsWith(os.homedir()) ? '~' + joined.slice(os.homedir().length) : joined
          return {
            text: entry.name + (entry.isDirectory() ? '/' : ''),
            description: entry.isDirectory() ? '目录' : '文件',
            replace: '@' + shown + (entry.isDirectory() ? path.sep : ' '),
          }
        })
    } catch { return [] }
  }

  const refresh = () => {
    if (ui.input.startsWith('@')) {
      ui.completionsKind = 'file'
      ui.completions = fileCompletions(ui.input.slice(1))
      if (ui.completionIndex >= ui.completions.length) ui.completionIndex = 0
      return
    }
    ui.completionsKind = 'command'
    ui.completions = completionFor(ui.input)
    if (ui.completionIndex >= ui.completions.length) ui.completionIndex = 0
  }

  return { refresh }
}
