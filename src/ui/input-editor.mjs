// Shared grapheme-aware line/multiline editing primitives and terminal
// escape/paste-watchdog framing state machine used by Home, Picker, Bottom,
// ListLayer, and SessionKeys.
import { createControlStripper } from '../render/sanitize.mjs'
import { segmentGraphemes, graphemeWidth } from './width.mjs'
import { tokenizeKeys } from './keymap.mjs'

export const PASTE_START = '\u001b[200~'
export const PASTE_END = '\u001b[201~'
export const PASTE_TIMEOUT_MS = 1000

const PASTE_START_PREFIXES = ['\u001b[', '\u001b[2', '\u001b[20', '\u001b[200']
const PASTE_END_PREFIXES = ['\u001b', '\u001b[', '\u001b[2', '\u001b[20', '\u001b[201']
const INCOMPLETE_CSI_OR_SS3_RE = /(?:\x1b\[[0-9:;<=>?]*[ -/]*|\x1bO)$/u
const MAX_CTRL_CARRY = 4096

// Bytes that begin an ECMA-48 sequence after ESC. An ESC followed by one of these
// is part of an escape sequence (CSI, SS3, OSC, DCS, SOS, PM, APC), not an Esc key.
const ESC_SEQUENCE_INTRODUCERS = new Set([0x5b, 0x4f, 0x5d, 0x50, 0x58, 0x5e, 0x5f])

/** True when `key` is a printable single keystroke (not C0/DEL/C1 control). */
export const isPrintable = key => {
  if (typeof key !== 'string' || key.length === 0) return false
  const code = key.codePointAt(0)
  if (code === undefined || code < 0x20 || code === 0x7f) return false
  if (code >= 0x80 && code <= 0x9f) return false
  return true
}

/** Return sorted UTF-16 code-unit offsets marking grapheme cluster boundaries. */
export const graphemeBounds = text => {
  const bounds = [0]
  let offset = 0
  for (const seg of segmentGraphemes(text)) {
    offset += seg.length
    bounds.push(offset)
  }
  return bounds
}

/** Clamp a cursor offset onto the nearest valid grapheme boundary at or before `pos`. */
export const clampCursor = (pos, text) => {
  const len = text.length
  if (!Number.isFinite(pos)) return len
  const clamped = Math.max(0, Math.min(len, Math.floor(pos)))
  const bounds = graphemeBounds(text)
  let best = 0
  for (const b of bounds) {
    if (b <= clamped) best = b
    else break
  }
  return best
}

/** Offset of the grapheme boundary immediately preceding `pos`. */
export const prevGrapheme = (text, pos) => {
  let prev = 0
  for (const b of graphemeBounds(text)) {
    if (b < pos) prev = b
    else break
  }
  return prev
}

/** Offset of the grapheme boundary immediately following `pos`. */
export const nextGrapheme = (text, pos) => {
  for (const b of graphemeBounds(text)) {
    if (b > pos) return b
  }
  return text.length
}

/** Offset of the start of the logical line containing `pos`. */
export const lineStart = (text, pos) => {
  if (pos <= 0) return 0
  const idx = text.lastIndexOf('\n', pos - 1)
  return idx === -1 ? 0 : idx + 1
}

/** Offset of the end of the logical line containing `pos`. */
export const lineEnd = (text, pos) => {
  const idx = text.indexOf('\n', pos)
  return idx === -1 ? text.length : idx
}

/** Offset of the start of the previous word (stopping at newline boundaries). */
export const prevWordStart = (text, pos) => {
  if (pos <= 0) return 0
  const segs = segmentGraphemes(text.slice(0, pos))
  let i = segs.length
  if (i > 0 && segs[i - 1] === '\n') {
    i -= 1
  } else {
    while (i > 0 && (segs[i - 1] === ' ' || segs[i - 1] === '\t')) i -= 1
    while (i > 0 && segs[i - 1] !== ' ' && segs[i - 1] !== '\t' && segs[i - 1] !== '\n') i -= 1
  }
  let offset = 0
  for (let k = 0; k < i; k += 1) offset += segs[k].length
  return offset
}

/** Horizontal sliding window slice around `cursorPos` inside `innerWidth` columns. */
export const windowSlice = (text, cursorPos, innerWidth, prevViewStartSeg = 0) => {
  if (!text) return { shown: '', cursorCols: 0, viewStartSeg: 0 }
  const segs = segmentGraphemes(text)
  const widths = segs.map(s => graphemeWidth(s, 0))
  let offset = 0
  let cursorSeg = 0
  for (let i = 0; i < segs.length; i += 1) {
    if (offset >= cursorPos) break
    offset += segs[i].length
    cursorSeg = i + 1
  }
  const totalWidth = widths.reduce((a, b) => a + b, 0)
  if (totalWidth <= innerWidth) {
    let cols = 0
    for (let i = 0; i < cursorSeg; i += 1) cols += widths[i]
    return { shown: text, cursorCols: cols, viewStartSeg: 0 }
  }
  if (innerWidth <= 1) {
    return { shown: innerWidth === 1 ? '\u2026' : '', cursorCols: 0, viewStartSeg: cursorSeg }
  }

  let viewStart = Math.max(0, Math.min(prevViewStartSeg, cursorSeg))
  if (viewStart > 0 && cursorSeg <= viewStart) {
    viewStart = Math.max(0, cursorSeg - 1)
  }

  const widthRange = (a, b) => {
    let w = 0
    for (let i = a; i < b; i += 1) w += widths[i]
    return w
  }

  while (viewStart < cursorSeg) {
    const leftEll = viewStart > 0 ? 1 : 0
    const rightReserve = cursorSeg < segs.length ? 1 : 0
    if (leftEll + widthRange(viewStart, cursorSeg) + rightReserve <= innerWidth) break
    viewStart += 1
  }

  const computeWinEnd = vs => {
    const leftEll = vs > 0 ? 1 : 0
    let used = leftEll
    let end = vs
    while (end < segs.length) {
      const gw = widths[end]
      const needRight = end + 1 < segs.length ? 1 : 0
      if (used + gw + needRight > innerWidth) break
      used += gw
      end += 1
    }
    return end
  }

  let winEnd = computeWinEnd(viewStart)
  while (winEnd === segs.length && viewStart > 0) {
    const candidate = viewStart - 1
    const leftEll = candidate > 0 ? 1 : 0
    if (leftEll + widthRange(candidate, segs.length) <= innerWidth) {
      viewStart = candidate
    } else {
      break
    }
  }
  winEnd = computeWinEnd(viewStart)

  const prefix = viewStart > 0 ? '\u2026' : ''
  const suffix = winEnd < segs.length ? '\u2026' : ''
  const shown = prefix + segs.slice(viewStart, winEnd).join('') + suffix
  const cursorCols = (prefix ? 1 : 0) + widthRange(viewStart, Math.min(cursorSeg, winEnd))
  return { shown, cursorCols, viewStartSeg: viewStart }
}

/**
 * Apply one readline/cursor editing key to `{ text, cursor }` without mutating inputs.
 * Returns `{ matched, changed, moved, text, cursor, resetViewStart? }`.
 */
export function editLineKey(rawText, rawCursor, key, {
  multiline = false,
  emptyHomeEndPassesThrough = false,
} = {}) {
  const text = String(rawText ?? '')
  const cur = clampCursor(rawCursor, text)
  const result = (moved = false, changed = false, nextText = text, nextCursor = cur, resetViewStart = false) => ({
    matched: true,
    changed,
    moved,
    text: nextText,
    cursor: nextCursor,
    resetViewStart,
  })

  if (key === '\u001b[D') {
    const prev = prevGrapheme(text, cur)
    return prev !== cur ? result(true, false, text, prev) : result()
  }
  if (key === '\u001b[C') {
    const next = nextGrapheme(text, cur)
    return next !== cur ? result(true, false, text, next) : result()
  }
  if (key === '\u001b[H' || key === '\u0001') {
    if (emptyHomeEndPassesThrough && key === '\u001b[H' && text.length === 0) {
      return { matched: false, changed: false, moved: false, text, cursor: cur, resetViewStart: false }
    }
    const start = multiline ? lineStart(text, cur) : 0
    return start !== cur ? result(true, false, text, start, start === 0) : result()
  }
  if (key === '\u001b[F' || key === '\u0005') {
    if (emptyHomeEndPassesThrough && key === '\u001b[F' && text.length === 0) {
      return { matched: false, changed: false, moved: false, text, cursor: cur, resetViewStart: false }
    }
    const end = multiline ? lineEnd(text, cur) : text.length
    return end !== cur ? result(true, false, text, end) : result()
  }
  if (key === '\u007f' || key === '\b') {
    if (cur === 0) return result()
    const prev = prevGrapheme(text, cur)
    return result(false, true, text.slice(0, prev) + text.slice(cur), prev)
  }
  if (key === '\u001b[3~') {
    if (cur >= text.length) return result()
    const next = nextGrapheme(text, cur)
    return result(false, true, text.slice(0, cur) + text.slice(next), cur)
  }
  if (key === '\u0015') {
    const start = multiline ? lineStart(text, cur) : 0
    if (cur <= start) return result()
    return result(false, true, text.slice(0, start) + text.slice(cur), start, start === 0)
  }
  if (key === '\u000b') {
    if (cur >= text.length) return result()
    let end = multiline ? lineEnd(text, cur) : text.length
    if (multiline && end === cur && text[cur] === '\n') end = cur + 1
    if (end <= cur) return result()
    return result(false, true, text.slice(0, cur) + text.slice(end), cur)
  }
  if (key === '\u0017' || key === '\u001b\u007f' || key === '\u001b\b') {
    if (cur === 0) return result()
    const start = prevWordStart(text, cur)
    return result(false, true, text.slice(0, start) + text.slice(cur), start)
  }
  return { matched: false, changed: false, moved: false, text, cursor: cur, resetViewStart: false }
}

/** Single-line grapheme-aware editor with horizontal viewport state. */
export function createLineEditor(initial = '') {
  const ed = {
    text: String(initial ?? ''),
    cursor: String(initial ?? '').length,
    viewStartSeg: 0,
  }

  const reset = (value = '') => {
    ed.text = String(value ?? '')
    ed.cursor = ed.text.length
    ed.viewStartSeg = 0
  }

  const setText = (value = '', cursorPos = undefined) => {
    ed.text = String(value ?? '')
    ed.cursor = cursorPos === undefined ? ed.text.length : clampCursor(cursorPos, ed.text)
    ed.viewStartSeg = 0
  }

  const insert = chunk => {
    const cur = clampCursor(ed.cursor, ed.text)
    ed.text = ed.text.slice(0, cur) + chunk + ed.text.slice(cur)
    ed.cursor = cur + chunk.length
    return true
  }

  const handleKey = key => {
    const res = editLineKey(ed.text, ed.cursor, key, { multiline: false })
    if (res.matched) {
      if (!res.changed && !res.moved) return false
      ed.text = res.text
      ed.cursor = res.cursor
      if (res.resetViewStart) ed.viewStartSeg = 0
      return true
    }
    if (isPrintable(key)) return insert(key)
    return false
  }

  return {
    get text() { return ed.text },
    get cursor() { return ed.cursor },
    get viewStartSeg() { return ed.viewStartSeg },
    set viewStartSeg(v) { ed.viewStartSeg = v },
    reset,
    setText,
    insert,
    handleKey,
  }
}

/**
 * Index of the first key inside a paste stream that should break out of it.
 * Ctrl+C and Ctrl+Z are unambiguous; ESC counts when it is not the start of an
 * escape sequence.
 * @returns the index, or -1 when the text carries no escape key.
 */
export function findPasteEscape(text, { trailingEsc = true } = {}) {
  const str = String(text ?? '')
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    if (code === 0x03 || code === 0x1a) return i
    if (code !== 0x1b) continue
    const atEnd = i + 1 >= str.length
    if (atEnd) {
      if (trailingEsc) return i
      continue
    }
    if (!ESC_SEQUENCE_INTRODUCERS.has(str.charCodeAt(i + 1))) return i
  }
  return -1
}

/** One unref'd timer for "the paste stalled". */
export function createPasteWatchdog({ timeoutMs = PASTE_TIMEOUT_MS, onExpire = () => {} } = {}) {
  let timer = null
  const clear = () => {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }
  const arm = () => {
    clear()
    timer = setTimeout(() => {
      timer = null
      try { onExpire() } catch {}
    }, timeoutMs)
    timer.unref?.()
  }
  return { arm, clear }
}

const findCtrlTerminator = (str, start, allowBel) => {
  for (let i = start; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    if ((allowBel && code === 0x07) || code === 0x9c || code === 0x18 || code === 0x1a) {
      return i + 1
    }
    if (code === 0x1b && i + 1 < str.length && str.charCodeAt(i + 1) === 0x5c) {
      return i + 2
    }
  }
  return -1
}

/**
 * Stateful terminal chunk framer handling split escape/control sequences,
 * bracketed paste boundaries, escape hatches (Ctrl+C/Ctrl+Z/lone Esc), and
 * stall watchdog / short ESC flush timers.
 */
export function createInputProcessor(options = {}) {
  const {
    pasteTimeoutMs = PASTE_TIMEOUT_MS,
    preserveNewlines = false,
    holdIncompleteCsi = false,
    escFlushMs = 0,
    rawPaste = false,
    emitPasteBoundaries = false,
    isPasting: externalIsPasting = null,
    onFlush = null,
  } = options && typeof options === 'object' ? options : {}

  let internalPasting = false
  let pasteStripper = rawPaste ? null : createControlStripper({ preserveNewlines })
  let pasteTail = ''
  let ctrlCarry = ''
  let escTimer = null

  const getPasting = () => internalPasting
  const setPasting = next => {
    internalPasting = Boolean(next)
  }

  const clearEscTimer = () => {
    if (escTimer !== null) {
      clearTimeout(escTimer)
      escTimer = null
    }
  }

  const resetPasteStripper = () => {
    pasteStripper = rawPaste ? null : createControlStripper({ preserveNewlines })
  }

  const watchdog = typeof externalIsPasting === 'function'
    ? { arm() {}, clear() {} }
    : createPasteWatchdog({
        timeoutMs: pasteTimeoutMs,
        onExpire: () => {
          if (!internalPasting) return
          internalPasting = false
          ctrlCarry = pasteTail + ctrlCarry
          pasteTail = ''
          resetPasteStripper()
        },
      })

  const flushPasteBody = (events, raw, flushStripper) => {
    if (!raw) return
    if (rawPaste) {
      events.push({ type: 'paste', text: raw })
      return
    }
    const text = pasteStripper.push(raw)
    if (flushStripper) pasteStripper.flush()
    if (text) events.push({ type: 'paste', text })
  }

  const consumeOutsidePaste = input => {
    const str = ctrlCarry + input
    ctrlCarry = ''
    let out = ''
    let i = 0
    while (i < str.length) {
      if (str.startsWith(PASTE_START, i)) {
        return { text: out, pasteAt: i + PASTE_START.length, rest: str }
      }
      const code = str.charCodeAt(i)
      if (code === 0x1b) {
        if (i + 1 === str.length) {
          out += '\u001b'
          i += 1
          continue
        }
        const next = str.charCodeAt(i + 1)
        if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
          const end = findCtrlTerminator(str, i + 2, true)
          if (end === -1) {
            const rem = str.slice(i)
            ctrlCarry = rem.length <= MAX_CTRL_CARRY ? rem : ''
            break
          }
          i = end
          continue
        }
        if (next === 0x5b && PASTE_START_PREFIXES.includes(str.slice(i))) {
          ctrlCarry = str.slice(i)
          break
        }
        if (holdIncompleteCsi && (next === 0x5b || next === 0x4f)) {
          const tail = str.slice(i)
          if (INCOMPLETE_CSI_OR_SS3_RE.test(tail)) {
            ctrlCarry = tail
            break
          }
        }
        out += '\u001b'
        i += 1
        continue
      }
      if (code === 0x9b) {
        let j = i + 1
        while (j < str.length) {
          const c = str.charCodeAt(j)
          if (c >= 0x20 && c <= 0x3f) j += 1
          else break
        }
        if (j === str.length) {
          const rem = str.slice(i)
          ctrlCarry = rem.length <= MAX_CTRL_CARRY ? rem : ''
          break
        }
        const term = str.charCodeAt(j)
        if (term >= 0x40 && term <= 0x7e) {
          i = j + 1
          continue
        }
        i += 1
        continue
      }
      if (code === 0x9d || code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
        const end = findCtrlTerminator(str, i + 1, true)
        if (end === -1) {
          const rem = str.slice(i)
          ctrlCarry = rem.length <= MAX_CTRL_CARRY ? rem : ''
          break
        }
        i = end
        continue
      }
      if (code >= 0x80 && code <= 0x9f) {
        i += 1
        continue
      }
      out += str[i]
      i += 1
    }
    return { text: out, pasteAt: -1, rest: '' }
  }

  const scheduleEscFlushIfNeeded = () => {
    if (!(escFlushMs > 0) || typeof onFlush !== 'function') return
    if (!ctrlCarry && !pasteTail) return
    clearEscTimer()
    escTimer = setTimeout(() => {
      escTimer = null
      if (typeof externalIsPasting === 'function') {
        internalPasting = Boolean(externalIsPasting())
      }
      const flushed = []
      if (getPasting() && pasteTail) {
        const pending = pasteTail
        pasteTail = ''
        const escapeAt = findPasteEscape(pending, { trailingEsc: true })
        if (escapeAt !== -1) {
          flushPasteBody(flushed, pending.slice(0, escapeAt), true)
          setPasting(false)
          watchdog.clear()
          resetPasteStripper()
          if (emitPasteBoundaries) flushed.push({ type: 'paste-end', reason: 'escape' })
          for (const rawKey of tokenizeKeys(pending.slice(escapeAt))) {
            flushed.push({ type: 'key', key: rawKey })
          }
        } else {
          flushPasteBody(flushed, pending, false)
        }
      } else if (ctrlCarry) {
        const pending = ctrlCarry
        ctrlCarry = ''
        for (const rawKey of tokenizeKeys(pending)) {
          flushed.push({ type: 'key', key: rawKey })
        }
      }
      if (flushed.length > 0) onFlush(flushed)
    }, escFlushMs)
    escTimer.unref?.()
  }

  const feed = chunk => {
    clearEscTimer()
    if (typeof externalIsPasting === 'function') {
      internalPasting = Boolean(externalIsPasting())
    }
    if (chunk === null || chunk === undefined) return []
    let remaining = Buffer.isBuffer(chunk)
      ? chunk.toString('utf8')
      : (typeof chunk === 'string' ? chunk : String(chunk))
    if (remaining.length === 0) return []
    const events = []

    while (remaining.length > 0) {
      if (getPasting()) {
        const combined = pasteTail + remaining
        pasteTail = ''
        remaining = ''
        watchdog.arm()
        const endIdx = combined.indexOf(PASTE_END)
        const bodyEnd = endIdx === -1 ? combined.length : endIdx
        const escapeAt = findPasteEscape(combined.slice(0, bodyEnd), { trailingEsc: false })
        if (escapeAt !== -1) {
          flushPasteBody(events, combined.slice(0, escapeAt), true)
          setPasting(false)
          watchdog.clear()
          resetPasteStripper()
          if (emitPasteBoundaries) events.push({ type: 'paste-end', reason: 'escape' })
          remaining = combined.slice(escapeAt)
          continue
        }
        if (endIdx !== -1) {
          flushPasteBody(events, combined.slice(0, endIdx), true)
          setPasting(false)
          watchdog.clear()
          resetPasteStripper()
          if (emitPasteBoundaries) events.push({ type: 'paste-end', reason: 'marker' })
          remaining = combined.slice(endIdx + PASTE_END.length)
          continue
        }
        let hold = 0
        for (const pfx of PASTE_END_PREFIXES) {
          if (combined.endsWith(pfx) && pfx.length > hold) hold = pfx.length
        }
        const safePart = hold > 0 ? combined.slice(0, -hold) : combined
        pasteTail = hold > 0 ? combined.slice(-hold) : ''
        flushPasteBody(events, safePart, false)
        break
      }

      const res = consumeOutsidePaste(remaining)
      if (res.text) {
        for (const rawKey of tokenizeKeys(res.text)) {
          events.push({ type: 'key', key: rawKey })
        }
      }
      if (res.pasteAt === -1) break
      setPasting(true)
      resetPasteStripper()
      pasteTail = ''
      watchdog.arm()
      if (emitPasteBoundaries) events.push({ type: 'paste-start' })
      remaining = res.rest.slice(res.pasteAt)
    }

    scheduleEscFlushIfNeeded()
    return events
  }

  feed.dispose = () => {
    clearEscTimer()
    watchdog.clear()
  }

  return feed
}
