// The full-screen session view: PaneManager, AppearanceStore, composer, layers, keys and the two streams.
import process from 'node:process'
import {
  Screen,
  DEFAULT_SPLIT_RATIO,
  SPLIT_RATIO_STEP,
} from './screen.mjs'
import { defineLabels } from '../i18n.mjs'

// Toast wording for pane and split management.
const LABELS = defineLabels('sessionView', {
  missingHit: '未能定位这条消息，缓存可能已更新或消息已隐藏',
  otherPaneDone: '另一格已完成本轮',
  noSplit: '当前未开启分屏',
  tooNarrow: '终端尺寸过小，无法继续调整分屏比例',
  splitRatioPrefix: '分屏比例 ',
  splitReset: '分屏比例已重置为 50% / 50%',
  streamNotReady: '事件流未就绪',
  submitted: '已提交',
  handedOff: '已转交其他端',
  submitFailed: '提交失败：',
  pickFirst: '请先按数字选择',
  secondsSuffix: ' 秒',
  millisSuffix: ' 毫秒',
  pathCopied: '已复制路径: ',
  pathCopy: '复制路径: ',
  localDiscard: ' · 按 x 本地丢弃',
  submitTimeout: (failures, deadline) => '提交超时（第 ' + failures + ' 次）：Host 在 ' + deadline + '内没有确认 · 可重试',
  submitFailedNth: failures => '提交失败（第 ' + failures + ' 次）：',
  discardedLocally: '已本地丢弃（Host 可能仍在等待）',
})
import { createPending, isApproval, LOCAL_DISCARD_FAILURES } from '../session/pending.mjs'
import { isLoopbackHost } from '../connect/rpc.mjs'
import { createAppearanceStore } from './appearance-store.mjs'
import { createPaneManager, isSessionPane } from './pane-manager.mjs'
import { createLayers } from './layers.mjs'
import { createKeymap, normalizeKey } from './keymap.mjs'
import { createBottom } from './bottom.mjs'
import { createPane } from './pane.mjs'
import { spinPhase } from './spin.mjs'
import { createScrolling } from './scrolling.mjs'
import { createScreenView } from './session-screen.mjs'
import { startEvents } from './session-events.mjs'
import { attachKeys } from './session-keys.mjs'
import { createActions } from './session-actions.mjs'
import { createCommandPalette } from './command-palette.mjs'
import { messageHit } from './history-search.mjs'
import { createCompletions } from './session-completions.mjs'
import { startWorkspaces } from '../session/workspaces.mjs'
import { createListLayer } from './list-layer.mjs'
import { createPendingLayer } from './pending-layer.mjs'
import { createToast } from './toast.mjs'
import { buildUnits, createUnitCache, evictUnitCacheSeqs, createFoldState, isFoldState } from './view.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipFlat } from './width.mjs'
import { createPromptHistory } from './prompt-history.mjs'
import { createCompletionLayer } from './completion-layer.mjs'
import { createSplitController } from './session-split.mjs'
import { createFrameScheduler } from './frame-scheduler.mjs'
import { createFileBrowser } from './file-browser.mjs'
import { createGitPanel } from './git-panel.mjs'
import { createSidepanelDrawer } from './sidepanel-drawer.mjs'
import { isWide } from './responsive.mjs'
import { copyWithFallback } from './clipboard.mjs'
import { getVersion } from '../runtime.mjs'
import { createPendingInbox, syncPendingAndInbox, openInboxModal } from './pending-inbox.mjs'
import { createFocusTracker, createDesktopNotifier } from './desktop-notify.mjs'
import { createMonitorStore } from './monitor-store.mjs'
import { createMonitorPanel } from './monitor-panel.mjs'
import { createPinStore } from './pin-store.mjs'
import { cancelGitStatusProbes } from './session-metrics.mjs'

// The transport puts a 15s deadline on every Host call (src/connect/rpc.mjs). A
// settle is not an ordinary call: the reader is looking at a card that says it is
// waiting, and every key that would answer it is swallowed until the lock drops.
// Ten seconds is long enough that a Host still busy with the step that asked for
// the approval can answer, short enough that a black-holed request stops owning
// the keyboard before the reader gives up on the view.
export const SETTLE_TIMEOUT_MS = 10_000

const settleTimeoutError = ms => {
  const error = new Error('Host did not confirm the settle within ' + ms + 'ms')
  error.code = 'ERR_SETTLE_TIMEOUT'
  return error
}

// The toast spells the deadline out, so a short injected deadline reads as the
// milliseconds it is instead of rounding down to '0 秒'.
const settleDeadlineLabel = ms => (ms >= 1000 ? Math.round(ms / 1000) + LABELS.secondsSuffix : Math.round(ms) + LABELS.millisSuffix)

export async function openSession({
  sessionId,
  secondId,
  initialPrompt,
  cacheRoot = null,
  layout = null,
  saveWorkspace = null,
  BASE,
  cookie,
  authority,
  rpc,
  config = {},
  appearance: sharedAppearance = null,
  followSession,
  openStream,
  digest = null,
  syntaxHighlight,
  codeBlockPrefix,
  sidepanelWorkState,
  outerBorder,
  asciiArt,
  artPack,
  contrast,
  statusBarLayout,
  processStyle,
  showSessionId,
  showBranch,
  showSparkline,
  isLocalHost,
  bellOnPending,
  bellOnTurnEnd,
  notifyOnBlur,
  notifyTurnThresholdMs,
  notifyProtocol,
  settleTimeoutMs,
  colorMode,
  env = process.env,
  stream = process.stdout,
  input = process.stdin,
}) {
  if (!sessionId) throw new Error('open needs a sessionId')
  if (!stream?.isTTY) throw new Error('open needs a real terminal; use tail when piping')

  const safeConfig = config ?? {}
  const appearance = sharedAppearance ?? createAppearanceStore({
    config: safeConfig,
    overrides: {
      syntaxHighlight,
      codeBlockPrefix,
      sidepanelWorkState,
      outerBorder: outerBorder ?? safeConfig.outerBorder ?? false,
      asciiArt,
      artPack,
      contrast,
      statusBarLayout,
      processStyle,
      showSessionId,
      showBranch,
      showSparkline,
      bellOnPending,
      bellOnTurnEnd,
      colorMode,
    },
    env,
    stream,
  })
  if (sharedAppearance) {
    sharedAppearance.bindTerminal({
      env,
      stream,
      ...(colorMode === undefined ? {} : { colorMode }),
    })
  }

  const resolvedIsLocalHost = typeof isLocalHost === 'boolean'
    ? isLocalHost
    : (() => {
      if (!BASE) return true
      try { return isLoopbackHost(new URL(BASE).hostname) } catch { return true }
    })()

  // One deadline for one settle attempt. Callers (and tests) may inject a shorter
  // one; anything that is not a positive finite number falls back to the default.
  const settleDeadlineMs = Number.isFinite(settleTimeoutMs) && settleTimeoutMs > 0
    ? settleTimeoutMs
    : SETTLE_TIMEOUT_MS

  const resolvedNotifyOnBlur = typeof notifyOnBlur === 'boolean'
    ? notifyOnBlur
    : (typeof safeConfig.notifyOnBlur === 'boolean' ? safeConfig.notifyOnBlur : true)
  const resolvedNotifyThresholdMs = Number.isFinite(Number(notifyTurnThresholdMs)) && Number(notifyTurnThresholdMs) >= 0
    ? Number(notifyTurnThresholdMs)
    : (Number.isFinite(Number(safeConfig.notifyTurnThresholdMs)) && Number(safeConfig.notifyTurnThresholdMs) >= 0
      ? Number(safeConfig.notifyTurnThresholdMs)
      : 10_000)
  const resolvedNotifyProtocol = typeof notifyProtocol === 'string' && notifyProtocol.trim()
    ? notifyProtocol.trim()
    : (typeof safeConfig.notifyProtocol === 'string' && safeConfig.notifyProtocol.trim()
      ? safeConfig.notifyProtocol.trim()
      : 'auto')

  const pending = createPending()
  const inbox = createPendingInbox()
  const pinStore = createPinStore({ env })
  // `theme = "auto"` asks the terminal what colour its background is. Anything
  // typed while the answer is in flight is replayed once the keys are attached.
  const replayedInput = appearance.theme === 'auto'
    ? await appearance.resolveAutoTheme(input, stream)
    : ''

  const screen = new Screen(stream)
  const paneCaches = new WeakMap()

  let finished = false
  const ringBell = () => {
    if (!finished) {
      try { stream.write('\x07') } catch {}
    }
  }

  let desktopNotifier = null
  const focusTracker = createFocusTracker({
    initialFocused: true,
    onChange: focused => {
      if (focused) desktopNotifier?.clearDedupe?.()
    },
  })
  desktopNotifier = createDesktopNotifier({
    isFocused: () => focusTracker.isFocused(),
    enabled: resolvedNotifyOnBlur,
    protocol: resolvedNotifyProtocol,
    turnThresholdMs: resolvedNotifyThresholdMs,
    write: seq => {
      if (!finished) {
        try { stream.write(seq) } catch {}
      }
    },
    env,
  })

  // Placeholder until requestRedraw exists; panes start before that and would
  // otherwise touch the view before it is ready.
  let notify = () => {}
  let screenView = null
  let panes = null
  let drawer = null
  let monitorStore = null
  let actions = null

  const syncPendingAndInboxFn = () => {
    const res = syncPendingAndInbox({ pending, inbox, panes })
    if (ui) ui.inboxCount = inbox.count
    return res
  }

  const createPaneFor = id => {
    const cache = createUnitCache()
    const pane = createPane({
      sessionId: id,
      follow: options => followSession({
        base: BASE,
        cookie,
        ...(authority === undefined ? {} : { authority }),
        ...options,
      }),
      rpc,
      onUpdate: p => notify(p),
      onTurnEnd: (p, ev) => {
        if (appearance.bellOnTurnEnd) ringBell()
        if (panes && panes.count > 1 && panes.focusedPane !== p) {
          const idx = panes.panes.indexOf(p)
          if (idx >= 0) toast.show(LABELS.otherPaneDone, { level: 'info', paneIndex: idx })
        }
        desktopNotifier.notifyTurnEnd({
          turnKey: `${p.sessionId}:done:${ev?.seq ?? Date.now()}`,
          sessionTitle: p.title || p.sessionId,
          durationMs: p.extra?.lastTurnDurationMs,
          isError: false,
        })
      },
      onError: (p, ev) => {
        const data = ev?.data ?? {}
        const errMsg = data.message ?? data.error?.message ?? (typeof data.error === 'string' ? data.error : data.reason) ?? ''
        desktopNotifier.notifyTurnEnd({
          turnKey: `${p.sessionId}:err:${ev?.seq ?? Date.now()}`,
          sessionTitle: p.title || p.sessionId,
          durationMs: p.extra?.lastTurnDurationMs,
          isError: true,
          errorMessage: errMsg,
        })
      },
      onTrim: trimmed => evictUnitCacheSeqs(cache, trimmed),
      measureAddedRows: ({ added, state: paneState }) => {
        if (!screenView || added <= 0 || !paneState) return added
        const { each } = screenView.bodyWidth()
        const units = buildUnits(paneState, {
          width: each,
          details: appearance.details.values,
          theme: appearance.themeObject,
          capability: appearance.capability,
          folded: pane.folded,
          processStyle: appearance.processStyle,
          syntaxHighlight: appearance.syntaxHighlight,
          codeBlockPrefix: appearance.codeBlockPrefix,
          codeBlockNumbers: true,
          cache,
        })
        let rows = 0
        const limit = Math.min(added, units.length)
        for (let i = 0; i < limit; i += 1) {
          for (const line of units[i].lines) rows += screen.rowsOf(line, each).length
        }
        return rows
      },
    })
    pane.folded = createFoldState()
    paneCaches.set(pane, cache)
    return pane
  }

  let fallbackFolded = createFoldState()
  const ui = {
    input: '', cursor: 0, steer: false, clientId: null, completions: [], completionIndex: 0,
    // editing: a queued item's id while the composer is borrowed to rewrite it.
    // folded: ids of the units the reader folded away, scoped per pane.
    popupOverride: null, editing: null,
    // anchor: the unit Ctrl+P/N is standing on; the transcript marks it.
    anchor: null,
    search: null,
    selectedCodeBlock: null,
    ctrlXPrefix: false,
    inboxCount: 0,
  }

  let restored = false
  const scheduler = createFrameScheduler(() => { if (!finished) redraw() }, { budgetMs: 16 })
  const requestRedraw = opts => { if (!finished) scheduler.request(opts) }
  const requestUrgentRedraw = () => requestRedraw({ urgent: true })
  const paneNotifyMeta = new WeakMap()
  const isUrgentPaneUpdate = pane => {
    if (!pane) return false
    const prev = paneNotifyMeta.get(pane)
    const next = {
      connected: Boolean(pane.extra?.connected),
      running: Boolean(pane.extra?.running),
      note: pane.extra?.note ?? '',
    }
    paneNotifyMeta.set(pane, next)
    if (!prev) return next.connected || next.running || Boolean(next.note)
    return prev.connected !== next.connected || prev.running !== next.running || prev.note !== next.note
  }
  // From here on the panes have somewhere to report to.
  notify = pane => requestRedraw({ urgent: isUrgentPaneUpdate(pane) })

  const toast = createToast(requestUrgentRedraw)
  // What happened while nothing was watching, from the cache: shown once as a
  // transient pill rather than lingering in the status bar.
  if (digest) toast.show(digest, { level: 'info', durationMs: 4000, paneIndex: 0 })

  const initialPanes = [createPaneFor(sessionId)]
  if (secondId) initialPanes.push(createPaneFor(secondId))

  panes = createPaneManager({
    initialPanes,
    orientation: layout?.orientation ?? appearance.orientation,
    splitRatio: layout?.ratio ?? (typeof safeConfig.splitRatio === 'number' && Number.isFinite(safeConfig.splitRatio)
      ? safeConfig.splitRatio
      : DEFAULT_SPLIT_RATIO),
    createPaneFor,
    onClearCache: pane => paneCaches.get(pane)?.clear(),
    onCleanup: ({
      clearToastPane,
      clearInput,
      clearAnchor,
      clearEditing,
      nextSession,
      prevSessionId,
      forceSearchReset,
    }) => {
      if (clearToastPane != null) toast.clearForPane(clearToastPane)
      if (clearInput) {
        ui.input = ''
        ui.cursor = 0
      }
      if (clearAnchor) {
        ui.anchor = null
        ui.selectedCodeBlock = null
      }
      if (clearEditing) {
        ui.editing = null
      }
      if (
        forceSearchReset
        || (ui.search && (nextSession?.sessionId !== ui.search.sessionId || (prevSessionId && ui.search.sessionId === prevSessionId)))
      ) {
        ui.search = null
      }
      drawer?.syncCwd?.(panes.activeSessionPane()?.state?.header?.cwd || process.cwd())
      syncPendingAndInboxFn()
    },
    onChange: ({ reason }) => {
      if (reason === 'split-ratio') {
        screen.memo.clear()
        for (const p of panes.panes) paneCaches.get(p)?.clear()
      }
      if (drawer?.focused && (panes.activePanel || panes.split || !isSessionPane(panes.focusedPane))) {
        drawer.unfocus()
      }
      syncPendingAndInboxFn()
      monitorStore?.reconcile?.()
      requestUrgentRedraw()
    },
  })

  Object.defineProperty(ui, 'folded', {
    enumerable: true,
    configurable: true,
    get() {
      const focusedPane = panes.focusedPane
      if (!focusedPane) return fallbackFolded
      if (!isFoldState(focusedPane.folded)) focusedPane.folded = createFoldState(focusedPane.folded)
      return focusedPane.folded
    },
    set(value) {
      const next = isFoldState(value) ? value : createFoldState(value)
      const focusedPane = panes.focusedPane
      if (focusedPane) focusedPane.folded = next
      else fallbackFolded = next
    },
  })

  const noteTimer = () => {
    const extra = panes.extra
    const note = extra?.note
    if (note) {
      extra.note = ''
      toast.show(note, { level: 'info', durationMs: 2500, paneIndex: panes.focus })
    }
  }

  const keymap = createKeymap(safeConfig.keybindings ?? {})
  const layers = createLayers()

  // The registry rides along for the life of the view: it answers /workspace and
  // tells /sessions which Sessions the user has archived.
  const workspaces = startWorkspaces({
    openStream,
    BASE,
    cookie,
    ...(authority === undefined ? {} : { authority }),
    onChange: () => requestRedraw({ urgent: false }),
  })

  monitorStore = createMonitorStore({
    rpc,
    openStream,
    BASE,
    cookie,
    authority,
    allowInsecure: false,
    panes,
    pending,
    inbox,
    pinStore,
    workspaces,
    onUpdate: () => requestRedraw({ urgent: false }),
    onTurnEvent: ({ sessionId: sid, sessionTitle, durationMs, isError, errorMessage }) => {
      desktopNotifier.notifyTurnEnd({
        turnKey: `${sid}:${isError ? 'err' : 'done'}:${Date.now()}`,
        sessionTitle,
        durationMs,
        isError,
        errorMessage,
      })
    },
  })

  const {
    openSplit,
    openToolSplit,
    openSplitPicker,
    swapPanes,
    openSplitNew,
    paneIndexAt,
    openRecentSwitcher,
  } = createSplitController({
    panes,
    rpc,
    ui,
    toast,
    screen,
    workspaces,
    pinStore,
    isFinished: () => finished,
    requestRedraw: requestUrgentRedraw,
  })

  const promptHistory = createPromptHistory()
  const recordHistory = text => promptHistory.record(text)
  const historyPrev = () => {
    const val = promptHistory.prev(ui.input)
    if (val === null) return false
    ui.input = val
    ui.cursor = val.length
    return true
  }
  const historyNext = () => {
    const val = promptHistory.next()
    if (val === null) return false
    ui.input = val
    ui.cursor = val.length
    return true
  }

  const unsubscribeAppearance = appearance.subscribe(({ visualRebuild, fullInvalidate }) => {
    if (visualRebuild) {
      for (const p of panes.panes) paneCaches.get(p)?.clear()
      screen.memo.clear()
    }
    if (fullInvalidate) screen.invalidate()
    requestUrgentRedraw()
  })

  const adjustSplitRatio = (delta = SPLIT_RATIO_STEP) => {
    const { columns, rows } = screen.size()
    const res = panes.adjustSplitRatio(delta, { columns, rows, outerBorder: appearance.outerBorder })
    if (!res.ok) {
      toast.show(res.reason === 'too-narrow' ? LABELS.tooNarrow : LABELS.noSplit, { level: 'warn', paneIndex: panes.focus })
      requestUrgentRedraw()
      return false
    }
    const pct0 = Math.round(res.ratio * 100)
    toast.show(LABELS.splitRatioPrefix + pct0 + '% / ' + (100 - pct0) + '%', { level: 'info', paneIndex: panes.focus })
    requestUrgentRedraw()
    return true
  }

  const resetSplitRatio = () => {
    const res = panes.resetSplitRatio()
    if (!res.ok) {
      toast.show(LABELS.noSplit, { level: 'warn', paneIndex: panes.focus })
      requestUrgentRedraw()
      return false
    }
    toast.show(LABELS.splitReset, { level: 'info', paneIndex: panes.focus })
    requestUrgentRedraw()
    return true
  }

  const panelCwd = () => panes.activeSessionPane()?.state?.header?.cwd || process.cwd()

  const insertMentionIntoComposer = mention => {
    const token = String(mention ?? '')
    if (!token) return
    panes.closePanel()
    if (!isSessionPane(panes.focusedPane)) {
      const sp = panes.activeSessionPane()
      const targetIdx = sp ? panes.panes.indexOf(sp) : -1
      if (targetIdx >= 0 && targetIdx !== panes.focus) {
        panes.setFocus(targetIdx, { preserveInput: true })
      }
    }
    const existing = String(ui.input ?? '')
    const needsSpace = existing.length > 0 && !/[\s\n]$/u.test(existing)
    const next = existing + (needsSpace ? ' ' : '') + token
    ui.input = next
    ui.cursor = next.length
    ui.completions = []
    ui.completionIndex = 0
    requestUrgentRedraw()
  }

  const makeFilePane = (subpath = '') => {
    const p = createFileBrowser({
      cwd: panelCwd(),
      isLocal: resolvedIsLocalHost,
      rpc,
      sessionId: panes.activeSessionPane()?.sessionId ?? null,
      initialPath: subpath,
      onUpdate: () => requestUrgentRedraw(),
      onInsertMention: mention => insertMentionIntoComposer(mention),
      onCopy: text => {
        const res = copyWithFallback(text, { stream })
        toast.show(
          res.ok ? (LABELS.pathCopied + clipFlat(text, 40)) : (LABELS.pathCopy + clipFlat(text, 40)),
          { level: res.ok ? 'info' : 'warn', paneIndex: panes.focus },
        )
      },
      onPromoteSplit: () => panes.promotePanel(p),
      onClose: () => panes.closePane(p),
      onNotify: (msg, level) => toast.show(msg, { level: level ?? 'info', paneIndex: panes.focus }),
    })
    return p
  }

  const makeGitPane = () => {
    const p = createGitPanel({
      cwd: panelCwd(),
      isLocal: resolvedIsLocalHost,
      autoLoad: false,
      onUpdate: () => requestUrgentRedraw(),
      onInsertMention: mention => insertMentionIntoComposer(mention),
      // The verdict goes back to the pane: the panel's own "已复制" notice is
      // gated on it, so a failed copy must not read as a success.
      onCopy: text => copyWithFallback(text, { stream }),
      onPromoteSplit: () => panes.promotePanel(p),
      onClose: () => panes.closePane(p),
      onNotify: (msg, level) => toast.show(msg, { level: level ?? 'info', paneIndex: panes.focus }),
    })
    return p
  }

  const openFilesView = (subpath = '') => {
    drawer?.unfocus?.()
    panes.openPanel(makeFilePane(subpath))
    requestUrgentRedraw()
  }

  const openGitView = () => {
    drawer?.unfocus?.()
    panes.openPanel(makeGitPane())
    requestUrgentRedraw()
  }

  const openFilesSplit = (subpath = '') => {
    drawer?.unfocus?.()
    panes.closePanel()
    openToolSplit(makeFilePane(subpath))
  }

  const openGitSplit = () => {
    drawer?.unfocus?.()
    panes.closePanel()
    openToolSplit(makeGitPane())
  }

  const openInbox = () => openInboxModal(ui, {
    inbox,
    pending,
    panes,
    rpc,
    toast,
    redraw: () => {
      ui.inboxCount = inbox.count
      requestUrgentRedraw()
    },
    openSplit: id => {
      panes.closePanel()
      openSplit(id)
      syncPendingAndInboxFn()
    },
    onSwitchSession: id => {
      panes.closePanel()
      panes.retargetPane(panes.activeSessionPane(), id)
      syncPendingAndInboxFn()
    },
    syncPendingAndInbox: syncPendingAndInboxFn,
    getSessionMeta: id => monitorStore.getSessionMeta(id),
    settleTimeoutMs: settleDeadlineMs,
  })

  const makeMonitorPane = (tasks = false) => {
    const p = createMonitorPanel({
      tasks,
      store: monitorStore,
      compact: false,
      onUpdate: () => requestUrgentRedraw(),
      onSwitchSession: id => {
        panes.closePanel()
        panes.retargetPane(panes.activeSessionPane(), id)
        syncPendingAndInboxFn()
        requestUrgentRedraw()
      },
      onSplitSession: id => {
        panes.closePanel()
        openSplit(id)
        syncPendingAndInboxFn()
        requestUrgentRedraw()
      },
      onTogglePin: id => actions?.togglePin(id),
      onOpenInbox: () => openInbox(),
      onPromoteSplit: () => panes.promotePanel(p),
      onClose: () => panes.closePane(p),
      onNotify: (msg, level) => toast.show(msg, { level: level ?? 'info', paneIndex: panes.focus }),
    })
    return p
  }

  const openMonitor = mode => {
    drawer?.unfocus?.()
    panes.openPanel(makeMonitorPane(mode === '/tasks'))
    requestUrgentRedraw()
  }

  const openMonitorSplit = () => {
    drawer?.unfocus?.()
    panes.closePanel()
    openToolSplit(makeMonitorPane())
  }

  const openChangesGitDiff = async targetPath => {
    drawer?.unfocus?.()
    const p = makeGitPane()
    panes.openPanel(p)
    requestUrgentRedraw()
    await p.openDiffForPath(targetPath)
    requestUrgentRedraw()
  }

  const openChangesGitSplit = async targetPath => {
    drawer?.unfocus?.()
    panes.closePanel()
    const p = makeGitPane()
    openToolSplit(p)
    await p.openDiffForPath(targetPath)
    requestUrgentRedraw()
  }

  const getDrawerAvailability = () => {
    if (panes.activePanel) return { ok: false, reason: 'panel' }
    if (panes.split) return { ok: false, reason: 'split' }
    if (!panes.focusedPane || !isSessionPane(panes.focusedPane)) return { ok: false, reason: 'split' }
    const { columns, rows } = screen.size()
    const borderOn = appearance.outerBorder && columns >= 30 && rows >= 8
    const effectiveWidth = borderOn ? columns - 2 : columns
    if (!isWide(effectiveWidth)) return { ok: false, reason: 'narrow', columns: effectiveWidth }
    return { ok: true, columns: effectiveWidth }
  }

  drawer = createSidepanelDrawer({
    cwd: panelCwd(),
    getCwd: panelCwd,
    isLocal: resolvedIsLocalHost,
    rpc,
    sessionId: panes.activeSessionPane()?.sessionId ?? sessionId,
    canShow: getDrawerAvailability,
    monitorStore,
    pinStore,
    createMonitorPanel: opts => createMonitorPanel({
      ...opts,
      store: opts.monitorStore ?? monitorStore,
      onTogglePin: id => actions?.togglePin(id),
    }),
    onUpdate: () => requestUrgentRedraw(),
    onInsertMention: mention => insertMentionIntoComposer(mention),
    onSwitchSession: id => {
      panes.retargetPane(panes.activeSessionPane(), id)
      syncPendingAndInboxFn()
      requestUrgentRedraw()
    },
    onSplitSession: id => {
      openSplit(id)
      syncPendingAndInboxFn()
      requestUrgentRedraw()
    },
    onOpenInbox: () => openInbox(),
    onCopyFile: text => {
      const res = copyWithFallback(text, { stream })
      toast.show(
        res.ok ? (LABELS.pathCopied + clipFlat(text, 40)) : (LABELS.pathCopy + clipFlat(text, 40)),
        { level: res.ok ? 'info' : 'warn', paneIndex: panes.focus },
      )
    },
    onCopyGit: text => copyWithFallback(text, { stream }),
    onPromoteSplit: (kind, inst) => {
      drawer.close()
      if (kind === 'monitor') openMonitorSplit()
      else if (kind === 'files') openFilesSplit(inst?.currentRel ?? '')
      else if (kind === 'git') openGitSplit()
    },
    onNotify: (msg, level) => toast.show(msg, { level: level ?? 'info', paneIndex: panes.focus }),
  })
  ui.drawer = drawer

  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: requestUrgentRedraw })

  screenView = createScreenView({
    screen,
    keymap,
    appearance,
    panes,
    layers,
    ui,
    toast,
    cursor: () => bottom.cursor,
    getUnitCache: pane => paneCaches.get(pane),
    isLocalHost: resolvedIsLocalHost,
    version: getVersion(),
    inbox,
    monitorStore,
    pinStore,
    // Async branch lookup finished after the first paint: repaint so the header shows it.
    onBranchUpdate: () => requestUrgentRedraw(),
    onGitStatusUpdate: () => requestRedraw({ urgent: false }),
    hasPendingFor: sid => {
      const target = String(sid)
      return pending.items.some(item => item?.agentId !== undefined && String(item.agentId) === target)
    },
  })
  // Retarget starts an asynchronous replay. Wait for the exact event and
  // fresh viewport metrics before scrolling, never a nearby sequence number.
  let pendingJump = null
  const cancelJump = () => {
    clearTimeout(pendingJump?.timer)
    pendingJump = null
  }
  const jumpToMessage = (hit, query) => {
    cancelJump()
    const timer = setTimeout(() => {
      cancelJump()
      toast.show(LABELS.missingHit, { level: 'warn' })
    }, 5000)
    pendingJump = { hit, query, state: panes.state, timer }
    requestUrgentRedraw()
  }
  const redraw = () => {
    scheduler.markDrawn()
    screenView.draw()
    if (!pendingJump) return
    const { hit, query, state } = pendingJump
    if (state !== panes.focusedPane?.state || panes.focusedPane.sessionId !== hit.id) return cancelJump()
    if (!state.events.some(event => event.seq === hit.seq)) return
    cancelJump()
    const needle = query.toLowerCase()
    const matches = state.events.map(event => messageHit(event, needle)).filter(Boolean)
    const index = matches.findIndex(match => match.seq === hit.seq)
    if (index < 0 || !screenView.jumpToUnit(hit.unitId)) {
      toast.show(LABELS.missingHit, { level: 'warn' })
      return
    }
    ui.search = { sessionId: hit.id, query, matches, index }
    requestUrgentRedraw()
  }

  // A turn in flight is the only thing on this screen that moves by itself, so it
  // gets a clock. One tick sets the spinner frame and asks for a repaint; row
  // diffing turns that into a single repainted row, and nothing ticks at all
  // while the session is idle.
  const ANIM_TICK_MS = 100
  let animTimer = null
  const animating = () => Boolean(panes.extra?.running) || panes.panes.some(pane => Boolean(pane?.extra?.running))
  const startAnimation = () => {
    if (animTimer || finished) return
    animTimer = setInterval(() => {
      if (finished || !animating()) return
      const phase = spinPhase(Date.now())
      if (panes.extra) panes.extra.spin = phase
      for (const pane of panes.panes) {
        if (pane?.extra?.running) pane.extra.spin = phase
      }
      requestRedraw({ urgent: false })
    }, ANIM_TICK_MS)
    animTimer.unref?.()
  }
  const stopAnimation = () => {
    if (!animTimer) return
    clearInterval(animTimer)
    animTimer = null
  }

  const settlePending = async outcome => {
    const item = pending.first
    if (!item) return
    if (!ui.clientId) {
      toast.show(LABELS.streamNotReady, { level: 'warn', paneIndex: panes.focus })
      return
    }
    // Take the lock before the await. `item` is a snapshot taken before the request,
    // so without it two quick "y" presses both reach the rpc and the Host sees the
    // same eventId answered twice.
    if (!pending.markInFlight(item.eventId)) return
    requestUrgentRedraw()

    // The lock gets a deadline of its own. Without one a Host that never answers
    // keeps every decision key swallowed and canDiscard false forever: the card
    // says 'waiting for the Host' and nothing the reader presses can change that.
    const controller = new AbortController()
    let timer = null
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timer = null
        // Ask the transport to stop the request it may still be holding; whatever
        // it answers afterwards is ignored, because the race below has settled.
        controller.abort()
        reject(settleTimeoutError(settleDeadlineMs))
      }, settleDeadlineMs)
      timer.unref?.()
    })

    try {
      const attempt = Promise.resolve().then(() =>
        rpc('$events/result', { clientId: ui.clientId, eventId: item.eventId, outcome }, controller.signal))
      // One attempt, one verdict. A late reject from the abandoned request is not a
      // second failure, and a late resolve must not answer a card the reader has
      // already been told to retry.
      await Promise.race([attempt, deadline])
      pending.markAnswered(item.eventId)
      pending.remove(item.eventId)
      toast.show(outcome.kind === 'result' ? LABELS.submitted : LABELS.handedOff, { level: 'success', paneIndex: panes.focus })
    } catch (error) {
      // The card may be gone by now (dropped after a reconnect); then there is
      // nothing to report and no attempt to count.
      if (!pending.items.some(entry => entry.eventId === item.eventId)) return
      // The card stays, and it now says how many times this has failed: once the
      // count reaches the limit it offers a way out that does not need the Host.
      pending.clearInFlight(item.eventId)
      const failures = pending.recordFailure(item.eventId)
      const tail = failures >= LOCAL_DISCARD_FAILURES ? LABELS.localDiscard : ''
      if (error?.code === 'ERR_SETTLE_TIMEOUT') {
        // 'Unconfirmed', not 'the connection is gone': the card must not be marked
        // stale here, or three slow answers would read as a broken event stream.
        toast.show(
          LABELS.submitTimeout(failures, settleDeadlineLabel(settleDeadlineMs)) + tail,
          { level: 'error', paneIndex: panes.focus },
        )
      } else {
        const msg = clipFlat(stripTerminalControls(String(error?.message ?? error), { preserveNewlines: false }), 40)
        toast.show(LABELS.submitFailedNth(failures) + msg + tail, { level: 'error', paneIndex: panes.focus })
      }
    } finally {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      requestUrgentRedraw()
    }
  }

  /**
   * Give up on the head card here, without the Host. Honest about the cost: the
   * Host may still be waiting for an answer nobody can send any more.
   */
  const discardPending = (target = null) => {
    const item = target ?? pending.first
    if (!item) return
    pending.markAnswered(item.eventId)
    pending.remove(item.eventId)
    toast.show(LABELS.discardedLocally, { level: 'warn', paneIndex: panes.focus })
    requestUrgentRedraw()
  }

  const answerApproval = async decision => {
    const item = pending.first
    if (!item) return
    await settlePending({ kind: 'result', value: decision })
  }

  const answerPending = async () => {
    const item = pending.first
    if (!item) return
    const question = item.questions[0] ?? {}
    const selected = [...item.selected]
    if (selected.length === 0) {
      toast.show(LABELS.pickFirst, { level: 'warn', paneIndex: panes.focus })
      return
    }
    await settlePending({ kind: 'result', value: { answers: [{ id: question.id, selected }] } })
  }

  const toggleOption = index => {
    const item = pending.first
    const option = item?.questions?.[0]?.options?.[index - 1]
    if (!option) return
    if (item.selected.has(option.label)) item.selected.delete(option.label)
    else { item.selected.clear(); item.selected.add(option.label) }
    requestUrgentRedraw()
  }

  let resolveExit = null
  const exitPromise = new Promise(resolve => { resolveExit = resolve })
  const requestExit = (action = 'quit') => { resolveExit?.({ action }) }

  const restore = () => {
    finished = true
    stopAnimation()
    scheduler.dispose()
    try { drawer?.stop?.() } catch {}
    panes.closePanel()
    if (restored) return
    restored = true
    screen.onResize = null
    try { input.setRawMode?.(false) } catch {}
    try { input.pause?.() } catch {}
    screen.exit()
  }

  actions = createActions({
    rpc,
    ui,
    panes,
    appearance,
    noteTimer,
    toast,
    // The /copy path inherits this stream; createActions forwards it to the command ctx.
    stream,
    screen,
    input,
    env,
    redraw,
    restore,
    onExit: () => requestExit('quit'),
    onHome: () => requestExit('home'),
    openSplit,
    openSplitPicker,
    openSplitNew,
    openRecentSwitcher,
    recordHistory,
    getWidth: () => screen.size().columns,
    workspaces,
    keymap,
    jumpToSeq: screenView.jumpToSeq,
    jumpSearch: screenView.jumpSearch,
    openFilesView,
    openGitView,
    openFilesSplit,
    openGitSplit,
    openInbox,
    openMonitor,
    openMonitorSplit,
    openChangesGitDiff,
    openChangesGitSplit,
    insertMention: mention => insertMentionIntoComposer(mention),
    inbox,
    pending,
    pinStore,
    monitorStore,
    syncPendingAndInbox: syncPendingAndInboxFn,
    getSessionMeta: id => monitorStore.getSessionMeta(id),
    settleTimeoutMs: settleDeadlineMs,
  })
  const submit = actions.submit
  const cancel = actions.cancel

  const completions = createCompletions(ui, {
    rpc,
    getSessionId: () => panes.activeSessionPane()?.sessionId,
    getCwd: () => panes.state?.header?.cwd,
    getWorkspaces: () => workspaces?.state?.items,
    onUpdate: requestUrgentRedraw,
  })
  const palette = createCommandPalette({
    cacheRoot, jumpToMessage,
    ui, panes, rpc, monitorStore, workspaces, pinStore, toast,
    executeCommand: actions.executeCommand, insertMention: insertMentionIntoComposer,
    isLocal: resolvedIsLocalHost, redraw: requestUrgentRedraw,
    invalidateCompletions: completions.invalidate,
  })
  const refreshCompletions = () => { if (!palette.isOpen()) completions.refresh() }

  // Draw order is by priority (10 < 20 < 30 < 40): trajectory -> list -> pending -> completion.
  // Key order is "whatever was opened last goes first", which layers.mjs derives from
  // the isOpen hooks below -- an approval card that arrives behind an open panel must
  // not take the panel's Esc, and a list opened after a card must keep its 1-9.
  const popupOpen = () => {
    const popup = ui.popupOverride
    return Array.isArray(popup) ? popup.length > 0 : Boolean(popup)
  }
  layers.push({
    id: 'drawer-focus',
    priority: 5,
    modal: false,
    isOpen: () => Boolean(drawer?.focused) && getDrawerAvailability().ok,
    lines: layerCtx => {
      if (!drawer?.focused || !getDrawerAvailability().ok) return []
      const line = drawer.renderFocusHint(layerCtx?.width, layerCtx?.palette)
      return line ? [line] : []
    },
    handleKey: rawKey => {
      if (!drawer?.focused || !getDrawerAvailability().ok) return false
      return drawer.handleKey(rawKey)
    },
  })
  layers.push({
    id: 'trajectory',
    priority: 10,
    modal: true,
    isOpen: popupOpen,
    lines: () => ui.popupOverride ?? [],
    handleKey: rawKey => {
      if (!ui.popupOverride) return false
      if (normalizeKey(rawKey) === '\u001b') {
        ui.popupOverride = null
        requestUrgentRedraw()
        return true
      }
      return false
    },
  })
  const listLayer = createListLayer(ui)
  layers.push({ ...listLayer, isOpen: () => Boolean(ui.list) })
  layers.push(createPendingLayer({
    pending,
    ui,
    panes,
    settlePending,
    answerApproval,
    answerPending,
    toggleOption,
    discardPending,
    isSplit: () => panes.split,
  }))
  const completionLayer = createCompletionLayer({ ui, refreshCompletions, requestRedraw: requestUrgentRedraw, submit })
  layers.push({
    ...completionLayer,
    isOpen: () => Array.isArray(ui.completions) && ui.completions.length > 0,
  })

  // The home screen creates a Session and hands the typed line over, so the first
  // prompt is sent for the user rather than left sitting in the composer.
  let initialPromptTimer = null
  if (initialPrompt) {
    ui.input = initialPrompt
    ui.cursor = initialPrompt.length
    initialPromptTimer = setTimeout(() => {
      initialPromptTimer = null
      if (!finished) void submit()
    }, 600)
    initialPromptTimer.unref?.()
  }

  screen.enter()
  if (layout) {
    if (layout.focus) panes.setFocus(layout.focus)
    if (panes.split !== layout.split) panes.setSplit(layout.split)
    if (layout.tab && getDrawerAvailability().ok) drawer.setTab(layout.tab, { focus: false })
    // A restored draft must never use the auto-submit timer for Home prompts.
    ui.input = layout.draft
    ui.cursor = layout.draft.length
  }
  screen.onResize = () => {
    if (drawer?.focused && !getDrawerAvailability().ok) drawer.unfocus()
    requestUrgentRedraw()
  }
  // Entering the alternate screen clears it; draw once immediately or the first
  // frame stays blank until something else happens to request a redraw.
  redraw()
  startAnimation()
  try { input.setRawMode?.(true) } catch {}
  input.resume?.()
  input.setEncoding?.('utf8')

  const { scrollBy: sessionScrollBy } = createScrolling({
    panes,
    screen,
    getFocus: () => panes.focus,
    isSplit: () => panes.split,
    redraw,
  })
  const scrollBy = (lines, targetIndex = null) => {
    const activePanel = panes.activePanel
    if (activePanel) {
      if (typeof activePanel.scrollBy === 'function') {
        activePanel.scrollBy(lines)
      } else {
        activePanel.scroll = Math.max(0, (activePanel.scroll ?? 0) - lines)
      }
      redraw()
      return
    }
    sessionScrollBy(lines, targetIndex)
  }

  // Anything typed while the background query was in flight belongs to the user.
  if (replayedInput) {
    const replay = replayedInput
    queueMicrotask(() => { try { input.emit?.('data', replay) } catch {} })
  }

  // All key handling lives in its own module; it only needs the state below.
  const detachKeys = attachKeys({
    palette,
    panes,
    appearance,
    ui,
    pending,
    layers,
    bottom,
    keymap,
    refreshCompletions,
    redraw,
    requestRedraw: requestUrgentRedraw,
    noteTimer,
    restore,
    onExit: requestExit,
    onHome: () => requestExit('home'),
    openSplitPicker,
    openSplitNew,
    openRecentSwitcher,
    swapPanes,
    adjustSplitRatio,
    resetSplitRatio,
    paneIndexAt,
    historyPrev,
    historyNext,
    submit,
    cancel,
    scrollBy,
    moveAnchor: screenView.moveAnchor,
    jumpSearch: screenView.jumpSearch,
    cycleCodeBlock: screenView.cycleCodeBlock,
    toast,
    focusTracker,
    openInbox: actions.openInbox,
    openMonitor: actions.openMonitor,
    togglePin: actions.togglePin,
    openPins: actions.openPins,
    cyclePin: actions.cyclePin,
    openExternalEditorAction: actions.openExternalEditorAction,
  }, input)

  const liveTick = setInterval(() => {
    if (!finished && panes.panes.some(p => p.extra?.running && p.extra?.turnStartedAt != null)) {
      requestRedraw({ urgent: false })
    }
  }, 1000)
  liveTick.unref?.()

  const onSignal = () => { requestExit() }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)

  // Panes own their own follow streams and queue probes; main only starts them.
  for (const pane of panes.panes) pane.start()
  if (typeof rpc === 'function') {
    void monitorStore.start()
  }

  const notifyPendingFrame = frame => {
    if (!frame) return
    const meta = monitorStore.getSessionMeta(frame.agentId)
    const req = frame.request && typeof frame.request === 'object' ? frame.request : {}
    const questions = Array.isArray(req.questions)
      ? req.questions
      : (Array.isArray(frame.questions) ? frame.questions : null)
    const q = questions ? questions[0] : null
    const prompt = q?.question ?? req.displayReason?.zh ?? req.displayReason?.en ?? req.reason ?? ''
    desktopNotifier.notifyPending({
      eventId: frame.eventId,
      sessionTitle: meta?.title || (frame.agentId ? String(frame.agentId) : ''),
      toolName: req.toolName ?? '',
      prompt,
      isApproval: isApproval(frame.event),
    })
  }

  // Approvals and questions arrive on the Host-wide stream; the module filters
  // them down to the Sessions this view is watching, and routes others to inbox.
  const eventsHandle = startEvents({
    openStream,
    BASE,
    cookie,
    ...(authority === undefined ? {} : { authority }),
    ui,
    panes,
    pending,
    inbox,
    onReady: () => {
      ui.inboxCount = inbox.count
      requestRedraw({ urgent: false })
    },
    onRedraw: () => requestRedraw({ urgent: false }),
    onCard: (note, frame) => {
      toast.show(note, { level: 'warn', paneIndex: panes.focus })
      if (appearance.bellOnPending) ringBell()
      notifyPendingFrame(frame)
    },
    onInboxCard: frame => {
      ui.inboxCount = inbox.count
      monitorStore.reconcile()
      if (appearance.bellOnPending) ringBell()
      notifyPendingFrame(frame)
      requestUrgentRedraw()
    },
    onCancel: () => {
      ui.inboxCount = inbox.count
      monitorStore.reconcile()
      requestUrgentRedraw()
    },
    onNote: note => { toast.show(note, { level: 'warn', paneIndex: panes.focus }) },
  })

  let snapshot
  try {
    redraw()
    // Every pane owns its own stream; the viewport lives until a key or signal exits.
    const result = await exitPromise
    if (saveWorkspace && panes.activeSessionPane()) {
      snapshot = {
        ids: panes.panes.filter(isSessionPane).map(p => p.sessionId),
        active: panes.activeSessionPane().sessionId,
        split: panes.split, orientation: panes.orientation, ratio: panes.splitRatio,
        tab: drawer.active ? drawer.tab : null,
        draft: ui.editing || initialPromptTimer ? '' : ui.input,
      }
    }
    return result ?? { action: 'quit' }
  } finally {
    finished = true
    unsubscribeAppearance()
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    if (initialPromptTimer !== null) {
      clearTimeout(initialPromptTimer)
      initialPromptTimer = null
    }
    clearInterval(liveTick)
    try { detachKeys?.() } catch {}
    palette.close()
    cancelJump()
    try { eventsHandle?.abort?.() } catch {}
    try { workspaces?.stop?.() } catch {}
    try { monitorStore?.stop?.() } catch {}
    try { desktopNotifier?.dispose?.() } catch {}
    try { cancelGitStatusProbes() } catch {}
    panes.stopAll()
    try { drawer?.stop?.() } catch {}
    toast.dispose()
    scheduler.dispose()
    restore()
    if (snapshot) saveWorkspace(snapshot)
  }
}
