// A panel you can walk around in: the same layer the popups already use, with a
// cursor and a few keys. Commands build the rows and the actions; this module only
// moves the cursor and forwards keys, so nothing about the Host leaks in here.
//
// Row shape: { label, onEnter?, keystrokes?: { d: fn, s: fn, ... } }
// Panel shape lives on ui.list: { title, index, rows, hint, onKey? }

export function openList(ui, { title, rows, hint = '', onKey = null }) {
  ui.list = { title, rows, index: 0, hint, onKey }
  return ui.list
}

export function closeList(ui) { ui.list = null }

/** Lines for the layer stack, cursor included. */
export function listLines(ui) {
  const list = ui.list
  if (!list) return []
  const lines = [list.title]
  list.rows.forEach((row, index) => {
    lines.push((index === list.index ? ' \u25b8 ' : '   ') + row.label)
  })
  if (list.hint) lines.push('  ' + list.hint)
  return lines
}

const move = (list, delta) => {
  if (list.rows.length === 0) return
  list.index = (list.index + delta + list.rows.length) % list.rows.length
}

/**
 * @returns true when the key belonged to the panel
 */
export function handleListKey(ui, key) {
  const list = ui.list
  if (!list) return false
  if (key === '\u001b[A' || key === 'k') { move(list, -1); return true }
  if (key === '\u001b[B' || key === 'j') { move(list, 1); return true }
  if (key === '\u001b') { closeList(ui); return true }
  if (key === '\r' || key === '\n') {
    const row = list.rows[list.index]
    if (row?.onEnter) { void row.onEnter(); return true }
    return false
  }
  // A row may claim a letter (d for delete, s for steer); the panel asks the row
  // first, then the panel-level handler.
  const row = list.rows[list.index]
  const action = row?.keystrokes?.[key]
  if (action) { void action(); return true }
  if (list.onKey && list.onKey(key, row, list)) return true
  return false
}

/** The layer entry that session-view pushes into the stack. */
export function createListLayer(ui) {
  return {
    id: 'list',
    lines: () => listLines(ui),
    handleKey: key => handleListKey(ui, key),
  }
}
