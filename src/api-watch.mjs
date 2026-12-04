// Session follow & normalized watch stream helpers for the programmatic API client.

function normalizeSnapshotFrame(frame, sessionId, seenSeqs, includeSnapshot, { isPlainObject, isFiniteNumber }) {
  const cursor = isFiniteNumber(frame.cursor) ? frame.cursor : -1
  const records = Array.isArray(frame.records) ? frame.records : []
  const events = []
  for (const rec of records) {
    const ev = isPlainObject(rec) && 'event' in rec ? rec.event : rec
    if (!isPlainObject(ev)) continue
    events.push(ev)
    if (isFiniteNumber(ev.seq)) seenSeqs.add(ev.seq)
  }
  if (includeSnapshot === false) return null
  return {
    kind: 'snapshot',
    type: 'snapshot',
    sessionId,
    seq: cursor >= 0 ? cursor : null,
    cursor,
    hasMore: Boolean(frame.hasMore),
    header: frame.header ?? null,
    projections: frame.projections?.values ?? frame.projections ?? null,
    events,
    raw: frame,
  }
}

function normalizeEventFrame(frame, sessionId, seenSeqs, throughSeq, { isPlainObject, isFiniteNumber }) {
  const ev = isPlainObject(frame.event) ? frame.event : null
  if (!ev) return null
  const seq = isFiniteNumber(ev.seq)
    ? ev.seq
    : (isFiniteNumber(frame.seq) ? frame.seq : null)
  if (seq !== null) {
    if (throughSeq != null && seq <= throughSeq) return null
    if (seenSeqs.has(seq)) return null
    seenSeqs.add(seq)
  }
  return {
    kind: 'event',
    type: typeof ev.type === 'string' && ev.type ? ev.type : 'unknown',
    sessionId,
    seq,
    time: isFiniteNumber(ev.time) ? ev.time : null,
    data: isPlainObject(ev.data) ? ev.data : {},
    event: ev,
    raw: frame,
  }
}

function normalizeAssistantStreamFrame(frame, sessionId, { isPlainObject, isFiniteNumber }) {
  const inner = isPlainObject(frame.frame) ? frame.frame : {}
  const chunk = isPlainObject(inner.chunk) ? inner.chunk : null
  const textDelta = inner.type === 'chunk' && chunk?.type === 'text-delta' && typeof chunk.text === 'string'
    ? chunk.text
    : ''
  const reasoningDelta = inner.type === 'chunk' && chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string'
    ? chunk.text
    : ''
  const seq = isFiniteNumber(frame.seq) ? frame.seq : null
  return {
    kind: 'assistant-stream',
    type: typeof inner.type === 'string' && inner.type ? 'assistant-stream/' + inner.type : 'assistant-stream',
    sessionId,
    seq,
    attemptId: inner.attemptId != null ? String(inner.attemptId) : null,
    turn: isFiniteNumber(inner.turn) ? inner.turn : null,
    step: isFiniteNumber(inner.step) ? inner.step : null,
    streamType: typeof inner.type === 'string' ? inner.type : null,
    chunk,
    textDelta,
    reasoningDelta,
    frame: inner,
    raw: frame,
  }
}

function normalizeWatchFrame(frame, sessionId, { seenSeqs, throughSeq, assistantStream, includeSnapshot, isPlainObject, isFiniteNumber }) {
  if (!isPlainObject(frame)) return null
  if (frame.type === 'snapshot') {
    return normalizeSnapshotFrame(frame, sessionId, seenSeqs, includeSnapshot, { isPlainObject, isFiniteNumber })
  }
  if (frame.type === 'event') {
    return normalizeEventFrame(frame, sessionId, seenSeqs, throughSeq, { isPlainObject, isFiniteNumber })
  }
  if (frame.type === 'assistant-stream') {
    if (assistantStream === false) return null
    return normalizeAssistantStreamFrame(frame, sessionId, { isPlainObject, isFiniteNumber })
  }
  return {
    kind: 'unknown',
    type: typeof frame.type === 'string' && frame.type ? frame.type : 'unknown',
    sessionId,
    seq: isFiniteNumber(frame.seq) ? frame.seq : null,
    raw: frame,
  }
}

function wrapGeneratorWithAbort(gen, controller, cleanupLink) {
  const abortAndCleanup = () => {
    try { controller.abort() } catch {}
    cleanupLink()
  }
  const origReturn = gen.return.bind(gen)
  gen.return = value => {
    abortAndCleanup()
    return origReturn(value)
  }
  const origThrow = gen.throw.bind(gen)
  gen.throw = err => {
    abortAndCleanup()
    return origThrow(err)
  }
  return gen
}

/**
 * Build `followSession` and `watchSession` client methods bound to client lifecycle context.
 */
export function createWatchHelpers(ctx) {
  const {
    conn,
    assertOpen,
    assertNonEmptyString,
    makeTaggedError,
    createLinkedController,
    isPlainObject,
    isFiniteNumber,
  } = ctx

  const followSession = (sessionId, { maxMessages = 200, throughSeq = null, assistantStream = true, signal } = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'followSession sessionId')
    const followFn = conn.replayFollow ?? conn.followSession
    if (typeof followFn !== 'function') {
      throw makeTaggedError('connection does not support followSession', 'ERR_NO_STREAM')
    }
    const rawStream = followFn({
      base: conn.base,
      cookie: conn.cookie,
      ...(conn.authority === undefined ? {} : { authority: conn.authority }),
      sessionId,
      maxMessages,
      assistantStream: true,
      ...(throughSeq != null ? { throughSeq } : {}),
      signal,
    })
    if (assistantStream !== false) return rawStream
    return (async function* () {
      for await (const frame of rawStream) {
        if (frame?.type === 'assistant-stream') continue
        yield frame
      }
    })()
  }

  const watchSession = (sessionId, options = {}) => {
    assertOpen()
    assertNonEmptyString(sessionId, 'watchSession sessionId')
    const {
      maxMessages = 200,
      throughSeq = null,
      assistantStream = true,
      includeSnapshot = true,
      signal,
    } = options ?? {}
    if (!Number.isInteger(maxMessages) || maxMessages < 0) {
      throw new RangeError('watchSession maxMessages must be a non-negative integer')
    }
    if (throughSeq != null && (!Number.isInteger(throughSeq) || throughSeq < 0)) {
      throw new RangeError('watchSession throughSeq must be null or a non-negative integer')
    }

    const { controller: internalController, cleanup: cleanupLink } = createLinkedController(signal)
    const seenSeqs = new Set()

    const innerGen = (async function* () {
      try {
        if (internalController.signal.aborted) return
        const stream = followSession(sessionId, {
          maxMessages,
          throughSeq,
          assistantStream,
          signal: internalController.signal,
        })
        for await (const frame of stream) {
          if (internalController.signal.aborted) break
          const normalized = normalizeWatchFrame(frame, sessionId, {
            seenSeqs,
            throughSeq,
            assistantStream,
            includeSnapshot,
            isPlainObject,
            isFiniteNumber,
          })
          if (normalized) yield normalized
        }
      } finally {
        try { internalController.abort() } catch {}
        cleanupLink()
      }
    })()

    return wrapGeneratorWithAbort(innerGen, internalController, cleanupLink)
  }

  return { followSession, watchSession }
}
