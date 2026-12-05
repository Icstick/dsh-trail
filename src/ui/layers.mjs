// A stack of panels that sit above the composer: command completion, pending
// questions, approvals, the trajectory panel. Each layer draws its own rows and
// may claim a key before the viewport sees it.
//
// This replaces three parallel ad-hoc fields (pendingLines / completionLines /
// popupOverride) whose heights were subtracted from the body one by one.
//
// Two rules decide who gets a key. A layer is only offered one while it is on
// screen, and between visible layers the one opened *last* goes first: whatever
// the reader just opened is what the next key belongs to. Ties (a layer that was
// already visible when the stack first saw it) fall back to the old fixed
// priority, so layers pushed together keep their documented order.
//
// A modal layer also owns the keys it does not use: `blocksBelow` (default true
// for `modal: true`) stops the scan at that layer, so an unclaimed key never
// reaches the layers under the panel -- that leak is how a number typed into a
// list used to change the selected option of an approval card underneath it. The
// key still falls through to the composer afterwards: typing while a panel is open
// keeps working. A layer can look at the context and opt out with
// `blocksBelow: false`.

export function createLayers() {
  const stack = []
  const openedAt = new Map()
  let openSeq = 0

  const indexOf = id => stack.findIndex(layer => layer.id === id)
  const priorityOf = layer => (Number.isFinite(layer?.priority) ? layer.priority : 0)

  const markOpen = (layer, open) => {
    if (!open) {
      openedAt.delete(layer.id)
      return
    }
    if (!openedAt.has(layer.id)) openedAt.set(layer.id, ++openSeq)
  }

  /** Drawability of a layer, cheap enough to ask on every key press. */
  const isOpen = (layer, context = {}) => {
    if (typeof layer?.isOpen === 'function') {
      try { return Boolean(layer.isOpen(context)) } catch { return false }
    }
    const produced = layer?.lines?.(context) ?? []
    return Array.isArray(produced) && produced.length > 0
  }

  const syncOpen = (context = {}) => {
    for (const layer of stack) markOpen(layer, isOpen(layer, context))
  }

  const blocksBelow = (layer, context) => {
    const declared = layer?.blocksBelow
    if (typeof declared === 'function') {
      try { return Boolean(declared(context)) } catch { return false }
    }
    if (typeof declared === 'boolean') return declared
    return layer?.modal === true
  }

  const entries = (context = {}) => {
    const out = []
    for (const layer of stack) {
      const produced = layer.lines?.(context) ?? []
      const visible = Array.isArray(produced) && produced.length > 0
      markOpen(layer, visible)
      if (!visible) continue
      out.push({
        id: layer.id,
        priority: priorityOf(layer),
        // Modals sit *over* the transcript and dim it; hints (completion) do not.
        modal: layer.modal === true,
        lines: produced,
      })
    }
    return out
  }

  return {
    get all() { return stack },

    /** Put a layer into the priority-ordered stack; an existing id is replaced. */
    push(layer) {
      const existing = indexOf(layer.id)
      if (existing >= 0) stack.splice(existing, 1)
      stack.push(layer)
      stack.sort((a, b) => priorityOf(a) - priorityOf(b))
      return layer
    },

    remove(id) {
      const index = indexOf(id)
      openedAt.delete(id)
      if (index < 0) return false
      stack.splice(index, 1)
      return true
    },

    has(id) { return indexOf(id) >= 0 },

    top() { return stack[stack.length - 1] },

    entries,

    /** Rows every layer wants, top layer last (drawn closest to the input line). */
    lines(context = {}) {
      const out = []
      for (const entry of entries(context)) {
        // A blank row between panels: three stacked popups running together read
        // as one block, and the approval card stops looking like a command hint.
        if (out.length > 0) out.push('')
        for (const line of entry.lines) out.push(line)
      }
      return out
    },

    /**
     * Offer a key to the most recently opened visible layer first. It stops at the
     * first layer that reports it handled the key, and at the first modal layer
     * that refuses one: no key leaks past a panel that is covering the screen.
     * Returns true when the stack consumed it.
     */
    handleKey(key, context) {
      syncOpen(context)
      const visible = stack.filter(layer => openedAt.has(layer.id))
      visible.sort((a, b) =>
        (openedAt.get(b.id) - openedAt.get(a.id)) || (priorityOf(b) - priorityOf(a)))
      for (const layer of visible) {
        if (typeof layer.handleKey !== 'function') continue
        if (layer.handleKey(key, context)) return true
        // A modal that refuses a key closes the stack: no layer underneath may act
        // on it. It still travels on to the composer -- typing while a panel is open
        // has to keep working, and a blank return lets the caller do exactly that.
        if (blocksBelow(layer, context)) return false
      }
      return false
    },
  }
}
