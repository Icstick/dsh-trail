// The Host-wide event stream. Approvals and questions arrive here as waterfall
// frames; everything else in the view reacts to Session-local events instead.
//
// The stream is shared by every Session on the Host, so a frame is only ours if
// its agentId matches one of the panes we are watching. Only questions and
// approvals become cards: any other waterfall would render as an empty prompt.
import { isQuestion, isApproval } from '../session/pending.mjs'

export function startEvents({
  openStream,
  BASE,
  cookie,
  authority,
  ui,
  panes,
  pending,
  onCard = () => {},
  onNote = () => {},
  onReady = () => {},
  onRedraw = () => {},
  wait,
}) {
  const stopController = new AbortController()
  const sleep = wait ?? ((ms, signal) => new Promise(resolve => {
    if (signal?.aborted) { resolve(); return }
    let timer = null
    const done = () => {
      if (timer !== null) { clearTimeout(timer); timer = null }
      signal?.removeEventListener?.('abort', done)
      resolve()
    }
    timer = setTimeout(done, ms)
    timer.unref?.()
    signal?.addEventListener?.('abort', done, { once: true })
  }))

  let stopped = false
  let current = null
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
            ui.clientId = frame.clientId
            onReady()
          } else if (frame?.type === 'waterfall') {
            if (!panes.some(pane => pane.sessionId === String(frame.agentId))) continue
            if (!isQuestion(frame.event) && !isApproval(frame.event)) continue
            pending.add(frame)
            onCard('Host 在等你应答')
          } else if (frame?.type === 'cancel') {
            pending.remove(frame.eventId)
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
        onNote('事件流断开')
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
