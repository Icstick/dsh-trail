// Capped live-mux summary watcher store for the parallel monitor radar.
// Strictly enforces MAX_MONITOR_WATCHERS = 8 and never calls conn.replayFollow.
import { followSession, openStream as defaultOpenStream } from '../connect/stream.mjs'
import { abortableSleep } from '../connect/sleep.mjs'
import { isApproval, isQuestion } from '../session/pending.mjs'
import { buildSessionIndex, cleanInline } from '../session/session-index.mjs'
import { buildMonitorTree, flattenMonitorTree, DEFAULT_RECENT_DONE_MS } from '../session/monitor-tree.mjs'
import { selectSessionMetrics } from './session-metrics.mjs'
import { eventText } from '../render/text.mjs'
import { turnVerdictOf } from '../session/turn-tracker.mjs'

const previewOf = event => cleanInline(eventText(event)).slice(0, 160)

export const MAX_MONITOR_WATCHERS = 8
export const POLL_INTERVAL_MS = 4000

const MAX_SUMMARY_CACHE = 64
const MAX_OPEN_TOOLS = 32
const REPLAY_SCAN_TAIL = 40

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

const toIdSet = value => {
  if (value instanceof Set) return value
  if (!value) return new Set()
  const out = new Set()
  try {
    for (const item of value) {
      const id = cleanInline(item)
      if (id) out.add(id)
    }
  } catch {
    return new Set()
  }
  return out
}

const extractErrorMessage = ev => {
  const data = ev?.data ?? {}
  const raw = data.message
    ?? data.error?.message
    ?? (typeof data.error === 'string' ? data.error : null)
    ?? data.reason
    ?? ''
  return cleanInline(raw, 'error')
}

// Older Hosts used flat flags; newer ones encode the outcome under reason.kind.
const turnOutcome = ev => {
  const verdict = turnVerdictOf(ev)
  if (verdict?.status === 'error') return { status: 'error', message: cleanInline(verdict.error) }
  if (verdict?.status === 'cancelled') return { status: 'cancelled', message: '' }
  const data = ev.data
  if (data?.isError === true || data?.status === 'error' || data?.error) {
    return { status: 'error', message: extractErrorMessage(ev) }
  }
  return { status: 'done', message: '' }
}

const extractToolName = ev => {
  const data = ev?.data ?? {}
  return cleanInline(data.name ?? data.toolName ?? 'tool', 'tool')
}

const extractCallId = ev => {
  const data = ev?.data ?? {}
  const id = data.message?.toolCallId ?? data.toolCallId ?? data.callId ?? data.id
  return id !== undefined && id !== null && String(id) !== '' ? String(id) : ''
}

const computeContextPercent = projections => {
  const pressure = projections?.contextPressure
  if (!pressure || typeof pressure !== 'object') return null
  const contextWindow = pressure.contextWindow
  const projectedTokens = pressure.projectedTokens
  if (!isFiniteNumber(contextWindow) || contextWindow <= 0 || !isFiniteNumber(projectedTokens) || projectedTokens < 0) {
    return null
  }
  return Math.max(0, Math.round((projectedTokens / contextWindow) * 100))
}

const lastEntryValue = map => {
  let last = ''
  for (const val of map.values()) last = val
  return last
}

const pushPendingItem = (pendingBySession, item) => {
  const sid = cleanInline(item?.agentId ?? '')
  if (!sid) return
  if (!isQuestion(item?.event) && !isApproval(item?.event)) return
  let entry = pendingBySession.get(sid)
  if (!entry) {
    entry = { count: 0, toolName: '', hasPending: true }
    pendingBySession.set(sid, entry)
  }
  entry.count += 1
  if (!entry.toolName) {
    const rawTool = isApproval(item?.event)
      ? (item?.request?.toolName ?? item?.event)
      : (item?.questions?.[0]?.question ?? '?')
    entry.toolName = cleanInline(rawTool)
  }
}

const derivePaneSummary = (pane, now) => {
  const state = pane?.state ?? null
  const extra = pane?.extra ?? {}
  const metrics = selectSessionMetrics(state, extra, now)
  const running = Boolean(extra?.running)
  const events = Array.isArray(state?.events) ? state.events : []
  const closedCalls = new Set()

  let currentTool = ''
  let lastTool = ''
  let lastStatus = null
  let lastError = ''
  let completedAt = null
  let hitTurnBoundary = false
  let resultPreview = ''
  let seekResult = false

  const startFloor = Math.max(0, events.length - REPLAY_SCAN_TAIL)
  for (let i = events.length - 1; i >= startFloor; i -= 1) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    const type = ev.type

    if (seekResult) {
      if (type === 'assistant/message') resultPreview = previewOf(ev)
      if (resultPreview || /^turn\/(start|started|end|completed)$/u.test(type) || type === 'user/message') seekResult = false
    }

    if (type === 'tool/result') {
      const cid = extractCallId(ev)
      if (cid) closedCalls.add(cid)
      continue
    }
    if (type === 'tool/call') {
      const name = extractToolName(ev)
      if (!lastTool) lastTool = name
      const cid = extractCallId(ev)
      if (!hitTurnBoundary && !currentTool && (!cid || !closedCalls.has(cid))) {
        currentTool = name
      }
      continue
    }
    if (type === 'tool/ptc-dispatch') {
      const name = cleanInline(ev.data?.name ?? ev.data?.toolName ?? '')
      if (name && !lastTool) lastTool = name
      continue
    }
    if (!hitTurnBoundary && (type === 'turn/start' || type === 'turn/started')) {
      hitTurnBoundary = true
      continue
    }
    if (!hitTurnBoundary && (type === 'turn/end' || type === 'turn/completed')) {
      hitTurnBoundary = true
      if (!running) {
        const outcome = turnOutcome(ev)
        lastStatus = outcome.status
        lastError = outcome.message
        seekResult = lastStatus === 'done'
        completedAt = isFiniteNumber(ev.time) ? ev.time : null
      }
      continue
    }
    if (!hitTurnBoundary && (type === 'turn/error' || type === 'agent/error')) {
      hitTurnBoundary = true
      if (!running) {
        lastStatus = 'error'
        lastError = extractErrorMessage(ev)
        completedAt = isFiniteNumber(ev.time) ? ev.time : null
      }
      continue
    }
    if (!hitTurnBoundary && (type === 'turn/cancelled' || type === 'turn/canceled')) {
      hitTurnBoundary = true
      if (!running) lastStatus = 'cancelled'
    }
  }

  return {
    running,
    currentTool: running ? currentTool : '',
    lastTool,
    lastStatus: running ? null : lastStatus,
    resultPreview,
    lastError: running ? '' : lastError,
    contextPercent: metrics.contextPressure?.percent ?? null,
    turnStartedAt: isFiniteNumber(extra?.turnStartedAt) ? extra.turnStartedAt : null,
    lastTurnDurationMs: metrics.timing?.lastTurnDurationMs ?? null,
    completedAt,
    updatedAt: isFiniteNumber(events[events.length - 1]?.time) ? events[events.length - 1].time : 0,
  }
}

/**
 * Create a capped live-mux summary store for `/monitor` and the right sidebar's
 * parallel radar. Shares `/api/remote.mux` via `openStream`/`followSession` with
 * `assistantStream: false` and strictly never invokes `conn.replayFollow`.
 */
export function createMonitorStore(options = {}) {
  const {
    rpc = null,
    openStream = defaultOpenStream,
    followLiveSession = null,
    mux = undefined,
    BASE = undefined,
    base = undefined,
    cookie = undefined,
    authority = undefined,
    allowInsecure = false,
    panes = null,
    pending = null,
    inbox = null,
    pinStore = null,
    workspaces = null,
    getPinnedIds = null,
    getArchivedIds = null,
    onUpdate = () => {},
    onTurnEvent = null,
    pollIntervalMs = POLL_INTERVAL_MS,
    maxWatchers = MAX_MONITOR_WATCHERS,
    recentDoneMs = DEFAULT_RECENT_DONE_MS,
    now = Date.now,
    wait = null,
  } = options && typeof options === 'object' ? options : {}

  const clock = typeof now === 'function' ? now : Date.now
  const sleep = wait ?? abortableSleep
  const streamBase = BASE ?? base
  const parsedMaxWatchers = Number.isInteger(maxWatchers) && maxWatchers >= 0
    ? Math.min(MAX_MONITOR_WATCHERS, maxWatchers)
    : MAX_MONITOR_WATCHERS
  const pollMs = Number.isFinite(pollIntervalMs) && pollIntervalMs >= 100
    ? pollIntervalMs
    : POLL_INTERVAL_MS

  let started = false
  let stopped = false
  let active = false
  let manualActive = false
  const activeHolders = new Set()
  let loading = false
  let lastError = ''
  let pollTimer = null
  let refreshSeq = 0
  let inFlightRefresh = null
  let rawSessions = []

  // Small bounded caches: never retain full transcripts or unbounded history.
  const watchers = new Map() // sessionId -> watcher record
  const summaryCache = new Map() // sessionId -> tiny summary record (capped at MAX_SUMMARY_CACHE)

  const touch = () => {
    if (stopped) return
    try { onUpdate() } catch {}
  }

  const saveSummary = (sessionId, summary) => {
    if (!sessionId) return
    if (summaryCache.has(sessionId)) summaryCache.delete(sessionId)
    summaryCache.set(sessionId, summary)
    while (summaryCache.size > MAX_SUMMARY_CACHE) {
      const oldestKey = summaryCache.keys().next().value
      summaryCache.delete(oldestKey)
    }
  }

  const resolvePaneList = () => {
    if (typeof panes === 'function') {
      const val = panes()
      return Array.isArray(val) ? val : (Array.isArray(val?.panes) ? val.panes : [])
    }
    if (Array.isArray(panes)) return panes
    if (Array.isArray(panes?.panes)) return panes.panes
    return []
  }

  const resolvePinnedSet = () => {
    if (typeof getPinnedIds === 'function') return toIdSet(getPinnedIds())
    if (pinStore && typeof pinStore.list === 'function') return toIdSet(pinStore.list())
    return new Set()
  }

  const resolveArchivedSet = () => {
    if (typeof getArchivedIds === 'function') return toIdSet(getArchivedIds())
    const isArchived = workspaces?.state?.isArchived
    if (typeof isArchived !== 'function') return new Set()
    const out = new Set()
    for (const raw of rawSessions) {
      const sid = cleanInline(raw?.sessionId ?? raw?.id ?? '')
      if (sid && isArchived(sid)) out.add(sid)
    }
    return out
  }

  const collectPendingBySession = () => {
    const map = new Map()
    for (const item of pending?.items ?? []) pushPendingItem(map, item)
    for (const item of inbox?.items ?? []) pushPendingItem(map, item)
    return map
  }

  const resolveSessionTitle = (sessionId, fallback = '') => {
    for (const pane of resolvePaneList()) {
      if (pane?.sessionId === sessionId) {
        const raw = pane.state?.projections?.values?.title
          ?? pane.state?.projections?.title
          ?? pane.state?.header?.title
          ?? pane.title
        const t = cleanInline(typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? ''))
        if (t) return t
      }
    }
    const { entries } = buildSessionIndex(rawSessions, { includeSubagents: true })
    const found = entries.find(e => e.id === sessionId)
    if (found?.title) return found.title
    const safeShortId = cleanInline(sessionId).slice(0, 6)
    return cleanInline(fallback, safeShortId ? '#' + safeShortId : '(untitled)')
  }

  const applyEventToWatcher = (watcher, ev, isLive) => {
    if (!ev || typeof ev !== 'object') return false
    const { summary, openTools } = watcher
    const type = ev.type
    const data = ev.data && typeof ev.data === 'object' ? ev.data : {}
    let changed = false

    if (isFiniteNumber(ev.time)) {
      summary.updatedAt = Math.max(summary.updatedAt || 0, ev.time)
    }

    if (type === 'session/title') {
      if (typeof data.title === 'string' && data.title.trim()) {
        watcher.sessionTitle = cleanInline(data.title)
        changed = true
      }
    } else if (type === 'request/context') {
      if (isFiniteNumber(data.contextWindow) && data.contextWindow > 0 && isFiniteNumber(watcher.projectedTokens)) {
        summary.contextPercent = Math.max(0, Math.round((watcher.projectedTokens / data.contextWindow) * 100))
        changed = true
      }
    } else if (type === 'assistant/message') {
      summary.resultPreview = previewOf(ev)
      changed = true
    } else if (type === 'turn/start' || type === 'turn/started') {
      summary.resultPreview = ''
      summary.running = true
      summary.lastStatus = null
      summary.lastError = ''
      summary.currentTool = ''
      summary.turnStartedAt = isLive ? clock() : (isFiniteNumber(ev.time) ? ev.time : null)
      watcher.turnStartEventTime = isFiniteNumber(ev.time) ? ev.time : null
      summary.lastTurnDurationMs = null
      openTools.clear()
      changed = true
    } else if (type === 'tool/call') {
      const name = extractToolName(ev)
      const cid = extractCallId(ev)
      if (cid) {
        if (openTools.size >= MAX_OPEN_TOOLS) {
          const oldest = openTools.keys().next().value
          openTools.delete(oldest)
        }
        openTools.set(cid, name)
      }
      summary.currentTool = name
      summary.lastTool = name
      changed = true
    } else if (type === 'tool/result') {
      const cid = extractCallId(ev)
      if (cid) openTools.delete(cid)
      summary.currentTool = lastEntryValue(openTools)
      changed = true
    } else if (type === 'tool/ptc-dispatch') {
      const name = cleanInline(data.name ?? data.toolName ?? '')
      if (name) {
        summary.lastTool = name
        changed = true
      }
    } else if (type === 'turn/end' || type === 'turn/completed') {
      const endTs = clock()
      let durationMs = null
      if (isFiniteNumber(ev.time) && isFiniteNumber(watcher.turnStartEventTime) && ev.time >= watcher.turnStartEventTime) {
        durationMs = ev.time - watcher.turnStartEventTime
      } else if (isFiniteNumber(summary.turnStartedAt)) {
        durationMs = Math.max(0, endTs - summary.turnStartedAt)
      } else if (isFiniteNumber(data.durationMs)) {
        durationMs = Math.max(0, data.durationMs)
      }
      const outcome = turnOutcome(ev)
      const isErr = outcome.status === 'error'
      const errMsg = outcome.message
      summary.running = false
      summary.currentTool = ''
      openTools.clear()
      summary.lastStatus = outcome.status
      summary.lastError = errMsg
      summary.completedAt = isLive ? endTs : (isFiniteNumber(ev.time) ? ev.time : endTs)
      if (durationMs !== null) summary.lastTurnDurationMs = durationMs
      summary.turnStartedAt = null
      watcher.turnStartEventTime = null
      changed = true
      if (isLive && outcome.status !== 'cancelled') {
        try {
          onTurnEvent?.({
            sessionId: watcher.sessionId,
            sessionTitle: resolveSessionTitle(watcher.sessionId, watcher.sessionTitle),
            durationMs,
            isError: isErr,
            errorMessage: errMsg,
          })
        } catch {}
      }
    } else if (type === 'turn/error' || type === 'agent/error') {
      const endTs = clock()
      let durationMs = null
      if (isFiniteNumber(ev.time) && isFiniteNumber(watcher.turnStartEventTime) && ev.time >= watcher.turnStartEventTime) {
        durationMs = ev.time - watcher.turnStartEventTime
      } else if (isFiniteNumber(summary.turnStartedAt)) {
        durationMs = Math.max(0, endTs - summary.turnStartedAt)
      }
      const errMsg = extractErrorMessage(ev)
      summary.running = false
      summary.currentTool = ''
      openTools.clear()
      summary.lastStatus = 'error'
      summary.lastError = errMsg
      summary.completedAt = isLive ? endTs : (isFiniteNumber(ev.time) ? ev.time : endTs)
      if (durationMs !== null) summary.lastTurnDurationMs = durationMs
      summary.turnStartedAt = null
      watcher.turnStartEventTime = null
      changed = true
      if (isLive) {
        try {
          onTurnEvent?.({
            sessionId: watcher.sessionId,
            sessionTitle: resolveSessionTitle(watcher.sessionId, watcher.sessionTitle),
            durationMs,
            isError: true,
            errorMessage: errMsg,
          })
        } catch {}
      }
    } else if (type === 'turn/cancelled' || type === 'turn/canceled') {
      summary.running = false
      summary.currentTool = ''
      openTools.clear()
      summary.lastStatus = 'cancelled'
      summary.turnStartedAt = null
      watcher.turnStartEventTime = null
      changed = true
    }

    saveSummary(watcher.sessionId, { ...summary })
    return changed
  }

  const ingestWatcherFrame = (watcher, frame) => {
    if (!frame || typeof frame !== 'object') return false
    if (frame.type === 'snapshot') {
      const projections = frame.projections?.values ?? frame.projections ?? null
      const pct = computeContextPercent(projections)
      if (pct !== null) watcher.summary.contextPercent = pct
      const pt = projections?.contextPressure?.projectedTokens
      if (isFiniteNumber(pt)) watcher.projectedTokens = pt
      const rawTitle = projections?.values?.title ?? projections?.title ?? frame.header?.title
      const titleText = typeof rawTitle === 'string' ? rawTitle : (rawTitle?.title ?? rawTitle?.text ?? '')
      if (titleText) watcher.sessionTitle = cleanInline(titleText)

      watcher.openTools.clear()
      watcher.summary.resultPreview = ''
      const records = Array.isArray(frame.records) ? frame.records : []
      const tailStart = Math.max(0, records.length - REPLAY_SCAN_TAIL)
      for (let i = tailStart; i < records.length; i += 1) {
        const rec = records[i]
        const ev = rec && typeof rec === 'object' && 'event' in rec ? rec.event : rec
        applyEventToWatcher(watcher, ev, false)
      }
      saveSummary(watcher.sessionId, { ...watcher.summary })
      return true
    }
    if (frame.type === 'event') {
      const ev = frame.event ?? frame
      return applyEventToWatcher(watcher, ev, true)
    }
    return false
  }

  const openLiveFollow = ({ sessionId, signal }) => {
    if (typeof followLiveSession === 'function') {
      return followLiveSession({
        sessionId,
        maxMessages: 30,
        assistantStream: false,
        signal,
      })
    }
    return followSession({
      ...(streamBase !== undefined ? { base: streamBase } : {}),
      ...(cookie !== undefined ? { cookie } : {}),
      ...(authority !== undefined ? { authority } : {}),
      allowInsecure,
      ...(mux !== undefined ? { mux } : {}),
      openStream,
      sessionId,
      maxMessages: 30,
      assistantStream: false,
      signal,
    })
  }

  const startWatcher = entry => {
    if (!entry?.id || watchers.has(entry.id) || watchers.size >= parsedMaxWatchers) return
    const controller = new AbortController()
    const cached = summaryCache.get(entry.id)
    const watcher = {
      sessionId: entry.id,
      sessionTitle: entry.title || '',
      controller,
      turnStartEventTime: null,
      projectedTokens: null,
      openTools: new Map(),
      summary: {
        running: Boolean(entry.running || cached?.running),
        currentTool: cached?.currentTool ?? '',
        lastTool: cached?.lastTool ?? '',
        lastStatus: cached?.lastStatus ?? null,
        lastError: cached?.lastError ?? '',
        contextPercent: cached?.contextPercent ?? null,
        turnStartedAt: cached?.turnStartedAt ?? null,
        lastTurnDurationMs: cached?.lastTurnDurationMs ?? null,
        completedAt: cached?.completedAt ?? null,
        updatedAt: Math.max(entry.updatedAt || 0, cached?.updatedAt || 0),
      },
    }
    watchers.set(entry.id, watcher)
    saveSummary(entry.id, { ...watcher.summary })

    void (async () => {
      let backoff = 1000
      try {
        while (!stopped && !controller.signal.aborted) {
          try {
            for await (const frame of openLiveFollow({ sessionId: entry.id, signal: controller.signal })) {
              if (stopped || controller.signal.aborted) break
              backoff = 1000
              if (ingestWatcherFrame(watcher, frame)) touch()
            }
          } catch (error) {
            if (stopped || controller.signal.aborted || error?.name === 'AbortError') break
          }
          if (stopped || controller.signal.aborted) break
          await sleep(backoff, controller.signal)
          backoff = Math.min(backoff * 2, 10_000)
        }
      } finally {
        if (watchers.get(entry.id) === watcher) watchers.delete(entry.id)
      }
    })()
  }

  const abortWatcher = sessionId => {
    const w = watchers.get(sessionId)
    if (!w) return
    watchers.delete(sessionId)
    try { w.controller.abort() } catch {}
  }

  const abortAllWatchers = () => {
    for (const [sid, w] of watchers) {
      watchers.delete(sid)
      try { w.controller.abort() } catch {}
    }
  }

  const reconcileWatchers = () => {
    if (stopped || !started) {
      abortAllWatchers()
      return
    }
    const paneList = resolvePaneList()
    const watchedIds = new Set(paneList.map(p => p?.sessionId).filter(Boolean))
    const pinnedSet = resolvePinnedSet()
    const archivedSet = resolveArchivedSet()
    const pendingBySession = collectPendingBySession()

    const { entries } = buildSessionIndex(rawSessions, {
      archived: archivedSet,
      includeSubagents: true,
    })

    const candidates = []
    for (const entry of entries) {
      if (!entry.id || watchedIds.has(entry.id)) continue
      const hasPending = pendingBySession.has(entry.id)
      const isPinned = pinnedSet.has(entry.id)
      const isRunning = Boolean(entry.running || watchers.get(entry.id)?.summary?.running)
      // When store is inactive (monitor/sidebar hidden), keep only pinned watchers alive.
      if (!active) {
        if (!isPinned) continue
      } else if (!hasPending && !isPinned && !isRunning) {
        continue
      }
      candidates.push({ entry, hasPending, isPinned, isRunning })
    }

    candidates.sort((a, b) => {
      if (a.hasPending !== b.hasPending) return a.hasPending ? -1 : 1
      const aPinRun = a.isPinned && a.isRunning
      const bPinRun = b.isPinned && b.isRunning
      if (aPinRun !== bPinRun) return aPinRun ? -1 : 1
      if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1
      const dt = (b.entry.updatedAt || 0) - (a.entry.updatedAt || 0)
      if (dt !== 0) return dt
      return String(a.entry.id).localeCompare(String(b.entry.id))
    })

    const desired = candidates.slice(0, parsedMaxWatchers)
    const desiredIds = new Set(desired.map(c => c.entry.id))

    for (const sid of [...watchers.keys()]) {
      if (!desiredIds.has(sid) || watchedIds.has(sid)) {
        abortWatcher(sid)
      }
    }
    for (const item of desired) {
      if (watchers.size >= parsedMaxWatchers) break
      if (!watchers.has(item.entry.id)) {
        startWatcher(item.entry)
      }
    }
  }

  const buildSummariesMap = () => {
    const map = new Map(summaryCache)
    for (const [sid, w] of watchers) {
      map.set(sid, w.summary)
    }
    const nowTs = clock()
    for (const pane of resolvePaneList()) {
      if (pane?.sessionId && pane?.state) {
        map.set(pane.sessionId, derivePaneSummary(pane, nowTs))
      }
    }
    return map
  }

  const getTree = () => {
    const paneList = resolvePaneList()
    const watchedIds = new Set(paneList.map(p => p?.sessionId).filter(Boolean))
    return buildMonitorTree(rawSessions, {
      archivedIds: resolveArchivedSet(),
      pendingBySession: collectPendingBySession(),
      summariesBySession: buildSummariesMap(),
      watchedIds,
      pinnedIds: resolvePinnedSet(),
      now: clock(),
      recentDoneMs,
    })
  }

  const getRows = (query = '') => flattenMonitorTree(getTree(), { query })

  const getParallelSummary = ({ excludeSessionId = null, limit = 4 } = {}) => {
    const rows = getRows('')
    const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 4
    const out = []
    for (const { node } of rows) {
      if (excludeSessionId && node.id === excludeSessionId) continue
      if (!node.hasPending && !node.running && node.status !== 'error') continue
      out.push({
        id: node.id,
        title: node.title,
        status: node.status,
        currentTool: node.currentTool,
        pendingTool: node.pendingTool,
        lastError: node.lastError,
        isSubagent: node.isSubagent,
        isPinned: node.isPinned,
        parentSessionId: node.parentSessionId,
        contextPercent: node.contextPercent,
        updatedAt: node.updatedAt,
      })
      if (out.length >= cap) break
    }
    return out
  }

  const getSessionMeta = sessionId => {
    const targetId = cleanInline(sessionId)
    if (!targetId) return null
    const { entries } = buildSessionIndex(rawSessions, { includeSubagents: true })
    const entry = entries.find(e => e.id === targetId)
    const pinnedSet = resolvePinnedSet()
    if (!entry) {
      const title = resolveSessionTitle(targetId, '')
      return {
        id: targetId,
        title,
        origin: undefined,
        parentSessionId: undefined,
        parentTitle: '',
        cwd: '',
        running: false,
        isPinned: pinnedSet.has(targetId),
      }
    }
    const parent = entry.parentSessionId ? entries.find(e => e.id === entry.parentSessionId) : null
    return {
      id: entry.id,
      title: entry.title,
      origin: entry.origin,
      parentSessionId: entry.parentSessionId,
      parentTitle: parent?.title ?? '',
      cwd: entry.cwd,
      running: entry.running,
      isPinned: pinnedSet.has(entry.id),
    }
  }

  const refreshNow = async () => {
    if (stopped) return getTree()
    if (inFlightRefresh) return inFlightRefresh
    if (typeof rpc !== 'function') {
      reconcileWatchers()
      touch()
      return getTree()
    }
    const seq = ++refreshSeq
    loading = true
    lastError = ''
    inFlightRefresh = (async () => {
      try {
        const res = await rpc('session/list', { _request: {} })
        if (stopped || seq !== refreshSeq) return getTree()
        const items = Array.isArray(res?.items) ? res.items : (Array.isArray(res) ? res : [])
        rawSessions = items
        loading = false
        reconcileWatchers()
        touch()
        return getTree()
      } catch (err) {
        if (stopped || seq !== refreshSeq) return getTree()
        loading = false
        lastError = cleanInline(err?.message ?? err)
        touch()
        return getTree()
      } finally {
        inFlightRefresh = null
      }
    })()
    return inFlightRefresh
  }

  const clearPollTimer = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  const ensurePollTimer = () => {
    if (pollTimer !== null || stopped || !started || !active) return
    pollTimer = setInterval(() => {
      if (stopped || !started || !active) return
      void refreshNow()
    }, pollMs)
    pollTimer.unref?.()
  }

  const setActive = (nextActive, holderId = null) => {
    const val = Boolean(nextActive)
    const hasHolder = holderId !== undefined && holderId !== null && String(holderId) !== ''
    if (hasHolder) {
      const hid = String(holderId)
      if (val) activeHolders.add(hid)
      else activeHolders.delete(hid)
    } else {
      manualActive = val
    }
    const nextEffective = manualActive || activeHolders.size > 0
    if (active === nextEffective) return active
    active = nextEffective
    if (!started || stopped) return active
    if (active) {
      ensurePollTimer()
      void refreshNow()
    } else {
      clearPollTimer()
      reconcileWatchers()
    }
    return active
  }

  const setRawSessions = sessions => {
    rawSessions = Array.isArray(sessions) ? sessions : []
    reconcileWatchers()
    touch()
  }

  const start = () => {
    if (started && !stopped) return Promise.resolve(getTree())
    stopped = false
    started = true
    if (active) ensurePollTimer()
    return refreshNow()
  }

  const stop = () => {
    started = false
    stopped = true
    manualActive = false
    activeHolders.clear()
    active = false
    refreshSeq += 1
    clearPollTimer()
    abortAllWatchers()
  }

  return {
    get active() { return active },
    get started() { return started },
    get stopped() { return stopped },
    get loading() { return loading },
    get error() { return lastError },
    get watcherCount() { return watchers.size },
    get sessions() { return rawSessions },
    start,
    stop,
    dispose: stop,
    setActive,
    refreshNow,
    reconcile: () => {
      reconcileWatchers()
      touch()
    },
    setRawSessions,
    getTree,
    getRows,
    getParallelSummary,
    getSessionMeta,
  }
}
