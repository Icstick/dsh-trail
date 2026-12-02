// Asking the terminal about itself.
//
// The only question worth the round trip is the background colour: with an answer,
// `theme = "auto"` can pick a light or dark preset instead of guessing. The query
// is a write, the answer arrives on stdin, and anything the user typed while we
// waited has to be handed back — losing keystrokes to a colour probe would be a
// poor trade.

export const BACKGROUND_QUERY = '\x1b]11;?\x07'

const REPLY_RE = /\x1b\]11;rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/iu
const COMPLETE_OSC_RE = /\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/gu
const PARTIAL_TRAILING_OSC_RE = /\x1b\][^\x07\x1b\x9c]*\x1b?$/u

/** Scrub complete or truncated trailing OSC sequences so a probe reply never leaks into input. */
export function stripStrayOsc(text) {
  if (!text) return ''
  return String(text).replace(COMPLETE_OSC_RE, '').replace(PARTIAL_TRAILING_OSC_RE, '')
}

const channel = (hex, digits) => {
  const value = parseInt(hex, 16)
  // xterm reports 1-4 hex digits; 4-digit values are 16-bit.
  return digits === 4 ? value / 0xffff : (digits === 1 ? value / 0x0f : value / 255)
}

/** Relative luminance of an sRGB triple in 0..1 (no gamma, close enough for a theme pick). */
export function srgbLuminance(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * Find a background reply inside a buffer.
 * @returns {{kind: 'dark'|'light', index: number, length: number} | null}
 */
export function parseBackgroundReply(buffer) {
  const match = REPLY_RE.exec(String(buffer ?? ''))
  if (!match) return null
  const [, rh, gh, bh] = match
  const digits = Math.max(rh.length, gh.length, bh.length)
  const luminance = srgbLuminance(
    channel(rh, digits),
    channel(gh, digits),
    channel(bh, digits),
  )
  return { kind: luminance > 0.45 ? 'light' : 'dark', index: match.index, length: match[0].length }
}

/**
 * Ask the terminal for its background colour and wait, briefly, for an answer.
 * Bytes that are not the reply are returned so the caller can replay them.
 *
 * @returns {Promise<{kind: 'dark'|'light'|null, leftover: string}>}
 */
export function detectTerminalBackground(input, stream, { timeoutMs = 120 } = {}) {
  if (!input || typeof input.on !== 'function' || input.isTTY !== true) {
    return Promise.resolve({ kind: null, leftover: '' })
  }
  return new Promise(resolve => {
    let buffer = ''
    let done = false
    const finish = result => {
      if (done) return
      done = true
      clearTimeout(timer)
      input.off?.('data', onData)
      resolve({ kind: result.kind, leftover: stripStrayOsc(result.leftover) })
    }
    const onData = chunk => {
      buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '')
      const found = parseBackgroundReply(buffer)
      if (!found) return
      const leftover = buffer.slice(0, found.index) + buffer.slice(found.index + found.length)
      finish({ kind: found.kind, leftover })
    }
    // Not unref'd on purpose: the caller awaits this promise, and an unref'd
    // timer lets the event loop drain first — the promise then never settles.
    // The wait is bounded by timeoutMs and cleared on finish, so it costs nothing.
    const timer = setTimeout(() => finish({ kind: null, leftover: buffer }), timeoutMs)
    try { input.setRawMode?.(true) } catch {}
    input.on('data', onData)
    try { stream.write(BACKGROUND_QUERY) } catch { finish({ kind: null, leftover: buffer }) }
  })
}
