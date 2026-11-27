// Completion for the composer: `@` paths and `/` commands. The view only asks
// for a refresh; what belongs in the list lives here.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { completionFor } from './commands.mjs'

/** The `@token` at the end of the composer, or null when there is not one. */
export function trailingFileToken(input) {
  const match = /(^|\s)@([^\s@]*)$/u.exec(String(input ?? ''))
  if (!match) return null
  return { prefix: input.slice(0, match.index + match[1].length), raw: match[2] }
}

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
    // An @ token completes wherever it is, not only at the start of the line:
    // "看一下 @src/ma" is the way people actually reference a file.
    const token = trailingFileToken(ui.input)
    if (token) {
      ui.completionsKind = 'file'
      ui.completions = fileCompletions(token.raw).map(item => ({ ...item, replace: token.prefix + item.replace }))
      if (ui.completionIndex >= ui.completions.length) ui.completionIndex = 0
      return
    }
    ui.completionsKind = 'command'
    ui.completions = completionFor(ui.input)
    if (ui.completionIndex >= ui.completions.length) ui.completionIndex = 0
  }

  return { refresh }
}
