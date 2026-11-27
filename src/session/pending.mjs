// Requests the Host is waiting on: questions and approvals both arrive as
// waterfall frames on the $events stream.
import { S } from '../render/symbols.mjs'

export function createPending() {
  const items = []
  return {
    get items() { return items },
    get first() { return items[0] },
    add(frame) {
      if (items.some(item => item.eventId === frame.eventId)) return false
      items.push({
        eventId: frame.eventId,
        agentId: frame.agentId,
        event: frame.event,
        questions: frame.request?.questions ?? [],
        request: frame.request ?? {},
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
  }
}

export function isQuestion(event) {
  return String(event ?? '').startsWith('user-questions/')
}

export function isApproval(event) {
  return String(event ?? '').startsWith('approval/')
}

/** Lines the TUI shows above the input row for the head request. */
export function pendingLines(pending) {
  const item = pending.first
  if (!item) return []
  if (isApproval(item.event)) {
    const request = item.request ?? {}
    // Two spaces, like every other line in the transcript: the card used to start
    // at column 0 and its wrapped text fell back there too.
    const lines = ['  ' + S.approval + ' ' + (request.toolName ?? 'tool') + ' 需要授权']
    const reason = request.displayReason?.zh ?? request.displayReason?.en ?? request.reason
    if (reason) lines.push('  ' + String(reason).slice(0, 100))
    if (request.callId) lines.push('  call ' + String(request.callId).slice(0, 24))
    lines.push('  y 允许一次 · n 拒绝 · Esc 交给别的客户端')
    return lines
  }
  const question = item.questions[0] ?? {}
  const options = question.options ?? []
  const lines = ['? ' + (question.question ?? item.event)]
  if (options.length > 0) {
    lines.push('  ' + options.map((option, index) =>
      (index + 1) + (item.selected.has(option.label) ? '. ◉ ' : '. ○ ') + option.label,
    ).join('   '))
  }
  lines.push('  数字选择 · Enter 提交 · Esc 交给别的客户端')
  return lines
}