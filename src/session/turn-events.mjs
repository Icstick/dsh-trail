// Reading a turn out of the event stream.
//
// `promptAndWait` accumulates an answer and decides when the turn is over. The
// decision part is a tangle of flags and stays where it is; what an event *says*
// is pure, and lives here so it can be tested without driving a turn.
import { isPlainObject } from '../predicates.mjs'
import { blocksOf } from './store.mjs'

/** Join two paragraphs the way the transcript does: a blank line between them. */
export const appendParagraph = (previous, next) =>
  (previous ? previous + '\n\n' + next : next)

/**
 * The text and reasoning an assistant/message carries.
 * Blocks of any other type (tool calls, images) are not prose and are skipped.
 */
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

const CANCELLED_REASONS = new Set(['cancelled', 'canceled', 'aborted', 'interrupted'])

/**
 * What a terminal turn event means, or null when it is not one.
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
