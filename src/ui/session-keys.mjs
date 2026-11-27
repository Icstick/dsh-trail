// Keyboard handling for the session view. Everything it touches arrives in one
// context object, so this module never reaches back into the view's closure.
//
// Order matters: paste markers first, then the layer stack, then the keymap,
// then plain text. A key must be offered to the most specific consumer first.
import process from 'node:process'
import { LEVELS } from './detail.mjs'
import { applyCompletion } from './commands.mjs'

/**
 * @param ctx the view's state and callbacks
 * @param input where keys come from; process.stdin in production, a fake stream
 *   in tests. The keymap table, not this module, decides what a key means.
 */
export function attachKeys(ctx, input = process.stdin) {
  const {
    layout, ui, pending, layers, details, bottom, config, isApproval, keymap,
    answerApproval, answerPending, settlePending, toggleOption,
    refreshCompletions, redraw, requestRedraw, noteTimer, restore,
    submit, cancel, scrollBy, moveAnchor,
  } = ctx
let pasting = false
input.on('data', chunk => {
  for (const key of chunk.match(/\x1b\[200~|\x1b\[201~|\x1b\[<[0-9;]+[Mm]|\x1b\[[0-9;~]*[A-Za-z~]|[\s\S]/gu) ?? []) {
    if (key === '\u001b[200~') { pasting = true; continue }
    if (key === '\u001b[201~') { pasting = false; continue }
    if (pasting) {
      if (key === '\r' || key === '\n') ui.input += '\n'
      else if (key.charCodeAt(0) >= 0x20) ui.input += key
      refreshCompletions(); redraw(); continue
    }
    // Global bindings come from the keymap table, so [keybindings] in the config
    // actually reaches them. /quit and Ctrl+D are the same exit, by different routes.
    const global = keymap.resolve(key, 'global')
    if (global?.action === 'app:quit') { restore(); process.exit(0) }
    if (pending.first) {
      const composerEmpty = ui.input.length === 0
      if (isApproval(pending.first.event)) {
        if ((key === 'y' || key === 'Y') && composerEmpty) { void answerApproval('allowed-once'); continue }
        if ((key === 'n' || key === 'N') && composerEmpty) { void answerApproval('rejected'); continue }
      } else {
        // A4: digits are shortcuts only while the composer is empty; otherwise
        // the user is typing and a digit is just a digit.
        if (/^[1-9]$/u.test(key) && composerEmpty) { toggleOption(Number(key)); continue }
        if (key === '\r' || key === '\n') { void answerPending(); continue }
      }
      if (key === '\u001b' || key === '\u0003') { void settlePending({ kind: 'next' }); continue }
      // Everything else goes to the composer so a draft is never swallowed.
      if (!bottom.handleKey(key, {
        onSubmit: () => void answerPending(),
        onLayerChange: () => { layout.prefix = false },
      })) continue
      refreshCompletions(); redraw(); continue
    }
    if (config.splitKeys === 'alt' && /\u001b\[1;3[ABCD]/.test(key)) {
      layout.setFocus((layout.focus + 1) % layout.panes.length); continue
    }
    if (global?.action === 'app:prefix') { layout.prefix = !layout.prefix; requestRedraw(); continue }
    if (layout.prefix) {
      layout.prefix = false
      if (key === 'w') layout.setFocus((layout.focus + 1) % layout.panes.length)
      else if (key === 'o') { if (layout.panes.length > 1) layout.split = !layout.split; else { layout.extra.note = '没有第二个会话：open <会话1> <会话2>'; noteTimer() } }
      else if (key === 'z') { layout.split = !layout.split }
      else if (key === '-' || key === '"') {
        layout.orientation = 'horizontal'
        if (layout.panes.length > 1) layout.split = true
        else { layout.extra.note = '没有第二个会话：open <会话1> <会话2>'; noteTimer() }
      }
      else if (key === '|' || key === '\\' || key === '%') {
        layout.orientation = 'vertical'
        if (layout.panes.length > 1) layout.split = true
        else { layout.extra.note = '没有第二个会话：open <会话1> <会话2>'; noteTimer() }
      }
      else if (key === 'x') {
        if (layout.panes.length <= 1) { layout.extra.note = '只剩一格了'; noteTimer() }
        else {
          const [closed] = layout.panes.splice(layout.focus, 1)
          closed.stop()
          layout.focus = Math.min(layout.focus, layout.panes.length - 1)
          layout.state = layout.panes[layout.focus].state
          layout.extra = layout.panes[layout.focus].extra
          ui.input = ''
          if (layout.panes.length === 1) layout.split = false
        }
      }
      requestRedraw()
      continue
    }
    if (global?.action === 'tools:cycle-level') {
      const levels = LEVELS.toolCall
      const next = levels[(levels.indexOf(details.get('toolCall')) + 1) % levels.length]
      details.set('toolCall', next)
      layout.extra.note = 'toolCall=' + next
      noteTimer(); requestRedraw(); continue
    }
    // Composer owns input, undo, paste and plain text from here on.
    if (bottom.handleKey(key, {
      onSubmit: () => void submit(),
      onLayerChange: () => { layout.prefix = false },
    })) { refreshCompletions(); redraw(); continue }
    if (global?.action === 'app:cancel') {
      // A5: clear the draft before cancelling the turn.
      if (ui.input.length > 0) { ui.input = ''; refreshCompletions(); redraw(); continue }
      void cancel(); continue
    }
    // Shift+Enter: kitty CSI-u, xterm modifyOtherKeys, and the legacy ESC-CR form.
    if (key === '\u001b[13;2u' || key === '\u001b[27;2;13~' || key === '\u001b\r') {
      ui.input += '\n'; refreshCompletions(); redraw(); continue
    }
    if (key === '\r' || key === '\n') { void submit(); continue }
    if (key === '\u007f' || key === '\b') { ui.input = ui.input.slice(0, -1); refreshCompletions(); redraw(); continue }
    if (key === '\u0015') { ui.input = ''; refreshCompletions(); redraw(); continue }
    if (key === '\t' && ui.completions.length > 0) {
      ui.input = applyCompletion(ui.input, ui.completions[ui.completionIndex])
      refreshCompletions()
      redraw(); continue
    }
    if ((key === '\u001b[A' || key === '\u001b[B') && ui.completions.length > 0) {
      const step = key === '\u001b[A' ? -1 : 1
      const size = ui.completions.length
      ui.completionIndex = (ui.completionIndex + step + size) % size
      redraw(); continue
    }
    if (key === '\u001b') {
      if (ui.editing) { ui.editing = null; ui.input = ''; refreshCompletions(); redraw(); continue }
      if (ui.popupOverride) { ui.popupOverride = null; redraw(); continue }
      if (ui.completions.length > 0) { ui.completions = []; redraw(); continue }
      // The anchor is the last thing Esc gives up: a panel or a completion list
      // on top of it should close first.
      if (ui.anchor) { ui.anchor = null; redraw(); continue }
      if (ui.steer) { ui.steer = false; redraw() }
      continue
    }
    const mouse = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])$/u.exec(key)
    if (mouse) {
      const button = Number(mouse[1])
      if (button === 64) scrollBy(3)
      else if (button === 65) scrollBy(-3)
      continue
    }
    // Ctrl+P / Ctrl+N walk the messages that drew something, and the viewport
    // follows the anchor so the reader never loses it. The keys come from the
    // table, so /help lists them and a config can rebind them.
    const unitHit = keymap.resolve(key, 'view')
    if (unitHit?.action === 'unit:prev' || unitHit?.action === 'unit:next') {
      const moved = moveAnchor?.(unitHit.action === 'unit:prev' ? -1 : 1)
      if (moved) { layout.extra.note = '选中 ' + moved + '（/fold 收起来 · Esc 取消）'; noteTimer() }
      else layout.extra.note = '这条会话还没有可选的内容'
      requestRedraw(); continue
    }

    // Viewport bindings, also from the table: a page key moves ten rows, a line
    // key moves one, and a config override keeps its own key without losing that.
    const view = keymap.resolve(key, 'view')
    if (view) {
      const page = key === '\u001b[5~' || key === '\u001b[6~'
      if (view.action === 'scroll:up') { scrollBy(page ? 10 : 1); continue }
      if (view.action === 'scroll:down') { scrollBy(page ? -10 : -1); continue }
      if (view.action === 'scroll:top') { scrollBy(1e9); continue }
      if (view.action === 'scroll:bottom') { layout.panes[layout.focus].scroll = 0; redraw(); continue }
    }
    if (key === '\u001b[4~') { layout.panes[layout.focus].scroll = 0; redraw(); continue }
    if (key === '\u001b[1~') { scrollBy(1e9); continue }
    if (key.charCodeAt(0) < 0x20) continue
    // A slash command already starts with "/"; typing the slash again while the
    // command name is still being typed must not produce "//trajectory".
    if (key === '/' && ui.input.startsWith('/') && !ui.input.includes(' ')) continue
    ui.input += key
    refreshCompletions()
    redraw()
  }
})

  return () => input.removeAllListeners('data')
}
