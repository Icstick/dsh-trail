// OSC 52 puts text on the clipboard from inside the terminal: no dependency, no
// X11, and it works over ssh -- which is the point for a client like this one.

/** Terminals cap the payload; past this the sequence is likely dropped. */
export const MAX_OSC52_BYTES = 48 * 1024

/** The escape sequence itself, base64 of the UTF-8 text. */
export function osc52(text) {
  const body = Buffer.from(String(text ?? ''), 'utf8').toString('base64')
  return '\u001b]52;c;' + body + '\u0007'
}

/**
 * @returns {{ ok: true, bytes: number } | { ok: false, reason: string, bytes?: number }}
 */
export function copyText(text, { write, limit = MAX_OSC52_BYTES } = {}) {
  const value = String(text ?? '')
  const bytes = Buffer.byteLength(value, 'utf8')
  if (value.trim() === '') return { ok: false, reason: 'empty' }
  if (bytes > limit) return { ok: false, reason: 'too-long', bytes }
  const emit = write ?? (chunk => process.stdout.write(chunk))
  emit(osc52(value))
  return { ok: true, bytes }
}
