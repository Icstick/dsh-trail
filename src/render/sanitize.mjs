// Strip ECMA-48 terminal control sequences and non-printable C0/DEL/C1 bytes
// from untrusted text before it reaches a terminal, plus the Unicode
// bidirectional controls and line/paragraph separators that reorder displayed
// text without being visible. Shared by one-shot and streaming callers so chunk
// boundaries never split an escape sequence apart.

const STATE_TEXT = 0
const STATE_ESC = 1
const STATE_ESC_NF = 2
const STATE_CSI = 3
const STATE_OSC = 4
const STATE_OSC_ESC = 5
const STATE_STRING = 6
const STATE_STRING_ESC = 7

// Unicode code points that are invisible themselves but change the order (or
// hide the boundaries) of the characters around them. 'rm -rf ~/ \u202E;echo
// safe\u202C' renders as plausible-looking text while the bytes a shell sees
// keep their original order, so a terminal, a diff, and an approval summary can
// each show something different. There is exactly one order worth trusting, so
// these are dropped rather than neutralised in place.
//
// This is an explicit list on purpose, not the whole Cf category: U+200D ZWJ,
// U+FE0E/U+FE0F variation selectors and combining marks are NOT here because
// emoji and CJK rendering depend on them.
const BIDI_CONTROL_CODES = new Set([
  0x061c, // ARABIC LETTER MARK
  0x200e, // LEFT-TO-RIGHT MARK
  0x200f, // RIGHT-TO-LEFT MARK
  0x2028, // LINE SEPARATOR
  0x2029, // PARAGRAPH SEPARATOR
  0x202a, // LEFT-TO-RIGHT EMBEDDING
  0x202b, // RIGHT-TO-LEFT EMBEDDING
  0x202c, // POP DIRECTIONAL FORMATTING
  0x202d, // LEFT-TO-RIGHT OVERRIDE
  0x202e, // RIGHT-TO-LEFT OVERRIDE
  0x2066, // LEFT-TO-RIGHT ISOLATE
  0x2067, // RIGHT-TO-LEFT ISOLATE
  0x2068, // FIRST STRONG ISOLATE
  0x2069, // POP DIRECTIONAL ISOLATE
])

/** True for the bidi controls / line separators dropped from terminal text. */
function isBidiControlOrSeparator(code) {
  // Cheap range guard: everything outside U+061C..U+2069 skips the lookup.
  if (code < 0x061c || code > 0x2069) return false
  return BIDI_CONTROL_CODES.has(code)
}

/**
 * Which whitespace contract a sanitization call is under.
 *
 * - `transport` collapses every break to a single space: the text is on its way
 *   into a one-line field (a path, a name, a log prefix).
 * - `display` keeps `\n` and renders `\t` as two spaces, because a terminal
 *   draws a tab as a column jump and the caller wants the same grid.
 * - `archive` keeps `\n` AND `\t` verbatim. Anything that leaves the terminal —
 *   an exported Markdown file, `/copy`, `dsh-trail copy` — has to survive a
 *   round trip through an editor, and a Makefile or a Go source read back with
 *   four spaces where it had a tab is a different file.
 *
 * `preserveNewlines` is the pre-tier spelling and still works: true means
 * `display`, false means `transport`. A call site that knows it is exporting
 * should say `tier: 'archive'` outright.
 */
export const SANITIZE_TIERS = Object.freeze(['transport', 'display', 'archive'])

function resolveSanitizeTier(options, fallback) {
  if (!options || typeof options !== 'object') return fallback
  const t = options.tier
  if (t === 'transport' || t === 'display' || t === 'archive') return t
  if (typeof options.preserveNewlines === 'boolean') return options.preserveNewlines ? 'display' : 'transport'
  return fallback
}

/**
 * Fast-path predicate: true when `str` consists solely of characters that the
 * state machine passes through verbatim under `tier` (printable ASCII 0x20..0x7e,
 * plus `\n` for display/archive and `\t` for archive). Any C0/C1, ESC, `\r`,
 * DEL, or non-ASCII (including Bidi controls) returns false so the full
 * state machine handles it.
 */
function isCleanAsciiForTier(str, tier) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    if (code >= 0x20 && code <= 0x7e) continue
    if (code === 0x0a && tier !== 'transport') continue
    if (code === 0x09 && tier === 'archive') continue
    return false
  }
  return true
}

/**
 * Create a streaming ECMA-48 control-sequence stripper.
 *
 * Sequences split across `push(chunk)` boundaries remain buffered in the state
 * machine up to `maxBuffer` code units; an unclosed sequence exceeding
 * `maxBuffer` is dropped and state resets to TEXT so it cannot swallow the
 * rest of the stream.
 */
export function createControlStripper(options) {
  const { maxBuffer = 4096 } = options && typeof options === 'object' ? options : {}
  const tier = resolveSanitizeTier(options, 'display')
  const limit = Number.isInteger(maxBuffer) && maxBuffer > 0 ? maxBuffer : 4096
  let state = STATE_TEXT
  let seqLen = 0
  let dropNextLowSurrogate = false

  const reset = () => {
    state = STATE_TEXT
    seqLen = 0
    dropNextLowSurrogate = false
  }

  const push = chunk => {
    if (chunk === null || chunk === undefined) return ''
    const str = typeof chunk === 'string' ? chunk : String(chunk)
    if (str.length === 0) return ''
    if (state === STATE_TEXT && !dropNextLowSurrogate && isCleanAsciiForTier(str, tier)) {
      return str
    }

    let startIndex = 0
    if (dropNextLowSurrogate) {
      dropNextLowSurrogate = false
      if (state === STATE_TEXT) {
        const firstCode = str.charCodeAt(0)
        if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
          startIndex = 1
        }
      }
    }

    let out = ''
    let runStart = -1

    const flushRun = end => {
      if (runStart !== -1) {
        out += (runStart === 0 && end === str.length) ? str : str.slice(runStart, end)
        runStart = -1
      }
    }

    const advanceOrDrop = () => {
      seqLen += 1
      if (seqLen >= limit) reset()
    }

    const consumeStringChar = (code, index) => {
      const isUnpairedTrailHighSurrogate =
        code >= 0xd800 && code <= 0xdbff && index + 1 === str.length
      let nextIndex = index
      if (code >= 0xd800 && code <= 0xdbff && index + 1 < str.length) {
        const next = str.charCodeAt(index + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          nextIndex += 1
          seqLen += 1
        }
      }
      advanceOrDrop()
      if (state === STATE_TEXT && isUnpairedTrailHighSurrogate) {
        dropNextLowSurrogate = true
      }
      return nextIndex
    }

    for (let i = startIndex; i < str.length; i += 1) {
      const code = str.charCodeAt(i)

      if (state === STATE_TEXT) {
        if (code === 0x1b) {
          flushRun(i)
          state = STATE_ESC
          seqLen = 1
          if (seqLen >= limit) reset()
          continue
        }
        if (code === 0x9b) {
          flushRun(i)
          state = STATE_CSI
          seqLen = 1
          if (seqLen >= limit) reset()
          continue
        }
        if (code === 0x9d) {
          flushRun(i)
          state = STATE_OSC
          seqLen = 1
          if (seqLen >= limit) reset()
          continue
        }
        if (code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
          flushRun(i)
          state = STATE_STRING
          seqLen = 1
          if (seqLen >= limit) reset()
          continue
        }
        if (code === 0x0a) {
          flushRun(i)
          out += tier === 'transport' ? ' ' : '\n'
          continue
        }
        if (code === 0x09) {
          flushRun(i)
          out += tier === 'transport' ? ' ' : tier === 'archive' ? '\t' : '  '
          continue
        }
        if (
          code === 0x0d ||
          code < 0x20 ||
          code === 0x7f ||
          (code >= 0x80 && code <= 0x9f) ||
          isBidiControlOrSeparator(code)
        ) {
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
        } else if (code === 0x5d) {
          state = STATE_OSC
          advanceOrDrop()
        } else if (code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) {
          state = STATE_STRING
          advanceOrDrop()
        } else if (code >= 0x20 && code <= 0x2f) {
          state = STATE_ESC_NF
          advanceOrDrop()
        } else if (code >= 0x30 && code <= 0x7e) {
          reset()
        } else {
          reset()
          i -= 1
        }
        continue
      }

      if (state === STATE_ESC_NF) {
        if (code >= 0x20 && code <= 0x2f) {
          advanceOrDrop()
        } else if (code >= 0x30 && code <= 0x7e) {
          reset()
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
        } else {
          reset()
          i -= 1
        }
        continue
      }

      if (state === STATE_OSC) {
        if (code === 0x07 || code === 0x9c || code === 0x18 || code === 0x1a) {
          reset()
        } else if (code === 0x1b) {
          state = STATE_OSC_ESC
          advanceOrDrop()
        } else {
          i = consumeStringChar(code, i)
        }
        continue
      }

      if (state === STATE_OSC_ESC) {
        if (code === 0x5c || code === 0x07 || code === 0x9c || code === 0x18 || code === 0x1a) {
          reset()
        } else if (code === 0x1b) {
          advanceOrDrop()
        } else {
          state = STATE_OSC
          i = consumeStringChar(code, i)
        }
        continue
      }

      if (state === STATE_STRING) {
        if (code === 0x9c || code === 0x18 || code === 0x1a) {
          reset()
        } else if (code === 0x1b) {
          state = STATE_STRING_ESC
          advanceOrDrop()
        } else {
          i = consumeStringChar(code, i)
        }
        continue
      }

      if (state === STATE_STRING_ESC) {
        if (code === 0x5c || code === 0x9c || code === 0x18 || code === 0x1a) {
          reset()
        } else if (code === 0x1b) {
          advanceOrDrop()
        } else {
          state = STATE_STRING
          i = consumeStringChar(code, i)
        }
      }
    }

    flushRun(str.length)
    return out
  }

  const flush = () => {
    reset()
    return ''
  }

  return { push, flush }
}

/** One-shot sanitization for terminal text using the same ECMA-48 state machine. */
export function stripTerminalControls(text, options) {
  if (text === null || text === undefined) return ''
  const str = typeof text === 'string' ? text : String(text)
  if (str.length === 0) return ''
  const tier = resolveSanitizeTier(options, 'transport')
  if (isCleanAsciiForTier(str, tier)) return str
  const maxBuffer = options && typeof options === 'object' ? options.maxBuffer : 4096
  const stripper = createControlStripper({ tier, maxBuffer })
  const out = stripper.push(str)
  stripper.flush()
  return out
}
