// Turn execution (promptAndWait), queued-turn isolation, stats/cursor handling, and Markdown export.
import { randomUUID } from 'node:crypto'
import { createSessionState, blocksOf } from './session/store.mjs'
import { formatSessionMarkdown } from './ui/export-md.mjs'

const TURN_START_TYPES = new Set(['turn/start', 'turn/started'])
const TURN_END_TYPES = new Set(['turn/end', 'turn/completed'])
const TURN_ERROR_TYPES = new Set(['turn/error', 'agent/error', 'assistant/error'])
const TURN_CANCEL_TYPES = new Set(['turn/cancelled', 'turn/canceled'])

const isTurnTerminalType = type => TURN_END_TYPES.has(type) || TURN_ERROR_TYPES.has(type) || TURN_CANCEL_TYPES.has(type)

function validatePromptOptions(sessionId, text, options, assertNonEmptyString) {
  assertNonEmptyString(sessionId, 'promptAndWait sessionId')
  const contentText = String(text ?? '')
  if (!contentText.trim()) throw new TypeError('promptAndWait needs non-empty text')

  const o = options ?? {}
  const mode = o.mode ?? 'queue'
  if (mode !== 'queue' && mode !== 'steer') throw new TypeError('promptAndWait mode must be "queue" or "steer"')

  const requestId = o.requestId ?? randomUUID()
  assertNonEmptyString(requestId, 'promptAndWait requestId')

  const timeoutMs = o.timeoutMs ?? null
  if (timeoutMs != null && timeoutMs !== Infinity && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new RangeError('promptAndWait timeoutMs must be a positive finite number or null')
  }

  const pendingBehavior = o.pendingBehavior ?? (typeof o.onPending === 'function' ? 'callback' : 'return')
  if (pendingBehavior !== 'reject' && pendingBehavior !== 'return' && pendingBehavior !== 'callback') {
    throw new TypeError('promptAndWait pendingBehavior must be "reject", "return", or "callback"')
  }
  if (pendingBehavior === 'callback' && typeof o.onPending !== 'function') {
    throw new TypeError('promptAndWait pendingBehavior="callback" requires an onPending function')
  }

  return {
    contentText, mode, requestId, timeoutMs, signal: o.signal,
    maxMessages: o.maxMessages ?? 200,
    assistantStream: o.assistantStream ?? true,
    snapshotFallbackMs: o.snapshotFallbackMs ?? 150,
    pendingBehavior, onPending: o.onPending,
    cancelOnTimeout: o.cancelOnTimeout ?? false,
    cancelOnAbort: o.cancelOnAbort ?? false,
  }
}

function matchEventRequestId(ev, targetId, isPlainObject) {
  if (!isPlainObject(ev)) return 'none'
  const target = String(targetId)
  let sawAny = false
  const check = val => {
    if (val == null) return false
    const s = String(val)
    if (!s.length) return false
    sawAny = true
    return s === target
  }
  if (check(ev.data?.requestId) || check(ev.requestId)) return 'match'
  if (Array.isArray(ev.data?.inserted)) {
    for (const entry of ev.data.inserted) {
      if (check(entry?.requestId)) return 'match'
    }
  }
  return sawAny ? 'other' : 'none'
}

function appendAssistantBlocks(ev, acc) {
  const textParts = []
  const reasonParts = []
  for (const block of blocksOf(ev)) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      textParts.push(block.text)
    } else if (block?.type === 'reasoning' && typeof block.text === 'string' && block.text.length > 0) {
      reasonParts.push(block.text)
    }
  }
  if (textParts.length > 0) {
    const msgText = textParts.join('\n')
    acc.committedText = acc.committedText ? acc.committedText + '\n\n' + msgText : msgText
  }
  if (reasonParts.length > 0) {
    const msgReason = reasonParts.join('\n')
    acc.committedReasoning = acc.committedReasoning ? acc.committedReasoning + '\n\n' + msgReason : msgReason
  }
}

function settleTerminalEvent(ev, makeResult, settleResolve) {
  if (TURN_END_TYPES.has(ev.type)) {
    const reason = ev.data?.reason
    const kind = typeof reason === 'string' ? reason : reason?.kind
    if (kind === 'error') {
      const errInfo = reason?.error ?? ev.data?.error
      const msg = typeof errInfo === 'string' ? errInfo : (errInfo?.message ?? 'turn failed')
      settleResolve(makeResult('error', { error: String(msg) }))
    } else if (kind === 'cancelled' || kind === 'canceled' || kind === 'aborted' || kind === 'interrupted') {
      settleResolve(makeResult('cancelled'))
    } else {
      settleResolve(makeResult('completed'))
    }
    return true
  }
  if (TURN_ERROR_TYPES.has(ev.type)) {
    const errInfo = ev.data?.error ?? ev.data?.message
    const msg = typeof errInfo === 'string' ? errInfo : (errInfo?.message ?? 'turn error')
    settleResolve(makeResult('error', { error: String(msg) }))
    return true
  }
  if (TURN_CANCEL_TYPES.has(ev.type)) {
    settleResolve(makeResult('cancelled'))
    return true
  }
  return false
}

/**
 * Isolate our queued prompt's turn from an already-running turn and any earlier queued turns.
 */
function createTurnIsolation({ enabled, preTurn, initialQueueRemaining, onReset }) {
  let sawTurnActivityAfterPrompt = false
  let matchedOwnRequest = false
  let priorTurnEnded = false
  let activeTurnNum = null
  let activeExcludedTurn = null
  let pendingOtherTurns = 0
  let queueRemaining = initialQueueRemaining
  const excludedTurns = new Set()

  const claimOrExcludeTurn = (turnNum, isTurnTerminal) => {
    if (pendingOtherTurns > 0 || queueRemaining > 0) {
      if (pendingOtherTurns > 0) pendingOtherTurns -= 1
      if (queueRemaining > 0) queueRemaining -= 1
      if (turnNum !== null) excludedTurns.add(turnNum)
      activeExcludedTurn = isTurnTerminal ? null : (turnNum ?? 'anon')
      return false
    }
    activeExcludedTurn = null
    sawTurnActivityAfterPrompt = true
    activeTurnNum = turnNum
    return true
  }

  const shouldAcceptEvent = ({ reqMatch, evTurn, isTurnStart, isTurnTerminal, currentTurn }) => {
    if (!enabled) return true
    const isSamePreTurn = preTurn != null && evTurn !== null && evTurn === preTurn

    if (reqMatch === 'match') {
      matchedOwnRequest = true
      queueRemaining = 0
      pendingOtherTurns = 0
      activeExcludedTurn = null
      if (evTurn !== null) {
        excludedTurns.delete(evTurn)
        activeTurnNum = evTurn
      }
      sawTurnActivityAfterPrompt = true
      return true
    }

    if (!matchedOwnRequest) {
      if (isSamePreTurn) {
        if (isTurnTerminal) priorTurnEnded = true
        return false
      }
      if (activeExcludedTurn !== null) {
        if (isTurnStart && evTurn !== null && activeExcludedTurn !== 'anon' && evTurn !== activeExcludedTurn) {
          activeExcludedTurn = null
        } else if (evTurn === null || evTurn === activeExcludedTurn || activeExcludedTurn === 'anon') {
          if (activeExcludedTurn === 'anon' && evTurn !== null) {
            excludedTurns.add(evTurn)
            activeExcludedTurn = isTurnTerminal ? null : evTurn
          } else if (isTurnTerminal) {
            activeExcludedTurn = null
          }
          return false
        }
      }
      if (evTurn !== null && excludedTurns.has(evTurn)) {
        if (isTurnTerminal && activeExcludedTurn === evTurn) activeExcludedTurn = null
        return false
      }
      if (reqMatch === 'other') {
        if (sawTurnActivityAfterPrompt) {
          const turnToExclude = evTurn ?? activeTurnNum ?? currentTurn
          if (turnToExclude !== null) excludedTurns.add(turnToExclude)
          activeExcludedTurn = isTurnTerminal ? null : (turnToExclude ?? 'anon')
          sawTurnActivityAfterPrompt = false
          activeTurnNum = null
          onReset()
          return false
        }
        if (evTurn !== null) {
          excludedTurns.add(evTurn)
          activeExcludedTurn = isTurnTerminal ? null : evTurn
          return false
        }
        if (priorTurnEnded) {
          if (isTurnStart) activeExcludedTurn = 'anon'
          else if (!isTurnTerminal) pendingOtherTurns += 1
        }
        return false
      }
      if (!sawTurnActivityAfterPrompt) {
        const wouldFlip = (isTurnStart && !isSamePreTurn)
          || (preTurn != null && evTurn !== null && evTurn !== preTurn)
        if (wouldFlip) {
          if (!claimOrExcludeTurn(evTurn, isTurnTerminal)) return false
        } else {
          if (isTurnTerminal) {
            priorTurnEnded = true
            if (pendingOtherTurns > 0 && activeExcludedTurn === null) pendingOtherTurns -= 1
          }
          return false
        }
      }
    }

    return sawTurnActivityAfterPrompt
  }

  const shouldAcceptStreamFrame = innerTurn => {
    if (!enabled) return true
    if (!matchedOwnRequest) {
      if (innerTurn !== null && preTurn != null && innerTurn === preTurn) return false
      if (innerTurn !== null && excludedTurns.has(innerTurn)) return false
      if (activeExcludedTurn !== null && (innerTurn === null || innerTurn === activeExcludedTurn || activeExcludedTurn === 'anon')) {
        return false
      }
      if (!sawTurnActivityAfterPrompt && preTurn != null && innerTurn !== null && innerTurn !== preTurn) {
        if (!claimOrExcludeTurn(innerTurn, false)) return false
      }
    }
    return sawTurnActivityAfterPrompt
  }

  const noteTurn = (turnNum, force = false) => {
    if (turnNum !== null && (force || activeTurnNum == null)) activeTurnNum = turnNum
  }

  return { shouldAcceptEvent, shouldAcceptStreamFrame, noteTurn }
}

const unwrapEvent = (rec, isPlainObject) => (isPlainObject(rec) && 'event' in rec ? rec.event : rec)

/**
 * Create `promptAndWait` and `exportMarkdown` client methods bound to lifecycle/stream/pending context.
 */
export function createTurnHelpers(ctx) {
  const {
    conn, isClosed, closeSignal, makeClosedError, makeAbortError, makeTaggedError,
    assertOpen, assertNonEmptyString, isPlainObject, isFiniteNumber,
    trackTimer, untrackTimer, createLinkedController, rpc, cancelSession, followSession, pending,
  } = ctx

  const promptAndWait = async (sessionId, text, options = {}) => {
    assertOpen()
    const opts = validatePromptOptions(sessionId, text, options, assertNonEmptyString)
    const { contentText, mode, requestId, timeoutMs, signal, maxMessages,
      assistantStream, snapshotFallbackMs, pendingBehavior, onPending, cancelOnTimeout, cancelOnAbort } = opts

    const startedAt = Date.now()
    const freshStats = () => ({ events: 0, toolCalls: 0, steps: 0, deltas: 0, durationMs: 0 })
    const freshAcc = () => ({ committedText: '', committedReasoning: '', streamText: '', streamReasoning: '' })
    const stats = freshStats()
    const acc = freshAcc()
    let currentTurn = null
    let lastSeq = null

    const makeResult = (status, extra = {}) => ({
      sessionId: String(sessionId),
      requestId: String(requestId),
      status,
      text: acc.committedText || acc.streamText,
      reasoning: acc.committedReasoning || acc.streamReasoning,
      turn: currentTurn,
      seq: lastSeq,
      stats: { ...stats, durationMs: Math.max(0, Date.now() - startedAt) },
      ...extra,
    })

    if (signal?.aborted) return makeResult('cancelled')

    const { controller: opController, cleanup: cleanupLink } = createLinkedController(signal)
    const seenSeqs = new Set()
    let baselineSeq = null
    let preCursor = null
    let wasRunning = false
    let preTurn = null
    let initialQueueRemaining = 0
    let promptSent = false
    let outcome = null

    let timeoutTimer = null
    let snapshotFallbackTimer = null
    let pendingListener = null
    let onExternalAbort = null
    let onClientClose = null

    const settleOutcome = (kind, key, value) => {
      if (outcome) return
      outcome = { kind, [key]: value }
      try { opController.abort() } catch {}
    }
    const settleResolve = res => settleOutcome('resolve', 'result', res)
    const settleReject = err => settleOutcome('reject', 'error', err)

    const finishWithoutOutcome = () => {
      if (outcome) {
        if (outcome.kind === 'reject') throw outcome.error
        return outcome.result
      }
      if (isClosed() || closeSignal.aborted) throw makeClosedError()
      if (signal?.aborted) return makeResult('cancelled')
      throw makeTaggedError('session stream ended before turn completion for ' + sessionId, 'ERR_STREAM_ENDED')
    }

    try {
      onClientClose = () => settleReject(makeClosedError())
      closeSignal.addEventListener('abort', onClientClose, { once: true })

      if (signal) {
        onExternalAbort = () => {
          if (cancelOnAbort) Promise.resolve(cancelSession(sessionId)).catch(() => {})
          settleResolve(makeResult('cancelled'))
        }
        signal.addEventListener('abort', onExternalAbort, { once: true })
      }

      if (timeoutMs != null && Number.isFinite(timeoutMs)) {
        timeoutTimer = trackTimer(setTimeout(() => {
          untrackTimer(timeoutTimer)
          timeoutTimer = null
          if (outcome) return
          if (cancelOnTimeout) Promise.resolve(cancelSession(sessionId)).catch(() => {})
          settleResolve(makeResult('timed_out'))
        }, timeoutMs))
      }

      let prePendingItems = []
      try {
        const preState = await rpc('session/state', { request: { sessionId } }, opController.signal)
        if (isPlainObject(preState)) {
          if (isFiniteNumber(preState.cursor)) preCursor = preState.cursor
          wasRunning = Boolean(preState.running)
          if (isFiniteNumber(preState.turn)) preTurn = preState.turn
          if (Array.isArray(preState.queue)) initialQueueRemaining = preState.queue.length
          if (Array.isArray(preState.pendingInput) && preState.pendingInput.length > 0) {
            prePendingItems = preState.pendingInput
              .map(entry => pending.normalizeItem(
                isPlainObject(entry) ? { ...entry, sessionId: entry.sessionId ?? entry.agentId ?? String(sessionId) } : entry,
                'state',
              ))
              .filter(Boolean)
          }
        }
      } catch {
        if (isClosed() || closeSignal.aborted) throw makeClosedError()
        if (signal?.aborted) return makeResult('cancelled')
      }
      if (outcome) return finishWithoutOutcome()

      const handledPendingIds = new Set()
      let pendingQueuePromise = Promise.resolve()
      const handlePendingItem = item => {
        if (!item || outcome || opController.signal.aborted || handledPendingIds.has(item.requestId)) return
        handledPendingIds.add(item.requestId)
        if (pendingBehavior === 'reject') {
          settleReject(makeTaggedError('pending input required: ' + item.requestId, 'ERR_PENDING_INPUT', { pending: item }))
          return
        }
        if (pendingBehavior === 'return') {
          settleResolve(makeResult('pending', { pending: item }))
          return
        }
        pendingQueuePromise = pendingQueuePromise.then(async () => {
          if (outcome || opController.signal.aborted) return
          try {
            const returned = await onPending(item, {
              respond: resp => pending.respondPending(sessionId, item.requestId, resp, { signal: opController.signal }),
              cancel: () => cancelSession(sessionId),
              signal: opController.signal,
            })
            if (returned !== undefined && !outcome && !opController.signal.aborted) {
              await pending.respondPending(sessionId, item.requestId, returned, { signal: opController.signal })
            }
          } catch (err) {
            if (!outcome && !opController.signal.aborted) settleReject(err)
          }
        })
      }

      if (typeof conn.openStream === 'function') {
        pendingListener = { sessionId: String(sessionId), onWaterfall: handlePendingItem }
        pending.eventListeners.add(pendingListener)
        void pending.startEventsLoop().catch(() => {})
      }
      for (const item of prePendingItems) {
        pending.addPendingIfMissing(item)
        handlePendingItem(item)
        if (outcome) break
      }
      if (outcome) {
        await pendingQueuePromise.catch(() => {})
        return finishWithoutOutcome()
      }

      let snapshotReady = false
      let resolveSnapshotReady
      const snapshotReadyPromise = new Promise(resolve => { resolveSnapshotReady = resolve })
      const markSnapshotReady = () => {
        if (!snapshotReady) {
          snapshotReady = true
          untrackTimer(snapshotFallbackTimer)
          snapshotFallbackTimer = null
          resolveSnapshotReady()
        }
      }

      const isolation = createTurnIsolation({
        enabled: wasRunning && mode === 'queue',
        preTurn,
        initialQueueRemaining,
        onReset: () => {
          currentTurn = null
          lastSeq = null
          Object.assign(acc, freshAcc())
          Object.assign(stats, freshStats())
        },
      })

      const processEvent = ev => {
        if (!isPlainObject(ev)) return
        const seq = isFiniteNumber(ev.seq) ? ev.seq : null
        if (seq !== null) {
          if (seenSeqs.has(seq)) return
          seenSeqs.add(seq)
          if (baselineSeq != null && seq <= baselineSeq) return
        }
        if (!promptSent) return

        const evTurn = isFiniteNumber(ev.data?.turn) ? ev.data.turn : null
        const accepted = isolation.shouldAcceptEvent({
          reqMatch: matchEventRequestId(ev, requestId, isPlainObject),
          evTurn,
          isTurnStart: TURN_START_TYPES.has(ev.type),
          isTurnTerminal: isTurnTerminalType(ev.type),
          currentTurn,
        })
        if (!accepted) return

        if (seq !== null) lastSeq = seq
        stats.events += 1
        if (evTurn !== null) {
          currentTurn = evTurn
          isolation.noteTurn(evTurn)
        }

        if (ev.type === 'assistant/message') return appendAssistantBlocks(ev, acc)
        if (ev.type === 'tool/call' || ev.type === 'tool/ptc-dispatch') { stats.toolCalls += 1; return }
        if (TURN_START_TYPES.has(ev.type)) { stats.steps += 1; return }
        settleTerminalEvent(ev, makeResult, settleResolve)
      }

      const processSnapshotFrame = frame => {
        const cursor = isFiniteNumber(frame.cursor) ? frame.cursor : -1
        const records = Array.isArray(frame.records) ? frame.records : []
        if (!promptSent) {
          for (const rec of records) {
            const ev = unwrapEvent(rec, isPlainObject)
            if (isFiniteNumber(ev?.seq)) seenSeqs.add(ev.seq)
          }
          if (cursor >= 0) baselineSeq = baselineSeq == null ? cursor : Math.max(baselineSeq, cursor)
          markSnapshotReady()
          return
        }

        markSnapshotReady()
        const effectiveBaseline = preCursor != null
          ? (baselineSeq != null ? Math.max(preCursor, baselineSeq) : preCursor)
          : baselineSeq
        let matchedPromptInSnapshot = false
        for (const rec of records) {
          const ev = unwrapEvent(rec, isPlainObject)
          if (!isPlainObject(ev)) continue
          if (matchEventRequestId(ev, requestId, isPlainObject) === 'match') matchedPromptInSnapshot = true
          if (effectiveBaseline != null) {
            if (isFiniteNumber(ev.seq)) {
              if (ev.seq <= effectiveBaseline) {
                seenSeqs.add(ev.seq)
                continue
              }
              processEvent(ev)
            } else if (matchedPromptInSnapshot) {
              processEvent(ev)
            }
          } else if (matchedPromptInSnapshot || (cursor >= 0 && isFiniteNumber(ev.seq) && ev.seq > cursor)) {
            processEvent(ev)
          } else if (isFiniteNumber(ev.seq)) {
            seenSeqs.add(ev.seq)
          }
          if (outcome) break
        }
        if (cursor >= 0) baselineSeq = baselineSeq == null ? cursor : Math.max(baselineSeq, cursor)
      }

      const processAssistantStreamFrame = frame => {
        const inner = isPlainObject(frame.frame) ? frame.frame : {}
        const innerTurn = isFiniteNumber(inner.turn) ? inner.turn : null
        if (!isolation.shouldAcceptStreamFrame(innerTurn)) return
        if (inner.type === 'start') {
          stats.steps += 1
          if (innerTurn !== null) {
            currentTurn = innerTurn
            isolation.noteTurn(innerTurn, true)
          }
        } else if (inner.type === 'chunk') {
          stats.deltas += 1
          isolation.noteTurn(innerTurn)
          if (inner.chunk?.type === 'text-delta' && typeof inner.chunk.text === 'string') {
            acc.streamText += inner.chunk.text
          } else if (inner.chunk?.type === 'reasoning-delta' && typeof inner.chunk.text === 'string') {
            acc.streamReasoning += inner.chunk.text
          }
        }
      }

      const stream = followSession(sessionId, { maxMessages, assistantStream, signal: opController.signal })
      let streamEnded = false
      const streamTask = (async () => {
        try {
          for await (const frame of stream) {
            if (outcome || opController.signal.aborted) break
            if (!isPlainObject(frame)) continue
            if (frame.type === 'snapshot') processSnapshotFrame(frame)
            else if (frame.type === 'event') processEvent(frame.event)
            else if (frame.type === 'assistant-stream' && promptSent && assistantStream !== false) {
              processAssistantStreamFrame(frame)
            }
          }
        } finally {
          streamEnded = true
          markSnapshotReady()
        }
      })()

      // Prevent unhandled rejection if streamTask errors after outcome is already decided
      streamTask.catch(err => {
        if (!outcome && !opController.signal.aborted) settleReject(err)
        markSnapshotReady()
      })

      if (snapshotFallbackMs > 0) {
        snapshotFallbackTimer = trackTimer(setTimeout(() => {
          untrackTimer(snapshotFallbackTimer)
          snapshotFallbackTimer = null
          markSnapshotReady()
        }, snapshotFallbackMs))
      } else {
        markSnapshotReady()
      }

      const onOpAbortWake = () => markSnapshotReady()
      opController.signal.addEventListener('abort', onOpAbortWake, { once: true })
      await snapshotReadyPromise
      opController.signal.removeEventListener('abort', onOpAbortWake)

      if (outcome || streamEnded) {
        await streamTask.catch(() => {})
        await pendingQueuePromise.catch(() => {})
        return finishWithoutOutcome()
      }

      promptSent = true
      const promptPromise = rpc('session/prompt', {
        request: { sessionId, requestId, mode, content: [{ type: 'text', text: contentText }] },
      }, opController.signal)

      promptPromise.then(
        receipt => {
          if (isPlainObject(receipt) && receipt.accepted === false) {
            settleReject(makeTaggedError('prompt rejected by host', 'ERR_PROMPT_REJECTED', { receipt }))
          }
        },
        err => {
          if (!outcome && !opController.signal.aborted) settleReject(err)
        },
      )

      await streamTask
      await pendingQueuePromise.catch(() => {})

      if (!outcome) {
        try {
          await promptPromise
        } catch (err) {
          if (!outcome && !opController.signal.aborted) settleReject(err)
        }
      }

      return finishWithoutOutcome()
    } finally {
      untrackTimer(timeoutTimer)
      untrackTimer(snapshotFallbackTimer)
      if (pendingListener) pending.eventListeners.delete(pendingListener)
      if (onClientClose) closeSignal.removeEventListener('abort', onClientClose)
      if (onExternalAbort && signal) signal.removeEventListener('abort', onExternalAbort)
      try { opController.abort() } catch {}
      cleanupLink()
    }
  }

  const exportMarkdown = async (sessionId, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'exportMarkdown sessionId')
    const { includeTools = false, maxMessages = 2000, exportedAt, signal } = options ?? {}
    if (signal?.aborted) throw makeAbortError(signal.reason)

    const state = createSessionState()
    const { controller, cleanup } = createLinkedController(signal)
    let sawSnapshot = false
    try {
      for await (const frame of followSession(sessionId, { maxMessages, signal: controller.signal })) {
        state.ingest(frame)
        if (frame?.type === 'snapshot') {
          sawSnapshot = true
          break
        }
      }
    } finally {
      try { controller.abort() } catch {}
      cleanup()
    }
    if (isClosed() || closeSignal.aborted) throw makeClosedError()
    if (signal?.aborted) throw makeAbortError(signal.reason)
    if (!sawSnapshot) throw makeTaggedError('no snapshot received for ' + sessionId, 'ERR_NO_SNAPSHOT')
    return formatSessionMarkdown(state, {
      sessionId,
      includeTools,
      ...(exportedAt !== undefined ? { exportedAt } : {}),
    })
  }

  return { promptAndWait, exportMarkdown }
}
