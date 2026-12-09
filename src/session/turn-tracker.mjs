// Pure synchronous deterministic state machine tracking one Turn from prompt
// dispatch through Journal frames and assistant-stream deltas to terminal verdict.
//
// Absorbs option normalization, requestId matching, paragraph/stats recording,
// queued-turn isolation, missing-cursor turn ownership, and verdict decoding
// with zero I/O, zero timers, and zero pending RPCs.
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import { isPlainObject, isFiniteNumber } from '../predicates.mjs'
import { blocksOf } from './store.mjs'

const PROMPT_MODES = ['queue', 'steer']
const PENDING_BEHAVIORS = ['reject', 'return', 'callback']
const CANCELLED_REASONS = new Set(['cancelled', 'canceled', 'aborted', 'interrupted'])
const TERMINAL_EVENT_TYPES = new Set([
  'turn/end',
  'turn/completed',
  'turn/error',
  'agent/error',
  'assistant/error',
  'turn/cancelled',
  'turn/canceled',
])

const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0
const emptyStats = () => ({ events: 0, toolCalls: 0, steps: 0, deltas: 0 })

/**
 * Validate and fill in promptAndWait's options.
 * @throws {TypeError|RangeError} on invalid mode, requestId, timeoutMs, or pendingBehavior.
 */
export function normalizePromptOptions(options = {}, { randomUUID = nodeRandomUUID } = {}) {
  const {
    mode = 'queue',
    requestId = randomUUID(),
    timeoutMs = null,
    signal,
    maxMessages = 200,
    assistantStream = true,
    snapshotFallbackMs = 150,
    pendingBehavior: rawPendingBehavior,
    onPending,
    cancelOnTimeout = false,
    cancelOnAbort = false,
  } = options ?? {}

  if (!PROMPT_MODES.includes(mode)) {
    throw new TypeError('promptAndWait mode must be "queue" or "steer"')
  }
  if (!isNonEmptyString(requestId)) {
    throw new TypeError('promptAndWait requestId must be a non-empty string')
  }
  if (timeoutMs != null && timeoutMs !== Infinity && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new RangeError('promptAndWait timeoutMs must be a positive finite number or null')
  }

  const pendingBehavior = rawPendingBehavior ?? (typeof onPending === 'function' ? 'callback' : 'return')
  if (!PENDING_BEHAVIORS.includes(pendingBehavior)) {
    throw new TypeError('promptAndWait pendingBehavior must be "reject", "return", or "callback"')
  }
  if (pendingBehavior === 'callback' && typeof onPending !== 'function') {
    throw new TypeError('promptAndWait pendingBehavior="callback" requires an onPending function')
  }

  return {
    mode,
    requestId,
    timeoutMs,
    signal,
    maxMessages,
    assistantStream,
    snapshotFallbackMs,
    pendingBehavior,
    onPending,
    cancelOnTimeout,
    cancelOnAbort,
  }
}

/**
 * Determine whether an event carries the target requestId ('match'), another
 * requestId ('other'), or no requestId at all ('none').
 */
export const matchEventRequestId = (event, targetId) => {
  if (!isPlainObject(event)) return 'none'
  const target = targetId == null ? '' : String(targetId)
  let sawAny = false
  const check = value => {
    if (value == null) return false
    const asString = String(value)
    if (asString.length === 0) return false
    sawAny = true
    return target.length > 0 && asString === target
  }
  if (check(event.data?.requestId)) return 'match'
  if (check(event.requestId)) return 'match'
  if (Array.isArray(event.data?.inserted)) {
    for (const entry of event.data.inserted) {
      if (check(entry?.requestId)) return 'match'
    }
  }
  return sawAny ? 'other' : 'none'
}

/** Join two paragraphs with a blank line when the previous one is non-empty. */
export const appendParagraph = (previous, next) =>
  (previous ? previous + '\n\n' + next : next)

/** Extract prose text and reasoning blocks from an assistant/message event. */
export const assistantFragmentsOf = event => {
  const textParts = []
  const reasonParts = []
  for (const block of blocksOf(event)) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      textParts.push(block.text)
    } else if (block?.type === 'reasoning' && typeof block.text === 'string' && block.text.length > 0) {
      reasonParts.push(block.text)
    }
  }
  return {
    text: textParts.length > 0 ? textParts.join('\n') : '',
    reasoning: reasonParts.length > 0 ? reasonParts.join('\n') : '',
  }
}

const errorMessageOf = (candidates, fallback) => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate) return candidate
    if (candidate && typeof candidate === 'object' && typeof candidate.message === 'string' && candidate.message) {
      return candidate.message
    }
  }
  return fallback
}

/**
 * Decode a terminal turn event into `{ status, error? }`, or null for non-terminal events.
 * @returns {{status: 'completed'|'cancelled'|'error', error?: string} | null}
 */
export const turnVerdictOf = event => {
  if (!isPlainObject(event)) return null
  const type = event.type
  const data = isPlainObject(event.data) ? event.data : {}

  if (type === 'turn/end' || type === 'turn/completed') {
    const reason = data.reason
    const kind = typeof reason === 'string' ? reason : reason?.kind
    if (kind === 'error') {
      return { status: 'error', error: errorMessageOf([reason?.error, data.error], 'turn failed') }
    }
    if (CANCELLED_REASONS.has(kind)) return { status: 'cancelled' }
    return { status: 'completed' }
  }

  if (type === 'turn/error' || type === 'agent/error' || type === 'assistant/error') {
    return { status: 'error', error: errorMessageOf([data.error, data.message], 'turn error') }
  }

  if (type === 'turn/cancelled' || type === 'turn/canceled') return { status: 'cancelled' }

  return null
}

/**
 * Create a pure synchronous TurnTracker state machine for a single prompt turn.
 * Feeds raw stream frames (`snapshot`, `event`, `assistant-stream`), enforces
 * baseline cursors, queued-turn isolation, and turn-ownership proof, and yields
 * the accumulated answer, stats, and terminal verdict.
 */
export function createTurnTracker(options = {}) {
  const {
    sessionId = '',
    requestId = '',
    mode = 'queue',
    assistantStream = true,
    preState = null,
    preCursor: rawPreCursor,
    wasRunning: rawWasRunning,
    preTurn: rawPreTurn,
    initialQueueRemaining: rawQueueRemaining,
    startedAt: rawStartedAt,
    now = Date.now,
  } = options ?? {}

  const sid = String(sessionId)
  const reqId = requestId != null ? String(requestId) : ''
  const clock = typeof now === 'function' ? now : Date.now
  const startedAt = isFiniteNumber(rawStartedAt) ? rawStartedAt : clock()

  const stateObj = isPlainObject(preState) ? preState : null
  const preCursor = isFiniteNumber(rawPreCursor)
    ? rawPreCursor
    : (isFiniteNumber(stateObj?.cursor) ? stateObj.cursor : null)
  const wasRunning = rawWasRunning !== undefined
    ? Boolean(rawWasRunning)
    : Boolean(stateObj?.running)
  const preTurn = isFiniteNumber(rawPreTurn)
    ? rawPreTurn
    : (isFiniteNumber(stateObj?.turn) ? stateObj.turn : null)

  let initialQueueRemaining = isFiniteNumber(rawQueueRemaining)
    ? Math.max(0, rawQueueRemaining)
    : (Array.isArray(stateObj?.queue) ? stateObj.queue.length : 0)

  const seenSeqs = new Set()
  const excludedTurns = new Set()
  let baselineSeq = null
  let promptSent = false
  let snapshotSeen = false
  let currentVerdict = null

  // Queued-turn isolation state
  let sawTurnActivityAfterPrompt = false
  let matchedOwnRequest = false
  let priorTurnEnded = false
  let activeTurnNum = null
  let activeExcludedTurn = null
  let pendingOtherTurns = 0

  // Missing-cursor turn ownership state
  let ownTurnConfirmed = false
  let ownedTurnNum = null
  let foreignTurnFloor = null

  // Accumulated turn output & stats
  let text = ''
  let reasoning = ''
  let streamText = ''
  let streamReasoning = ''
  let stats = emptyStats()
  let currentTurn = null
  let lastSeq = null

  const resetAccumulation = () => {
    sawTurnActivityAfterPrompt = false
    activeTurnNum = null
    currentTurn = null
    lastSeq = null
    text = ''
    reasoning = ''
    streamText = ''
    streamReasoning = ''
    stats = emptyStats()
  }

  // The seq floor an event must clear when preCursor is known; without preCursor,
  // lagging snapshots cannot provide a trustworthy seq floor and strict turn
  // ownership takes over.
  const eventFloor = () => {
    if (preCursor == null) return null
    if (baselineSeq == null) return preCursor
    return Math.max(preCursor, baselineSeq)
  }

  const strictOwnership = () => preCursor == null

  const noteForeignTurn = turnNum => {
    if (turnNum === null) return
    if (foreignTurnFloor == null || turnNum > foreignTurnFloor) foreignTurnFloor = turnNum
  }

  const claimsOwnTurn = (evTurn, reqMatch, isTurnStart = false) => {
    if (reqMatch === 'match') {
      ownTurnConfirmed = true
      if (evTurn !== null) ownedTurnNum = evTurn
      return true
    }
    if (ownTurnConfirmed) {
      if (evTurn === null || ownedTurnNum === null) return true
      return evTurn === ownedTurnNum
    }
    if (evTurn === null) return false
    if (isTurnStart && preCursor == null && preTurn == null && foreignTurnFloor == null) {
      ownTurnConfirmed = true
      ownedTurnNum = evTurn
      return true
    }
    const turnFloor = preTurn != null ? preTurn : foreignTurnFloor
    if (turnFloor != null && evTurn > turnFloor) {
      ownTurnConfirmed = true
      ownedTurnNum = evTurn
      return true
    }
    noteForeignTurn(evTurn)
    return false
  }

  const acceptQueuedEvent = (evTurn, reqMatch, isTurnStart, isTurnTerminal) => {
    if (!(wasRunning && mode === 'queue')) return true

    if (reqMatch === 'match') {
      matchedOwnRequest = true
      initialQueueRemaining = 0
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
      const isSamePreTurn = preTurn != null && evTurn !== null && evTurn === preTurn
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
          if (turnToExclude !== null) {
            excludedTurns.add(turnToExclude)
            activeExcludedTurn = isTurnTerminal ? null : turnToExclude
          } else {
            activeExcludedTurn = isTurnTerminal ? null : 'anon'
          }
          resetAccumulation()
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
        if (!wouldFlip) {
          if (isTurnTerminal) {
            priorTurnEnded = true
            if (pendingOtherTurns > 0 && activeExcludedTurn === null) pendingOtherTurns -= 1
          }
          return false
        }
        if (pendingOtherTurns > 0 || initialQueueRemaining > 0) {
          if (pendingOtherTurns > 0) pendingOtherTurns -= 1
          if (initialQueueRemaining > 0) initialQueueRemaining -= 1
          if (evTurn !== null) excludedTurns.add(evTurn)
          activeExcludedTurn = isTurnTerminal ? null : (evTurn ?? 'anon')
          return false
        }
        activeExcludedTurn = null
        sawTurnActivityAfterPrompt = true
        activeTurnNum = evTurn
      }
    }

    return sawTurnActivityAfterPrompt
  }

  const acceptQueuedStreamTurn = innerTurn => {
    if (!(wasRunning && mode === 'queue')) return true
    if (!matchedOwnRequest) {
      if (innerTurn !== null && preTurn != null && innerTurn === preTurn) return false
      if (innerTurn !== null && excludedTurns.has(innerTurn)) return false
      if (activeExcludedTurn !== null && (innerTurn === null || innerTurn === activeExcludedTurn || activeExcludedTurn === 'anon')) {
        return false
      }
      if (!sawTurnActivityAfterPrompt && preTurn != null && innerTurn !== null && innerTurn !== preTurn) {
        if (pendingOtherTurns > 0 || initialQueueRemaining > 0) {
          if (pendingOtherTurns > 0) pendingOtherTurns -= 1
          if (initialQueueRemaining > 0) initialQueueRemaining -= 1
          excludedTurns.add(innerTurn)
          activeExcludedTurn = innerTurn
          return false
        }
        activeExcludedTurn = null
        sawTurnActivityAfterPrompt = true
        activeTurnNum = innerTurn
      }
    }
    return sawTurnActivityAfterPrompt
  }

  const processEvent = ev => {
    if (!isPlainObject(ev) || currentVerdict) return
    const seq = isFiniteNumber(ev.seq) ? ev.seq : null
    if (seq !== null) {
      if (seenSeqs.has(seq)) return
      seenSeqs.add(seq)
      const floor = eventFloor()
      if (floor != null && seq <= floor) return
    }
    if (!promptSent) return

    const reqMatch = matchEventRequestId(ev, reqId)
    const evTurn = isFiniteNumber(ev.data?.turn) ? ev.data.turn : null
    const isTurnStart = ev.type === 'turn/start' || ev.type === 'turn/started'
    const isTurnTerminal = TERMINAL_EVENT_TYPES.has(ev.type)

    if (!acceptQueuedEvent(evTurn, reqMatch, isTurnStart, isTurnTerminal)) return
    if (strictOwnership() && !claimsOwnTurn(evTurn, reqMatch, isTurnStart)) return

    if (seq !== null) lastSeq = seq
    stats.events += 1
    if (evTurn !== null) {
      currentTurn = evTurn
      if (activeTurnNum == null) activeTurnNum = evTurn
    }

    if (ev.type === 'assistant/message') {
      const fragments = assistantFragmentsOf(ev)
      if (fragments.text) text = appendParagraph(text, fragments.text)
      if (fragments.reasoning) reasoning = appendParagraph(reasoning, fragments.reasoning)
      return
    }

    if (ev.type === 'tool/call' || ev.type === 'tool/ptc-dispatch') {
      stats.toolCalls += 1
      return
    }

    if (isTurnStart) {
      stats.steps += 1
      return
    }

    const nextVerdict = turnVerdictOf(ev)
    if (nextVerdict) {
      currentVerdict = nextVerdict
    }
  }

  const feedSnapshot = frame => {
    snapshotSeen = true
    const cursor = isFiniteNumber(frame.cursor) ? frame.cursor : -1
    const records = Array.isArray(frame.records) ? frame.records : []

    if (!promptSent) {
      for (const rec of records) {
        const ev = isPlainObject(rec) && 'event' in rec ? rec.event : rec
        if (isFiniteNumber(ev?.seq)) seenSeqs.add(ev.seq)
        noteForeignTurn(isFiniteNumber(ev?.data?.turn) ? ev.data.turn : null)
      }
      if (cursor >= 0) baselineSeq = baselineSeq == null ? cursor : Math.max(baselineSeq, cursor)
      return
    }

    const effectiveBaseline = eventFloor()
    let matchedPromptInSnapshot = false
    for (const rec of records) {
      const ev = isPlainObject(rec) && 'event' in rec ? rec.event : rec
      if (!isPlainObject(ev)) continue
      if (matchEventRequestId(ev, reqId) === 'match') matchedPromptInSnapshot = true

      if (effectiveBaseline != null) {
        if (isFiniteNumber(ev.seq)) {
          if (ev.seq <= effectiveBaseline) {
            seenSeqs.add(ev.seq)
            noteForeignTurn(isFiniteNumber(ev.data?.turn) ? ev.data.turn : null)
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
        noteForeignTurn(isFiniteNumber(ev.data?.turn) ? ev.data.turn : null)
      }
      if (currentVerdict) break
    }
    if (cursor >= 0) baselineSeq = baselineSeq == null ? cursor : Math.max(baselineSeq, cursor)
  }

  const feedAssistantStream = frame => {
    if (!promptSent || assistantStream === false) return
    const inner = isPlainObject(frame.frame) ? frame.frame : {}
    const innerTurn = isFiniteNumber(inner.turn) ? inner.turn : null
    if (!acceptQueuedStreamTurn(innerTurn)) return
    if (strictOwnership() && !claimsOwnTurn(innerTurn, 'none')) return

    if (inner.type === 'start') {
      stats.steps += 1
      if (innerTurn !== null) {
        currentTurn = innerTurn
        activeTurnNum = innerTurn
      }
    } else if (inner.type === 'chunk') {
      stats.deltas += 1
      if (innerTurn !== null && activeTurnNum == null) activeTurnNum = innerTurn
      if (inner.chunk?.type === 'text-delta' && typeof inner.chunk.text === 'string') {
        streamText += inner.chunk.text
      } else if (inner.chunk?.type === 'reasoning-delta' && typeof inner.chunk.text === 'string') {
        streamReasoning += inner.chunk.text
      }
    }
  }

  return {
    notePromptSent() {
      promptSent = true
    },
    feed(frame) {
      if (currentVerdict || !isPlainObject(frame)) {
        return { snapshot: false, verdict: currentVerdict }
      }
      if (frame.type === 'snapshot') {
        feedSnapshot(frame)
        return { snapshot: true, verdict: currentVerdict }
      }
      if (frame.type === 'event') {
        processEvent(frame.event)
        return { snapshot: false, verdict: currentVerdict }
      }
      if (frame.type === 'assistant-stream') {
        feedAssistantStream(frame)
        return { snapshot: false, verdict: currentVerdict }
      }
      return { snapshot: false, verdict: currentVerdict }
    },
    verdict() {
      return currentVerdict ? { ...currentVerdict } : null
    },
    result(statusOverride, extra) {
      const status = statusOverride ?? currentVerdict?.status ?? null
      const out = {
        sessionId: sid,
        requestId: reqId,
        status,
        text: text || streamText,
        reasoning: reasoning || streamReasoning,
        turn: currentTurn,
        seq: lastSeq,
        stats: { ...stats, durationMs: Math.max(0, clock() - startedAt) },
      }
      if (statusOverride === undefined && currentVerdict?.status === 'error') {
        out.error = currentVerdict.error
      }
      return extra && isPlainObject(extra) ? { ...out, ...extra } : out
    },
    hasSnapshot() {
      return snapshotSeen
    },
  }
}
