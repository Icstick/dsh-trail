// The composer: input line, layer routing, key dispatch, undo and paste.
//
// Routing order for every key, in one place:
//   1. paste state (a bracketed or detected paste owns the key)
//   2. the layer stack, top first -- a popup that is open gets the key
//   3. the keymap table for the composer context
//   4. plain text
//
// Anything a layer or the keymap did not consume falls through, so callers
// can treat `false` as "not mine" and handle global actions.

import { segmentGraphemes } from './width.mjs'
import { normalizeKey } from './keymap.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'

const isPrintable = key => {
  if (typeof key !== 'string' || key.length === 0) return false
  const code = key.codePointAt(0)
  if (code === undefined || code < 0x20 || code === 0x7f) return false
  if (code >= 0x80 && code <= 0x9f) return false
  return true
}

const graphemeBoundaries = text => {
  const bounds = [0]
  let offset = 0
  for (const seg of segmentGraphemes(text)) {
    offset += seg.length
    bounds.push(offset)
  }
  return bounds
}

const clampCursor = (pos, text) => {
  const len = text.length
  if (!Number.isFinite(pos)) return len
  const clamped = Math.max(0, Math.min(len, Math.floor(pos)))
  const bounds = graphemeBoundaries(text)
  let best = 0
  for (const b of bounds) {
    if (b <= clamped) best = b
    else break
  }
  return best
}

const prevGrapheme = (text, pos) => {
  const bounds = graphemeBoundaries(text)
  let prev = 0
  for (const b of bounds) {
    if (b < pos) prev = b
    else break
  }
  return prev
}

const nextGrapheme = (text, pos) => {
  const bounds = graphemeBoundaries(text)
  for (const b of bounds) {
    if (b > pos) return b
  }
  return text.length
}

const lineStart = (text, pos) => {
  if (pos <= 0) return 0
  const idx = text.lastIndexOf('\n', pos - 1)
  return idx === -1 ? 0 : idx + 1
}

const lineEnd = (text, pos) => {
  const idx = text.indexOf('\n', pos)
  return idx === -1 ? text.length : idx
}

const prevWordStart = (text, pos) => {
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

// C4: terminals that send no bracketed-paste marker still paste -- they just send
// a burst of characters very fast. Past a threshold, treat it as a paste: the text
// still lands, but completion is not recomputed once per character.
const PASTE_BURST_GAP_MS = 25
const PASTE_BURST_MIN = 4
const PASTE_BURST_RESET_MS = 40

// A paste that never gets its closing marker used to hold the keyboard until the
// process was killed: every key went into the composer, and the app-level escape
// hatch (Ctrl+C) was stripped to an empty string and swallowed. Two things end it
// now -- an escape key inside the stream, and a watchdog that gives up when the
// data stops arriving. Both live here so the session composer and the Home Menu
// input stream use the same rule.
export const PASTE_TIMEOUT_MS = 1000

// Bytes that begin an ECMA-48 sequence after ESC. An ESC followed by one of these
// is part of an escape sequence (CSI, SS3, OSC, DCS, SOS, PM, APC), not an Esc key.
const ESC_SEQUENCE_INTRODUCERS = new Set([0x5b, 0x4f, 0x5d, 0x50, 0x58, 0x5e, 0x5f])

/**
 * Index of the first key inside a paste stream that should break out of it.
 * Ctrl+C and Ctrl+Z are unambiguous. ESC counts when it is not the start of an
 * escape sequence; with `trailingEsc` it also counts as the last character of the
 * chunk (a real Esc press), which the raw stream reader turns off because a
 * trailing ESC there may be the beginning of a split closing marker.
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

/**
 * One timer for "the paste stalled". Arm it on every chunk that belongs to the
 * paste; when it fires the owner resets its own paste state.
 */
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

export function createBottom({ layers, keymap, state: shared, onRedraw = () => {}, pasteTimeoutMs = PASTE_TIMEOUT_MS }) {
  const state = shared ?? {
    input: '',
    cursor: 0,
    steer: false,
    completions: [],
    completionIndex: 0,
    popupOverride: null,
    pasting: false,
    lastKeyAt: 0,
    burstCount: 0,
    pastingBurst: false,
  }

  let lastKnownInput = String(state.input ?? '')
  state.input = lastKnownInput
  state.cursor = clampCursor(typeof state.cursor === 'number' ? state.cursor : lastKnownInput.length, lastKnownInput)
  if (state.pasting === undefined) state.pasting = false
  if (state.pastingBurst === undefined) state.pastingBurst = false
  if (state.burstCount === undefined) state.burstCount = 0
  if (state.lastKeyAt === undefined) state.lastKeyAt = 0

  // Undo/redo: contiguous typing is one step until a pause or a cursor-adjacent
  // structural change, restoring both text and cursor position.
  const undoStack = []
  const redoStack = []
  let typingGroupOpen = false
  let typingTimer = null
  let burstTimer = null
  const UNDO_PAUSE_MS = 700

  const clearBurstTimer = () => {
    if (burstTimer) { clearTimeout(burstTimer); burstTimer = null }
  }

  // Leaving paste mode, for any of the three reasons: the closing marker arrived,
  // an escape key showed up inside the stream, or the stream went quiet for a
  // whole watchdog window.
  const endPaste = ({ silent = false } = {}) => {
    pasteWatchdog.clear()
    state.pasting = false
    clearBurstTimer()
    state.burstCount = 0
    state.pastingBurst = false
    breakTypingGroup()
    if (!silent) onRedraw()
  }

  const pasteWatchdog = createPasteWatchdog({
    timeoutMs: pasteTimeoutMs,
    onExpire: () => {
      if (!state.pasting) return
      endPaste()
    },
  })

  const scheduleBurstReset = () => {
    clearBurstTimer()
    burstTimer = setTimeout(() => {
      burstTimer = null
      state.burstCount = 0
      state.pastingBurst = false
    }, PASTE_BURST_RESET_MS)
    burstTimer.unref?.()
  }

  // Mid-burst keystrokes do not add snapshots: the group already recorded the
  // text as it was when typing started, which is where undo should land.
  const snapshotForUndo = () => {
    if (typingGroupOpen) return
    const cur = clampCursor(state.cursor, state.input)
    const last = undoStack[undoStack.length - 1]
    if (last && last.input === state.input && last.cursor === cur) return
    undoStack.push({ input: state.input, cursor: cur })
    if (undoStack.length > 200) undoStack.shift()
  }

  const breakTypingGroup = () => {
    typingGroupOpen = false
    if (typingTimer) { clearTimeout(typingTimer); typingTimer = null }
  }

  const syncExternal = () => {
    const current = String(state.input ?? '')
    if (current !== lastKnownInput) {
      breakTypingGroup()
      clearBurstTimer()
      state.burstCount = 0
      state.pastingBurst = false
      lastKnownInput = current
      state.cursor = current.length
    } else {
      state.cursor = clampCursor(state.cursor, current)
    }
  }

  const markTyping = () => {
    typingGroupOpen = true
    if (typingTimer) clearTimeout(typingTimer)
    typingTimer = setTimeout(() => { typingGroupOpen = false; typingTimer = null }, UNDO_PAUSE_MS)
    if (typingTimer.unref) typingTimer.unref()
  }

  const applyEdit = (nextText, nextCursor) => {
    state.input = nextText
    lastKnownInput = nextText
    state.cursor = clampCursor(nextCursor, nextText)
    redoStack.length = 0
  }

  const insertAtCursor = chunk => {
    const cur = clampCursor(state.cursor, state.input)
    const next = state.input.slice(0, cur) + chunk + state.input.slice(cur)
    applyEdit(next, cur + chunk.length)
  }

  const setInput = value => {
    breakTypingGroup()
    clearBurstTimer()
    const next = String(value ?? '')
    state.input = next
    lastKnownInput = next
    state.cursor = next.length
    onRedraw()
  }

  const undo = () => {
    syncExternal()
    breakTypingGroup()
    if (undoStack.length === 0) return false
    redoStack.push({ input: state.input, cursor: clampCursor(state.cursor, state.input) })
    if (redoStack.length > 200) redoStack.shift()
    const prev = undoStack.pop()
    state.input = prev.input
    lastKnownInput = prev.input
    state.cursor = clampCursor(prev.cursor, prev.input)
    onRedraw()
    return true
  }

  const redo = () => {
    syncExternal()
    breakTypingGroup()
    if (redoStack.length === 0) return false
    undoStack.push({ input: state.input, cursor: clampCursor(state.cursor, state.input) })
    if (undoStack.length > 200) undoStack.shift()
    const next = redoStack.pop()
    state.input = next.input
    lastKnownInput = next.input
    state.cursor = clampCursor(next.cursor, next.input)
    onRedraw()
    return true
  }

  /** True when a layer is showing and should receive keys first. */
  const layerOpen = () => layers.all.length > 0 && layers.lines().length > 0

  /**
   * @returns true when the key was consumed here
   */
  const handleKey = (rawKey, ctx = {}) => {
    syncExternal()

    // 1. paste
    if (rawKey === '\u001b[200~') {
      breakTypingGroup()
      snapshotForUndo()
      clearBurstTimer()
      state.burstCount = 0
      state.pastingBurst = false
      state.pasting = true
      pasteWatchdog.arm()
      return true
    }
    if (rawKey === '\u001b[201~') {
      endPaste()
      return true
    }
    if (state.pasting) {
      const raw = String(rawKey ?? '')
      // An escape key inside the body ends the paste: a terminal that never sends
      // the closing marker must not be able to hold Ctrl+C and Esc hostage.
      const escapeAt = findPasteEscape(raw, { trailingEsc: true })
      if (escapeAt !== -1) {
        const head = raw.slice(0, escapeAt)
        if (head.length > 0) {
          const cleanHead = stripTerminalControls(head.replace(/\r\n?/gu, '\n'), { preserveNewlines: true })
          if (cleanHead.length > 0) insertAtCursor(cleanHead)
        }
        endPaste({ silent: true })
        const tail = raw.slice(escapeAt)
        // The escape key is not paste text: hand it back as a normal key.
        if (tail === raw) return false
        return handleKey(tail, ctx)
      }
      const normalized = raw.replace(/\r\n?/gu, '\n')
      const clean = stripTerminalControls(normalized, { preserveNewlines: true })
      if (clean.length > 0) {
        insertAtCursor(clean)
        pasteWatchdog.arm()
        onRedraw()
      }
      return true
    }

    // 2. layers claim keys first; a layer that opens or closes invalidates
    //    pending chords (a half-typed prefix must not leak into the popup).
    const before = layers.all.length
    if (layers.handleKey(rawKey, ctx)) {
      if (layers.all.length !== before) ctx.onLayerChange?.()
      return true
    }

    const key = normalizeKey(rawKey)

    // 3. keymap
    const hit = keymap.resolve(key, 'composer')
    if (hit) {
      switch (hit.action) {
        case 'input:submit':
          ctx.onSubmit?.()
          return true
        case 'input:newline':
          breakTypingGroup(); snapshotForUndo()
          insertAtCursor('\n')
          onRedraw()
          return true
        case 'input:clear': {
          const cur = clampCursor(state.cursor, state.input)
          const start = lineStart(state.input, cur)
          if (cur > start) {
            breakTypingGroup(); snapshotForUndo()
            applyEdit(state.input.slice(0, start) + state.input.slice(cur), start)
            onRedraw()
          }
          return true
        }
        case 'input:undo':
          return undo()
        case 'input:redo':
          return redo()
        case 'input:backspace': {
          const cur = clampCursor(state.cursor, state.input)
          if (cur === 0) return true
          breakTypingGroup(); snapshotForUndo()
          const prev = prevGrapheme(state.input, cur)
          applyEdit(state.input.slice(0, prev) + state.input.slice(cur), prev)
          onRedraw()
          return true
        }
        default:
          return false
      }
    }

    // 3b. Cursor movement & line-editing primitives
    if (key === '\u001b[D') {
      const cur = clampCursor(state.cursor, state.input)
      const prev = prevGrapheme(state.input, cur)
      if (prev !== cur) { state.cursor = prev; breakTypingGroup(); onRedraw() }
      return true
    }
    if (key === '\u001b[C') {
      const cur = clampCursor(state.cursor, state.input)
      const next = nextGrapheme(state.input, cur)
      if (next !== cur) { state.cursor = next; breakTypingGroup(); onRedraw() }
      return true
    }
    if (key === '\u0001') {
      const cur = clampCursor(state.cursor, state.input)
      const start = lineStart(state.input, cur)
      if (start !== cur) { state.cursor = start; breakTypingGroup(); onRedraw() }
      return true
    }
    if (key === '\u0005') {
      const cur = clampCursor(state.cursor, state.input)
      const end = lineEnd(state.input, cur)
      if (end !== cur) { state.cursor = end; breakTypingGroup(); onRedraw() }
      return true
    }
    if (key === '\u001b[H') {
      if (state.input.length === 0) return false
      const cur = clampCursor(state.cursor, state.input)
      const start = lineStart(state.input, cur)
      if (start !== cur) { state.cursor = start; breakTypingGroup(); onRedraw() }
      return true
    }
    if (key === '\u001b[F') {
      if (state.input.length === 0) return false
      const cur = clampCursor(state.cursor, state.input)
      const end = lineEnd(state.input, cur)
      if (end !== cur) { state.cursor = end; breakTypingGroup(); onRedraw() }
      return true
    }
    if (key === '\b') {
      const cur = clampCursor(state.cursor, state.input)
      if (cur === 0) return true
      breakTypingGroup(); snapshotForUndo()
      const prev = prevGrapheme(state.input, cur)
      applyEdit(state.input.slice(0, prev) + state.input.slice(cur), prev)
      onRedraw()
      return true
    }
    if (key === '\u001b[3~') {
      const cur = clampCursor(state.cursor, state.input)
      if (cur >= state.input.length) return true
      breakTypingGroup(); snapshotForUndo()
      const next = nextGrapheme(state.input, cur)
      applyEdit(state.input.slice(0, cur) + state.input.slice(next), cur)
      onRedraw()
      return true
    }
    if (key === '\u0017' || key === '\u001b\u007f' || key === '\u001b\b') {
      const cur = clampCursor(state.cursor, state.input)
      if (cur === 0) return true
      breakTypingGroup(); snapshotForUndo()
      const start = prevWordStart(state.input, cur)
      applyEdit(state.input.slice(0, start) + state.input.slice(cur), start)
      onRedraw()
      return true
    }
    if (key === '\u000b') {
      const cur = clampCursor(state.cursor, state.input)
      if (cur >= state.input.length) return true
      let end = lineEnd(state.input, cur)
      if (end === cur && state.input[cur] === '\n') end = cur + 1
      if (end > cur) {
        breakTypingGroup(); snapshotForUndo()
        applyEdit(state.input.slice(0, cur) + state.input.slice(end), cur)
        onRedraw()
      }
      return true
    }
    if (key === '\u0019') {
      return redo()
    }
    if (key === '\u001b[27;2;13~' || key === '\u001b\r') {
      breakTypingGroup(); snapshotForUndo()
      insertAtCursor('\n')
      onRedraw()
      return true
    }

    // 4. plain text
    if (isPrintable(key)) {
      // A slash command already starts with '/'; a second one is noise.
      if (key === '/' && state.input.startsWith('/') && !state.input.includes(' ')) return true
      const now = Date.now()
      const rapid = now - (state.lastKeyAt ?? 0) < PASTE_BURST_GAP_MS
      state.burstCount = rapid ? (state.burstCount ?? 0) + 1 : 1
      state.lastKeyAt = now
      state.pastingBurst = state.burstCount >= PASTE_BURST_MIN
      if (state.pastingBurst) scheduleBurstReset()
      else clearBurstTimer()
      snapshotForUndo()
      markTyping()
      insertAtCursor(key)
      onRedraw()
      return true
    }
    return false
  }

  return {
    state,
    get input() { return state.input },
    set input(value) { setInput(value) },
    get cursor() { syncExternal(); return state.cursor },
    set cursor(value) {
      syncExternal()
      state.cursor = clampCursor(value, state.input)
      breakTypingGroup()
      onRedraw()
    },
    get steer() { return state.steer },
    set steer(value) { state.steer = value },
    layerOpen, undo, redo, breakTypingGroup, endPaste,
    reset() {
      breakTypingGroup()
      clearBurstTimer()
      pasteWatchdog.clear()
      undoStack.length = 0
      redoStack.length = 0
      state.input = ''
      lastKnownInput = ''
      state.cursor = 0
      state.completions = []
      state.pasting = false
      state.pastingBurst = false
      state.burstCount = 0
    },
    handleKey,
  }
}
