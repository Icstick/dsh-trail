// The Host-wide event stream. Approvals and questions arrive here as waterfall
// frames; everything else in the view reacts to Session-local events instead.
//
// The stream is shared by every Session on the Host. Approvals and questions
// for watched panes enter the foreground pending queue; frames for other
// Sessions are routed into the cross-session inbox without stealing focus.
import { isQuestion, isApproval } from '../session/pending.mjs'
import { abortableSleep } from '../connect/sleep.mjs'
import { defineLabels } from '../i18n.mjs'
// Wording for the approval and question cards this stream produces.
const LABELS = defineLabels('sessionEvents', {
  awaitingConfirm: '等待确认',
  streamDropped: '事件流断开',
  staleCards: marked => '事件流已重连：' + marked + ' 张旧审批卡可能已失效',
})

export function startEvents({
  openStream,
  BASE,
  cookie,
  authority,
  ui,
  panes,
  pending,
  inbox = null,
  onCard = () => {},
  onInboxCard = () => {},
  onCancel = () => {},
  onNote = () => {},
  onReady = () => {},
  onRedraw = () => {},
  wait,
}) {
  const stopController = new AbortController()
  const sleep = wait ?? abortableSleep

  let stopped = false
  let current = null
  // The Host hands out a fresh clientId per connection. Cards collected under the
  // previous one can no longer be answered by this view, so a reconnect has to say
  // so instead of leaving an unanswerable card on screen forever.
  let lastClientId = null
  const streamOpts = signal => ({
    base: BASE,
    cookie,
    ...(authority === undefined ? {} : { authority }),
    endpoint: '$events',
    args: {},
    signal,
  })

  void (async () => {
    let backoff = 250
    while (!stopped) {
      const controller = new AbortController()
      current = controller
      let dropped = false
      try {
        for await (const frame of openStream(streamOpts(controller.signal))) {
          if (stopped || controller.signal.aborted) break
          backoff = 250
          if (frame?.type === 'ready') {
            const reconnect = lastClientId !== null && frame.clientId !== lastClientId
            ui.clientId = frame.clientId
            lastClientId = frame.clientId
            if (reconnect) {
              const markedPending = typeof pending?.markStale === 'function' ? pending.markStale() : 0
              const markedInbox = typeof inbox?.markStale === 'function' ? inbox.markStale() : 0
              const marked = markedPending + markedInbox
              if (marked > 0) onNote(LABELS.staleCards(marked))
            }
            onReady()
          } else if (frame?.type === 'waterfall') {
            if (!isQuestion(frame.event) && !isApproval(frame.event)) continue
            const paneList = Array.isArray(panes) ? panes : (panes?.panes ?? [])
            const hasAgentId = frame.agentId !== undefined && frame.agentId !== null && String(frame.agentId) !== ''
            const agentKey = hasAgentId ? String(frame.agentId) : ''
            const isWatched = hasAgentId && paneList.some(pane => pane?.sessionId != null && String(pane.sessionId) === agentKey)
            // A replay after ready confirms that this request is still live.
            // Replace only stale copies, leaving same-connection settle locks intact.
            for (const queue of [pending, inbox]) {
              if (queue?.items?.some(item => item.stale && item.eventId === frame.eventId)) {
                queue.remove(frame.eventId)
              }
            }
            if (isWatched) {
              pending.add(frame)
              onCard(LABELS.awaitingConfirm, frame)
            } else if (inbox && typeof inbox.add === 'function') {
              const added = inbox.add(frame)
              if (added) onInboxCard(frame)
            }
          } else if (frame?.type === 'cancel') {
            pending?.remove?.(frame.eventId)
            inbox?.remove?.(frame.eventId)
            onCancel(frame.eventId)
            onReady()
          }
        }
        dropped = !stopped
      } catch (error) {
        if (stopped || (error?.name === 'AbortError' && controller.signal.aborted)) break
        dropped = !stopped
      }
      if (stopped) break
      if (dropped) {
        ui.clientId = null
        onNote(LABELS.streamDropped)
        onRedraw()
      }
      await sleep(backoff, stopController.signal)
      backoff = Math.min(backoff * 2, 10_000)
    }
  })()

  const stop = () => {
    if (stopped) return
    stopped = true
    try { stopController.abort() } catch {}
    try { current?.abort() } catch {}
  }

  return { stop, abort: stop }
}
