// A stack of panels that sit above the composer: command completion, pending
// questions, approvals, the trajectory panel. Each layer draws its own rows and
// may claim a key before the viewport sees it.
//
// This replaces three parallel ad-hoc fields (pendingLines / completionLines /
// popupOverride) whose heights were subtracted from the body one by one.

export function createLayers() {
  const stack = []

  const indexOf = id => stack.findIndex(layer => layer.id === id)

  return {
    get all() { return stack },

    /** Put a layer on top; an existing layer with the same id is replaced. */
    push(layer) {
      const existing = indexOf(layer.id)
      if (existing >= 0) stack.splice(existing, 1)
      stack.push(layer)
      return layer
    },

    remove(id) {
      const index = indexOf(id)
      if (index < 0) return false
      stack.splice(index, 1)
      return true
    },

    has(id) { return indexOf(id) >= 0 },

    top() { return stack[stack.length - 1] },

    /** Rows every layer wants, top layer last (drawn closest to the input line). */
    lines() {
      const out = []
      for (const layer of stack) {
        const produced = layer.lines?.() ?? []
        if (produced.length === 0) continue
        // A blank row between panels: three stacked popups running together read
        // as one block, and the approval card stops looking like a command hint.
        if (out.length > 0) out.push('')
        for (const line of produced) out.push(line)
      }
      return out
    },

    /**
     * Offer a key to the top layer first; it stops at the first layer that
     * reports it handled the key. Returns true when something consumed it.
     */
    handleKey(key, context) {
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        const layer = stack[index]
        if (!layer.handleKey) continue
        if (layer.handleKey(key, context)) return true
      }
      return false
    },
  }
}
