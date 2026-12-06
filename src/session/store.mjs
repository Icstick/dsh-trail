// Session state built only from what the Host streams: snapshot, event, assistant-stream.
// No second source of truth, no re-derivation the Web view would disagree with.

/** Journal schema this client was written against (header.version). */
export const JOURNAL_VERSION = 4
export const DEFAULT_MAX_EVENTS = 3000
export const DEFAULT_MAX_STREAMING = 20
export const DEFAULT_MAX_STREAM_CHARS = 512 * 1024

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)
const PROJECTION_KEYS = [
  'title',
  'modelSelection',
  'contextPressure',
  'tokenUsage',
  'sessionStats',
  'turnOutline',
  'todos',
  'goal',
]

export function createSessionState({
  maxEvents: defaultMaxEvents = DEFAULT_MAX_EVENTS,
  maxStreaming = DEFAULT_MAX_STREAMING,
  maxStreamChars = DEFAULT_MAX_STREAM_CHARS,
  now = Date.now,
} = {}) {
  const clock = typeof now === 'function' ? now : () => Date.now()
  let events = []
  const seen = new Set()
  const streaming = new Map()
  let header = null
  let projections = null
  let cursor = -1
  let hasMore = false
  // Pinned cut of the opening snapshot; older pages are requested below it.
  let openCursor = -1
  let trimmedMaxSeq = null

  const push = event => {
    if (!isPlainObject(event)) return false
    const seq = event.seq
    if (isFiniteNumber(seq)) {
      if (seen.has(seq)) return false
      seen.add(seq)
    }
    events.push(event)
    return true
  }

  const trimIfNeeded = ({ scroll = 0, maxEvents = defaultMaxEvents } = {}) => {
    if (scroll !== 0) return []
    if (!isFiniteNumber(maxEvents) || maxEvents < 0) return []
    const limit = Math.floor(maxEvents)
    if (events.length <= limit) return []
    const excess = events.length - limit
    const removed = events.slice(0, excess)
    events = events.slice(excess)
    const trimmed = []
    for (const event of removed) {
      if (isFiniteNumber(event?.seq)) {
        seen.delete(event.seq)
        trimmedMaxSeq = trimmedMaxSeq === null ? event.seq : Math.max(trimmedMaxSeq, event.seq)
        trimmed.push(event.seq)
      }
    }
    hasMore = true
    return trimmed
  }

  const evictStreaming = () => {
    const cap = isFiniteNumber(maxStreaming) && maxStreaming >= 0 ? Math.floor(maxStreaming) : DEFAULT_MAX_STREAMING
    if (streaming.size <= cap) return
    for (const [key, value] of streaming) {
      if (streaming.size <= cap) break
      if (value.done) streaming.delete(key)
    }
    for (const key of streaming.keys()) {
      if (streaming.size <= cap) break
      streaming.delete(key)
    }
  }

  const appendBounded = (current, delta) => {
    if (typeof delta !== 'string' || delta.length === 0) return current
    const cap = isFiniteNumber(maxStreamChars) && maxStreamChars >= 0 ? Math.floor(maxStreamChars) : DEFAULT_MAX_STREAM_CHARS
    const room = cap - current.length
    if (room <= 0) return current
    return current + (delta.length <= room ? delta : delta.slice(0, room))
  }

  /** Shallow-merge a live projection patch into state, ignoring pure session/state shapes. */
  const mergeProjections = patch => {
    const next = isPlainObject(patch?.values) ? patch.values : patch
    if (!isPlainObject(next)) return false
    if (Object.hasOwn(next, 'queue') && !PROJECTION_KEYS.some(key => Object.hasOwn(next, key))) {
      return false
    }
    projections = { ...(isPlainObject(projections) ? projections : {}), ...next }
    return true
  }

  const closeOpenStreaming = (predicate = () => true) => {
    for (const entry of streaming.values()) {
      if (!entry || entry.done) continue
      if (!predicate(entry)) continue
      entry.done = true
      entry.endedAt = entry.endedAt ?? clock()
    }
  }

  const applyEventToState = ev => {
    if (!isPlainObject(ev)) return
    const type = ev.type
    const data = isPlainObject(ev.data) ? ev.data : {}
    if (type === 'session/title') {
      if (typeof data.title === 'string' && data.title.trim()) {
        mergeProjections({ title: data.title })
      }
    } else if (type === 'request/header') {
      const cfg = data.header?.config
      if (cfg?.model) {
        const curSel = isPlainObject(projections?.modelSelection) ? projections.modelSelection : {}
        const curLast = isPlainObject(curSel.lastUsed) ? curSel.lastUsed : {}
        mergeProjections({
          modelSelection: {
            ...curSel,
            lastUsed: {
              ...curLast,
              ...(cfg.provider ? { provider: cfg.provider } : {}),
              model: cfg.model,
              ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
            },
          },
        })
      }
    } else if (type === 'request/context') {
      if (isFiniteNumber(data.contextWindow) && data.contextWindow > 0 && isPlainObject(projections?.contextPressure)) {
        mergeProjections({
          contextPressure: {
            ...projections.contextPressure,
            contextWindow: data.contextWindow,
          },
        })
      }
    } else if (type === 'todo/write') {
      if (Array.isArray(data.todos)) {
        mergeProjections({ todos: data.todos })
      }
    } else if (type === 'goal/change') {
      mergeProjections({
        goal: (data.operation === 'delete' || data.operation === 'clear') ? null : (data.goal ?? null),
      })
    } else if (type === 'permission/preset') {
      if (typeof data.preset === 'string') {
        const curPerm = isPlainObject(projections?.permissions) ? projections.permissions : {}
        mergeProjections({
          permissions: {
            ...curPerm,
            currentValue: data.preset,
          },
        })
      }
    } else if (type === 'assistant/message' || type === 'step/end') {
      closeOpenStreaming(entry =>
        (entry.turn !== undefined && data.turn !== undefined)
          ? (entry.turn === data.turn && (entry.step === undefined || data.step === undefined || entry.step === data.step))
          : true,
      )
    } else if (
      type === 'turn/end'
      || type === 'turn/completed'
      || type === 'turn/cancelled'
      || type === 'turn/canceled'
      || type === 'turn/error'
      || type === 'agent/error'
      || type === 'assistant/error'
    ) {
      // Every one of these ends the turn: leaving the streaming bar open past a
      // cancelled or failed turn is what makes it look like the agent is still
      // working.
      closeOpenStreaming()
    }
  }

  return {
    get events() { return events },
    get openCursor() { return openCursor },
    setHasMore(value) { hasMore = Boolean(value) },
    trimIfNeeded,
    /** Put an older page in front; duplicates are dropped by seq. */
    prepend(records) {
      if (!records || typeof records[Symbol.iterator] !== 'function') return 0
      const fresh = []
      for (const event of records) {
        if (!isPlainObject(event)) continue
        if (isFiniteNumber(event.seq)) {
          if (seen.has(event.seq)) continue
          seen.add(event.seq)
        }
        fresh.push(event)
      }
      if (fresh.length > 0) events = fresh.concat(events)
      return fresh.length
    },
    get header() { return header },
    get projections() { return projections },
    mergeProjections,
    get cursor() { return cursor },
    get hasMore() { return hasMore },
    get streaming() { return streaming },
    ingest(frame, { canTrim = false, maxEvents = defaultMaxEvents } = {}) {
      if (!isPlainObject(frame)) return { kind: 'unknown', frame }
      if (frame.type === 'snapshot') {
        header = frame.header ?? null
        projections = frame.projections?.values ?? frame.projections ?? null
        const nextCursor = isFiniteNumber(frame.cursor) ? frame.cursor : -1
        cursor = nextCursor
        hasMore = Boolean(frame.hasMore)
        openCursor = nextCursor
        // A snapshot that lands behind an already-trimmed window is stale. Resetting
        // the trim mark here would let its older records append after newer ones;
        // keeping it drops them and leaves the window intact.
        const staleSnapshot = trimmedMaxSeq !== null && nextCursor <= trimmedMaxSeq
        if (!staleSnapshot) trimmedMaxSeq = null
        streaming.clear()
        let added = 0
        const records = Array.isArray(frame.records) ? frame.records : []
        for (const record of records) {
          const event = isPlainObject(record) && 'event' in record ? record.event : record
          if (staleSnapshot && isFiniteNumber(event?.seq) && event.seq <= trimmedMaxSeq) continue
          if (push(event)) added += 1
        }
        const trimmed = canTrim ? trimIfNeeded({ scroll: 0, maxEvents }) : []
        return { kind: 'snapshot', added, total: events.length, ...(canTrim ? { trimmed } : {}) }
      }
      if (frame.type === 'event') {
        const seq = isFiniteNumber(frame.event?.seq)
          ? frame.event.seq
          : (isFiniteNumber(frame.seq) ? frame.seq : null)
        if (seq !== null) cursor = Math.max(cursor, seq)
        if (trimmedMaxSeq !== null && seq !== null && seq <= trimmedMaxSeq) {
          const trimmed = canTrim ? trimIfNeeded({ scroll: 0, maxEvents }) : []
          return { kind: 'duplicate', ...(canTrim ? { trimmed } : {}) }
        }
        const added = push(frame.event)
        if (added) applyEventToState(frame.event)
        const trimmed = canTrim ? trimIfNeeded({ scroll: 0, maxEvents }) : []
        return added
          ? { kind: 'event', event: frame.event, ...(canTrim ? { trimmed } : {}) }
          : { kind: 'duplicate', ...(canTrim ? { trimmed } : {}) }
      }
      if (frame.type === 'assistant-stream') {
        const inner = isPlainObject(frame.frame) ? frame.frame : {}
        const id = inner.attemptId ?? 'unknown'
        const entry = streaming.get(id) ?? {
          attemptId: id,
          turn: inner.turn,
          step: inner.step,
          text: '',
          reasoning: '',
          done: false,
          startedAt: null,
          updatedAt: null,
          endedAt: null,
          streamChars: 0,
        }
        if (inner.type === 'start') {
          const nowTs = clock()
          const ts = isFiniteNumber(inner.startedAt) && Math.abs(nowTs - inner.startedAt) < 86_400_000
            ? inner.startedAt
            : nowTs
          entry.turn = inner.turn
          entry.step = inner.step
          entry.text = ''
          entry.reasoning = ''
          entry.done = false
          entry.startedAt = ts
          entry.updatedAt = ts
          entry.endedAt = null
          entry.streamChars = 0
        } else if (inner.type === 'chunk') {
          // chunk is one dsh-llm StreamChunk: text-delta / reasoning-delta / tool-call-delta ...
          const ts = clock()
          if (!isFiniteNumber(entry.startedAt)) entry.startedAt = ts
          entry.updatedAt = ts
          const chunk = isPlainObject(inner.chunk) ? inner.chunk : {}
          if (chunk.type === 'text-delta') {
            entry.text = appendBounded(entry.text, chunk.text)
            if (typeof chunk.text === 'string') entry.streamChars += chunk.text.length
          } else if (chunk.type === 'reasoning-delta') {
            entry.reasoning = appendBounded(entry.reasoning, chunk.text)
            if (typeof chunk.text === 'string') entry.streamChars += chunk.text.length
          }
        } else if (inner.type === 'end') {
          const ts = clock()
          if (!isFiniteNumber(entry.startedAt)) entry.startedAt = ts
          entry.done = true
          entry.endedAt = ts
          entry.updatedAt = ts
        }
        streaming.delete(id)
        streaming.set(id, entry)
        evictStreaming()
        return { kind: 'assistant-stream', inner, entry }
      }
      return { kind: 'unknown', frame }
    },
  }
}

/** Collapse one assistant message event into text/reasoning/tool lines. */
/**
 * Content blocks of a message-shaped event. Two shapes occur: a full message
 * under data.message, and a user/message with content directly under data.
 */
export function blocksOf(event) {
  const content = event?.data?.message?.content ?? event?.data?.content
  return Array.isArray(content) ? content : []
}

