// The Host-wide event stream. Approvals and questions arrive here as waterfall
// frames; everything else in the view reacts to Session-local events instead.
//
// The stream is shared by every Session on the Host, so a frame is only ours if
// its agentId matches one of the panes we are watching. Only questions and
// approvals become cards: any other waterfall would render as an empty prompt.
import { isQuestion, isApproval } from '../session/pending.mjs'

export function startEvents({ openStream, BASE, cookie, ui, panes, pending, onCard, onNote, onReady }) {
  const abort = new AbortController()
  void (async () => {
    try {
      for await (const frame of openStream({ base: BASE, cookie, endpoint: '$events', args: {}, signal: abort.signal })) {
        if (frame.type === 'ready') {
          ui.clientId = frame.clientId
          onReady()
        } else if (frame.type === 'waterfall') {
          if (!panes.some(pane => pane.sessionId === String(frame.agentId))) continue
          if (!isQuestion(frame.event) && !isApproval(frame.event)) continue
          pending.add(frame)
          onCard('Host 在等你应答')
        } else if (frame.type === 'cancel') {
          pending.remove(frame.eventId)
          onReady()
        }
      }
    } catch (error) {
      if (error?.name !== 'AbortError') onNote('事件流断开')
    }
  })()
  return () => { try { abort.abort() } catch {} }
}
