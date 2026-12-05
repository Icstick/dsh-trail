// Grapheme-aware line editor, horizontal sliding window, and ECMA-48/C1/paste
// input stream sanitizer shared by Home Menu inline input views.
import { createControlStripper } from '../render/sanitize.mjs'
import { segmentGraphemes, graphemeWidth } from '../ui/width.mjs'
import { tokenizeKeys } from '../ui/keymap.mjs'
// Shared with the session composer: one rule for "this paste is never going to end".
import { createPasteWatchdog, findPasteEscape } from '../ui/bottom.mjs'

export const isPrintable = key => {
  if (typeof key !== 'string' || key.length === 0) return false
  const code = key.codePointAt(0)
  if (code === undefined || code < 0x20 || code === 0x7f) return false
  if (code >= 0x80 && code <= 0x9f) return false
  return true
}

export const graphemeBounds = text => {
  const bounds = [0]
  let offset = 0
  for (const seg of segmentGraphemes(text)) {
    offset += seg.length
    bounds.push(offset)
  }
  return bounds
}

export const clampCursor = (pos, text) => {
  const bounds = graphemeBounds(text)
  const clamped = Math.max(0, Math.min(text.length, Math.floor(Number(pos) || 0)))
  let best = 0
  for (const b of bounds) {
    if (b <= clamped) best = b
    else break
  }
  return best
}

export const prevGrapheme = (text, pos) => {
  let prev = 0
  for (const b of graphemeBounds(text)) {
    if (b < pos) prev = b
    else break
  }
  return prev
}

export const nextGrapheme = (text, pos) => {
  for (const b of graphemeBounds(text)) {
    if (b > pos) return b
  }
  return text.length
}

export const prevWordStart = (text, pos) => {
  if (pos <= 0) return 0
  const segs = segmentGraphemes(text.slice(0, pos))
  let i = segs.length
  while (i > 0 && (segs[i - 1] === ' ' || segs[i - 1] === '\t')) i -= 1
  while (i > 0 && segs[i - 1] !== ' ' && segs[i - 1] !== '\t') i -= 1
  let offset = 0
  for (let k = 0; k < i; k += 1) offset += segs[k].length
  return offset
}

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

const PASTE_START = '\u001b[200~'
const PASTE_END = '\u001b[201~'
const PASTE_START_PREFIXES = ['\u001b[', '\u001b[2', '\u001b[20', '\u001b[200']
const PASTE_END_PREFIXES = ['\u001b', '\u001b[', '\u001b[2', '\u001b[20', '\u001b[201']
const MAX_CTRL_CARRY = 4096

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

export const createInputProcessor = (options = {}) => {
  const { pasteTimeoutMs } = options && typeof options === 'object' ? options : {}
  let pasting = false
  let pasteStripper = createControlStripper({ preserveNewlines: false })
  let pasteTail = ''
  let ctrlCarry = ''

  // A paste whose closing marker never arrives used to swallow every later key.
  // When the stream goes quiet for a whole window, leave paste mode; whatever was
  // held back as a possible partial marker is re-parsed with the next chunk.
  const watchdog = createPasteWatchdog({
    timeoutMs: pasteTimeoutMs,
    onExpire: () => {
      if (!pasting) return
      pasting = false
      ctrlCarry = pasteTail + ctrlCarry
      pasteTail = ''
      pasteStripper = createControlStripper({ preserveNewlines: false })
    },
  })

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

  return chunk => {
    if (chunk === null || chunk === undefined) return []
    let remaining = Buffer.isBuffer(chunk)
      ? chunk.toString('utf8')
      : (typeof chunk === 'string' ? chunk : String(chunk))
    if (remaining.length === 0) return []
    const events = []

    while (remaining.length > 0) {
      if (pasting) {
        const combined = pasteTail + remaining
        pasteTail = ''
        remaining = ''
        watchdog.arm()
        const endIdx = combined.indexOf(PASTE_END)
        const bodyEnd = endIdx === -1 ? combined.length : endIdx
        // Ctrl+C / Ctrl+Z, or an Esc that is not the start of a sequence, ends a
        // paste the terminal never closed. Text before it still lands; the escape
        // key itself is re-parsed below as a normal key press.
        const escapeAt = findPasteEscape(combined.slice(0, bodyEnd), { trailingEsc: false })
        if (escapeAt !== -1) {
          const head = combined.slice(0, escapeAt)
          if (head) {
            const text = pasteStripper.push(head)
            pasteStripper.flush()
            if (text) events.push({ type: 'paste', text })
          }
          pasting = false
          watchdog.clear()
          pasteStripper = createControlStripper({ preserveNewlines: false })
          remaining = combined.slice(escapeAt)
          continue
        }
        if (endIdx !== -1) {
          const body = combined.slice(0, endIdx)
          const text = pasteStripper.push(body)
          pasteStripper.flush()
          if (text) events.push({ type: 'paste', text })
          pasting = false
          watchdog.clear()
          pasteStripper = createControlStripper({ preserveNewlines: false })
          remaining = combined.slice(endIdx + PASTE_END.length)
          continue
        }
        let hold = 0
        for (const pfx of PASTE_END_PREFIXES) {
          if (combined.endsWith(pfx) && pfx.length > hold) hold = pfx.length
        }
        const safePart = hold > 0 ? combined.slice(0, -hold) : combined
        pasteTail = hold > 0 ? combined.slice(-hold) : ''
        const text = pasteStripper.push(safePart)
        if (text) events.push({ type: 'paste', text })
        break
      }

      const res = consumeOutsidePaste(remaining)
      if (res.text) {
        for (const rawKey of tokenizeKeys(res.text)) {
          events.push({ type: 'key', key: rawKey })
        }
      }
      if (res.pasteAt === -1) break
      pasting = true
      pasteStripper = createControlStripper({ preserveNewlines: false })
      pasteTail = ''
      watchdog.arm()
      remaining = res.rest.slice(res.pasteAt)
    }

    return events
  }
}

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
    if (key === '\u001b[D') {
      const cur = clampCursor(ed.cursor, ed.text)
      const prev = prevGrapheme(ed.text, cur)
      if (prev !== cur) { ed.cursor = prev; return true }
      return false
    }
    if (key === '\u001b[C') {
      const cur = clampCursor(ed.cursor, ed.text)
      const next = nextGrapheme(ed.text, cur)
      if (next !== cur) { ed.cursor = next; return true }
      return false
    }
    if (key === '\u001b[H' || key === '\u0001') {
      if (ed.cursor !== 0) { ed.cursor = 0; ed.viewStartSeg = 0; return true }
      return false
    }
    if (key === '\u001b[F' || key === '\u0005') {
      if (ed.cursor !== ed.text.length) { ed.cursor = ed.text.length; return true }
      return false
    }
    if (key === '\u007f' || key === '\b') {
      const cur = clampCursor(ed.cursor, ed.text)
      if (cur > 0) {
        const prev = prevGrapheme(ed.text, cur)
        ed.text = ed.text.slice(0, prev) + ed.text.slice(cur)
        ed.cursor = prev
        return true
      }
      return false
    }
    if (key === '\u001b[3~') {
      const cur = clampCursor(ed.cursor, ed.text)
      if (cur < ed.text.length) {
        const next = nextGrapheme(ed.text, cur)
        ed.text = ed.text.slice(0, cur) + ed.text.slice(next)
        return true
      }
      return false
    }
    if (key === '\u0015') {
      const cur = clampCursor(ed.cursor, ed.text)
      if (cur > 0) {
        ed.text = ed.text.slice(cur)
        ed.cursor = 0
        ed.viewStartSeg = 0
        return true
      }
      return false
    }
    if (key === '\u000b') {
      const cur = clampCursor(ed.cursor, ed.text)
      if (cur < ed.text.length) {
        ed.text = ed.text.slice(0, cur)
        return true
      }
      return false
    }
    if (key === '\u0017' || key === '\u001b\u007f' || key === '\u001b\b') {
      const cur = clampCursor(ed.cursor, ed.text)
      if (cur > 0) {
        const start = prevWordStart(ed.text, cur)
        ed.text = ed.text.slice(0, start) + ed.text.slice(cur)
        ed.cursor = start
        return true
      }
      return false
    }
    if (isPrintable(key)) {
      return insert(key)
    }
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
