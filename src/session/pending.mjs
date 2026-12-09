// Requests the Host is waiting on: questions and approvals both arrive as
// waterfall frames on the $events stream.
import { S } from '../render/symbols.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clip } from '../render/text-utils.mjs'
import { defineLabels } from '../i18n.mjs'
// Card wording for pending approvals and questions.
const LABELS = defineLabels('pending', {
  needsApproval: ' 需要授权',
  allowHint: '  y 允许一次 · n 拒绝 · Esc 交给别的客户端',
  chooseHint: '  数字选择 · Enter 提交 · Esc 交给别的客户端',
})

export const DEFAULT_MAX_PENDING = 64
// After this many failed submissions the card offers a local discard: the Host may
// still be waiting, but the view must stop holding the keyboard hostage.
export const LOCAL_DISCARD_FAILURES = 3

export function createPending(options) {
  const { maxItems = DEFAULT_MAX_PENDING } =
    options && typeof options === 'object' ? options : {}
  const cap = Number.isInteger(maxItems) && maxItems > 0 ? maxItems : DEFAULT_MAX_PENDING
  const items = []
  return {
    get items() { return items },
    get first() { return items[0] },
    add(frame) {
      if (!frame || typeof frame !== 'object') return false
      if (frame.eventId === undefined || frame.eventId === null || frame.eventId === '') return false
      if (items.some(item => item.eventId === frame.eventId)) return false
      if (items.length >= cap) return false
      const request = frame.request && typeof frame.request === 'object' ? frame.request : {}
      const questions = Array.isArray(request.questions) ? request.questions : []
      items.push({
        eventId: frame.eventId,
        agentId: frame.agentId,
        event: frame.event,
        questions,
        request,
        selected: new Set(),
        // answered: a decision for this card has been taken (sent, or dropped here).
        // inFlight: that decision is on its way and must not be sent twice.
        // failCount: submissions that came back as errors; stale: a reconnect means
        // the Host may no longer know this eventId at all.
        answered: false,
        inFlight: false,
        failCount: 0,
        stale: false,
      })
      return true
    },
    remove(eventId) {
      const index = items.findIndex(item => item.eventId === eventId)
      if (index >= 0) items.splice(index, 1)
      return index >= 0
    },
    /**
     * Take the settle lock for one card. False when the card is gone or a decision
     * for it is already in flight -- that is what stops a second "y" from sending
     * the same eventId twice.
     */
    markInFlight(eventId) {
      const item = items.find(entry => entry.eventId === eventId)
      if (!item || item.inFlight) return false
      item.inFlight = true
      return true
    },
    /** Release the lock after a failed send so the reader can try again. */
    clearInFlight(eventId) {
      const item = items.find(entry => entry.eventId === eventId)
      if (!item || !item.inFlight) return false
      item.inFlight = false
      return true
    },
    /** The decision has been taken: sent to the Host, or dropped in this view. */
    markAnswered(eventId) {
      const item = items.find(entry => entry.eventId === eventId)
      if (!item) return false
      item.answered = true
      return true
    },
    /** Count one failed submission and return the running total. */
    recordFailure(eventId) {
      const item = items.find(entry => entry.eventId === eventId)
      if (!item) return 0
      item.failCount = (Number.isInteger(item.failCount) ? item.failCount : 0) + 1
      return item.failCount
    },
    /**
     * A reconnect with a new clientId means the old connection's cards can no
     * longer be answered; mark them so the card can say so. Returns how many were
     * newly marked. A lock held by a request the old connection will never answer
     * is dropped: otherwise the card could never be dealt with again.
     */
    markStale() {
      let marked = 0
      for (const item of items) {
        item.inFlight = false
        if (item.stale) continue
        item.stale = true
        marked += 1
      }
      return marked
    },
    clear() {
      const cleared = items.length
      items.length = 0
      return cleared
    },
  }
}

export function isQuestion(event) {
  return String(event ?? '').startsWith('user-questions/')
}

export function isApproval(event) {
  return String(event ?? '').startsWith('approval/')
}

const cleanText = value =>
  stripTerminalControls(value, { preserveNewlines: false }).replace(/\s+/g, ' ').trim()

const firstCleanClipped = (candidates, max) => {
  for (const candidate of candidates) {
    const cleaned = cleanText(candidate)
    if (cleaned) return clip(cleaned, max)
  }
  return ''
}

/** Lines the TUI shows above the input row for the head request. */
export function pendingLines(pending) {
  const item = pending?.first
  if (!item) return []
  if (isApproval(item.event)) {
    const request = item.request && typeof item.request === 'object' ? item.request : {}
    // Two spaces, like every other line in the transcript: the card used to start
    // at column 0 and its wrapped text fell back there too.
    const toolName = clip(cleanText(request.toolName) || 'tool', 60)
    const lines = ['  ' + S.approval + ' ' + toolName + LABELS.needsApproval]
    const reason = firstCleanClipped(
      [request.displayReason?.zh, request.displayReason?.en, request.reason],
      100,
    )
    if (reason) lines.push('  ' + reason)
    const callId = request.callId != null ? clip(cleanText(request.callId), 24) : ''
    if (callId) lines.push('  call ' + callId)
    lines.push(LABELS.allowHint)
    return lines
  }
  const question = (Array.isArray(item.questions) ? item.questions[0] : null) ?? {}
  const options = Array.isArray(question.options) ? question.options : []
  const prompt = clip(cleanText(question.question) || cleanText(item.event) || 'question', 240)
  const lines = ['  ? ' + prompt]
  if (options.length > 0) {
    lines.push('  ' + options.map((option, index) => {
      const rawLabel = option?.label
      const label = clip(cleanText(rawLabel), 48)
      const mark = item.selected?.has?.(rawLabel) ? '. ◉ ' : '. ○ '
      return (index + 1) + mark + label
    }).join('   '))
  }
  lines.push(LABELS.chooseHint)
  return lines
}