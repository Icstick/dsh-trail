// OSC 52 puts text on the clipboard from inside the terminal: no dependency, no
// X11, and it works over ssh -- which is the point for a client like this one.
import { spawnSync } from 'node:child_process'
import process from 'node:process'

/** Terminals cap the payload; past this the sequence is likely dropped. */
export const MAX_OSC52_BYTES = 48 * 1024

function toText(text) {
  if (text === null || text === undefined) return ''
  if (typeof text === 'string') return text
  try { return String(text) } catch { return '' }
}

const STATE_TEXT = 0
const STATE_ESC = 1
const STATE_ESC_INT = 2
const STATE_CSI = 3
const STATE_STRING = 4
const STATE_ST_MAYBE = 5
const MAX_CONTROL_BUFFER = 4096

/**
 * Strip NUL, non-printable C0/DEL/C1 controls, and ECMA-48 escape sequences
 * while preserving `\t`, `\n`, and `\r` verbatim so copied code retains its
 * indentation and line endings.
 *
 * Escape/string-control buffering is capped at `MAX_CONTROL_BUFFER` (4096)
 * code units so an unterminated OSC/DCS sequence cannot swallow the rest of
 * the clipboard payload.
 */
function stripClipboardControls(text) {
  if (!text) return ''
  if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) return text

  let out = ''
  let runStart = -1
  let state = STATE_TEXT
  let seqLen = 0

  const reset = () => {
    state = STATE_TEXT
    seqLen = 0
  }

  const advanceOrDrop = () => {
    seqLen += 1
    if (seqLen >= MAX_CONTROL_BUFFER) reset()
  }

  const consumeStringChar = (code, index) => {
    let nextIndex = index
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        nextIndex += 1
        seqLen += 1
      }
    }
    advanceOrDrop()
    return nextIndex
  }

  const flushRun = end => {
    if (runStart !== -1) {
      out += text.slice(runStart, end)
      runStart = -1
    }
  }

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)

    if (state === STATE_TEXT) {
      if (code === 0x1b) {
        flushRun(i)
        state = STATE_ESC
        seqLen = 1
        continue
      }
      if (code === 0x9b) {
        flushRun(i)
        state = STATE_CSI
        seqLen = 1
        continue
      }
      if (code === 0x90 || code === 0x98 || code === 0x9d || code === 0x9e || code === 0x9f) {
        flushRun(i)
        state = STATE_STRING
        seqLen = 1
        continue
      }
      if (code === 0x09 || code === 0x0a || code === 0x0d) {
        if (runStart === -1) runStart = i
        continue
      }
      if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
        flushRun(i)
        continue
      }
      if (runStart === -1) runStart = i
      continue
    }

    if (state === STATE_ESC) {
      if (code === 0x5b) {
        state = STATE_CSI
        advanceOrDrop()
      } else if (code === 0x5d || code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) {
        state = STATE_STRING
        advanceOrDrop()
      } else if (code >= 0x20 && code <= 0x2f) {
        state = STATE_ESC_INT
        advanceOrDrop()
      } else if (code >= 0x30 && code <= 0x7e) {
        reset()
      } else if (code === 0x1b) {
        seqLen = 1
      } else {
        reset()
        i -= 1
      }
      continue
    }

    if (state === STATE_ESC_INT) {
      if (code >= 0x20 && code <= 0x2f) {
        advanceOrDrop()
      } else if (code >= 0x30 && code <= 0x7e) {
        reset()
      } else if (code === 0x1b) {
        state = STATE_ESC
        seqLen = 1
      } else {
        reset()
        i -= 1
      }
      continue
    }

    if (state === STATE_CSI) {
      if (code >= 0x20 && code <= 0x3f) {
        advanceOrDrop()
      } else if (code >= 0x40 && code <= 0x7e) {
        reset()
      } else if (code === 0x1b) {
        state = STATE_ESC
        seqLen = 1
      } else {
        reset()
        i -= 1
      }
      continue
    }

    if (state === STATE_STRING) {
      if (code === 0x07 || code === 0x9c || code === 0x18 || code === 0x1a) {
        reset()
      } else if (code === 0x1b) {
        state = STATE_ST_MAYBE
        advanceOrDrop()
      } else {
        i = consumeStringChar(code, i)
      }
      continue
    }

    if (state === STATE_ST_MAYBE) {
      if (code === 0x5c || code === 0x07 || code === 0x9c || code === 0x18 || code === 0x1a) {
        reset()
      } else if (code === 0x1b) {
        advanceOrDrop()
      } else {
        state = STATE_STRING
        i = consumeStringChar(code, i)
      }
    }
  }

  flushRun(text.length)
  return out
}

/** The escape sequence itself, base64 of the UTF-8 text. */
export function osc52(text) {
  const body = Buffer.from(toText(text), 'utf8').toString('base64')
  return '\u001b]52;c;' + body + '\u0007'
}

/**
 * @returns {{ ok: true, bytes: number } | { ok: false, reason: string, bytes?: number }}
 */
export function copyText(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const maxBytes = typeof opts.limit === 'number' && Number.isFinite(opts.limit)
    ? Math.max(0, opts.limit)
    : MAX_OSC52_BYTES
  const value = stripClipboardControls(toText(text))
  if (value.trim() === '') return { ok: false, reason: 'empty' }
  const bytes = Buffer.byteLength(value, 'utf8')
  if (bytes > maxBytes) return { ok: false, reason: 'too-long', bytes }
  if (opts.write !== undefined && typeof opts.write !== 'function') {
    return { ok: false, reason: 'write-failed' }
  }
  const emit = opts.write ?? (chunk => process.stdout.write(chunk))
  try {
    emit(osc52(value))
  } catch {
    return { ok: false, reason: 'write-failed' }
  }
  return { ok: true, bytes }
}

const defaultRunClipboard = (cmd, args, input) => spawnSync(cmd, args, {
  input,
  encoding: 'utf8',
  stdio: ['pipe', 'ignore', 'ignore'],
  windowsHide: true,
  timeout: 4000,
})

const systemClipboardCandidates = (platform, env) => {
  if (platform === 'win32') {
    const psScript = '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $t = [Console]::In.ReadToEnd(); Set-Clipboard -Value $t'
    return [
      ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript]],
      ['pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript]],
    ]
  }
  if (platform === 'darwin') {
    return [['pbcopy', []]]
  }
  if (env?.WAYLAND_DISPLAY) {
    return [
      ['wl-copy', []],
      ['xclip', ['-selection', 'clipboard']],
      ['xsel', ['--clipboard', '--input']],
    ]
  }
  return [
    ['xclip', ['-selection', 'clipboard']],
    ['xsel', ['--clipboard', '--input']],
    ['wl-copy', []],
  ]
}

/**
 * Copy text using the host OS native clipboard tool (Windows PowerShell UTF-8,
 * macOS pbcopy, Linux wl-copy/xclip/xsel).
 * @returns {{ ok: true, bytes: number, channel: 'system', tool: string } | { ok: false, reason: string, bytes?: number }}
 */
export function copySystemClipboard(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const value = stripClipboardControls(toText(text))
  if (value.trim() === '') return { ok: false, reason: 'empty' }
  const bytes = Buffer.byteLength(value, 'utf8')
  const run = typeof opts.exec === 'function'
    ? opts.exec
    : (typeof opts.runClipboard === 'function' ? opts.runClipboard : defaultRunClipboard)
  const platform = opts.platform ?? process.platform
  const env = opts.env ?? process.env
  const candidates = systemClipboardCandidates(platform, env)

  for (const [cmd, args] of candidates) {
    try {
      const res = run(cmd, args, value)
      if (res && !res.error && res.status === 0) {
        return { ok: true, bytes, channel: 'system', tool: cmd }
      }
    } catch {
      // Try next clipboard backend
    }
  }
  return { ok: false, reason: 'unavailable', bytes }
}

/**
 * Copy via OSC52 when available and within byte limit, falling back to native
 * system clipboard on overload, write failure, or explicit OSC52 unavailability.
 */
export function copyWithFallback(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const value = stripClipboardControls(toText(text))
  if (value.trim() === '') return { ok: false, reason: 'empty' }

  const allowOsc52 = opts.osc52Available !== undefined
    ? Boolean(opts.osc52Available)
    : (typeof opts.write === 'function' || opts.stream?.isTTY !== false)

  // The escape sequence belongs on the caller's stream, not on process.stdout: a
  // view opened with its own stream would otherwise spray it into the wrong tty.
  const write = typeof opts.write === 'function'
    ? opts.write
    : (opts.stream && typeof opts.stream.write === 'function' ? chunk => opts.stream.write(chunk) : undefined)

  let osc = null
  if (allowOsc52) {
    osc = copyText(text, { write, limit: opts.limit })
    if (osc.ok) return { ok: true, bytes: osc.bytes, channel: 'osc52' }
    if (osc.reason === 'empty') return { ok: false, reason: 'empty' }
  }

  const sys = copySystemClipboard(text, opts)
  if (sys.ok) return { ok: true, bytes: sys.bytes, channel: 'system', tool: sys.tool }
  if (osc?.reason === 'too-long') {
    return { ok: false, reason: 'too-long', bytes: osc.bytes, channel: 'none' }
  }
  return {
    ok: false,
    reason: sys.reason ?? osc?.reason ?? 'write-failed',
    bytes: sys.bytes ?? osc?.bytes,
    channel: 'none',
  }
}
