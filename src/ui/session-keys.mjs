// Keyboard handling for the session view. Everything it touches arrives in one
// context object, so this module never reaches back into the view's closure.
//
// Order matters: paste markers first, then the layer stack, then the keymap,
// then plain text. A key must be offered to the most specific consumer first.
import process from 'node:process'
import { LEVELS } from './detail.mjs'
import { tokenizeKeys, normalizeKey } from './keymap.mjs'
import { applyCompletion, longestCommonPrefix } from './commands.mjs'
import { findToggleTarget, toggleThinkingFold, toggleUnitFold } from './view.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { findPasteEscape } from './bottom.mjs'

// Notes shown by the split and fold keys.
const LABELS = Object.freeze({
  noSecondSession: '没有第二个会话：open <会话1> <会话2>',
  lastPane: '只剩一格了',
  stepsFoldedPrefix: '已切换步骤组折叠（',
  stepsFoldedSuffix: '）',
  thinkingToggled: '已切换思考块展开/收起',
  selectedPrefix: '选中 ',
  selectedSuffix: '（/fold 折叠 · Esc 取消）',
  nothingToSelect: '没有可选的内容',
})

const INCOMPLETE_CSI_OR_SS3_RE = /(?:\x1b\[[0-9:;<=>?]*[ -/]*|\x1bO)$/u
const PARTIAL_PASTE_END_RE = /\x1b(?:\[(?:2(?:01?)?)?)?$/u

/**
 * @param ctx the view's state and callbacks
 * @param input where keys come from; process.stdin in production, a fake stream
 *   in tests. The keymap table, not this module, decides what a key means.
 */
export function attachKeys(ctx, input = process.stdin) {
  const {
    layout, ui, layers, details, bottom, config = {}, keymap,
    refreshCompletions, redraw, requestRedraw, noteTimer, restore,
    submit, cancel, scrollBy, moveAnchor, jumpSearch, cycleCodeBlock, toast, onExit,
  } = ctx

  const scheduleRedraw = () => {
    if (typeof requestRedraw === 'function') requestRedraw()
    else redraw?.()
  }

  const scheduleUrgentRedraw = () => {
    if (typeof requestRedraw === 'function') requestRedraw({ urgent: true })
    else redraw?.()
  }

  const showNote = (text, level = 'info') => {
    if (toast?.show) {
      toast.show(text, { level, paneIndex: layout.focus })
    } else {
      layout.extra.note = text
      noteTimer?.()
    }
  }

  const syncUiFlags = () => {
    if (ui !== bottom.state) {
      ui.pasting = bottom.state.pasting
      ui.pastingBurst = bottom.state.pastingBurst
    }
  }

  let escBuffer = ''
  let escTimer = null
  let burstRefreshTimer = null

  const clearEscTimer = () => {
    if (escTimer !== null) { clearTimeout(escTimer); escTimer = null }
  }

  const clearBurstRefreshTimer = () => {
    if (burstRefreshTimer !== null) { clearTimeout(burstRefreshTimer); burstRefreshTimer = null }
  }

  const scheduleBurstRefresh = () => {
    clearBurstRefreshTimer()
    burstRefreshTimer = setTimeout(() => {
      burstRefreshTimer = null
      refreshCompletions?.()
      scheduleRedraw()
    }, 40)
    burstRefreshTimer.unref?.()
  }

  const bottomCtx = {
    onSubmit: () => { clearBurstRefreshTimer(); void submit() },
    onLayerChange: () => { layout.prefix = false },
  }

  const dispatchTokens = (tokens, stateFlags) => {
    for (const key of tokens) {
      if (key === '\u001b[200~') {
        bottom.handleKey(key, bottomCtx)
        syncUiFlags()
        return 'enter-paste'
      }

      const norm = normalizeKey(key)

      // Global bindings come from the keymap table, so [keybindings] in the config
      // actually reaches them. /quit and Ctrl+D are the same exit, by different routes.
      const global = keymap.resolve(key, 'global')
      if (global?.action === 'app:quit') {
        if (typeof onExit === 'function') onExit()
        else { restore?.(); process.exit(0) }
        return 'quit'
      }
      if (config.splitKeys === 'alt' && /^\u001b\[1;3[ABCD]$/u.test(norm)) {
        layout.setFocus((layout.focus + 1) % layout.panes.length)
        scheduleRedraw()
        continue
      }
      if (global?.action === 'app:prefix') {
        layout.prefix = !layout.prefix
        scheduleRedraw()
        continue
      }
      if (layout.prefix) {
        layout.prefix = false
        if (norm === 'w') layout.setFocus((layout.focus + 1) % layout.panes.length)
        else if (norm === 'o') {
          if (layout.panes.length > 1) layout.split = !layout.split
          else if (typeof layout.openSplitPicker === 'function') void layout.openSplitPicker(null)
          else showNote(LABELS.noSecondSession, 'warn')
        } else if (norm === 'z') {
          layout.split = !layout.split
        } else if (norm === '-' || norm === '"') {
          if (layout.panes.length > 1) {
            layout.orientation = 'horizontal'
            layout.split = true
          } else if (typeof layout.openSplitPicker === 'function') void layout.openSplitPicker('horizontal')
          else showNote(LABELS.noSecondSession, 'warn')
        } else if (norm === '|' || norm === '\\' || norm === '%') {
          if (layout.panes.length > 1) {
            layout.orientation = 'vertical'
            layout.split = true
          } else if (typeof layout.openSplitPicker === 'function') void layout.openSplitPicker('vertical')
          else showNote(LABELS.noSecondSession, 'warn')
        } else if (norm === 'h') {
          if (typeof layout.goHome === 'function') layout.goHome()
        } else if (norm === 's') {
          if (typeof layout.swapPanes === 'function') layout.swapPanes()
        } else if (norm === 'n') {
          if (typeof layout.openSplitNew === 'function') void layout.openSplitNew()
        } else if (norm === '<') {
          layout.adjustSplitRatio?.(-0.05)
        } else if (norm === '>') {
          layout.adjustSplitRatio?.(0.05)
        } else if (norm === '=') {
          layout.resetSplitRatio?.()
        } else if (norm === 'r') {
          if (typeof layout.openRecentSwitcher === 'function') void layout.openRecentSwitcher()
        } else if (norm === 'x') {
          if (layout.panes.length <= 1) {
            showNote(LABELS.lastPane, 'warn')
          } else {
            const closedIndex = layout.focus
            const [closed] = layout.panes.splice(closedIndex, 1)
            closed.stop?.()
            toast?.clearForPane?.(closedIndex)
            layout.focus = Math.min(closedIndex, layout.panes.length - 1)
            const isSession = p => Boolean(p) && (!p.kind || p.kind === 'session')
            const sp = typeof layout.activeSessionPane === 'function'
              ? layout.activeSessionPane()
              : (layout.panes.find(isSession) ?? layout.panes[layout.focus])
            if (typeof layout.syncFocusedRefs === 'function') {
              layout.syncFocusedRefs()
            } else {
              layout.state = sp?.state ?? null
              layout.extra = sp?.extra ?? null
            }
            if (!closed?.kind || closed.kind === 'session') {
              ui.input = ''
              ui.cursor = 0
              ui.anchor = null
              ui.selectedCodeBlock = null
              stateFlags.needsCompletionRefresh = true
            }
            // The composer may have been borrowed from the pane that just went away.
            ui.editing = null
            if (ui.search && sp?.sessionId !== ui.search.sessionId) {
              ui.search = null
            }
            if (layout.panes.length === 1) layout.split = false
          }
        }
        scheduleRedraw()
        continue
      }

      const activePanel = typeof layout.getActivePanel === 'function'
        ? layout.getActivePanel()
        : (layout.activePanel ?? null)
      const focusedPane = layout.panes[layout.focus]
      const isToolPane = p => Boolean(p && (p.kind === 'files' || p.kind === 'git'))
      const targetTool = activePanel ?? (isToolPane(focusedPane) ? focusedPane : null)
      if (targetTool) {
        const mouse = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])$/u.exec(key)
        if (mouse) {
          const button = Number(mouse[1])
          const mx = Number(mouse[2])
          const my = Number(mouse[3])
          const mKind = mouse[4]
          const hit = (!activePanel && layout.split && layout.panes.length > 1 && typeof layout.paneIndexAt === 'function')
            ? layout.paneIndexAt(mx, my)
            : null
          if (button === 0 && mKind === 'M' && hit !== null && hit !== undefined && hit !== layout.focus) {
            layout.setFocus(hit)
            scheduleRedraw()
          } else if (button === 64) {
            scrollBy(3, hit)
          } else if (button === 65) {
            scrollBy(-3, hit)
          }
          continue
        }
        if (layers?.handleKey) {
          const before = layers.all?.length ?? 0
          if (layers.handleKey(key, bottomCtx)) {
            if ((layers.all?.length ?? 0) !== before) bottomCtx.onLayerChange?.()
            syncUiFlags()
            scheduleRedraw()
            continue
          }
        }
        if (typeof targetTool.handleKey === 'function' && targetTool.handleKey(norm, key)) {
          scheduleUrgentRedraw()
          continue
        }
      }
      if (global?.action === 'tools:cycle-level') {
        const activeProcessStyle = normalizeProcessStyle(
          typeof ctx.getProcessStyle === 'function' ? ctx.getProcessStyle() : config?.processStyle,
        )
        const target = findToggleTarget(layout.state, {
          anchor: ui.anchor,
          details: details.values,
          processStyle: activeProcessStyle,
        })
        if (target?.kind === 'process') {
          if (!ui.folded) ui.folded = new Set()
          const res = toggleUnitFold(ui.folded, layout.state, target.id, {
            details: details.values,
            processStyle: activeProcessStyle,
          })
          showNote(LABELS.stepsFoldedPrefix + res.id + LABELS.stepsFoldedSuffix, 'info')
          scheduleRedraw()
          continue
        }
        if (target?.kind === 'thinking') {
          if (!ui.folded) ui.folded = new Set()
          toggleThinkingFold(ui.folded, layout.state, target.id, {
            details: details.values,
            processStyle: activeProcessStyle,
          })
          showNote(LABELS.thinkingToggled, 'info')
          scheduleRedraw()
          continue
        }
        const levels = LEVELS.toolCall
        const next = levels[(levels.indexOf(details.get('toolCall')) + 1) % levels.length]
        details.set('toolCall', next)
        showNote('toolCall=' + next, 'info')
        scheduleRedraw()
        continue
      }

      if ((burstRefreshTimer !== null || stateFlags.needsCompletionRefresh) && (norm === '\t' || norm === '\r' || norm === '\n')) {
        clearBurstRefreshTimer()
        refreshCompletions?.()
        stateFlags.needsCompletionRefresh = false
      }

      // Prompt history navigation (Alt+P/N or Ctrl+Up/Down) before view scroll/bottom
      if (norm === '\u001bp' || norm === '\u001b[1;5A') {
        if (typeof layout.historyPrev === 'function' && layout.historyPrev()) {
          stateFlags.needsCompletionRefresh = true
          scheduleRedraw()
        }
        continue
      }
      if (norm === '\u001bn' || norm === '\u001b[1;5B') {
        if (typeof layout.historyNext === 'function' && layout.historyNext()) {
          stateFlags.needsCompletionRefresh = true
          scheduleRedraw()
        }
        continue
      }

      // Tab when completion popup is closed: trigger completion or apply single/LCP match
      if (norm === '\t' && (!Array.isArray(ui.completions) || ui.completions.length === 0)) {
        if (ui.input.startsWith('/') || /(^|\s)@[^\s@]*$/u.test(ui.input)) {
          refreshCompletions?.()
          if (Array.isArray(ui.completions) && ui.completions.length === 1) {
            const only = ui.completions[0]
            const next = applyCompletion(ui.input, only)
            ui.input = next
            ui.cursor = typeof only.nextCursor === 'number' ? only.nextCursor : next.length
            if ((only.source === 'at' && only.kind === 'directory') || (only.source !== 'at' && next.endsWith(' '))) {
              refreshCompletions?.()
            } else {
              ui.completions = []
              ui.completionIndex = 0
            }
          } else if (Array.isArray(ui.completions) && ui.completions.length > 1) {
            const nonAt = ui.completions.every(c => c.source !== 'at')
            if (nonAt) {
              const lcp = longestCommonPrefix(ui.completions.map(c => c.replace))
              if (lcp.length > ui.input.length) {
                ui.input = lcp
                ui.cursor = lcp.length
                refreshCompletions?.()
              }
            }
          }
          scheduleRedraw()
          continue
        }
      }

      // Composer + layer stack own input, undo, paste, layers and plain text.
      const beforeInput = ui.input
      if (bottom.handleKey(key, bottomCtx)) {
        syncUiFlags()
        if (ui.input !== beforeInput) stateFlags.needsCompletionRefresh = true
        scheduleRedraw()
        continue
      }

      if (global?.action === 'app:cancel') {
        // A5: clear the draft before cancelling the turn.
        if (ui.input.length > 0) {
          ui.input = ''
          ui.cursor = 0
          stateFlags.needsCompletionRefresh = true
          scheduleRedraw()
          continue
        }
        void cancel()
        continue
      }
      if (norm === '\r' || norm === '\n') {
        clearBurstRefreshTimer()
        void submit()
        continue
      }
      if (norm === '\u001b') {
        if (ui.editing) {
          ui.editing = null
          ui.input = ''
          ui.cursor = 0
          stateFlags.needsCompletionRefresh = true
          scheduleRedraw()
          continue
        }
        if (ui.popupOverride) { ui.popupOverride = null; scheduleRedraw(); continue }
        if (ui.completions?.length > 0) { ui.completions = []; ui.completionIndex = 0; scheduleRedraw(); continue }
        if (ui.search) { ui.search = null; scheduleRedraw(); continue }
        // The anchor is the last thing Esc gives up: a panel or a completion list
        // on top of it should close first.
        if (ui.anchor) { ui.anchor = null; ui.selectedCodeBlock = null; scheduleRedraw(); continue }
        if (ui.steer) { ui.steer = false; scheduleRedraw() }
        continue
      }
      if (norm === '\u001bc') {
        cycleCodeBlock?.(1)
        scheduleRedraw()
        continue
      }
      if ((norm === '\u0007' || norm === '\u001bg') && ui.search?.matches?.length > 0) {
        jumpSearch?.(1)
        scheduleRedraw()
        continue
      }
      const mouse = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])$/u.exec(key)
      if (mouse) {
        const button = Number(mouse[1])
        const mx = Number(mouse[2])
        const my = Number(mouse[3])
        const kind = mouse[4]
        const hit = (layout.split && layout.panes.length > 1 && typeof layout.paneIndexAt === 'function')
          ? layout.paneIndexAt(mx, my)
          : null
        if (button === 0 && kind === 'M' && hit !== null && hit !== undefined && hit !== layout.focus) {
          layout.setFocus(hit)
          scheduleRedraw()
        } else if (button === 64) {
          scrollBy(3, hit)
        } else if (button === 65) {
          scrollBy(-3, hit)
        }
        continue
      }

      // Ctrl+P / Ctrl+N and viewport bindings (including normalized SS3/VT keys).
      const view = keymap.resolve(key, 'view') ?? keymap.resolve(norm, 'view')
      if (view?.action === 'unit:prev' || view?.action === 'unit:next') {
        const moved = moveAnchor?.(view.action === 'unit:prev' ? -1 : 1)
        if (moved) showNote(LABELS.selectedPrefix + moved + LABELS.selectedSuffix, 'info')
        else showNote(LABELS.nothingToSelect, 'info')
        scheduleRedraw()
        continue
      }
      if (view?.action === 'search:next' || view?.action === 'search:prev') {
        jumpSearch?.(view.action === 'search:prev' ? -1 : 1)
        scheduleRedraw()
        continue
      }
      if (view) {
        const page = norm === '\u001b[5~' || norm === '\u001b[6~'
        if (view.action === 'scroll:up') { scrollBy(page ? 10 : 1); continue }
        if (view.action === 'scroll:down') { scrollBy(page ? -10 : -1); continue }
        if (view.action === 'scroll:top') { scrollBy(1e9); continue }
        if (view.action === 'scroll:bottom') { layout.panes[layout.focus].scroll = 0; scheduleRedraw(); continue }
      }
      if (norm === '\u001b[F') { layout.panes[layout.focus].scroll = 0; scheduleRedraw(); continue }
      if (norm === '\u001b[H') { scrollBy(1e9); continue }
    }
    return 'done'
  }

  const scheduleEscFlush = () => {
    clearEscTimer()
    escTimer = setTimeout(() => {
      escTimer = null
      const pending = escBuffer
      escBuffer = ''
      if (!pending) return
      const stateFlags = { needsCompletionRefresh: false }
      if (bottom.state.pasting) {
        // The held ESC was a possible marker prefix; no marker followed, so it was a
        // real Esc press. It ends the paste, and because the composer hands it back
        // the key goes on to the layer stack exactly like an ordinary Esc.
        const consumed = bottom.handleKey(pending, bottomCtx)
        syncUiFlags()
        if (!consumed) {
          const status = dispatchTokens(tokenizeKeys(pending), stateFlags)
          if (status === 'quit') return
        }
        scheduleRedraw()
      } else {
        const status = dispatchTokens(tokenizeKeys(pending), stateFlags)
        if (status !== 'quit' && stateFlags.needsCompletionRefresh && !bottom.state.pasting) {
          if (bottom.state.pastingBurst) scheduleBurstRefresh()
          else { clearBurstRefreshTimer(); refreshCompletions?.(); scheduleRedraw() }
        }
      }
    }, 20)
    escTimer.unref?.()
  }

  const onData = chunk => {
    clearEscTimer()
    const decoded = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '')
    let rest = escBuffer + decoded
    escBuffer = ''
    if (!rest) return

    const stateFlags = { needsCompletionRefresh: false }

    while (rest.length > 0) {
      if (bottom.state.pasting) {
        // A paste the terminal never closes must still let go. Ctrl+C, Ctrl+Z, and an
        // Esc that is not the start of a sequence end it here, before the chunk reaches
        // the composer, so the key keeps flowing down to its own handler
        // (Ctrl+C -> app:cancel). A trailing ESC is not one of those: it may be the
        // first byte of a closing marker the kernel split across chunks, so it is held
        // as a marker prefix below and only read as an Esc press when nothing follows.
        const escapeAt = findPasteEscape(rest, { trailingEsc: false })
        if (escapeAt !== -1) {
          const head = rest.slice(0, escapeAt)
          if (head.length > 0) bottom.handleKey(head, bottomCtx)
          bottom.endPaste?.()
          syncUiFlags()
          stateFlags.needsCompletionRefresh = true
          rest = rest.slice(escapeAt)
          continue
        }
        const endAt = rest.indexOf('\u001b[201~')
        if (endAt !== -1) {
          const body = rest.slice(0, endAt)
          const before = ui.input
          if (body.length > 0) bottom.handleKey(body, bottomCtx)
          bottom.handleKey('\u001b[201~', bottomCtx)
          syncUiFlags()
          if (ui.input !== before) stateFlags.needsCompletionRefresh = true
          stateFlags.endedPaste = true
          rest = rest.slice(endAt + 6)
          continue
        }
        const partial = PARTIAL_PASTE_END_RE.exec(rest)
        if (partial) {
          const body = rest.slice(0, partial.index)
          if (body.length > 0) bottom.handleKey(body, bottomCtx)
          syncUiFlags()
          escBuffer = partial[0]
          scheduleEscFlush()
          rest = ''
          break
        }
        bottom.handleKey(rest, bottomCtx)
        syncUiFlags()
        rest = ''
        break
      }

      const pasteStart = rest.indexOf('\u001b[200~')
      let segment = pasteStart !== -1 ? rest.slice(0, pasteStart) : rest
      let trailingIncomplete = ''
      if (pasteStart === -1) {
        const incomplete = INCOMPLETE_CSI_OR_SS3_RE.exec(segment)
        if (incomplete) {
          trailingIncomplete = incomplete[0]
          segment = segment.slice(0, incomplete.index)
        }
      }

      if (segment.length > 0) {
        const status = dispatchTokens(tokenizeKeys(segment), stateFlags)
        if (status === 'quit') return
      }

      if (pasteStart !== -1) {
        bottom.handleKey('\u001b[200~', bottomCtx)
        syncUiFlags()
        rest = rest.slice(pasteStart + 6)
        continue
      }

      if (trailingIncomplete) {
        escBuffer = trailingIncomplete
        scheduleEscFlush()
      }
      rest = ''
    }

    if (stateFlags.endedPaste && !bottom.state.pasting && !bottom.state.pastingBurst) {
      clearBurstRefreshTimer()
      refreshCompletions?.()
      scheduleRedraw()
    } else if (stateFlags.needsCompletionRefresh && !bottom.state.pasting) {
      if (bottom.state.pastingBurst) {
        scheduleBurstRefresh()
      } else {
        clearBurstRefreshTimer()
        refreshCompletions?.()
        scheduleRedraw()
      }
    }
  }

  input.on('data', onData)

  return () => {
    clearBurstRefreshTimer()
    clearEscTimer()
    if (typeof input.off === 'function') input.off('data', onData)
    else input.removeListener?.('data', onData)
  }
}
