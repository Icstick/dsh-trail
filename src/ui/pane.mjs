// One Session being watched. A pane owns its state, its stream and its scroll
// position; it knows nothing about layout, keys or the screen.
import { createSessionState } from '../session/store.mjs'

/**
 * @param options.sessionId  Session to follow
 * @param options.follow     followSession from connect/stream.mjs
 * @param options.rpc        rpc function, for session/state queue depth
 * @param options.onUpdate   called whenever this pane changed something visible
 */
export function createPane({ sessionId, follow, rpc, onUpdate = () => {} }) {
  const pane = {
    sessionId,
    state: createSessionState(),
    extra: { connected: false, running: false, note: '', queueSize: 0 },
    controller: new AbortController(),
    scroll: 0,
  }

  const touch = () => onUpdate(pane)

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
    const outcome = pane.state.ingest(frame)
    if (outcome.kind === 'snapshot') {
      pane.extra.connected = true
      void refreshQueue()
    }
    if (outcome.kind === 'event') {
      const type = outcome.event?.type
      if (type === 'turn/start' || type === 'turn/started') pane.extra.running = true
      if (type === 'turn/end' || type === 'turn/completed' || type === 'turn/error') pane.extra.running = false
    }
    touch()
    return outcome
  }

  const loadOlder = async () => {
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
      pane.scroll += added
      pane.extra.note = added > 0 ? '载入 ' + added + ' 条更早' : '没有更早的记录了'
    } catch (error) {
      pane.extra.note = '载入失败：' + String(error?.message ?? error).slice(0, 40)
    } finally {
      pane.loadingOlder = false
      touch()
    }
  }

  const start = () => {
    void (async () => {
      try {
        for await (const frame of follow({
          sessionId: pane.sessionId,
          maxMessages: 200,
          signal: pane.controller.signal,
        })) {
          ingest(frame)
        }
      } catch (error) {
        if (error?.name !== 'AbortError') pane.extra.note = '连接断开'
        touch()
      }
    })()
  }

  const stop = () => {
    try { pane.controller.abort() } catch {}
  }

  /** Watch a different Session in the same slot. */
  const retarget = nextSessionId => {
    stop()
    pane.controller = new AbortController()
    pane.sessionId = nextSessionId
    pane.state = createSessionState()
    pane.extra = { connected: false, running: false, note: '', queueSize: 0 }
    pane.scroll = 0
    pane.loadingOlder = false
    start()
    touch()
  }

  return {
    get sessionId() { return pane.sessionId },
    get state() { return pane.state },
    get extra() { return pane.extra },
    get scroll() { return pane.scroll },
    set scroll(value) { pane.scroll = value },
    start, stop, retarget, ingest, loadOlder, refreshQueue,
  }
}
