// One Session being watched. A pane owns its state, its stream and its scroll
// position; it knows nothing about layout, keys or the screen.
import { createSessionState, JOURNAL_VERSION } from '../session/store.mjs'
import { abortableSleep } from '../connect/sleep.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { clipFlat } from './width.mjs'
import { defineLabels } from '../i18n.mjs'

// Pane status notes.
const LABELS = defineLabels('pane', {
  reconnecting: '重连中…',
  journalMismatch: (host, client) => 'Host journal v' + host + '，本客户端按 v' + client + ' 写的',
  loadedEarlierPrefix: '载入 ',
  loadedEarlierSuffix: ' 条更早',
  noEarlier: '没有更早的记录了',
  loadFailed: '载入失败：',
})

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)
let nextSessionPaneSeq = 0
const PROJECTIONS_THROTTLE_MS = 1500
const REFRESH_PROJECTION_EVENTS = new Set([
  'step/end',
  'turn/end',
  'turn/completed',
  'turn/error',
  'compaction/end',
  'session/title',
])

const initialExtra = () => ({
  connected: false,
  running: false,
  note: '',
  queueSize: 0,
  turnStartedAt: null,
  lastTurnDurationMs: null,
  streamStartedAt: null,
  streamChars: 0,
  streamUpdatedAt: null,
  lastStreamRateCps: null,
})

/**
 * @param options.sessionId  Session to follow
 * @param options.follow     followSession from connect/stream.mjs
 * @param options.rpc        rpc function, for session/state queue depth
 * @param options.onUpdate   called whenever this pane changed something visible
 */
export function createPane({
  id = null,
  sessionId,
  follow,
  rpc,
  onUpdate = () => {},
  onTurnEnd = null,
  onError = null,
  wait,
  onTrim = null,
  maxEvents,
  measureAddedRows: defaultMeasureAddedRows = null,
  now = Date.now,
}) {
  // Injected so tests can run the reconnect loop without real timers.
  const sleep = wait ?? abortableSleep
  const clock = typeof now === 'function' ? now : () => Date.now()
  const paneId = id ? String(id) : `session-${++nextSessionPaneSeq}`
  let started = false
  let turnStartEventTime = null
  let projectionsEpoch = 0
  let lastProjectionsAt = null
  let projectionsTimer = null
  const pane = {
    kind: 'session',
    sessionId,
    state: createSessionState({ now: clock }),
    extra: initialExtra(),
    controller: new AbortController(),
    scroll: 0,
  }

  const touch = () => onUpdate(pane)

  const trimOptions = () => (maxEvents === undefined ? {} : { maxEvents })

  const clearProjectionsTimer = () => {
    if (projectionsTimer !== null) {
      clearTimeout(projectionsTimer)
      projectionsTimer = null
    }
  }

  const runProjectionsRpc = async () => {
    const reqEpoch = projectionsEpoch
    const reqController = pane.controller
    const reqState = pane.state
    if (reqController.signal.aborted) return
    lastProjectionsAt = clock()
    try {
      const res = await rpc('session/projections', { request: { sessionId: pane.sessionId } })
      if (reqEpoch !== projectionsEpoch || reqController.signal.aborted || pane.state !== reqState) return
      if (pane.state.mergeProjections?.(res)) touch()
    } catch {
      // Projections refresh is best-effort; a failed probe must not disturb the view.
    }
  }

  /** Refresh projections via RPC, throttled with trailing coalesce unless immediate. */
  const refreshProjections = ({ immediate = false } = {}) => {
    if (typeof rpc !== 'function' || pane.controller.signal.aborted) return
    if (immediate) {
      clearProjectionsTimer()
      void runProjectionsRpc()
      return
    }
    const nowTs = clock()
    const elapsed = lastProjectionsAt === null ? PROJECTIONS_THROTTLE_MS : Math.max(0, nowTs - lastProjectionsAt)
    if (elapsed >= PROJECTIONS_THROTTLE_MS) {
      clearProjectionsTimer()
      void runProjectionsRpc()
      return
    }
    if (projectionsTimer !== null) return
    const waitMs = Math.max(1, PROJECTIONS_THROTTLE_MS - elapsed)
    const scheduledEpoch = projectionsEpoch
    const scheduledController = pane.controller
    projectionsTimer = setTimeout(() => {
      projectionsTimer = null
      if (scheduledEpoch !== projectionsEpoch || scheduledController.signal.aborted) return
      void runProjectionsRpc()
    }, waitMs)
    projectionsTimer.unref?.()
  }

  const refreshQueue = async () => {
    try {
      const snapshot = await rpc('session/state', { request: { sessionId: pane.sessionId } })
      pane.extra.queueSize = snapshot?.queue?.length ?? 0
      touch()
    } catch {
      // Status-bar detail only; a failed probe must not disturb the view.
    }
  }

  const ingest = frame => {
    const outcome = pane.state.ingest(frame, {
      canTrim: pane.scroll === 0,
      ...trimOptions(),
    })
    if (outcome.trimmed?.length > 0) onTrim?.(outcome.trimmed, pane)
    if (outcome.kind === 'snapshot') {
      pane.extra.connected = true
      turnStartEventTime = null
      if (pane.extra.note === LABELS.reconnecting) pane.extra.note = ''
      // Say it once instead of failing obscurely later: the journal schema this
      // client reads is fixed, and a Host on another version will differ somewhere.
      const version = pane.state.header?.version
      if (typeof version === 'number' && version !== JOURNAL_VERSION) {
        pane.extra.note = LABELS.journalMismatch(version, JOURNAL_VERSION)
      }
      void refreshQueue()
      if (
        pane.state.events.length > 0 &&
        (!pane.state.projections?.contextPressure || !pane.state.projections?.modelSelection)
      ) {
        refreshProjections({ immediate: true })
      }
    }
    if (outcome.kind === 'event') {
      const type = outcome.event?.type
      const wasRunning = pane.extra.running
      if (type === 'turn/start' || type === 'turn/started') {
        pane.extra.running = true
        pane.extra.turnStartedAt = clock()
        turnStartEventTime = isFiniteNumber(outcome.event?.time) ? outcome.event.time : null
        pane.extra.lastTurnDurationMs = null
        pane.extra.streamStartedAt = null
        pane.extra.streamChars = 0
        pane.extra.streamUpdatedAt = null
        pane.extra.lastStreamRateCps = null
      }
      if (type === 'turn/end' || type === 'turn/completed' || type === 'turn/error') {
        pane.extra.running = false
        const endTs = clock()
        let durationMs = null
        if (isFiniteNumber(outcome.event?.time) && isFiniteNumber(turnStartEventTime) && outcome.event.time >= turnStartEventTime) {
          durationMs = outcome.event.time - turnStartEventTime
        } else if (isFiniteNumber(pane.extra.turnStartedAt)) {
          durationMs = Math.max(0, endTs - pane.extra.turnStartedAt)
        }
        if (durationMs !== null) pane.extra.lastTurnDurationMs = durationMs
        if (pane.extra.streamChars > 0 && isFiniteNumber(pane.extra.streamStartedAt)) {
          const spanMs = Math.max(250, (pane.extra.streamUpdatedAt ?? endTs) - pane.extra.streamStartedAt)
          pane.extra.lastStreamRateCps = Math.round((pane.extra.streamChars * 1000) / spanMs)
        }
        pane.extra.turnStartedAt = null
        turnStartEventTime = null
        if (wasRunning && (typeof onError !== 'function' || type !== 'turn/error')) {
          onTurnEnd?.(pane, outcome.event)
        }
      }
      if (type === 'turn/error' || type === 'agent/error') {
        onError?.(pane, outcome.event)
      }
      if (REFRESH_PROJECTION_EVENTS.has(type)) {
        refreshProjections({ immediate: type !== 'step/end' })
      }
    }
    if (outcome.kind === 'assistant-stream') {
      const inner = outcome.inner ?? {}
      const ts = clock()
      if (inner.type === 'start' && pane.extra.streamStartedAt === null) {
        pane.extra.streamStartedAt = ts
      } else if (inner.type === 'chunk') {
        const chunk = inner.chunk
        if (chunk && (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta')) {
          if (pane.extra.streamStartedAt === null) pane.extra.streamStartedAt = ts
          pane.extra.streamUpdatedAt = ts
          if (typeof chunk.text === 'string') pane.extra.streamChars += chunk.text.length
        }
      } else if (inner.type === 'end') {
        if (pane.extra.streamChars > 0 && isFiniteNumber(pane.extra.streamStartedAt)) {
          const spanMs = Math.max(250, (pane.extra.streamUpdatedAt ?? ts) - pane.extra.streamStartedAt)
          pane.extra.lastStreamRateCps = Math.round((pane.extra.streamChars * 1000) / spanMs)
        }
      }
    }
    touch()
    return outcome
  }

  const loadOlder = async ({ measureAddedRows } = {}) => {
    if (pane.loadingOlder || !pane.state.hasMore) return
    pane.loadingOlder = true
    try {
      const oldest = pane.state.events[0]?.seq
      const page = await rpc('session/page', { request: {
        address: { kind: 'session', sessionId: pane.sessionId },
        ...(oldest === undefined ? {} : { beforeSeq: oldest }),
        maxMessages: 60,
      } })
      const records = (page?.records ?? []).map(record => record.event ?? record)
      const added = pane.state.prepend(records)
      pane.state.setHasMore(page?.hasMore ?? false)
      if (added > 0) {
        const measure = measureAddedRows ?? defaultMeasureAddedRows
        const measured = typeof measure === 'function'
          ? measure({ added, records, state: pane.state, pane })
          : added
        const addedRows = Number.isFinite(measured) && measured >= 0 ? measured : added
        pane.scroll += addedRows
      }
      pane.extra.note = added > 0 ? LABELS.loadedEarlierPrefix + added + LABELS.loadedEarlierSuffix : LABELS.noEarlier
    } catch (error) {
      pane.extra.note = LABELS.loadFailed + clipFlat(String(error?.message ?? error), 40)
    } finally {
      pane.loadingOlder = false
      touch()
    }
  }

  /**
   * Follow the Session and keep following it. A dropped stream is not the end of
   * the view: reconnect with backoff and resume from the last seq, so a Host
   * restart costs a status note instead of a restart of the whole client.
   */
  const start = () => {
    // Re-entrant: if a loop is already live on a non-aborted controller, keep it.
    // If stop() previously aborted the controller, allocate a fresh one on restart.
    if (started && !pane.controller.signal.aborted) return
    if (pane.controller.signal.aborted) {
      pane.controller = new AbortController()
    }
    started = true
    // Hold this attempt's controller: retarget() installs a fresh one, and the
    // old loop has to stop on its own signal instead of adopting the new pane's.
    const controller = pane.controller
    void (async () => {
      let backoff = 250
      try {
        while (!controller.signal.aborted) {
          try {
            for await (const frame of follow({
              sessionId: pane.sessionId,
              maxMessages: 200,
              throughSeq: pane.state.cursor >= 0 ? pane.state.cursor : null,
              signal: controller.signal,
            })) {
              ingest(frame)
              backoff = 250
            }
          } catch (error) {
            if (controller.signal.aborted || error?.name === 'AbortError') break
          }
          if (controller.signal.aborted) break
          pane.extra.connected = false
          pane.extra.note = LABELS.reconnecting
          touch()
          await sleep(backoff, controller.signal)
          backoff = Math.min(backoff * 2, 10_000)
        }
      } finally {
        if (pane.controller === controller) started = false
      }
    })()
  }

  const stop = () => {
    started = false
    projectionsEpoch += 1
    clearProjectionsTimer()
    try { pane.controller.abort() } catch {}
  }

  /** Watch a different Session in the same slot. */
  const retarget = nextSessionId => {
    stop()
    clearProjectionsTimer()
    lastProjectionsAt = null
    pane.controller = new AbortController()
    pane.sessionId = nextSessionId
    pane.state = createSessionState({ now: clock })
    pane.extra = initialExtra()
    turnStartEventTime = null
    pane.scroll = 0
    pane.loadingOlder = false
    start()
    touch()
  }

  const setScroll = value => {
    const n = Number(value)
    pane.scroll = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0
    if (pane.scroll === 0) {
      const trimmed = pane.state.trimIfNeeded?.({ scroll: 0, ...trimOptions() })
      if (trimmed?.length > 0) onTrim?.(trimmed, pane)
    }
    return pane.scroll
  }

  const scrollBy = (delta, { max = Infinity } = {}) => {
    const step = Math.trunc(Number(delta) || 0)
    if (step === 0) return pane.scroll
    const ceiling = Number.isFinite(max) ? Math.max(0, Math.trunc(max)) : Infinity
    const next = Math.min(ceiling, Math.max(0, pane.scroll + step))
    setScroll(next)
    if (step > 0 && Number.isFinite(ceiling) && next >= ceiling && pane.state.hasMore) {
      void loadOlder()
    }
    return pane.scroll
  }

  return {
    kind: 'session',
    id: paneId,
    acceptsPrompt: true,
    get title() {
      const raw = pane.state?.projections?.values?.title ?? pane.state?.projections?.title ?? pane.state?.header?.title
      const text = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '')
      return cleanInline(text, '')
    },
    get sessionId() { return pane.sessionId },
    get state() { return pane.state },
    get extra() { return pane.extra },
    get scroll() { return pane.scroll },
    set scroll(value) { setScroll(value) },
    scrollBy,
    start, stop, retarget, ingest, loadOlder, refreshQueue, refreshProjections,
  }
}
