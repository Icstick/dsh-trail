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

import { normalizeKey } from './keymap.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import {
  PASTE_START,
  PASTE_END,
  PASTE_TIMEOUT_MS,
  isPrintable,
  clampCursor,
  lineStart,
  lineEnd,
  editLineKey,
  findPasteEscape,
  createPasteWatchdog,
} from './input-editor.mjs'

export { PASTE_TIMEOUT_MS, findPasteEscape, createPasteWatchdog }

// C4: terminals that send no bracketed-paste marker still paste -- they just send
// a burst of characters very fast. Past a threshold, treat it as a paste: the text
// still lands, but completion is not recomputed once per character.
const PASTE_BURST_GAP_MS = 25
const PASTE_BURST_MIN = 4
const PASTE_BURST_RESET_MS = 40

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

  const breakTypingGroup = () => {
    typingGroupOpen = false
    if (typingTimer) { clearTimeout(typingTimer); typingTimer = null }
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

  const applyLineEditResult = res => {
    if (res.changed) {
      breakTypingGroup()
      snapshotForUndo()
      applyEdit(res.text, res.cursor)
      onRedraw()
    } else if (res.moved) {
      state.cursor = res.cursor
      breakTypingGroup()
      onRedraw()
    }
    return true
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
    if (rawKey === PASTE_START) {
      breakTypingGroup()
      snapshotForUndo()
      clearBurstTimer()
      state.burstCount = 0
      state.pastingBurst = false
      state.pasting = true
      pasteWatchdog.arm()
      return true
    }
    if (rawKey === PASTE_END) {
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
          const res = editLineKey(state.input, state.cursor, '\u0015', { multiline: true })
          return applyLineEditResult(res)
        }
        case 'input:undo':
          return undo()
        case 'input:redo':
          return redo()
        case 'input:backspace': {
          const res = editLineKey(state.input, state.cursor, '\b', { multiline: true })
          return applyLineEditResult(res)
        }
        default:
          return false
      }
    }

    // 3b. Cursor movement & line-editing primitives
    const lineEdit = editLineKey(state.input, state.cursor, key, {
      multiline: true,
      emptyHomeEndPassesThrough: true,
    })
    if (lineEdit.matched) return applyLineEditResult(lineEdit)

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
