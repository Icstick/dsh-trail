// Strip ECMA-48 terminal control sequences and non-printable C0/DEL/C1 bytes
// from untrusted text before it reaches a terminal. Shared by one-shot and
// streaming callers so chunk boundaries never split an escape sequence apart.

const STATE_TEXT = 0
const STATE_ESC = 1
const STATE_ESC_NF = 2
const STATE_CSI = 3
const STATE_OSC = 4
const STATE_OSC_ESC = 5
const STATE_STRING = 6
const STATE_STRING_ESC = 7

/**
 * Create a streaming ECMA-48 control-sequence stripper.
 *
 * Sequences split across `push(chunk)` boundaries remain buffered in the state
 * machine up to `maxBuffer` code units; an unclosed sequence exceeding
 * `maxBuffer` is dropped and state resets to TEXT so it cannot swallow the
 * rest of the stream.
 */
export function createControlStripper(options) {
  const { preserveNewlines = true, maxBuffer = 4096 } =
    options && typeof options === 'object' ? options : {}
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
    const str = String(chunk)
    if (str.length === 0) return ''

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
          out += preserveNewlines ? '\n' : ' '
          continue
        }
        if (code === 0x09) {
          flushRun(i)
          out += preserveNewlines ? '  ' : ' '
          continue
        }
        if (code === 0x0d || code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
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
  const { preserveNewlines = false, maxBuffer = 4096 } =
    options && typeof options === 'object' ? options : {}
  const stripper = createControlStripper({ preserveNewlines, maxBuffer })
  const out = stripper.push(text)
  stripper.flush()
  return out
}
