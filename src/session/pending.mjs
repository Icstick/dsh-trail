// Requests the Host is waiting on: questions and approvals both arrive as
// waterfall frames on the $events stream.
import { S } from '../render/symbols.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clip } from '../render/text-utils.mjs'
// Card wording for pending approvals and questions.
const LABELS = Object.freeze({
  needsApproval: ' 需要授权',
  allowHint: '  y 允许一次 · n 拒绝 · Esc 交给别的客户端',
  chooseHint: '  数字选择 · Enter 提交 · Esc 交给别的客户端',
})

export const DEFAULT_MAX_PENDING = 64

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
        answered: false,
      })
      return true
    },
    remove(eventId) {
      const index = items.findIndex(item => item.eventId === eventId)
      if (index >= 0) items.splice(index, 1)
      return index >= 0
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