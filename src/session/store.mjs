// Session state built only from what the Host streams: snapshot, event, assistant-stream.
// No second source of truth, no re-derivation the Web view would disagree with.

/** Journal schema this client was written against (header.version). */
export const JOURNAL_VERSION = 4

export function createSessionState() {
  const events = []
  const seen = new Set()
  const streaming = new Map()
  let header = null
  let projections = null
  let cursor = -1
  let hasMore = false
  // Pinned cut of the opening snapshot; older pages are requested below it.
  let openCursor = -1

  const push = event => {
    if (event === undefined || event === null) return false
    const seq = event.seq
    if (typeof seq === 'number') {
      if (seen.has(seq)) return false
      seen.add(seq)
    }
    events.push(event)
    return true
  }

  return {
    get events() { return events },
    get openCursor() { return openCursor },
    setHasMore(value) { hasMore = Boolean(value) },
    /** Put an older page in front; duplicates are dropped by seq. */
    prepend(records) {
      const fresh = []
      for (const event of records) {
        if (event === undefined || event === null) continue
        if (typeof event.seq === 'number') {
          if (seen.has(event.seq)) continue
          seen.add(event.seq)
        }
        fresh.push(event)
      }
      events.unshift(...fresh)
      return fresh.length
    },
    get header() { return header },
    get projections() { return projections },
    get cursor() { return cursor },
    get hasMore() { return hasMore },
    get streaming() { return streaming },
    ingest(frame) {
      if (frame.type === 'snapshot') {
        header = frame.header
        projections = frame.projections?.values ?? frame.projections ?? null
        cursor = frame.cursor ?? -1
        hasMore = Boolean(frame.hasMore)
        openCursor = frame.cursor ?? -1
        let added = 0
        for (const record of frame.records ?? []) if (push(record.event ?? record)) added += 1
        return { kind: 'snapshot', added, total: events.length }
      }
      if (frame.type === 'event') {
        const added = push(frame.event)
        return added ? { kind: 'event', event: frame.event } : { kind: 'duplicate' }
      }
      if (frame.type === 'assistant-stream') {
        const inner = frame.frame ?? {}
        const id = inner.attemptId ?? 'unknown'
        const entry = streaming.get(id) ?? {
          attemptId: id, turn: inner.turn, step: inner.step, text: '', reasoning: '', done: false,
        }
        if (inner.type === 'start') {
          entry.turn = inner.turn
          entry.step = inner.step
          entry.text = ''
          entry.reasoning = ''
          entry.done = false
        } else if (inner.type === 'chunk') {
          // chunk is one dsh-llm StreamChunk: text-delta / reasoning-delta / tool-call-delta ...
          const chunk = inner.chunk ?? {}
          if (chunk.type === 'text-delta' && typeof chunk.text === 'string') entry.text += chunk.text
          else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') entry.reasoning += chunk.text
        } else if (inner.type === 'end') {
          entry.done = true
          // Finished attempts are only kept until the view has moved on; without
          // this the map holds one full copy of every answer ever streamed.
          if (streaming.size > 20) {
            for (const [key, value] of streaming) if (value.done) { streaming.delete(key); break }
          }
        }
        streaming.set(id, entry)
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

