// Sending and cancelling a turn. Both need the focused pane, the composer state
// and the status note; those arrive through a context whose focus/state/extra
// are getters so they always reflect the current pane.
import { randomUUID } from 'node:crypto'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipFlat } from './width.mjs'
import { runCommand } from './commands-run.mjs'
import { applyCompletion } from './commands.mjs'

// Status notes shown after a send, a cancel or a queue edit.
const LABELS = Object.freeze({
  queueRewritten: '已改写排队项',
  queueGone: '这条已经不在队列里了（大概已经开始跑了）',
  rewriteFailed: '改写失败：',
  steerHint: '插话模式 · Enter 发送 · Esc 退出',
  hostRefused: 'Host 未接受',
  steered: '已插话',
  queued: '已排队',
  sent: '已发送',
  sendFailed: '发送失败：',
  nothingRunning: '当前无运行中回合',
  cancelRequested: '已请求取消',
  cancelFailed: '取消失败：',
})

export function createActions(ctx) {
  const { rpc, ui, panes, details, noteTimer, redraw, restore, openInPane, workspaces, keymap, jumpToSeq, jumpSearch } = ctx

  const isSessionPane = p => Boolean(p) && (p.kind === undefined || p.kind === 'session')
  const getTargetSessionPane = () => {
    if (typeof ctx.activeSessionPane === 'function') return ctx.activeSessionPane()
    const cur = panes[ctx.focus]
    if (isSessionPane(cur)) return cur
    return panes.find(isSessionPane) ?? cur
  }

  const setInput = value => {
    const next = String(value ?? '')
    ui.input = next
    ui.cursor = next.length
  }

  const showNote = (text, level = 'info') => {
    if (ctx.toast?.show) {
      ctx.toast.show(text, { level, paneIndex: ctx.focus })
    } else {
      ctx.extra.note = text
      noteTimer?.()
    }
  }

  const formatErr = error =>
    clipFlat(stripTerminalControls(String(error?.message ?? error), { preserveNewlines: false }), 50)

  const exitHandler = typeof ctx.onExit === 'function'
    ? ctx.onExit
    : (typeof ctx.exit === 'function' ? ctx.exit : () => { restore?.(); process.exit(0) })

  const submit = async () => {
    // Enter while editing a queued item replaces that item instead of sending a
    // prompt: the composer was borrowed to type the replacement.
    if (ui.editing) {
      const { itemId, sessionId: editingSessionId } = ui.editing
      const replacement = ui.input.trim()
      ui.editing = null
      setInput('')
      const targetPane = getTargetSessionPane()
      // The edit was borrowed from one session's queue. If the focused pane moved
      // on, sending it would rewrite (or fail to find) an item in another session's
      // queue and report it as "already running" -- drop it here instead.
      const movedOn = editingSessionId != null && String(editingSessionId) !== ''
        && String(editingSessionId) !== String(targetPane?.sessionId ?? '')
      if (movedOn) {
        showNote('已切换会话，丢弃这次排队项编辑', 'warn')
        redraw()
        return
      }
      if (replacement) {
        try {
          await rpc('session/updateQueue', { request: {
            sessionId: targetPane.sessionId, itemId, action: { kind: 'edit', content: [{ type: 'text', text: replacement }] },
          } })
          showNote(LABELS.queueRewritten, 'success')
        } catch (error) {
          const rawMsg = String(error?.message ?? error)
          // A queued item can start running while the panel is open; by the time
          // the replacement is typed the identity is gone.
          if (/queue-item-not-found/.test(rawMsg)) {
            showNote(LABELS.queueGone, 'warn')
          } else {
            showNote(LABELS.rewriteFailed + formatErr(error), 'error')
          }
        }
      } else if (!ctx.toast?.show) {
        noteTimer?.()
      }
      redraw(); return
    }
    // Enter on an open command list picks what the cursor is on and runs it,
    // rather than submitting whatever half-typed text is in the box.
    if (ui.completions.length > 0) {
      const picked = ui.completions[ui.completionIndex]
      const completed = picked ? applyCompletion(ui.input, picked) : null
      setInput(completed ?? ui.input)
      ui.completions = []
      ui.completionIndex = 0
    }
    const raw = ui.input.trim()
    if (!raw) return
    ctx.recordHistory?.(raw)
    setInput('')
    ui.completions = []
    let text = raw
    let mode = ui.steer ? 'steer' : 'queue'
    if (raw === '/steer') {
      ui.steer = true
      showNote(LABELS.steerHint, 'info')
      redraw(); return
    }
    if (raw.startsWith('/steer ')) { mode = 'steer'; text = raw.slice(7).trim() }
    const targetSessionPane = getTargetSessionPane()
    if (await runCommand(text, {
      state: ctx.state, details, rpc, ui, extra: ctx.extra, noteTimer, redraw,
      toast: ctx.toast,
      syntaxHighlight: ctx.syntaxHighlight,
      codeBlockPrefix: ctx.codeBlockPrefix,
      sessionId: targetSessionPane?.sessionId,
      paneIndex: ctx.focus,
      workspaces, keymap, jumpToSeq, jumpSearch,
      // Commands that produce a Session (fork) open it in the pane they came from.
      openInPane: nextId => openInPane(targetSessionPane)(nextId),
      openSplit: ctx.openSplit,
      openSplitPicker: ctx.openSplitPicker,
      openSplitNew: ctx.openSplitNew,
      openRecentSwitcher: ctx.openRecentSwitcher,
      openFilesView: ctx.openFilesView,
      openGitView: ctx.openGitView,
      openFilesSplit: ctx.openFilesSplit,
      openGitSplit: ctx.openGitSplit,
      setTheme: ctx.setTheme,
      getThemeName: ctx.getThemeName,
      setArtPack: ctx.setArtPack,
      getArtPack: ctx.getArtPack,
      setContrast: ctx.setContrast,
      getContrast: ctx.getContrast,
      palette: typeof ctx.getPalette === 'function' ? ctx.getPalette() : ctx.palette,
      capability: typeof ctx.getCapability === 'function' ? ctx.getCapability() : ctx.capability,
      width: typeof ctx.getWidth === 'function' ? ctx.getWidth() : ctx.width,
      setOuterBorder: ctx.setOuterBorder,
      getStatusBarLayout: ctx.getStatusBarLayout,
      setStatusBarLayout: ctx.setStatusBarLayout,
      getProcessStyle: ctx.getProcessStyle,
      setProcessStyle: ctx.setProcessStyle,
      getShowSessionId: ctx.getShowSessionId,
      setShowSessionId: ctx.setShowSessionId,
      getShowBranch: ctx.getShowBranch,
      setShowBranch: ctx.setShowBranch,
      getShowSparkline: ctx.getShowSparkline,
      setShowSparkline: ctx.setShowSparkline,
      getMascotMode: ctx.getMascotMode,
      setMascotMode: ctx.setMascotMode,
      copy: ctx.copy,
      stream: ctx.stream,
      osc52Available: ctx.osc52Available,
      clipboardWrite: ctx.clipboardWrite,
      clipboardExec: ctx.clipboardExec,
      writeFile: ctx.writeFile,
      goHome: ctx.onHome,
      exit: exitHandler,
      onExit: exitHandler,
    })) return
    if (mode === 'steer') ui.steer = false
    redraw()
    const targetPane = getTargetSessionPane()
    const targetSessionId = targetPane.sessionId
    const targetExtra = targetPane.extra
    try {
      const receipt = await rpc('session/prompt', { request: {
        sessionId: targetSessionId, requestId: randomUUID(), mode, content: [{ type: 'text', text }],
      } })
      void targetPane.refreshQueue()
      if (receipt && receipt.accepted === false) showNote(LABELS.hostRefused, 'warn')
      else showNote(mode === 'steer' ? LABELS.steered : (targetExtra.running ? LABELS.queued : LABELS.sent), 'success')
    } catch (error) {
      // Put the draft back so a failed send does not cost the text. Anything the
      // user typed since is kept: only an empty composer is restored into.
      if (!ui.input) setInput(raw)
      showNote(LABELS.sendFailed + formatErr(error), 'error')
    }
    redraw()
  }

  const cancel = async () => {
    if (!ctx.extra.running) { showNote(LABELS.nothingRunning, 'info'); redraw(); return }
    try {
      await rpc('session/cancel', { request: { sessionId: getTargetSessionPane().sessionId } })
      showNote(LABELS.cancelRequested, 'info')
    } catch (error) {
      showNote(LABELS.cancelFailed + formatErr(error), 'error')
    }
    redraw()
  }

  return { submit, cancel }
}
