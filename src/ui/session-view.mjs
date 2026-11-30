// The full-screen session view: panes, composer, layers, keys and the two streams.
import process from 'node:process'
import { Screen } from './screen.mjs'
import { createPending, isApproval } from '../session/pending.mjs'
import { createDetails } from './detail.mjs'
import { createTheme } from './theme.mjs'
import { createLayers } from './layers.mjs'
import { createKeymap, normalizeKey } from './keymap.mjs'
import { createBottom } from './bottom.mjs'
import { createPane } from './pane.mjs'
import { createScrolling } from './scrolling.mjs'
import { createScreenView } from './session-screen.mjs'
import { startEvents } from './session-events.mjs'
import { attachKeys } from './session-keys.mjs'
import { createActions } from './session-actions.mjs'
import { createCompletions } from './session-completions.mjs'
import { startWorkspaces } from './workspaces.mjs'
import { createListLayer, openList, closeList } from './list-layer.mjs'
import { createPendingLayer } from './pending-layer.mjs'
import { createToast } from './toast.mjs'
import { completionLines, buildUnits, createUnitCache, evictUnitCacheSeqs } from './view.mjs'
import { applyCompletion, longestCommonPrefix } from './commands.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { titleOf, shortCwd, shortAge } from '../render/text.mjs'
import { clipFlat, clipWithEllipsis } from './width.mjs'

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
  bellOnPending,
  bellOnTurnEnd,
  colorMode,
  env = process.env,
  stream = process.stdout,
  input = process.stdin,
}) {
  if (!sessionId) throw new Error('open needs a sessionId')
  if (!stream?.isTTY) throw new Error('open needs a real terminal; use tail when piping')

  const safeConfig = config ?? {}
  const useSyntaxHighlight = (syntaxHighlight ?? safeConfig.syntaxHighlight) !== false
  const useCodeBlockPrefix = (codeBlockPrefix ?? safeConfig.codeBlockPrefix) !== false
  const useSidepanelWorkState = (sidepanelWorkState ?? safeConfig.sidepanelWorkState) !== false
  const useBellOnPending = (bellOnPending ?? safeConfig.bellOnPending) !== false
  const useBellOnTurnEnd = (bellOnTurnEnd ?? safeConfig.bellOnTurnEnd) === true
  let currentOuterBorder = Boolean(outerBorder ?? safeConfig.outerBorder ?? false)
  let currentAsciiArt = (asciiArt ?? safeConfig.asciiArt) !== false
  const resolvedColorMode = colorMode ?? safeConfig.colorMode ?? 'auto'

  const pending = createPending()
  const details = createDetails(safeConfig.details)
  let currentThemeName = typeof safeConfig.theme === 'string'
    ? safeConfig.theme
    : (safeConfig.theme?.preset ?? safeConfig.theme?.name ?? 'midnight')
  let theme = createTheme(safeConfig.theme, { colorMode: resolvedColorMode, env, stream })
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
      onUpdate: () => notify(),
      onTurnEnd: pane => {
        if (useBellOnTurnEnd) ringBell()
        if (panes.length > 1 && panes[focus] !== pane) {
          const idx = panes.indexOf(pane)
          if (idx >= 0) toast.show('另一格已完成本轮', { level: 'info', paneIndex: idx })
        }
      },
      onTrim: trimmed => evictUnitCacheSeqs(cache, trimmed),
      measureAddedRows: ({ added, state: paneState }) => {
        if (!screenView || added <= 0) return added
        const { each } = screenView.bodyWidth()
        const units = buildUnits(paneState, {
          width: each,
          details: details.values,
          theme,
          capability: theme.capability,
          folded: ui.folded,
          syntaxHighlight: useSyntaxHighlight,
          codeBlockPrefix: useCodeBlockPrefix,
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
    paneCaches.set(pane, cache)
    return pane
  }

  const panes = [createPaneFor(sessionId)]
  if (secondId) panes.push(createPaneFor(secondId))
  let focus = 0
  let split = panes.length > 1
  let orientation = safeConfig.orientation === 'horizontal' ? 'horizontal' : 'vertical'
  let prefix = false
  let state = panes[0].state
  let extra = panes[0].extra

  const ui = {
    input: '', cursor: 0, steer: false, clientId: null, completions: [], completionIndex: 0,
    // editing: a queued item's id while the composer is borrowed to rewrite it.
    // folded: ids of the units the reader folded away, for this view only.
    popupOverride: null, editing: null, folded: new Set(),
    // anchor: the unit Ctrl+P/N is standing on; the transcript marks it.
    anchor: null,
  }

  let restored = false
  let redrawQueued = false
  const requestRedraw = () => {
    if (finished || redrawQueued) return
    redrawQueued = true
    setImmediate(() => {
      redrawQueued = false
      if (!finished) redraw()
    })
  }
  // From here on the panes have somewhere to report to.
  notify = () => requestRedraw()

  const toast = createToast(() => requestRedraw())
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
    paneCaches.get(pane)?.clear()
    const idx = panes.indexOf(pane)
    if (idx >= 0) toast.clearForPane(idx)
    pane.retarget(nextSessionId)
    if (panes[focus] === pane) {
      state = pane.state
      extra = pane.extra
    }
  }

  const setFocus = index => {
    const prevFocus = focus
    focus = index
    state = panes[focus].state
    extra = panes[focus].extra
    ui.input = ''
    ui.cursor = 0
    if (prevFocus !== index) toast.clearForPane(prevFocus)
    requestRedraw()
  }

  const openSplit = (nextSessionId, nextOrientation = null) => {
    if (!nextSessionId) return
    if (nextOrientation === 'vertical' || nextOrientation === 'horizontal') {
      orientation = nextOrientation
    }
    if (panes.length < 2) {
      const nextPane = createPaneFor(nextSessionId)
      panes.push(nextPane)
      nextPane.start()
      split = true
      setFocus(panes.length - 1)
    } else {
      const targetIdx = focus === 0 ? 1 : 0
      openInPane(panes[targetIdx])(nextSessionId)
      split = true
      requestRedraw()
    }
  }

  const swapPanes = () => {
    if (panes.length < 2) {
      toast.show('只有一格，无法对调', { level: 'warn', paneIndex: focus })
      requestRedraw()
      return
    }
    const tmp = panes[0]
    panes[0] = panes[1]
    panes[1] = tmp
    state = panes[focus].state
    extra = panes[focus].extra
    toast.show('已对调两格位置', { level: 'info', paneIndex: focus })
    requestRedraw()
  }

  const openSplitNew = async () => {
    try {
      const targetCwd = state?.header?.cwd || process.cwd()
      const created = await rpc('session/create', { request: { cwd: targetCwd } })
      if (!created?.sessionId) throw new Error('Host 没有返回会话 id')
      openSplit(created.sessionId)
      toast.show('已新建分屏会话：' + clipFlat(String(created.sessionId).replace(/^session-/, ''), 8), { level: 'success', paneIndex: focus })
      requestRedraw()
    } catch (error) {
      const msg = clipFlat(stripTerminalControls(String(error?.message ?? error), { preserveNewlines: false }), 48)
      toast.show('分屏新建失败：' + msg, { level: 'error', paneIndex: focus })
      requestRedraw()
    }
  }

  const paneIndexAt = (mx, my) => {
    const m = screen.layoutMetrics
    if (!m || m.paneCount <= 1) return null
    if (my < m.bodyStartRow || my > m.bodyEndRow) return null
    if (mx < m.colOffset + 1 || mx > m.colOffset + m.innerCols) return null
    if (m.orientation === 'horizontal' && Array.isArray(m.stackedBounds)) {
      const hit = m.stackedBounds.find(b => my >= b.startRow && my <= b.endRow)
      return hit ? hit.index : null
    }
    if (m.orientation === 'vertical') {
      const relX = mx - m.colOffset - 1
      const stride = m.cellWidth + 3
      const idx = Math.floor(relX / stride)
      return idx >= 0 && idx < m.paneCount ? idx : null
    }
    return null
  }

  const promptHistory = []
  let historyIdx = -1
  let historyDraft = ''
  const recordHistory = text => {
    const val = String(text ?? '').trim()
    if (!val) return
    if (promptHistory[promptHistory.length - 1] !== val) {
      promptHistory.push(val)
      if (promptHistory.length > 100) promptHistory.shift()
    }
    historyIdx = -1
    historyDraft = ''
  }
  const historyPrev = () => {
    if (promptHistory.length === 0) return false
    if (historyIdx === -1) {
      historyDraft = ui.input
      historyIdx = promptHistory.length - 1
    } else if (historyIdx > 0) {
      historyIdx -= 1
    } else {
      return false
    }
    ui.input = promptHistory[historyIdx]
    ui.cursor = ui.input.length
    return true
  }
  const historyNext = () => {
    if (historyIdx === -1) return false
    if (historyIdx < promptHistory.length - 1) {
      historyIdx += 1
      ui.input = promptHistory[historyIdx]
    } else {
      historyIdx = -1
      ui.input = historyDraft
    }
    ui.cursor = ui.input.length
    return true
  }

  const setTheme = presetName => {
    currentThemeName = presetName
    theme = createTheme(presetName, { colorMode: resolvedColorMode, env, stream })
    if (safeConfig && typeof safeConfig === 'object') safeConfig.theme = presetName
    for (const p of panes) paneCaches.get(p)?.clear()
    screen.memo.clear()
    requestRedraw()
  }

  const setOuterBorder = (nextVal = null) => {
    currentOuterBorder = typeof nextVal === 'boolean' ? nextVal : !currentOuterBorder
    if (safeConfig && typeof safeConfig === 'object') safeConfig.outerBorder = currentOuterBorder
    requestRedraw()
    return currentOuterBorder
  }

  let splitPickerLoading = false
  const openSplitPicker = async (nextOrientation = null) => {
    if (splitPickerLoading || finished) return
    splitPickerLoading = true
    try {
      const result = await rpc('session/list', { _request: {} })
      if (finished) return
      const currentId = panes[focus]?.sessionId
      const isArchived = id => workspaces?.state?.isArchived?.(id) ?? false
      const items = (result?.items ?? [])
        .filter(item => item?.origin !== 'subagent' && !isArchived(item.sessionId))
        .sort((left, right) => {
          const leftCur = left.sessionId === currentId ? 1 : 0
          const rightCur = right.sessionId === currentId ? 1 : 0
          if (leftCur !== rightCur) return leftCur - rightCur
          return (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
        })
        .slice(0, 40)
      if (items.length === 0) {
        toast.show('没有可用于分屏的会话', { level: 'info', paneIndex: focus })
        requestRedraw()
        return
      }
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: '选择分屏会话 ' + items.length + ' 个',
        hint: '↑↓ 选 · Enter 在分屏打开 · Esc 取消',
        rows: items.map(item => ({
          label: (item.sessionId === currentId ? '[当前] ' : '')
            + clipWithEllipsis(titleOf(item), 26)
            + '  ·  '
            + shortCwd(item.cwd)
            + '  ·  '
            + shortAge(item.updatedAt),
          onEnter: () => {
            closeList(ui)
            openSplit(item.sessionId, nextOrientation)
            toast.show('已分屏打开：' + clipWithEllipsis(titleOf(item), 24), { level: 'success', paneIndex: focus })
            requestRedraw()
          },
        })),
      })
      requestRedraw()
    } catch (error) {
      const msg = clipFlat(stripTerminalControls(String(error?.message ?? error), { preserveNewlines: false }), 48)
      toast.show('拉取会话失败：' + msg, { level: 'error', paneIndex: focus })
      requestRedraw()
    } finally {
      splitPickerLoading = false
    }
  }

  const layout = {
    panes,
    get prefix() { return prefix },
    set prefix(value) { prefix = value },
    get split() { return split },
    set split(value) { split = value },
    get orientation() { return orientation },
    set orientation(value) { orientation = value },
    get focus() { return focus },
    set focus(value) { focus = value },
    get state() { return state },
    set state(value) { state = value },
    get extra() { return extra },
    set extra(value) { extra = value },
    setFocus,
    openSplit,
    openSplitPicker,
    openSplitNew,
    swapPanes,
    paneIndexAt,
    historyPrev,
    historyNext,
    goHome: () => requestExit('home'),
  }

  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: () => requestRedraw() })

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
    sidepanelWorkState: useSidepanelWorkState,
    outerBorder: currentOuterBorder,
    getOuterBorder: () => currentOuterBorder,
    asciiArt: currentAsciiArt,
    getAsciiArt: () => currentAsciiArt,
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
  const redraw = screenView.draw

  const settlePending = async outcome => {
    const item = pending.first
    if (!item) return
    if (!ui.clientId) {
      toast.show('事件流还没就绪', { level: 'warn', paneIndex: focus })
      return
    }
    try {
      await rpc('$events/result', { clientId: ui.clientId, eventId: item.eventId, outcome })
      pending.remove(item.eventId)
      toast.show(outcome.kind === 'result' ? '已提交' : '已交给别的客户端', { level: 'success', paneIndex: focus })
    } catch (error) {
      const msg = clipFlat(stripTerminalControls(String(error?.message ?? error), { preserveNewlines: false }), 50)
      toast.show('提交失败：' + msg, { level: 'error', paneIndex: focus })
    }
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
      toast.show('先按数字选一项', { level: 'warn', paneIndex: focus })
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
    requestRedraw()
  }

  let resolveExit = null
  const exitPromise = new Promise(resolve => { resolveExit = resolve })
  const requestExit = (action = 'quit') => { resolveExit?.({ action }) }

  const restore = () => {
    finished = true
    if (restored) return
    restored = true
    screen.onResize = null
    try { input.setRawMode?.(false) } catch {}
    try { input.pause?.() } catch {}
    screen.exit()
  }

  // The registry rides along for the life of the view: it answers /workspace and
  // tells /sessions which Sessions the user has archived.
  const workspaces = startWorkspaces({
    openStream,
    BASE,
    cookie,
    ...(authority === undefined ? {} : { authority }),
    onChange: () => requestRedraw(),
  })

  const actions = createActions({
    rpc,
    ui,
    panes,
    details,
    noteTimer,
    toast,
    syntaxHighlight: useSyntaxHighlight,
    codeBlockPrefix: useCodeBlockPrefix,
    redraw,
    restore,
    onExit: () => requestExit('quit'),
    onHome: () => requestExit('home'),
    openSplit,
    openSplitPicker,
    openSplitNew,
    recordHistory,
    setTheme,
    getThemeName: () => currentThemeName,
    setOuterBorder,
    workspaces,
    keymap,
    jumpToSeq: screenView.jumpToSeq,
    openInPane: pane => nextId => openInPane(pane)(nextId),
    get focus() { return focus },
    get state() { return state },
    get extra() { return extra },
  })
  const submit = actions.submit
  const cancel = actions.cancel

  const completions = createCompletions(ui, {
    rpc,
    getSessionId: () => panes[focus]?.sessionId,
    getCwd: () => state?.header?.cwd,
    getWorkspaces: () => workspaces?.state?.items,
    onUpdate: () => requestRedraw(),
  })
  const refreshCompletions = completions.refresh

  // Stack order by priority (10 < 20 < 30 < 40): trajectory -> list -> pending -> completion.
  layers.push({
    id: 'trajectory',
    priority: 10,
    lines: () => ui.popupOverride ?? [],
    handleKey: rawKey => {
      if (!ui.popupOverride) return false
      if (normalizeKey(rawKey) === '\u001b') {
        ui.popupOverride = null
        requestRedraw()
        return true
      }
      return false
    },
  })
  layers.push(createListLayer(ui))
  layers.push(createPendingLayer({
    pending,
    ui,
    panes,
    settlePending,
    answerApproval,
    answerPending,
    toggleOption,
    isSplit: () => split,
  }))
  layers.push({
    id: 'completion',
    priority: 40,
    lines: layerCtx => completionLines(ui, layerCtx),
    handleKey: rawKey => {
      if (!Array.isArray(ui.completions) || ui.completions.length === 0) return false
      const key = normalizeKey(rawKey)
      const size = ui.completions.length
      if (key === '\u001b[A' || key === '\u001b[B') {
        const step = key === '\u001b[A' ? -1 : 1
        const cur = Number.isInteger(ui.completionIndex) ? ui.completionIndex : 0
        ui.completionIndex = ((cur + step) % size + size) % size
        requestRedraw()
        return true
      }
      if (key === '\t' || key === '\u001b[Z') {
        const cur = Number.isInteger(ui.completionIndex) && ui.completionIndex >= 0 && ui.completionIndex < size
          ? ui.completionIndex
          : 0
        if (key === '\u001b[Z') {
          ui.completionIndex = ((cur - 1) % size + size) % size
          requestRedraw()
          return true
        }
        const picked = ui.completions[cur]
        if (picked) {
          if (size > 1 && picked.source !== 'at') {
            const lcp = longestCommonPrefix(ui.completions.map(c => c.replace))
            if (lcp.length > ui.input.length) {
              ui.input = lcp
              ui.cursor = lcp.length
              refreshCompletions()
              requestRedraw()
              return true
            }
          }
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = typeof picked.nextCursor === 'number' ? picked.nextCursor : next.length
          if (picked.source === 'at' && picked.kind === 'directory') {
            refreshCompletions()
          } else if (picked.source === 'at') {
            ui.completions = []
            ui.completionIndex = 0
          } else if (next.endsWith(' ')) {
            refreshCompletions()
          } else {
            ui.completions = []
            ui.completionIndex = 0
          }
        }
        requestRedraw()
        return true
      }
      if (key === '\r' || key === '\n') {
        const cur = Number.isInteger(ui.completionIndex) && ui.completionIndex >= 0 && ui.completionIndex < size
          ? ui.completionIndex
          : 0
        const picked = ui.completions[cur]
        if (picked?.source === 'at') {
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = typeof picked.nextCursor === 'number' ? picked.nextCursor : next.length
          if (picked.kind === 'directory') {
            refreshCompletions()
          } else {
            ui.completions = []
            ui.completionIndex = 0
          }
          requestRedraw()
          return true
        }
        if (picked) {
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = next.length
        }
        ui.completions = []
        ui.completionIndex = 0
        void submit()
        return true
      }
      if (key === '\u001b') {
        ui.completions = []
        ui.completionIndex = 0
        requestRedraw()
        return true
      }
      return false
    },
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
  screen.onResize = () => requestRedraw()
  // Entering the alternate screen clears it; draw once immediately or the first
  // frame stays blank until something else happens to request a redraw.
  redraw()
  try { input.setRawMode?.(true) } catch {}
  input.resume?.()
  input.setEncoding?.('utf8')

  const { scrollBy } = createScrolling({
    panes,
    screen,
    getFocus: () => focus,
    isSplit: () => split,
    redraw,
  })

  // All key handling lives in its own module; it only needs the state below.
  const detachKeys = attachKeys({
    layout, ui, pending, layers, details, bottom, config: safeConfig, isApproval, keymap,
    answerApproval, answerPending, settlePending, toggleOption,
    refreshCompletions, redraw, requestRedraw, noteTimer, restore, toast,
    onExit: requestExit,
    submit, cancel, scrollBy, moveAnchor: screenView.moveAnchor,
  }, input)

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
    onReady: () => requestRedraw(),
    onRedraw: () => requestRedraw(),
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
    try { detachKeys?.() } catch {}
    try { eventsHandle?.abort?.() } catch {}
    try { workspaces?.stop?.() } catch {}
    for (const pane of panes) {
      try { pane.stop() } catch {}
    }
    toast.dispose()
    restore()
  }
}
