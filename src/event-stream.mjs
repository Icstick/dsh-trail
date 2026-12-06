// The $events stream: the websocket carrying pending requests and their
// cancellations, plus the map and the listener set that go with it.
//
// Lifted out of createClient's closure. The client still owns the lifecycle —
// the closed flag, the close controller, timer bookkeeping — and hands it in,
// so this module never reaches back into the client it belongs to.

export function createEventStream({
  conn,
  isClosed,
  closeSignal,
  assertOpen,
  makeClosedError,
  makeAbortError,
  trackTimer,
  untrackTimer,
  isPlainObject,
  normalizePendingItem,
}) {
  const pending = new Map()
  const listeners = new Set()
  let clientId = null
  let ctrl = null
  let readyPromise = null
  let active = false
  const doneWaiters = new Set()

  const notifyDone = () => {
    for (const wake of [...doneWaiters]) {
      try { wake() } catch {}
    }
    doneWaiters.clear()
  }

  const stop = () => {
    active = false
    if (ctrl) {
      try { ctrl.abort() } catch {}
      ctrl = null
    }
    readyPromise = null
    clientId = null
    pending.clear()
    listeners.clear()
    notifyDone()
  }

  const start = () => {
    if (typeof conn.openStream !== 'function') return Promise.resolve(null)
    if (active && readyPromise) return readyPromise

    const streamCtrl = new AbortController()
    ctrl = streamCtrl
    active = true
    clientId = null

    let resolvedReady = false
    let resolveReady
    const ready = new Promise(resolve => { resolveReady = resolve })
    readyPromise = ready

    const finishReady = () => {
      if (!resolvedReady) {
        resolvedReady = true
        resolveReady(ctrl === streamCtrl ? clientId : null)
      }
    }

    void (async () => {
      try {
        const stream = conn.openStream({
          base: conn.base,
          cookie: conn.cookie ?? '',
          ...(conn.authority === undefined ? {} : { authority: conn.authority }),
          endpoint: '$events',
          args: {},
          signal: streamCtrl.signal,
        })
        for await (const frame of stream) {
          if (isClosed() || streamCtrl.signal.aborted) break
          if (!isPlainObject(frame)) continue
          if (frame.type === 'ready') {
            // A ready frame opens a new connection. Requests collected on the previous
            // one carry no clientId of their own, but the Host routes $events/result
            // by the connection it came from -- replying to them now would wait for an
            // answer that can never arrive. Whatever the Host still wants is replayed
            // on this connection; state-sourced items come from session/state and stay.
            for (const [id, item] of pending) {
              if (item?.source === 'events') pending.delete(id)
            }
            clientId = frame.clientId != null ? String(frame.clientId) : null
            finishReady()
          } else if (frame.type === 'waterfall') {
            const item = normalizePendingItem(frame, 'events')
            if (!item) continue
            pending.set(item.requestId, item)
            for (const listener of [...listeners]) {
              if (listener.sessionId == null || listener.sessionId === item.sessionId) {
                try { listener.onWaterfall?.(item) } catch {}
              }
            }
          } else if (frame.type === 'cancel') {
            const id = frame.eventId != null ? String(frame.eventId) : ''
            if (id) {
              pending.delete(id)
              for (const listener of [...listeners]) {
                try { listener.onCancel?.(id) } catch {}
              }
            }
          }
        }
      } catch {
        // Handled in finally for the active controller
      } finally {
        if (ctrl === streamCtrl) {
          active = false
          ctrl = null
          if (readyPromise === ready) readyPromise = null
          clientId = null
        }
        finishReady()
        notifyDone()
      }
    })()

    return ready
  }

  const waitForSignalOrPromise = (promise, signal) => {
    if (isClosed()) return Promise.reject(makeClosedError())
    if (signal?.aborted) return Promise.reject(makeAbortError(signal.reason))
    return new Promise((resolve, reject) => {
      let settled = false
      const onClose = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(makeClosedError())
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(makeAbortError(signal?.reason))
      }
      const cleanup = () => {
        closeSignal.removeEventListener('abort', onClose)
        signal?.removeEventListener('abort', onAbort)
      }
      closeSignal.addEventListener('abort', onClose, { once: true })
      signal?.addEventListener('abort', onAbort, { once: true })
      Promise.resolve(promise).then(
        val => {
          if (settled) return
          settled = true
          cleanup()
          resolve(val)
        },
        err => {
          if (settled) return
          settled = true
          cleanup()
          reject(err)
        },
      )
    })
  }

  const ensure = async ({ signal, settleMs = 50 } = {}) => {
    assertOpen()
    if (signal?.aborted) throw makeAbortError(signal.reason)
    if (typeof conn.openStream !== 'function') return { clientId: null }

    const ready = start()
    const readyClientId = await waitForSignalOrPromise(ready, signal)

    if (settleMs > 0 && active && !isClosed() && !signal?.aborted) {
      await new Promise((resolve, reject) => {
        let settled = false
        let timer = null
        const finish = (err = null) => {
          if (settled) return
          settled = true
          untrackTimer(timer)
          doneWaiters.delete(onStreamDone)
          closeSignal.removeEventListener('abort', onClose)
          signal?.removeEventListener('abort', onAbort)
          if (err) reject(err)
          else resolve()
        }
        const onStreamDone = () => finish()
        const onClose = () => finish(makeClosedError())
        const onAbort = () => finish(makeAbortError(signal?.reason))

        doneWaiters.add(onStreamDone)
        closeSignal.addEventListener('abort', onClose, { once: true })
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = trackTimer(setTimeout(() => finish(), settleMs))
      })
    }

    return { clientId: clientId ?? readyClientId ?? null }
  }

  return {
    pending,
    listeners,
    ensure,
    stop,
    start,
    clientId: () => clientId,
    isActive: () => active,
  }
}
