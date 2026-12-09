// Keyboard handling for the session view. Everything it touches arrives in one
// context object, so this module never reaches back into the view's closure.
//
// Order matters: paste markers first, then the layer stack, then the keymap,
// then plain text. A key must be offered to the most specific consumer first.
import process from 'node:process'
import { LEVELS } from './detail.mjs'
import { tokenizeKeys, normalizeKey } from './keymap.mjs'
import { applyCompletion, longestCommonPrefix } from './commands.mjs'
import { findToggleTarget, toggleThinkingFold, toggleUnitFold, createFoldState, isFoldState } from './view.mjs'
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
    panes,
    appearance,
    ui,
    layers,
    bottom,
    keymap,
    refreshCompletions,
    redraw,
    requestRedraw,
    noteTimer,
    restore,
    submit,
    cancel,
    scrollBy,
    moveAnchor,
    jumpSearch,
    cycleCodeBlock,
    toast,
    onExit,
    onHome,
    openSplitPicker,
    openSplitNew,
    openRecentSwitcher,
    swapPanes,
    adjustSplitRatio,
    resetSplitRatio,
    paneIndexAt,
    historyPrev,
    historyNext,
  } = ctx
  const details = appearance.details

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
      toast.show(text, { level, paneIndex: panes.focus })
    } else if (panes.extra) {
      panes.extra.note = text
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
    onLayerChange: () => { panes.prefix = false },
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
      if (appearance?.splitKeys === 'alt' && /^\u001b\[1;3[ABCD]$/u.test(norm)) {
        panes.focusNext()
        scheduleRedraw()
        continue
      }
      if (global?.action === 'app:prefix') {
        panes.prefix = !panes.prefix
        scheduleRedraw()
        continue
      }
      if (panes.prefix) {
        panes.prefix = false
        if (norm === 'w') panes.focusNext()
        else if (norm === 'o') {
          if (panes.count > 1) panes.toggleSplit()
          else if (typeof openSplitPicker === 'function') void openSplitPicker(null)
          else showNote(LABELS.noSecondSession, 'warn')
        } else if (norm === 'z') {
          panes.toggleSplit()
        } else if (norm === '-' || norm === '"') {
          if (panes.count > 1) {
            panes.setOrientation('horizontal', { ensureSplit: true })
          } else if (typeof openSplitPicker === 'function') void openSplitPicker('horizontal')
          else showNote(LABELS.noSecondSession, 'warn')
        } else if (norm === '|' || norm === '\\' || norm === '%') {
          if (panes.count > 1) {
            panes.setOrientation('vertical', { ensureSplit: true })
          } else if (typeof openSplitPicker === 'function') void openSplitPicker('vertical')
          else showNote(LABELS.noSecondSession, 'warn')
        } else if (norm === 'h') {
          if (typeof onHome === 'function') onHome()
        } else if (norm === 's') {
          if (typeof swapPanes === 'function') swapPanes()
          else panes.swapPanes()
        } else if (norm === 'n') {
          if (typeof openSplitNew === 'function') void openSplitNew()
        } else if (norm === '<') {
          adjustSplitRatio?.(-0.05)
        } else if (norm === '>') {
          adjustSplitRatio?.(0.05)
        } else if (norm === '=') {
          resetSplitRatio?.()
        } else if (norm === 'r') {
          if (typeof openRecentSwitcher === 'function') void openRecentSwitcher()
        } else if (norm === 'x') {
          const res = panes.closePane()
          if (!res.closed) {
            showNote(LABELS.lastPane, 'warn')
          } else if (res.wasSession) {
            stateFlags.needsCompletionRefresh = true
          }
        }
        scheduleRedraw()
        continue
      }

      const activePanel = panes.activePanel ?? null
      const focusedPane = panes.focusedPane
      const targetTool = activePanel ?? (typeof focusedPane?.handleKey === 'function' ? focusedPane : null)
      if (targetTool) {
        const mouse = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])$/u.exec(key)
        if (mouse) {
          const button = Number(mouse[1])
          const mx = Number(mouse[2])
          const my = Number(mouse[3])
          const mKind = mouse[4]
          const hit = (!activePanel && panes.split && panes.count > 1 && typeof paneIndexAt === 'function')
            ? paneIndexAt(mx, my)
            : null
          if (button === 0 && mKind === 'M' && hit !== null && hit !== undefined && hit !== panes.focus) {
            panes.setFocus(hit)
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
        const activeProcessStyle = normalizeProcessStyle(appearance?.processStyle)
        const target = findToggleTarget(panes.state, {
          anchor: ui.anchor,
          details: details.values,
          processStyle: activeProcessStyle,
        })
        if (target?.kind === 'process') {
          if (!isFoldState(ui.folded)) ui.folded = createFoldState(ui.folded)
          const res = toggleUnitFold(ui.folded, panes.state, target.id, {
            details: details.values,
            processStyle: activeProcessStyle,
          })
          showNote(LABELS.stepsFoldedPrefix + res.id + LABELS.stepsFoldedSuffix, 'info')
          scheduleRedraw()
          continue
        }
        if (target?.kind === 'thinking') {
          if (!isFoldState(ui.folded)) ui.folded = createFoldState(ui.folded)
          toggleThinkingFold(ui.folded, panes.state, target.id, {
            details: details.values,
            processStyle: activeProcessStyle,
          })
          showNote(LABELS.thinkingToggled, 'info')
          scheduleRedraw()
          continue
        }
        const levels = LEVELS.toolCall
        const next = levels[(levels.indexOf(details.get('toolCall')) + 1) % levels.length]
        if (typeof appearance?.setDetail === 'function') appearance.setDetail('toolCall', next)
        else details.set('toolCall', next)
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
        if (typeof historyPrev === 'function' && historyPrev()) {
          stateFlags.needsCompletionRefresh = true
          scheduleRedraw()
        }
        continue
      }
      if (norm === '\u001bn' || norm === '\u001b[1;5B') {
        if (typeof historyNext === 'function' && historyNext()) {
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
        const hit = (panes.split && panes.count > 1 && typeof paneIndexAt === 'function')
          ? paneIndexAt(mx, my)
          : null
        if (button === 0 && kind === 'M' && hit !== null && hit !== undefined && hit !== panes.focus) {
          panes.setFocus(hit)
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
        if (view.action === 'scroll:bottom') { if (panes.focusedPane) panes.focusedPane.scroll = 0; scheduleRedraw(); continue }
      }
      if (norm === '\u001b[F') { if (panes.focusedPane) panes.focusedPane.scroll = 0; scheduleRedraw(); continue }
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
