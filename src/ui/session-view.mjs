// The full-screen session view: panes, composer, layers, keys and the two streams.
import process from 'node:process'
import {
  Screen,
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  SPLIT_RATIO_STEP,
  MIN_VERTICAL_PANE_WIDTH,
  MIN_HORIZONTAL_PANE_HEIGHT,
} from './screen.mjs'

// Toast wording for pane and split management.
const LABELS = Object.freeze({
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
import { MASCOT_MODES } from './ascii-art.mjs'
import { createPending, isApproval, LOCAL_DISCARD_FAILURES } from '../session/pending.mjs'
import { createDetails } from './detail.mjs'
import { createTheme, normalizeContrast } from './theme.mjs'
import { normalizeArtPack } from './art-pack.mjs'
import { normalizeStatusBarLayout, normalizeProcessStyle } from '../config.mjs'
import { isLoopbackHost } from '../connect/rpc.mjs'
import { paletteOf } from './palette.mjs'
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
import { createCompletions } from './session-completions.mjs'
import { startWorkspaces } from '../session/workspaces.mjs'
import { createListLayer } from './list-layer.mjs'
import { createPendingLayer } from './pending-layer.mjs'
import { detectTerminalBackground } from './terminal-query.mjs'
import { createToast } from './toast.mjs'
import { buildUnits, createUnitCache, evictUnitCacheSeqs } from './view.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipFlat } from './width.mjs'
import { createPromptHistory } from './prompt-history.mjs'
import { createCompletionLayer } from './completion-layer.mjs'
import { createSplitController } from './session-split.mjs'
import { createFrameScheduler } from './frame-scheduler.mjs'
import { createFilePane } from './file-pane.mjs'
import { createGitPane } from './git-pane.mjs'
import { copyWithFallback } from './clipboard.mjs'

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
  BASE,
  cookie,
  authority,
  rpc,
  config = {},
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
  settleTimeoutMs,
  colorMode,
  env = process.env,
  stream = process.stdout,
  input = process.stdin,
}) {
  if (!sessionId) throw new Error('open needs a sessionId')
  if (!stream?.isTTY) throw new Error('open needs a real terminal; use tail when piping')

  const safeConfig = config ?? {}
  const setConfigField = (key, value) => {
    if (!safeConfig || typeof safeConfig !== 'object' || Object.isFrozen(safeConfig)) return
    const desc = Object.getOwnPropertyDescriptor(safeConfig, key)
    if (desc) {
      if (!desc.writable && typeof desc.set !== 'function') return
    } else if (!Object.isExtensible(safeConfig)) {
      return
    }
    try {
      safeConfig[key] = value
    } catch {}
  }
  const useSyntaxHighlight = (syntaxHighlight ?? safeConfig.syntaxHighlight) !== false
  const useCodeBlockPrefix = (codeBlockPrefix ?? safeConfig.codeBlockPrefix) !== false
  const useSidepanelWorkState = (sidepanelWorkState ?? safeConfig.sidepanelWorkState) !== false
  const useBellOnPending = (bellOnPending ?? safeConfig.bellOnPending) !== false
  const useBellOnTurnEnd = (bellOnTurnEnd ?? safeConfig.bellOnTurnEnd) === true
  let currentOuterBorder = Boolean(outerBorder ?? safeConfig.outerBorder ?? false)
  let currentAsciiArt = (asciiArt ?? safeConfig.asciiArt) !== false
  let currentStatusBarLayout = normalizeStatusBarLayout(statusBarLayout ?? safeConfig.statusBarLayout)
  let currentProcessStyle = normalizeProcessStyle(processStyle ?? safeConfig.processStyle)
  setConfigField('processStyle', currentProcessStyle)
  const resolvedIsLocalHost = typeof isLocalHost === 'boolean'
    ? isLocalHost
    : (() => {
      if (!BASE) return true
      try { return isLoopbackHost(new URL(BASE).hostname) } catch { return true }
    })()
  const rawShowSessionId = showSessionId ?? safeConfig.showSessionId
  let currentShowSessionId = typeof rawShowSessionId === 'boolean' ? rawShowSessionId : true
  const rawShowBranch = showBranch ?? safeConfig.showBranch
  let currentShowBranch = typeof rawShowBranch === 'boolean' ? rawShowBranch : true
  const rawShowSparkline = showSparkline ?? safeConfig.showSparkline
  let currentShowSparkline = typeof rawShowSparkline === 'boolean' ? rawShowSparkline : true
  const resolvedColorMode = colorMode ?? safeConfig.colorMode ?? 'auto'

  // One deadline for one settle attempt. Callers (and tests) may inject a shorter
  // one; anything that is not a positive finite number falls back to the default.
  const settleDeadlineMs = Number.isFinite(settleTimeoutMs) && settleTimeoutMs > 0
    ? settleTimeoutMs
    : SETTLE_TIMEOUT_MS
  const pending = createPending()
  const details = createDetails(safeConfig.details)
  let currentThemeName = typeof safeConfig.theme === 'string'
    ? safeConfig.theme
    : (safeConfig.theme?.preset ?? safeConfig.theme?.name ?? 'midnight')
  let currentArtPack = normalizeArtPack(artPack ?? safeConfig.artPack)
  let currentContrast = normalizeContrast(contrast ?? safeConfig.contrast)
  // `theme = "auto"` asks the terminal what colour its background is. Anything
  // typed while the answer is in flight is replayed once the keys are attached.
  let replayedInput = ''
  if (currentThemeName === 'auto') {
    const detected = await detectTerminalBackground(input, stream)
    currentThemeName = detected.kind === 'light' ? 'paper-light' : 'midnight'
    replayedInput = detected.leftover
  }
  const themeInput = safeConfig.theme === 'auto' ? currentThemeName : safeConfig.theme
  let theme = createTheme(themeInput, { colorMode: resolvedColorMode, env, stream, artPack: currentArtPack, contrast: currentContrast })
  const screen = new Screen(stream)
  const paneCaches = new WeakMap()

  let finished = false
  const ringBell = () => {
    if (!finished) {
      try { stream.write('\x07') } catch {}
    }
  }

  // Placeholder until requestRedraw exists; panes start before that and would
  // otherwise touch the view before it is ready.
  let notify = () => {}
  let screenView = null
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
      onUpdate: pane => notify(pane),
      onTurnEnd: pane => {
        if (useBellOnTurnEnd) ringBell()
        if (panes.length > 1 && panes[focus] !== pane) {
          const idx = panes.indexOf(pane)
          if (idx >= 0) toast.show(LABELS.otherPaneDone, { level: 'info', paneIndex: idx })
        }
      },
      onTrim: trimmed => evictUnitCacheSeqs(cache, trimmed),
      measureAddedRows: ({ added, state: paneState }) => {
        if (!screenView || added <= 0 || !paneState) return added
        const { each } = screenView.bodyWidth()
        const units = buildUnits(paneState, {
          width: each,
          details: details.values,
          theme,
          capability: theme.capability,
          folded: pane.folded,
          processStyle: currentProcessStyle,
          syntaxHighlight: useSyntaxHighlight,
          codeBlockPrefix: useCodeBlockPrefix,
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
    pane.folded = new Set()
    paneCaches.set(pane, cache)
    return pane
  }

  const panes = [createPaneFor(sessionId)]
  if (secondId) panes.push(createPaneFor(secondId))
  let focus = 0
  let split = panes.length > 1
  let orientation = safeConfig.orientation === 'horizontal' ? 'horizontal' : 'vertical'
  let splitRatio = typeof safeConfig.splitRatio === 'number' && Number.isFinite(safeConfig.splitRatio)
    ? safeConfig.splitRatio
    : DEFAULT_SPLIT_RATIO
  const rawMascot = typeof safeConfig.mascotMode === 'string' ? safeConfig.mascotMode.trim().toLowerCase() : 'idle'
  let mascotMode = MASCOT_MODES.includes(rawMascot) ? rawMascot : 'idle'
  const mruTimestamps = new Map()
  mruTimestamps.set(sessionId, Date.now())
  if (secondId) mruTimestamps.set(secondId, Date.now())
  let prefix = false
  const isSessionPane = p => Boolean(p) && (p.kind === undefined || p.kind === 'session')
  let lastSessionPane = panes[0]
  const activeSessionPane = () => {
    const cur = panes[focus]
    if (isSessionPane(cur)) return cur
    if (lastSessionPane && panes.includes(lastSessionPane) && isSessionPane(lastSessionPane)) return lastSessionPane
    return panes.find(isSessionPane) ?? panes[0] ?? null
  }
  let state = panes[0].state
  let extra = panes[0].extra
  let activePanel = null

  let fallbackFolded = new Set()
  const ui = {
    input: '', cursor: 0, steer: false, clientId: null, completions: [], completionIndex: 0,
    // editing: a queued item's id while the composer is borrowed to rewrite it.
    // folded: ids of the units the reader folded away, scoped per pane.
    popupOverride: null, editing: null,
    // anchor: the unit Ctrl+P/N is standing on; the transcript marks it.
    anchor: null,
    search: null,
    selectedCodeBlock: null,
  }
  Object.defineProperty(ui, 'folded', {
    enumerable: true,
    configurable: true,
    get() {
      const focusedPane = panes[focus]
      if (!focusedPane) return fallbackFolded
      if (!(focusedPane.folded instanceof Set)) focusedPane.folded = new Set()
      return focusedPane.folded
    },
    set(value) {
      const next = value instanceof Set ? value : new Set(value ?? [])
      const focusedPane = panes[focus]
      if (focusedPane) focusedPane.folded = next
      else fallbackFolded = next
    },
  })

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

  const noteTimer = () => {
    const note = extra?.note
    if (note) {
      extra.note = ''
      toast.show(note, { level: 'info', durationMs: 2500, paneIndex: focus })
    }
  }

  const keymap = createKeymap(safeConfig.keybindings ?? {})
  const layers = createLayers()

  /**
   * Swap what the focused pane is watching, keeping its slot in the layout.
   * retarget() installs a fresh state object, so the view has to re-point at it:
   * the old one would keep feeding the status bar the previous Session's numbers.
   */
  const openInPane = pane => nextSessionId => {
    if (!pane) return
    if (!isSessionPane(pane)) {
      const idx = panes.indexOf(pane)
      if (idx < 0) return
      if (nextSessionId) mruTimestamps.set(nextSessionId, Date.now())
      toast.clearForPane(idx)
      try { pane.stop?.() } catch {}
      const nextPane = createPaneFor(nextSessionId)
      panes[idx] = nextPane
      nextPane.start()
      if (focus === idx) {
        lastSessionPane = nextPane
        state = nextPane.state
        extra = nextPane.extra
        ui.anchor = null
        ui.selectedCodeBlock = null
        ui.editing = null
      }
      if (ui.search && activeSessionPane()?.sessionId !== ui.search.sessionId) {
        ui.search = null
      }
      requestUrgentRedraw()
      return
    }
    const prevId = pane.sessionId
    if (nextSessionId) mruTimestamps.set(nextSessionId, Date.now())
    paneCaches.get(pane)?.clear()
    pane.folded?.clear()
    const idx = panes.indexOf(pane)
    if (idx >= 0) toast.clearForPane(idx)
    pane.retarget(nextSessionId)
    if (panes[focus] === pane || ui.search?.sessionId === prevId) {
      ui.search = null
    }
    if (panes[focus] === pane || activeSessionPane() === pane) {
      lastSessionPane = pane
      // 2026-12-04（unresolved #18）：换会话要清草稿——setFocus 清了，这里漏了，
      // 上一个会话没发出去的半句话会跟着到新会话。
      ui.input = ''
      ui.cursor = 0
      ui.anchor = null
      ui.selectedCodeBlock = null
      ui.editing = null
      state = pane.state
      extra = pane.extra
    }
  }

  const setFocus = (index, { preserveInput = false } = {}) => {
    const prevFocus = focus
    const prevPane = panes[prevFocus]
    focus = index
    const nextPane = panes[focus]
    const sp = activeSessionPane()
    if (isSessionPane(nextPane)) lastSessionPane = nextPane
    state = sp?.state ?? null
    extra = sp?.extra ?? null
    if (sp?.sessionId) mruTimestamps.set(sp.sessionId, Date.now())
    const switchedSession = isSessionPane(prevPane) && isSessionPane(nextPane) && prevPane !== nextPane
    if (!preserveInput && switchedSession) {
      ui.input = ''
      ui.cursor = 0
    }
    if (switchedSession) {
      ui.anchor = null
      ui.selectedCodeBlock = null
      // A borrowed composer (editing a queued item) belongs to the session it came
      // from: keeping it across a switch is how an edit meant for one queue got sent
      // to another.
      ui.editing = null
    }
    if (ui.search && sp?.sessionId !== ui.search.sessionId) {
      ui.search = null
    }
    if (prevFocus !== index) toast.clearForPane(prevFocus)
    requestUrgentRedraw()
  }

  // The registry rides along for the life of the view: it answers /workspace and
  // tells /sessions which Sessions the user has archived.
  const workspaces = startWorkspaces({
    openStream,
    BASE,
    cookie,
    ...(authority === undefined ? {} : { authority }),
    onChange: () => requestRedraw({ urgent: false }),
  })

  const syncFocusedRefs = () => {
    const prevSession = lastSessionPane
    const prevSessionId = prevSession?.sessionId
    const nextSession = activeSessionPane()
    if (nextSession && isSessionPane(nextSession)) lastSessionPane = nextSession
    state = nextSession?.state ?? null
    extra = nextSession?.extra ?? null
    const nextSessionId = nextSession?.sessionId
    if (prevSession !== nextSession || prevSessionId !== nextSessionId) {
      ui.anchor = null
      ui.selectedCodeBlock = null
    }
    if (ui.search && nextSessionId !== ui.search.sessionId) {
      ui.search = null
    }
  }

  const { openSplit, openToolSplit, openSplitPicker, swapPanes, openSplitNew, paneIndexAt, openRecentSwitcher } = createSplitController({
    panes,
    rpc,
    ui,
    toast,
    screen,
    workspaces,
    getFocus: () => focus,
    setFocus,
    setOrientation: value => { orientation = value },
    setSplit: value => { split = value },
    syncFocusedRefs,
    isFinished: () => finished,
    createPaneFor,
    openInPane,
    requestRedraw: requestUrgentRedraw,
    getMruTimestamp: id => mruTimestamps.get(id) ?? 0,
    activeSessionPane,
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

  const refreshAppearanceView = () => {
    for (const p of panes) paneCaches.get(p)?.clear()
    screen.memo.clear()
    screen.invalidate()
    requestUrgentRedraw()
  }

  const setTheme = presetName => {
    currentThemeName = presetName
    theme = createTheme(presetName, {
      colorMode: resolvedColorMode,
      env,
      stream,
      artPack: currentArtPack,
      contrast: currentContrast,
    })
    setConfigField('theme', presetName)
    refreshAppearanceView()
  }

  const setArtPack = packName => {
    currentArtPack = normalizeArtPack(packName)
    theme = createTheme(currentThemeName, {
      colorMode: resolvedColorMode,
      env,
      stream,
      artPack: currentArtPack,
      contrast: currentContrast,
    })
    setConfigField('artPack', currentArtPack)
    refreshAppearanceView()
    return currentArtPack
  }

  const setContrast = nextContrast => {
    currentContrast = normalizeContrast(nextContrast)
    theme = createTheme(currentThemeName, {
      colorMode: resolvedColorMode,
      env,
      stream,
      artPack: currentArtPack,
      contrast: currentContrast,
    })
    setConfigField('contrast', currentContrast)
    refreshAppearanceView()
    return currentContrast
  }

  const setOuterBorder = (nextVal = null) => {
    currentOuterBorder = typeof nextVal === 'boolean' ? nextVal : !currentOuterBorder
    setConfigField('outerBorder', currentOuterBorder)
    requestUrgentRedraw()
    return currentOuterBorder
  }

  const setStatusBarLayout = nextLayout => {
    currentStatusBarLayout = normalizeStatusBarLayout(nextLayout)
    setConfigField('statusBarLayout', currentStatusBarLayout)
    refreshAppearanceView()
    return currentStatusBarLayout
  }

  const setProcessStyle = nextStyle => {
    currentProcessStyle = normalizeProcessStyle(nextStyle)
    setConfigField('processStyle', currentProcessStyle)
    refreshAppearanceView()
    return currentProcessStyle
  }

  const setShowSessionId = (nextVal = null) => {
    currentShowSessionId = typeof nextVal === 'boolean' ? nextVal : !currentShowSessionId
    setConfigField('showSessionId', currentShowSessionId)
    refreshAppearanceView()
    return currentShowSessionId
  }

  const setShowBranch = (nextVal = null) => {
    currentShowBranch = typeof nextVal === 'boolean' ? nextVal : !currentShowBranch
    setConfigField('showBranch', currentShowBranch)
    refreshAppearanceView()
    return currentShowBranch
  }

  const setShowSparkline = (nextVal = null) => {
    currentShowSparkline = typeof nextVal === 'boolean' ? nextVal : !currentShowSparkline
    setConfigField('showSparkline', currentShowSparkline)
    refreshAppearanceView()
    return currentShowSparkline
  }

  const setMascotMode = nextMode => {
    const norm = typeof nextMode === 'string' ? nextMode.trim().toLowerCase() : 'idle'
    mascotMode = MASCOT_MODES.includes(norm) ? norm : 'idle'
    setConfigField('mascotMode', mascotMode)
    requestUrgentRedraw()
    return mascotMode
  }

  const adjustSplitRatio = (delta = SPLIT_RATIO_STEP) => {
    if (!split || panes.length < 2) {
      toast.show(LABELS.noSplit, { level: 'warn', paneIndex: focus })
      requestUrgentRedraw()
      return false
    }
    const { columns, rows } = screen.size()
    const borderOn = currentOuterBorder && columns >= 30 && rows >= 8
    const innerCols = borderOn ? columns - 2 : columns
    const innerRows = borderOn ? rows - 2 : rows
    const avail = orientation === 'horizontal'
      ? Math.max(1, innerRows - 5)
      : Math.max(1, innerCols - 3)
    const minBound = orientation === 'horizontal' ? MIN_HORIZONTAL_PANE_HEIGHT : MIN_VERTICAL_PANE_WIDTH
    if (avail <= minBound * 2) {
      toast.show(LABELS.tooNarrow, { level: 'warn', paneIndex: focus })
      requestUrgentRedraw()
      return false
    }
    const next = clampSplitRatio(splitRatio + delta, avail, minBound)
    splitRatio = Math.round(next * 1000) / 1000
    setConfigField('splitRatio', splitRatio)
    screen.memo.clear()
    for (const p of panes) paneCaches.get(p)?.clear()
    const pct0 = Math.round(splitRatio * 100)
    toast.show(LABELS.splitRatioPrefix + pct0 + '% / ' + (100 - pct0) + '%', { level: 'info', paneIndex: focus })
    requestUrgentRedraw()
    return true
  }

  const resetSplitRatio = () => {
    if (!split || panes.length < 2) {
      toast.show(LABELS.noSplit, { level: 'warn', paneIndex: focus })
      requestUrgentRedraw()
      return false
    }
    splitRatio = DEFAULT_SPLIT_RATIO
    setConfigField('splitRatio', splitRatio)
    screen.memo.clear()
    for (const p of panes) paneCaches.get(p)?.clear()
    toast.show(LABELS.splitReset, { level: 'info', paneIndex: focus })
    requestUrgentRedraw()
    return true
  }

  const panelCwd = () => activeSessionPane()?.state?.header?.cwd || process.cwd()

  const closePanelInstance = panel => {
    if (!panel) return
    if (activePanel === panel) {
      try { activePanel.stop?.() } catch {}
      activePanel = null
      requestUrgentRedraw()
      return
    }
    const idx = panes.indexOf(panel)
    if (idx >= 0 && panes.length > 1) {
      panes.splice(idx, 1)
      try { panel.stop?.() } catch {}
      toast.clearForPane(idx)
      focus = Math.min(focus, panes.length - 1)
      syncFocusedRefs()
      if (panes.length === 1) split = false
      requestUrgentRedraw()
    }
  }

  const promotePanelToSplit = panel => {
    if (!panel || activePanel !== panel) return
    activePanel = null
    openToolSplit(panel)
  }

  const insertMentionIntoComposer = mention => {
    const token = String(mention ?? '')
    if (!token) return
    if (activePanel) {
      try { activePanel.stop?.() } catch {}
      activePanel = null
    }
    if (!isSessionPane(panes[focus])) {
      const sp = activeSessionPane()
      const targetIdx = sp ? panes.indexOf(sp) : -1
      if (targetIdx >= 0 && targetIdx !== focus) {
        setFocus(targetIdx, { preserveInput: true })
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
    const p = createFilePane({
      cwd: panelCwd(),
      isLocal: resolvedIsLocalHost,
      rpc,
      sessionId: activeSessionPane()?.sessionId ?? null,
      initialPath: subpath,
      onUpdate: () => requestUrgentRedraw(),
      onInsertMention: mention => insertMentionIntoComposer(mention),
      onCopy: text => {
        const res = copyWithFallback(text, { stream })
        toast.show(
          res.ok ? (LABELS.pathCopied + clipFlat(text, 40)) : (LABELS.pathCopy + clipFlat(text, 40)),
          { level: res.ok ? 'info' : 'warn', paneIndex: focus },
        )
      },
      onPromoteSplit: () => promotePanelToSplit(p),
      onClose: () => closePanelInstance(p),
      onNotify: (msg, level) => toast.show(msg, { level: level ?? 'info', paneIndex: focus }),
    })
    return p
  }

  const makeGitPane = () => {
    const p = createGitPane({
      cwd: panelCwd(),
      isLocal: resolvedIsLocalHost,
      onUpdate: () => requestUrgentRedraw(),
      // The verdict goes back to the pane: the panel's own "已复制" notice is
      // gated on it, so a failed copy must not read as a success.
      onCopy: text => copyWithFallback(text, { stream }),
      onPromoteSplit: () => promotePanelToSplit(p),
      onClose: () => closePanelInstance(p),
      onNotify: (msg, level) => toast.show(msg, { level: level ?? 'info', paneIndex: focus }),
    })
    return p
  }

  const openFilesView = (subpath = '') => {
    try { activePanel?.stop?.() } catch {}
    activePanel = makeFilePane(subpath)
    activePanel.start()
    requestUrgentRedraw()
  }

  const openGitView = () => {
    try { activePanel?.stop?.() } catch {}
    activePanel = makeGitPane()
    activePanel.start()
    requestUrgentRedraw()
  }

  const openFilesSplit = (subpath = '') => {
    if (activePanel) {
      try { activePanel.stop?.() } catch {}
      activePanel = null
    }
    openToolSplit(makeFilePane(subpath))
  }

  const openGitSplit = () => {
    if (activePanel) {
      try { activePanel.stop?.() } catch {}
      activePanel = null
    }
    openToolSplit(makeGitPane())
  }

  const layout = {
    panes,
    get activePanel() { return activePanel },
    getActivePanel: () => activePanel,
    activeSessionPane,
    syncFocusedRefs,
    get prefix() { return prefix },
    set prefix(value) { prefix = value },
    get split() { return split },
    set split(value) { split = value },
    get orientation() { return orientation },
    set orientation(value) { orientation = value },
    get splitRatio() { return splitRatio },
    set splitRatio(value) { splitRatio = value },
    get focus() { return focus },
    set focus(value) { focus = value },
    get state() { return state },
    set state(value) { state = value },
    get extra() { return extra },
    set extra(value) { extra = value },
    setFocus,
    openSplit,
    openToolSplit,
    openSplitPicker,
    openSplitNew,
    openRecentSwitcher,
    adjustSplitRatio,
    resetSplitRatio,
    swapPanes,
    paneIndexAt,
    historyPrev,
    historyNext,
    goHome: () => requestExit('home'),
  }

  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: requestUrgentRedraw })

  screenView = createScreenView({
    screen,
    keymap,
    details,
    theme,
    getTheme: () => theme,
    capability: theme.capability,
    panes,
    layers,
    ui,
    toast,
    cursor: () => bottom.cursor,
    getUnitCache: pane => paneCaches.get(pane),
    syntaxHighlight: useSyntaxHighlight,
    codeBlockPrefix: useCodeBlockPrefix,
    codeBlockNumbers: true,
    sidepanelWorkState: useSidepanelWorkState,
    outerBorder: currentOuterBorder,
    getOuterBorder: () => currentOuterBorder,
    asciiArt: currentAsciiArt,
    getAsciiArt: () => currentAsciiArt,
    statusBarLayout: currentStatusBarLayout,
    getStatusBarLayout: () => currentStatusBarLayout,
    processStyle: currentProcessStyle,
    getProcessStyle: () => currentProcessStyle,
    showSessionId: currentShowSessionId,
    getShowSessionId: () => currentShowSessionId,
    showBranch: currentShowBranch,
    getShowBranch: () => currentShowBranch,
    showSparkline: currentShowSparkline,
    getShowSparkline: () => currentShowSparkline,
    isLocalHost: resolvedIsLocalHost,
    getIsLocalHost: () => resolvedIsLocalHost,
    getActivePanel: () => activePanel,
    getActiveSessionPane: activeSessionPane,
    getMascotMode: () => mascotMode,
    splitRatio: () => splitRatio,
    hasPendingFor: sid => {
      const target = String(sid)
      return pending.first?.agentId !== undefined && String(pending.first.agentId) === target
    },
    focus: () => focus,
    split: () => split,
    orientation: () => orientation,
    prefix: () => prefix,
    state: () => state,
    extra: () => extra,
  })
  const redraw = () => {
    scheduler.markDrawn()
    screenView.draw()
  }

  // A turn in flight is the only thing on this screen that moves by itself, so it
  // gets a clock. One tick sets the spinner frame and asks for a repaint; row
  // diffing turns that into a single repainted row, and nothing ticks at all
  // while the session is idle.
  const ANIM_TICK_MS = 100
  let animTimer = null
  const animating = () => Boolean(extra?.running) || panes.some(pane => Boolean(pane?.extra?.running))
  const startAnimation = () => {
    if (animTimer || finished) return
    animTimer = setInterval(() => {
      if (finished || !animating()) return
      const phase = spinPhase(Date.now())
      if (extra) extra.spin = phase
      for (const pane of panes) {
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
      toast.show(LABELS.streamNotReady, { level: 'warn', paneIndex: focus })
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
      toast.show(outcome.kind === 'result' ? LABELS.submitted : LABELS.handedOff, { level: 'success', paneIndex: focus })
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
          { level: 'error', paneIndex: focus },
        )
      } else {
        const msg = clipFlat(stripTerminalControls(String(error?.message ?? error), { preserveNewlines: false }), 40)
        toast.show(LABELS.submitFailedNth(failures) + msg + tail, { level: 'error', paneIndex: focus })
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
    toast.show(LABELS.discardedLocally, { level: 'warn', paneIndex: focus })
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
      toast.show(LABELS.pickFirst, { level: 'warn', paneIndex: focus })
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
    try { activePanel?.stop?.() } catch {}
    activePanel = null
    if (restored) return
    restored = true
    screen.onResize = null
    try { input.setRawMode?.(false) } catch {}
    try { input.pause?.() } catch {}
    screen.exit()
  }

  const actions = createActions({
    rpc,
    ui,
    panes,
    details,
    noteTimer,
    toast,
    // The /copy path inherits this stream; createActions forwards it to the command ctx.
    stream,
    syntaxHighlight: useSyntaxHighlight,
    codeBlockPrefix: useCodeBlockPrefix,
    redraw,
    restore,
    onExit: () => requestExit('quit'),
    onHome: () => requestExit('home'),
    openSplit,
    openSplitPicker,
    openSplitNew,
    openRecentSwitcher,
    recordHistory,
    setTheme,
    getThemeName: () => currentThemeName,
    setArtPack,
    getArtPack: () => currentArtPack,
    setContrast,
    getContrast: () => currentContrast,
    getPalette: () => paletteOf(theme, theme.capability),
    getCapability: () => theme.capability,
    getWidth: () => screen.size().columns,
    setOuterBorder,
    getStatusBarLayout: () => currentStatusBarLayout,
    setStatusBarLayout,
    getProcessStyle: () => currentProcessStyle,
    setProcessStyle,
    getShowSessionId: () => currentShowSessionId,
    setShowSessionId,
    getShowBranch: () => currentShowBranch,
    setShowBranch,
    getShowSparkline: () => currentShowSparkline,
    setShowSparkline,
    getMascotMode: () => mascotMode,
    setMascotMode,
    workspaces,
    keymap,
    jumpToSeq: screenView.jumpToSeq,
    jumpSearch: screenView.jumpSearch,
    openInPane: pane => nextId => openInPane(pane)(nextId),
    activeSessionPane,
    openFilesView,
    openGitView,
    openFilesSplit,
    openGitSplit,
    get focus() { return focus },
    get state() { return state },
    get extra() { return extra },
  })
  const submit = actions.submit
  const cancel = actions.cancel

  const completions = createCompletions(ui, {
    rpc,
    getSessionId: () => activeSessionPane()?.sessionId,
    getCwd: () => state?.header?.cwd,
    getWorkspaces: () => workspaces?.state?.items,
    onUpdate: requestUrgentRedraw,
  })
  const refreshCompletions = completions.refresh

  // Draw order is by priority (10 < 20 < 30 < 40): trajectory -> list -> pending -> completion.
  // Key order is "whatever was opened last goes first", which layers.mjs derives from
  // the isOpen hooks below -- an approval card that arrives behind an open panel must
  // not take the panel's Esc, and a list opened after a card must keep its 1-9.
  const popupOpen = () => {
    const popup = ui.popupOverride
    return Array.isArray(popup) ? popup.length > 0 : Boolean(popup)
  }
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
    isSplit: () => split,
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
  screen.onResize = requestUrgentRedraw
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
    getFocus: () => focus,
    isSplit: () => split,
    redraw,
  })
  const scrollBy = (lines, targetIndex = null) => {
    if (activePanel) {
      if (activePanel.kind === 'git') {
        const steps = Math.max(1, Math.min(5, Math.abs(Math.trunc(lines))))
        const key = lines > 0 ? '\u001b[A' : '\u001b[B'
        for (let i = 0; i < steps; i += 1) activePanel.handleKey(key, key)
      } else {
        activePanel.scroll = Math.max(0, (activePanel.scroll ?? 0) - lines)
      }
      redraw()
      return
    }
    const idx = (typeof targetIndex === 'number' && panes[targetIndex]) ? targetIndex : focus
    const target = panes[idx]
    if (target && !isSessionPane(target)) {
      if (target.kind === 'git') {
        const steps = Math.max(1, Math.min(5, Math.abs(Math.trunc(lines))))
        const key = lines > 0 ? '\u001b[A' : '\u001b[B'
        for (let i = 0; i < steps; i += 1) target.handleKey(key, key)
      } else {
        target.scroll = Math.max(0, (target.scroll ?? 0) - lines)
      }
      redraw()
      return
    }
    sessionScrollBy(lines, targetIndex)
  }

  // Anything typed while the background query was in flight belongs to the user.
  if (replayedInput) {
    const replay = replayedInput
    replayedInput = ''
    queueMicrotask(() => { try { input.emit?.('data', replay) } catch {} })
  }

  // All key handling lives in its own module; it only needs the state below.
  const detachKeys = attachKeys({
    layout, ui, pending, layers, details, bottom, config: safeConfig, isApproval, keymap,
    getProcessStyle: () => currentProcessStyle,
    answerApproval, answerPending, settlePending, toggleOption,
    refreshCompletions, redraw, requestRedraw: requestUrgentRedraw, noteTimer, restore, toast,
    onExit: requestExit,
    submit, cancel, scrollBy, moveAnchor: screenView.moveAnchor,
    jumpSearch: screenView.jumpSearch,
    cycleCodeBlock: screenView.cycleCodeBlock,
  }, input)

  const liveTick = setInterval(() => {
    if (!finished && panes.some(p => p.extra?.running && p.extra?.turnStartedAt != null)) {
      requestRedraw({ urgent: false })
    }
  }, 1000)
  liveTick.unref?.()

  const onSignal = () => { requestExit() }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)

  // Panes own their own follow streams and queue probes; main only starts them.
  for (const pane of panes) pane.start()
  // Approvals and questions arrive on the Host-wide stream; the module filters
  // them down to the Sessions this view is watching.
  const eventsHandle = startEvents({
    openStream,
    BASE,
    cookie,
    ...(authority === undefined ? {} : { authority }),
    ui,
    panes,
    pending,
    onReady: () => requestRedraw({ urgent: false }),
    onRedraw: () => requestRedraw({ urgent: false }),
    onCard: note => {
      toast.show(note, { level: 'warn', paneIndex: focus })
      if (useBellOnPending) ringBell()
    },
    onNote: note => { toast.show(note, { level: 'warn', paneIndex: focus }) },
  })

  try {
    redraw()
    // Every pane owns its own stream; the viewport lives until a key or signal exits.
    return (await exitPromise) ?? { action: 'quit' }
  } finally {
    finished = true
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    if (initialPromptTimer !== null) {
      clearTimeout(initialPromptTimer)
      initialPromptTimer = null
    }
    clearInterval(liveTick)
    try { detachKeys?.() } catch {}
    try { eventsHandle?.abort?.() } catch {}
    try { workspaces?.stop?.() } catch {}
    try { activePanel?.stop?.() } catch {}
    activePanel = null
    for (const pane of panes) {
      try { pane.stop?.() } catch {}
    }
    toast.dispose()
    scheduler.dispose()
    restore()
  }
}
