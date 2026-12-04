// Option handling for promptAndWait.
//
// These checks used to sit in the middle of a 638-line method, where the only
// way to exercise them was to drive a live turn. They are pure: options in,
// options out, or a throw. `randomUUID` is injected so a test can pin it.
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import { isPlainObject } from '../predicates.mjs'

const PROMPT_MODES = ['queue', 'steer']
const PENDING_BEHAVIORS = ['reject', 'return', 'callback']

const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0

/**
 * Validate and fill in promptAndWait's options.
 * @throws {TypeError|RangeError} with the same messages the inline checks had.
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
 * Whether an event is about a given request, and whether it is about any request
 * at all — the difference matters, because "carries no requestId" and "carries
 * someone else's" send the caller down different paths.
 *
 *   'match' — one of its requestIds is the target
 *   'other' — it carries a requestId, but not this one
 *   'none'  — it carries no requestId anywhere
 */
export const matchEventRequestId = (event, targetId) => {
  if (!isPlainObject(event)) return 'none'
  const target = String(targetId)
  let sawAny = false
  const check = value => {
    if (value == null) return false
    const asString = String(value)
    if (asString.length === 0) return false
    sawAny = true
    return asString === target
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
