// Normalising the frames the Host streams back.
//
// `follow()` hands up four shapes — snapshot, event, assistant-stream and
// whatever the Host adds next — and everything downstream wants one shape per
// kind with the same field names. These are pure: frame in, value out. They
// live here rather than inside watchSession's closure so they can be tested
// without a live stream.

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

/**
 * A snapshot frame: the header, the projections and the back catalogue.
 * Returns the seqs it carried so the caller can seed its own dedupe set —
 * keeping that out of here is what lets this stay a pure function.
 */
export const frameToSnapshot = (frame, sessionId) => {
  const cursor = isFiniteNumber(frame.cursor) ? frame.cursor : -1
  const records = Array.isArray(frame.records) ? frame.records : []
  const events = []
  const seqs = []
  for (const rec of records) {
    const ev = isPlainObject(rec) && 'event' in rec ? rec.event : rec
    if (!isPlainObject(ev)) continue
    events.push(ev)
    if (isFiniteNumber(ev.seq)) seqs.push(ev.seq)
  }
  return {
    seqs,
    value: {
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
    },
  }
}

/**
 * An event frame. `value` is null when the frame carries no usable event, so
 * the caller can skip without re-testing the shape.
 */
export const frameToEvent = (frame, sessionId) => {
  const ev = isPlainObject(frame.event) ? frame.event : null
  if (!ev) return { value: null, seq: null }
  const seq = isFiniteNumber(ev.seq)
    ? ev.seq
    : (isFiniteNumber(frame.seq) ? frame.seq : null)
  return {
    seq,
    value: {
      kind: 'event',
      type: typeof ev.type === 'string' && ev.type ? ev.type : 'unknown',
      sessionId,
      seq,
      time: isFiniteNumber(ev.time) ? ev.time : null,
      data: isPlainObject(ev.data) ? ev.data : {},
      event: ev,
      raw: frame,
    },
  }
}

/** An assistant-stream frame: token deltas for live text and reasoning. */
export const frameToAssistantStream = (frame, sessionId) => {
  const inner = isPlainObject(frame.frame) ? frame.frame : {}
  const chunk = isPlainObject(inner.chunk) ? inner.chunk : null
  const textDelta = inner.type === 'chunk' && chunk?.type === 'text-delta' && typeof chunk.text === 'string'
    ? chunk.text
    : ''
  const reasoningDelta = inner.type === 'chunk' && chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string'
    ? chunk.text
    : ''
  return {
    kind: 'assistant-stream',
    type: typeof inner.type === 'string' && inner.type ? 'assistant-stream/' + inner.type : 'assistant-stream',
    sessionId,
    seq: isFiniteNumber(frame.seq) ? frame.seq : null,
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

/** Anything the Host adds that this client does not know yet. */
export const frameToUnknown = (frame, sessionId) => ({
  kind: 'unknown',
  type: typeof frame.type === 'string' && frame.type ? frame.type : 'unknown',
  sessionId,
  seq: isFiniteNumber(frame.seq) ? frame.seq : null,
  raw: frame,
})
