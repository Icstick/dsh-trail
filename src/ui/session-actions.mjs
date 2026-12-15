// Sending and cancelling a turn. Both need the focused pane via PaneManager,
// the composer state, and AppearanceStore for slash commands.
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { clipFlat } from './width.mjs'
import { runCommand } from './commands-run.mjs'
import { applyCompletion } from './commands.mjs'
import { openList, closeList } from './list-layer.mjs'
import { openInboxModal } from './pending-inbox.mjs'
import { openExternalEditor } from './external-editor.mjs'
import { defineLabels } from '../i18n.mjs'

// Status notes shown after a send, a cancel, a queue edit, or Wave 1-3 actions.
const LABELS = defineLabels('sessionActions', {
  editSwitchedDropped: '已切换会话，丢弃这次排队项编辑',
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
  pinned: '已置顶会话：',
  unpinned: '已取消置顶：',
  pinLimit: max => '最多置顶 ' + max + ' 个会话（/pins 管理）',
  noActiveSessionToPin: '当前没有可置顶的会话',
  noPins: '暂无置顶会话（Ctrl+B p 置顶当前会话）',
  onlyOnePin: '当前仅置顶了这 1 个会话',
  pinsCleared: '已清空全部置顶会话',
  pinsTitle: count => '已置顶会话 (' + count + ')',
  pinsHint: '↑↓ 选 · Enter 切换 · s 分屏 · d/u 取消置顶 · Esc 关闭',
  pinSwitched: '已切至置顶会话：',
  pinSplitOpened: '已分屏打开置顶会话：',
  editorApplied: '已回填外置编辑器内容',
  editorExited: status => '外置编辑器未保存退出（退出码 ' + status + '）',
  editorFailed: '启动外置编辑器失败：',
  noInboxSupport: '当前视图不支持跨会话收件箱',
  noMonitorSupport: '当前视图不支持并行监控面板',
  noMonitorSplit: '当前视图不支持分屏并行监控',
  noGitDiffSupport: '当前视图不支持联动 Git Diff',
})

export function createActions(ctx) {
  const {
    rpc,
    ui,
    panes,
    appearance,
    noteTimer,
    redraw,
    restore,
    workspaces,
    keymap,
    jumpToSeq,
    jumpSearch,
  } = ctx

  const setInput = value => {
    const next = String(value ?? '')
    ui.input = next
    ui.cursor = next.length
  }

  const showNote = (text, level = 'info') => {
    if (ctx.toast?.show) {
      ctx.toast.show(text, { level, paneIndex: panes.focus })
    } else if (panes.extra) {
      panes.extra.note = text
      noteTimer?.()
    }
  }

  const formatErr = error =>
    clipFlat(stripTerminalControls(String(error?.message ?? error), { preserveNewlines: false }), 50)

  const exitHandler = typeof ctx.onExit === 'function'
    ? ctx.onExit
    : (typeof ctx.exit === 'function' ? ctx.exit : () => { restore?.(); process.exit(0) })

  const sessionLabelOf = id => {
    const sid = String(id ?? '')
    const shortId = cleanInline(sid).replace(/^session-/u, '').slice(0, 8)
    const meta = ctx.getSessionMeta?.(sid) ?? ctx.monitorStore?.getSessionMeta?.(sid) ?? null
    const title = cleanInline(meta?.title ?? '')
    return {
      shortId,
      title,
      display: title || (shortId ? '#' + shortId : sid),
    }
  }

  const openInbox = () => {
    if (typeof ctx.openInbox === 'function') return ctx.openInbox()
    if (ctx.inbox) {
      return openInboxModal({
        ui,
        inbox: ctx.inbox,
        pending: ctx.pending ?? null,
        panes,
        rpc,
        toast: ctx.toast,
        redraw,
        openSplit: ctx.openSplit,
        syncPendingAndInbox: ctx.syncPendingAndInbox,
        getSessionMeta: ctx.getSessionMeta ?? (id => ctx.monitorStore?.getSessionMeta?.(id) ?? null),
        settleTimeoutMs: ctx.settleTimeoutMs,
      })
    }
    showNote(LABELS.noInboxSupport, 'warn')
    redraw?.()
    return false
  }

  const openMonitor = mode => {
    if (typeof ctx.openMonitor === 'function') return ctx.openMonitor(mode)
    showNote(LABELS.noMonitorSupport, 'warn')
    redraw?.()
    return false
  }

  const openMonitorSplit = () => {
    if (typeof ctx.openMonitorSplit === 'function') return ctx.openMonitorSplit()
    showNote(LABELS.noMonitorSplit, 'warn')
    redraw?.()
    return false
  }

  const togglePin = targetId => {
    if (typeof ctx.togglePin === 'function') return ctx.togglePin(targetId)
    const pinStore = ctx.pinStore
    const id = targetId ?? panes.activeSessionPane()?.sessionId
    if (!pinStore || !id) {
      showNote(LABELS.noActiveSessionToPin, 'warn')
      redraw?.()
      return { ok: false, reason: 'no-session' }
    }
    const res = pinStore.toggle(id)
    const label = clipFlat(sessionLabelOf(id).display, 24)
    if (!res.ok && res.reason === 'limit') {
      showNote(LABELS.pinLimit(res.maxPins), 'warn')
    } else if (res.pinned) {
      showNote(LABELS.pinned + label, 'success')
    } else {
      showNote(LABELS.unpinned + label, 'info')
    }
    ctx.monitorStore?.reconcile?.()
    redraw?.()
    return res
  }

  const openPins = () => {
    if (typeof ctx.openPins === 'function') return ctx.openPins()
    const pinStore = ctx.pinStore
    if (!pinStore || pinStore.count === 0) {
      closeList(ui)
      showNote(LABELS.noPins, 'info')
      redraw?.()
      return false
    }
    const buildPinRows = () => pinStore.list().map(id => {
      const { shortId, display } = sessionLabelOf(id)
      const switchTo = () => {
        closeList(ui)
        panes.retargetPane?.(panes.activeSessionPane(), id)
        ctx.syncPendingAndInbox?.()
        showNote(LABELS.pinSwitched + clipFlat(display, 24), 'info')
        redraw?.()
      }
      const splitTo = () => {
        closeList(ui)
        if (typeof ctx.openSplit === 'function') ctx.openSplit(id)
        else panes.openSplit?.(id)
        ctx.syncPendingAndInbox?.()
        showNote(LABELS.pinSplitOpened + clipFlat(display, 24), 'success')
        redraw?.()
      }
      const removePin = () => {
        pinStore.unpin(id)
        ctx.monitorStore?.reconcile?.()
        showNote(LABELS.unpinned + clipFlat(display, 24), 'info')
        if (pinStore.count > 0) refreshPinsList()
        else closeList(ui)
        redraw?.()
      }
      return {
        label: '★ ' + clipFlat(display, 32) + (shortId ? '  #' + shortId : ''),
        filterText: `${display} ${id}`,
        onEnter: switchTo,
        keystrokes: {
          s: splitTo,
          S: splitTo,
          d: removePin,
          D: removePin,
          u: removePin,
          U: removePin,
        },
      }
    })
    const refreshPinsList = () => {
      const rows = buildPinRows()
      openList(ui, {
        title: LABELS.pinsTitle(rows.length),
        hint: LABELS.pinsHint,
        rows,
        filterable: true,
      })
    }
    ui.completions = []
    ui.popupOverride = null
    refreshPinsList()
    redraw?.()
    return true
  }

  const cyclePin = (dir = 1) => {
    if (typeof ctx.cyclePin === 'function') return ctx.cyclePin(dir)
    const pinStore = ctx.pinStore
    if (!pinStore || pinStore.count === 0) {
      showNote(LABELS.noPins, 'info')
      redraw?.()
      return null
    }
    const curId = panes.activeSessionPane()?.sessionId ?? null
    const nextId = dir < 0 ? pinStore.prev(curId) : pinStore.next(curId)
    if (!nextId) {
      showNote(LABELS.noPins, 'info')
      redraw?.()
      return null
    }
    if (pinStore.count === 1 && curId && String(nextId) === String(curId)) {
      showNote(LABELS.onlyOnePin, 'info')
      redraw?.()
      return nextId
    }
    panes.retargetPane?.(panes.activeSessionPane(), nextId)
    ctx.syncPendingAndInbox?.()
    ctx.monitorStore?.reconcile?.()
    showNote(LABELS.pinSwitched + clipFlat(sessionLabelOf(nextId).display, 24), 'info')
    redraw?.()
    return nextId
  }

  const clearPins = () => {
    if (typeof ctx.clearPins === 'function') return ctx.clearPins()
    ctx.pinStore?.clear?.()
    ctx.monitorStore?.reconcile?.()
    showNote(LABELS.pinsCleared, 'info')
    redraw?.()
    return true
  }

  let editorBusy = false
  const openExternalEditorAction = async () => {
    if (typeof ctx.openExternalEditorAction === 'function') {
      return await ctx.openExternalEditorAction()
    }
    if (editorBusy) return { ok: false, reason: 'busy' }
    editorBusy = true
    try {
      const editorFn = typeof ctx.openExternalEditor === 'function' ? ctx.openExternalEditor : openExternalEditor
      const res = await editorFn({
        initialText: String(ui.input ?? ''),
        env: ctx.env ?? process.env,
        stdin: ctx.input ?? ctx.stdin ?? process.stdin,
        screen: ctx.screen ?? null,
        onResize: ctx.onResize ?? ctx.screen?.onResize,
      })
      if (res?.ok) {
        setInput(res.text)
        ui.completions = []
        ui.completionIndex = 0
        if (res.changed) showNote(LABELS.editorApplied, 'success')
      } else if (res?.reason === 'non-zero-exit') {
        showNote(LABELS.editorExited(res.status ?? '?'), 'warn')
      } else if (res) {
        showNote(LABELS.editorFailed + formatErr(res.error ?? res.reason ?? ''), 'error')
      }
      redraw?.()
      return res
    } finally {
      editorBusy = false
    }
  }

  const openChangesGitDiff = async targetPath => {
    if (typeof ctx.openChangesGitDiff === 'function') {
      return await ctx.openChangesGitDiff(targetPath)
    }
    showNote(LABELS.noGitDiffSupport, 'warn')
    redraw?.()
    return null
  }

  const openChangesGitSplit = async targetPath => {
    if (typeof ctx.openChangesGitSplit === 'function') {
      return await ctx.openChangesGitSplit(targetPath)
    }
    showNote(LABELS.noGitDiffSupport, 'warn')
    redraw?.()
    return null
  }

  const executeCommand = text => {
    const targetSessionPane = panes.activeSessionPane()
    return runCommand(text, {
      state: panes.state,
      extra: panes.extra,
      panes,
      appearance,
      rpc,
      ui,
      noteTimer,
      redraw,
      toast: ctx.toast,
      sessionId: targetSessionPane?.sessionId,
      paneIndex: panes.focus,
      workspaces,
      keymap,
      jumpToSeq,
      jumpSearch,
      openSplit: ctx.openSplit,
      openSplitPicker: ctx.openSplitPicker,
      openSplitNew: ctx.openSplitNew,
      openRecentSwitcher: ctx.openRecentSwitcher,
      openInbox,
      openMonitor,
      openMonitorSplit,
      togglePin,
      openPins,
      cyclePin,
      clearPins,
      pinStore: ctx.pinStore,
      isPinned: id => Boolean(ctx.pinStore?.has?.(id) ?? ctx.isPinned?.(id)),
      openFilesView: ctx.openFilesView,
      openGitView: ctx.openGitView,
      openFilesSplit: ctx.openFilesSplit,
      openGitSplit: ctx.openGitSplit,
      openChangesGitDiff,
      openChangesGitSplit,
      insertMention: ctx.insertMention,
      getWidth: ctx.getWidth,
      copy: ctx.copy,
      stream: ctx.stream,
      osc52Available: ctx.osc52Available,
      clipboardWrite: ctx.clipboardWrite,
      clipboardExec: ctx.clipboardExec,
      writeFile: ctx.writeFile,
      goHome: ctx.onHome,
      exit: exitHandler,
      onExit: exitHandler,
    })
  }

  const submit = async () => {
    // Enter while editing a queued item replaces that item instead of sending a
    // prompt: the composer was borrowed to type the replacement.
    if (ui.editing) {
      const { itemId, sessionId: editingSessionId } = ui.editing
      const replacement = ui.input.trim()
      ui.editing = null
      setInput('')
      const targetPane = panes.activeSessionPane()
      // The edit was borrowed from one session's queue. If the focused pane moved
      // on, sending it would rewrite (or fail to find) an item in another session's
      // queue and report it as "already running" -- drop it here instead.
      const movedOn = editingSessionId != null && String(editingSessionId) !== ''
        && String(editingSessionId) !== String(targetPane?.sessionId ?? '')
      if (movedOn) {
        showNote(LABELS.editSwitchedDropped, 'warn')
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
    if (await executeCommand(text)) return
    if (mode === 'steer') ui.steer = false
    redraw()
    const targetPane = panes.activeSessionPane()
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
    if (!panes.extra?.running) { showNote(LABELS.nothingRunning, 'info'); redraw(); return }
    try {
      await rpc('session/cancel', { request: { sessionId: panes.activeSessionPane().sessionId } })
      showNote(LABELS.cancelRequested, 'info')
    } catch (error) {
      showNote(LABELS.cancelFailed + formatErr(error), 'error')
    }
    redraw()
  }

  return {
    submit,
    executeCommand,
    cancel,
    openInbox,
    openMonitor,
    openMonitorSplit,
    togglePin,
    openPins,
    cyclePin,
    clearPins,
    openExternalEditorAction,
    openChangesGitDiff,
    openChangesGitSplit,
  }
}
