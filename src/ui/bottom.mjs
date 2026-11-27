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

const isPrintable = key => key.length > 0 && key.charCodeAt(0) >= 0x20

// C4: terminals that send no bracketed-paste marker still paste -- they just send
// a burst of characters very fast. Past a threshold, treat it as a paste: the text
// still lands, but completion is not recomputed once per character.
const PASTE_BURST_GAP_MS = 25
const PASTE_BURST_MIN = 4

export function createBottom({ layers, keymap, state: shared, onRedraw = () => {} }) {
  const state = shared ?? {
    input: '',
    steer: false,
    completions: [],
    completionIndex: 0,
    completionsKind: 'command',
    popupOverride: null,
    pasting: false,
    lastKeyAt: 0,
    burstCount: 0,
    pastingBurst: false,
  }

  // Undo: contiguous typing is one step until a pause or a cursor-adjacent
  // structural change, which mirrors what editors do and what codex documents.
  const undoStack = []
  let typingGroupOpen = false
  let typingTimer = null
  const UNDO_PAUSE_MS = 700

  // Mid-burst keystrokes do not add snapshots: the group already recorded the
  // text as it was when typing started, which is where undo should land.
  const snapshotForUndo = () => {
    if (typingGroupOpen) return
    const last = undoStack[undoStack.length - 1]
    if (last === state.input) return
    undoStack.push(state.input)
    if (undoStack.length > 200) undoStack.shift()
  }

  const breakTypingGroup = () => {
    typingGroupOpen = false
    if (typingTimer) { clearTimeout(typingTimer); typingTimer = null }
  }

  const markTyping = () => {
    typingGroupOpen = true
    if (typingTimer) clearTimeout(typingTimer)
    typingTimer = setTimeout(() => { typingGroupOpen = false; typingTimer = null }, UNDO_PAUSE_MS)
    if (typingTimer.unref) typingTimer.unref()
  }

  const setInput = value => {
    state.input = value
    onRedraw()
  }

  const undo = () => {
    breakTypingGroup()
    if (undoStack.length === 0) return false
    state.input = undoStack.pop()
    onRedraw()
    return true
  }

  /** True when a layer is showing and should receive keys first. */
  const layerOpen = () => layers.all.length > 0 && layers.lines().length > 0

  /**
   * @returns true when the key was consumed here
   */
  const handleKey = (key, ctx = {}) => {
    // 1. paste
    if (key === '\u001b[200~') { state.pasting = true; return true }
    if (key === '\u001b[201~') { state.pasting = false; return true }
    if (state.pasting) {
      if (key === '\r' || key === '\n') state.input += '\n'
      else if (isPrintable(key)) state.input += key
      onRedraw()
      return true
    }

    // 2. layers claim keys first; a layer that opens or closes invalidates
    //    pending chords (a half-typed prefix must not leak into the popup).
    const before = layers.all.length
    if (layers.handleKey(key, ctx)) {
      if (layers.all.length !== before) ctx.onLayerChange?.()
      return true
    }

    // 3. keymap
    const hit = keymap.resolve(key, 'composer')
    if (hit) {
      switch (hit.action) {
        case 'input:submit':
          ctx.onSubmit?.()
          return true
        case 'input:newline':
          snapshotForUndo(); breakTypingGroup()
          state.input += '\n'
          onRedraw()
          return true
        case 'input:clear':
          breakTypingGroup(); snapshotForUndo()
          state.input = ''
          onRedraw()
          return true
        case 'input:undo':
          return undo()
        case 'input:backspace': {
          if (state.input.length === 0) return true
          breakTypingGroup(); snapshotForUndo()
          state.input = state.input.slice(0, -1)
          onRedraw()
          return true
        }
        default:
          return false
      }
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
      snapshotForUndo()
      markTyping()
      state.input += key
      onRedraw()
      return true
    }
    return false
  }

  return {
    state,
    get input() { return state.input },
    set input(value) { setInput(value) },
    get steer() { return state.steer },
    set steer(value) { state.steer = value },
    layerOpen, undo, breakTypingGroup,
    reset() { breakTypingGroup(); undoStack.length = 0; state.input = ''; state.completions = [] },
    handleKey,
  }
}
