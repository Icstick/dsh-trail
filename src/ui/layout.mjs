// Panes and how they are arranged. Owns the list, the focus, the split and the
// orientation; knows nothing about what a pane shows or which key toggles what.
import { createPane } from './pane.mjs'

export function createLayout({ follow, rpc, onUpdate = () => {} }) {
  const panes = []
  let focus = 0
  let split = false
  let orientation = 'vertical'

  const clampFocus = () => {
    if (panes.length === 0) { focus = 0; return }
    focus = Math.min(Math.max(0, focus), panes.length - 1)
  }

  const add = sessionId => {
    const pane = createPane({ sessionId, follow, rpc, onUpdate })
    panes.push(pane)
    if (panes.length > 1) split = true
    pane.start()
    onUpdate()
    return pane
  }

  /** Close the focused pane; the last one is never closed. */
  const closeFocused = () => {
    if (panes.length <= 1) return false
    const [closed] = panes.splice(focus, 1)
    closed.stop()
    clampFocus()
    if (panes.length === 1) split = false
    onUpdate()
    return true
  }

  const cycleFocus = () => {
    if (panes.length === 0) return
    focus = (focus + 1) % panes.length
    onUpdate()
  }

  return {
    get all() { return panes },
    get focus() { return focus },
    get focused() { return panes[focus] },
    get split() { return split },
    get orientation() { return orientation },
    setFocus(index) { focus = index; clampFocus(); onUpdate() },
    toggleSplit() {
      if (panes.length <= 1) return false
      split = !split
      onUpdate()
      return true
    },
    setSplit(value) { split = Boolean(value) && panes.length > 1; onUpdate() },
    setOrientation(value) { orientation = value === 'horizontal' ? 'horizontal' : 'vertical'; onUpdate() },
    add, closeFocused, cycleFocus,
    /** Which panes are on screen right now. */
    visible() { return split ? panes : [panes[focus]].filter(Boolean) },
  }
}
