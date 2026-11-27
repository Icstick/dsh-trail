// Running `serve` without a terminal attached to it.
//
// The point of the cache is that closing the terminal does not stop the recording,
// which only holds if the recorder is not a child of that terminal. So: one pid
// file, a detached spawn, and a check that the pid still belongs to a node process
// before anything is stopped.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export function pidFile(root) {
  return path.join(root, 'serve.pid')
}

/** The record written at start: pid, when, and which Sessions it follows. */
export function readPid(file) {
  let raw
  try { raw = fs.readFileSync(file, 'utf8') } catch { return null }
  try {
    const parsed = JSON.parse(raw)
    // A bare number parses as JSON too, so it has to be answered before the
    // object shape: it is what an older version might have left behind.
    if (Number.isInteger(parsed)) return parsed > 0 ? { pid: parsed, sessions: [] } : null
    return Number.isInteger(parsed?.pid) && parsed.pid > 0 ? parsed : null
  } catch {
    return null
  }
}

export function writePid(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(record))
}

export function clearPid(file) {
  try { fs.unlinkSync(file) } catch { /* already gone */ }
}

/**
 * One line describing what the OS thinks that pid is; '' when nothing is there.
 * On Windows this is tasklist's CSV row (a process name, no command line); on
 * Linux it is the command line, which is more than enough to tell a node process
 * from a reused pid.
 */
export function describeProcess(pid, { platform = process.platform, run = execFileSync } = {}) {
  try {
    if (platform === 'win32') {
      const out = String(run('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], { encoding: 'utf8' })).trim()
      if (!out || /No tasks/i.test(out)) return ''
      return out.split(',')[0].replace(/"/g, '')
    }
    // Same injection point as the Windows path: a test can answer without a
    // process existing, and production reads the real command line.
    return String(run('cat', ['/proc/' + pid + '/cmdline'], { encoding: 'utf8' })).replace(/\0/g, ' ').trim()
  } catch {
    return ''
  }
}

/**
 * Whether the pid still looks like the process we started. A reused pid is the
 * one way `--stop` could hit something innocent, so the answer has to come from
 * the OS rather than from the file we wrote ourselves.
 */
export function looksLikeServe(pid, options) {
  const text = describeProcess(pid, options)
  if (!text) return false
  if (!/node/i.test(text)) return false
  // Linux gives the whole command line, so it can be told apart from another
  // dsh-trail invocation (`list`, `open`, …) sharing the same binary. Windows'
  // tasklist only names the process, and then the process name is all there is.
  if (/\bserve\b/.test(text)) return true
  return !/main\.mjs/.test(text)
}
