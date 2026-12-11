// Suspend-safe external editor ($VISUAL / $EDITOR) launcher for composing
// long Markdown prompts without shell interpolation.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { withSuspendedScreen } from './raw-screen.mjs'

/**
 * Tokenize an editor command string (e.g. `"C:\\Program Files\\Code\\code.exe" --wait`)
 * respecting single and double quotes without invoking a shell.
 * @returns {{ cmd: string, args: string[] }}
 */
export function parseEditorCommand(rawCommand) {
  const input = String(rawCommand ?? '').replace(/\0/gu, '').trim()
  if (!input) return { cmd: '', args: [] }

  const tokens = []
  let current = ''
  let hasToken = false
  let quote = null // null | "'" | '"'

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]

    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        current += ch
      }
      continue
    }

    if (quote === '"') {
      if (ch === '\\' && input[i + 1] === '"') {
        current += '"'
        i += 1
      } else if (ch === '"') {
        quote = null
      } else {
        current += ch
      }
      continue
    }

    if (/\s/u.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }

    hasToken = true
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '\\') {
      const next = input[i + 1]
      if (next !== undefined && (/\s/u.test(next) || next === '"' || next === "'")) {
        current += next
        i += 1
      } else {
        current += ch
      }
      continue
    }
    current += ch
  }

  if (hasToken) tokens.push(current)
  const [cmd = '', ...args] = tokens
  return { cmd, args }
}

/**
 * Write `initialText` to a private temp `.md` file (`0o600`), suspend raw TUI
 * mode, launch `$VISUAL` / `$EDITOR`, sanitize the edited result under the
 * `archive` tier, and always clean up the temp file.
 */
export async function openExternalEditor({
  initialText = '',
  env = process.env,
  platform = process.platform,
  spawnSyncImpl = spawnSync,
  fsImpl = fs,
  tmpDir = os.tmpdir(),
  stdin = process.stdin,
  screen = null,
  onResize = undefined,
} = {}) {
  const fallbackCmd = platform === 'win32' ? 'notepad' : 'vi'
  const rawCommand = String(env?.VISUAL ?? '').trim() || String(env?.EDITOR ?? '').trim() || fallbackCmd
  const parsed = parseEditorCommand(rawCommand)
  const cmd = parsed.cmd || fallbackCmd
  const args = parsed.cmd ? parsed.args : []

  const rawInitial = String(initialText ?? '')
  const normalizedInitial = stripTerminalControls(
    rawInitial.replace(/\r\n/gu, '\n'),
    { tier: 'archive' },
  )

  const dir = tmpDir || os.tmpdir()
  const tmpFile = path.join(dir, `dsh-trail-prompt-${randomUUID()}.md`)

  try {
    try {
      fsImpl.writeFileSync(tmpFile, rawInitial, { encoding: 'utf8', mode: 0o600 })
    } catch (error) {
      return { ok: false, reason: 'write-error', error }
    }

    let spawnRes = null
    let spawnErr = null
    await withSuspendedScreen({ stdin, screen, onResize }, async () => {
      try {
        spawnRes = spawnSyncImpl(cmd, [...args, tmpFile], { stdio: 'inherit' })
      } catch (error) {
        spawnErr = error
      }
    })

    if (spawnErr) {
      return { ok: false, reason: 'spawn-error', error: spawnErr }
    }
    if (spawnRes?.error) {
      return { ok: false, reason: 'spawn-error', error: spawnRes.error }
    }
    if (!spawnRes || spawnRes.status !== 0) {
      const status = spawnRes?.status ?? null
      return {
        ok: false,
        reason: 'non-zero-exit',
        status,
        error: new Error(`Editor exited with status ${status ?? 'unknown'}`),
      }
    }

    let editedRaw = ''
    try {
      editedRaw = fsImpl.readFileSync(tmpFile, 'utf8')
    } catch (error) {
      return { ok: false, reason: 'read-error', error }
    }

    const text = stripTerminalControls(
      String(editedRaw ?? '').replace(/\r\n/gu, '\n'),
      { tier: 'archive' },
    )
    return {
      ok: true,
      text,
      changed: text !== normalizedInitial,
    }
  } finally {
    try {
      fsImpl.unlinkSync(tmpFile)
    } catch {}
  }
}
