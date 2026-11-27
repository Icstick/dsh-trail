// One Remote stream over /api/remote.mux, exposed as an async iterable of frames.
import WebSocket from 'ws'
import { randomUUID } from 'node:crypto'

export async function* openStream({ base, cookie, endpoint, args, signal }) {
  const url = new URL(base)
  const authority = url.host
  const socket = new WebSocket(base.replace(/^http/, 'ws') + '/api/remote.mux', {
    headers: { cookie, origin: base, host: authority },
  })
  const streamId = randomUUID()
  const inbox = []
  let wake = null
  let closed = false
  let failure = null
  const pump = () => { if (wake) { const resume = wake; wake = null; resume() } }

  socket.on('open', () => {
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
  })
  socket.on('message', data => {
    let frame
    try { frame = JSON.parse(String(data)) } catch { return }
    if (frame.streamId !== streamId) return
    inbox.push(frame)
    pump()
  })
  socket.on('error', error => { failure = error; pump() })
  socket.on('close', () => { closed = true; pump() })

  const abort = () => {
    try { socket.send(JSON.stringify({ type: 'cancel', streamId })) } catch {}
    try { socket.close() } catch {}
  }
  signal?.addEventListener('abort', abort, { once: true })

  try {
    while (true) {
      if (inbox.length > 0) {
        const frame = inbox.shift()
        if (frame.type === 'error') {
          const error = new Error('stream ' + endpoint + ': ' + frame.error.code + ' — ' + frame.error.message)
          error.code = frame.error.code
          throw error
        }
        if (frame.type === 'end') return
        if (frame.type === 'item') { yield frame.value; continue }
        // Newer Host, older client: skipping one frame beats dropping a live
        // stream over a kind this build has never heard of.
        continue
      }
      if (failure) throw failure
      if (closed) return
      await new Promise(resolve => { wake = resolve })
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    try { socket.close() } catch {}
  }
}

/**
 * @param throughSeq resume point: the Host replays everything after this seq, so
 *   a dropped stream can be re-opened without losing or duplicating events.
 */
export async function* followSession({ base, cookie, sessionId, maxMessages = 50, assistantStream = true, throughSeq = null, signal }) {
  yield* openStream({
    base, cookie, endpoint: 'session/follow', signal,
    args: { request: {
      address: { kind: 'session', sessionId },
      activate: true,
      assistantStream,
      throughSeq,
      maxMessages,
    } },
  })
}
