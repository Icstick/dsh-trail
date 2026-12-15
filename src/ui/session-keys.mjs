// Keyboard handling for the session view. Everything it touches arrives in one
// context object, so this module never reaches back into the view's closure.
//
// Order matters: paste markers first, then the layer stack, then the keymap,
// then plain text. A key must be offered to the most specific consumer first.
import process from 'node:process'
import { LEVELS } from './detail.mjs'
import { normalizeKey } from './keymap.mjs'
import { applyCompletion, longestCommonPrefix } from './commands.mjs'
import { findToggleTarget, toggleThinkingFold, toggleUnitFold, createFoldState, isFoldState } from './view.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { PASTE_START, PASTE_END, createInputProcessor } from './input-editor.mjs'
import { defineLabels } from '../i18n.mjs'

// Notes shown by the split and fold keys.
const LABELS = defineLabels('sessionKeys', {
  noSecondSession: '没有第二个会话：open <会话1> <会话2>',
  lastPane: '只剩一格了',
  stepsFoldedPrefix: '已切换步骤组折叠（',
  stepsFoldedSuffix: '）',
  thinkingToggled: '已切换思考块展开/收起',
  selectedPrefix: '选中 ',
  selectedSuffix: '（/fold 折叠 · Esc 取消）',
  nothingToSelect: '没有可选的内容',
})

const SGR_MOUSE_RE = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])$/u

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
    focusTracker = null,
    palette = null,
    openInbox = null,
    openMonitor = null,
    togglePin = null,
    openPins = null,
    cyclePin = null,
    openExternalEditorAction = null,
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

  let burstRefreshTimer = null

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
    onLayerChange: () => { panes.prefix = false; ui.ctrlXPrefix = false },
  }

  const handleSgrMouse = (key, allowPaneHit) => {
    const mouse = SGR_MOUSE_RE.exec(key)
    if (!mouse) return false
    const button = Number(mouse[1])
    const mx = Number(mouse[2])
    const my = Number(mouse[3])
    const kind = mouse[4]
    const hit = (allowPaneHit && panes.split && panes.count > 1 && typeof paneIndexAt === 'function')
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
    return true
  }

  const handleClosedTabCompletion = () => {
    if (!ui.input.startsWith('/') && !/(^|\s)@[^\s@]*$/u.test(ui.input)) return false
    refreshCompletions?.()
    if (!Array.isArray(ui.completions) || ui.completions.length === 0) {
      scheduleRedraw()
      return true
    }
    if (ui.completions.length === 1) {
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
    } else {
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
    return true
  }

  const handlePrefixKey = (norm, stateFlags) => {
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
    } else if (norm === 'i') {
      if (typeof openInbox === 'function') void openInbox()
    } else if (norm === 'm') {
      if (typeof openMonitor === 'function') void openMonitor()
    } else if (norm === 'p') {
      if (typeof togglePin === 'function') void togglePin()
    } else if (norm === 'P') {
      if (typeof openPins === 'function') void openPins()
    } else if (norm === ']') {
      if (typeof cyclePin === 'function') void cyclePin(1)
    } else if (norm === '[') {
      if (typeof cyclePin === 'function') void cyclePin(-1)
    } else if (norm === 'x') {
      const res = panes.closePane()
      if (!res.closed) {
        showNote(LABELS.lastPane, 'warn')
      } else if (res.wasSession) {
        stateFlags.needsCompletionRefresh = true
      }
    }
    scheduleRedraw()
  }

  const handleToolTarget = (targetTool, activePanel, key, norm) => {
    if (handleSgrMouse(key, !activePanel)) return true
    if (layers?.handleKey) {
      const before = layers.all?.length ?? 0
      if (layers.handleKey(key, bottomCtx)) {
        if ((layers.all?.length ?? 0) !== before) bottomCtx.onLayerChange?.()
        syncUiFlags()
        scheduleRedraw()
        return true
      }
    }
    if (typeof targetTool.handleKey === 'function' && targetTool.handleKey(norm, key)) {
      scheduleUrgentRedraw()
      return true
    }
    return false
  }

  const handleCycleLevel = () => {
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
      return
    }
    if (target?.kind === 'thinking') {
      if (!isFoldState(ui.folded)) ui.folded = createFoldState(ui.folded)
      toggleThinkingFold(ui.folded, panes.state, target.id, {
        details: details.values,
        processStyle: activeProcessStyle,
      })
      showNote(LABELS.thinkingToggled, 'info')
      scheduleRedraw()
      return
    }
    const levels = LEVELS.toolCall
    const next = levels[(levels.indexOf(details.get('toolCall')) + 1) % levels.length]
    if (typeof appearance?.setDetail === 'function') appearance.setDetail('toolCall', next)
    else details.set('toolCall', next)
    showNote('toolCall=' + next, 'info')
    scheduleRedraw()
  }

  const handleEscapeKey = stateFlags => {
    if (ui.editing) {
      ui.editing = null
      ui.input = ''
      ui.cursor = 0
      stateFlags.needsCompletionRefresh = true
      scheduleRedraw()
      return
    }
    if (ui.popupOverride) { ui.popupOverride = null; scheduleRedraw(); return }
    if (ui.completions?.length > 0) { ui.completions = []; ui.completionIndex = 0; scheduleRedraw(); return }
    if (ui.search) { ui.search = null; scheduleRedraw(); return }
    // The anchor is the last thing Esc gives up: a panel or a completion list
    // on top of it should close first.
    if (ui.anchor) { ui.anchor = null; ui.selectedCodeBlock = null; scheduleRedraw(); return }
    if (ui.steer) { ui.steer = false; scheduleRedraw() }
  }

  const dispatchKey = (key, stateFlags) => {
    // 1. Focus tracking sequences (\x1b[I / \x1b[O) MUST be intercepted first.
    if (focusTracker?.handleSequence?.(key)) {
      return 'continue'
    }

    const norm = normalizeKey(key)

    // 2. Global bindings (`app:quit`, `alt` splitKeys, `app:prefix`) & `panes.prefix` (`Ctrl+B ...`).
    const global = keymap.resolve(key, 'global')
    if (global?.action === 'app:quit') {
      if (typeof onExit === 'function') onExit()
      else { restore?.(); process.exit(0) }
      return 'quit'
    }
    if (palette?.isOpen()) {
      palette.handleKey(norm)
      return 'continue'
    }
    const paletteChord = panes.prefix && norm === 'k'
    if (palette && (paletteChord || (!global && norm === '\u000b' && ui.cursor === ui.input.length))) {
      panes.prefix = false
      if (!(layers.all ?? []).some(layer => layer.modal && layer.isOpen?.())) {
        clearBurstRefreshTimer()
        ui.ctrlXPrefix = false
        palette.open()
      }
      return 'continue'
    }
    if (appearance?.splitKeys === 'alt' && /^\u001b\[1;3[ABCD]$/u.test(norm)) {
      panes.focusNext()
      scheduleRedraw()
      return 'continue'
    }
    if (global?.action === 'app:prefix') {
      ui.ctrlXPrefix = false
      panes.prefix = !panes.prefix
      scheduleRedraw()
      return 'continue'
    }
    if (panes.prefix) {
      handlePrefixKey(norm, stateFlags)
      return 'continue'
    }

    // 3. Ctrl+X chord BEFORE targetTool and bottom.handleKey (so editLineKey's Ctrl+E
    //    End-of-line binding does not swallow Ctrl+X Ctrl+E).
    if (ui.ctrlXPrefix) {
      ui.ctrlXPrefix = false
      const modalOpen = (layers?.all ?? []).some(l => l.modal && l.isOpen?.())
      if (!modalOpen) {
        if (norm === '\u0005') {
          void openExternalEditorAction?.()
          return 'continue'
        }
        if (norm === '\u001b') {
          scheduleRedraw()
          return 'continue'
        }
      }
      scheduleRedraw()
    }

    // 4. Target tool / active panel / layers.
    const activePanel = panes.activePanel ?? null
    const focusedPane = panes.focusedPane
    const targetTool = activePanel ?? (typeof focusedPane?.handleKey === 'function' ? focusedPane : null)
    if (targetTool && handleToolTarget(targetTool, activePanel, key, norm)) {
      return 'continue'
    }

    if (global?.action === 'tools:cycle-level') {
      handleCycleLevel()
      return 'continue'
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
      return 'continue'
    }
    if (norm === '\u001bn' || norm === '\u001b[1;5B') {
      if (typeof historyNext === 'function' && historyNext()) {
        stateFlags.needsCompletionRefresh = true
        scheduleRedraw()
      }
      return 'continue'
    }

    // Tab when completion popup is closed: trigger completion or apply single/LCP match
    if (norm === '\t' && (!Array.isArray(ui.completions) || ui.completions.length === 0)) {
      if (handleClosedTabCompletion()) return 'continue'
    }

    // Composer + layer stack own input, undo, paste, layers and plain text.
    const beforeInput = ui.input
    if (bottom.handleKey(key, bottomCtx)) {
      syncUiFlags()
      if (ui.input !== beforeInput) stateFlags.needsCompletionRefresh = true
      scheduleRedraw()
      return 'continue'
    }

    if (global?.action === 'app:cancel') {
      // A5: clear the draft before cancelling the turn.
      if (ui.input.length > 0) {
        ui.input = ''
        ui.cursor = 0
        stateFlags.needsCompletionRefresh = true
        scheduleRedraw()
        return 'continue'
      }
      void cancel()
      return 'continue'
    }
    if (norm === '\r' || norm === '\n') {
      clearBurstRefreshTimer()
      void submit()
      return 'continue'
    }
    if (norm === '\u001b') {
      handleEscapeKey(stateFlags)
      return 'continue'
    }
    if (norm === '\u001bc') {
      cycleCodeBlock?.(1)
      scheduleRedraw()
      return 'continue'
    }
    if ((norm === '\u0007' || norm === '\u001bg') && ui.search?.matches?.length > 0) {
      jumpSearch?.(1)
      scheduleRedraw()
      return 'continue'
    }
    if (handleSgrMouse(key, true)) {
      return 'continue'
    }

    // Ctrl+P / Ctrl+N and viewport bindings (including normalized SS3/VT keys).
    const view = keymap.resolve(key, 'view') ?? keymap.resolve(norm, 'view')
    if (view?.action === 'unit:prev' || view?.action === 'unit:next') {
      const moved = moveAnchor?.(view.action === 'unit:prev' ? -1 : 1)
      if (moved) showNote(LABELS.selectedPrefix + moved + LABELS.selectedSuffix, 'info')
      else showNote(LABELS.nothingToSelect, 'info')
      scheduleRedraw()
      return 'continue'
    }
    if (view?.action === 'search:next' || view?.action === 'search:prev') {
      jumpSearch?.(view.action === 'search:prev' ? -1 : 1)
      scheduleRedraw()
      return 'continue'
    }
    if (view) {
      const page = norm === '\u001b[5~' || norm === '\u001b[6~'
      if (view.action === 'scroll:up') { scrollBy(page ? 10 : 1); return 'continue' }
      if (view.action === 'scroll:down') { scrollBy(page ? -10 : -1); return 'continue' }
      if (view.action === 'scroll:top') { scrollBy(1e9); return 'continue' }
      if (view.action === 'scroll:bottom') { if (panes.focusedPane) panes.focusedPane.scroll = 0; scheduleRedraw(); return 'continue' }
    }
    if (norm === '\u001b[F') { if (panes.focusedPane) panes.focusedPane.scroll = 0; scheduleRedraw(); return 'continue' }
    if (norm === '\u001b[H') { scrollBy(1e9); return 'continue' }

    // 6. Arm Ctrl+X prefix ONLY when no modal layer is open.
    if (norm === '\u0018' && !(layers?.all ?? []).some(l => l.modal && l.isOpen?.())) {
      ui.ctrlXPrefix = true
      scheduleRedraw()
      return 'continue'
    }
    return 'continue'
  }

  const processEvents = (events, stateFlags, { fromFlush = false } = {}) => {
    for (const ev of events) {
      // Keep paste boundaries and the watchdog in Bottom, even when the
      // palette consumes the body across several stdin chunks.
      if (palette?.isOpen() && ev.type === 'paste') {
        palette.handleKey(ev.text.replace(/[\x00-\x1f\x7f-\x9f]/gu, ' '))
        continue
      }
      if (palette?.isOpen() && ev.type === 'paste-end') {
        bottom.endPaste?.({ silent: true })
        syncUiFlags()
        continue
      }
      if (ev.type === 'paste-start') {
        bottom.handleKey(PASTE_START, bottomCtx)
        syncUiFlags()
        continue
      }
      if (ev.type === 'paste') {
        const before = ui.input
        bottom.handleKey(ev.text, bottomCtx)
        syncUiFlags()
        if (ui.input !== before) stateFlags.needsCompletionRefresh = true
        continue
      }
      if (ev.type === 'paste-end') {
        if (ev.reason === 'escape') {
          bottom.endPaste?.({ silent: true })
          syncUiFlags()
          stateFlags.needsCompletionRefresh = true
        } else {
          bottom.handleKey(PASTE_END, bottomCtx)
          syncUiFlags()
          stateFlags.endedPaste = true
        }
        continue
      }
      if (dispatchKey(ev.key, stateFlags) === 'quit') return 'quit'
    }

    if (fromFlush) {
      if (stateFlags.needsCompletionRefresh && !bottom.state.pasting) {
        if (bottom.state.pastingBurst) scheduleBurstRefresh()
        else { clearBurstRefreshTimer(); refreshCompletions?.(); scheduleRedraw() }
      } else {
        scheduleRedraw()
      }
      return 'done'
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
    return 'done'
  }

  const processor = createInputProcessor({
    preserveNewlines: true,
    holdIncompleteCsi: true,
    escFlushMs: 20,
    rawPaste: true,
    emitPasteBoundaries: true,
    isPasting: () => bottom.state.pasting,
    onFlush: events => {
      processEvents(events, { needsCompletionRefresh: false }, { fromFlush: true })
    },
  })

  const onData = chunk => {
    const events = processor(chunk)
    if (events.length === 0) return
    processEvents(events, { needsCompletionRefresh: false })
  }

  input.on('data', onData)

  return () => {
    clearBurstRefreshTimer()
    processor.dispose()
    if (typeof input.off === 'function') input.off('data', onData)
    else input.removeListener?.('data', onData)
  }
}
