// Plain-text rendering: the same shape the full-screen view will draw, before any chrome.
import { blocksOf } from '../session/store.mjs'
import { clip, toolSummary } from './text-utils.mjs'
import { S } from './symbols.mjs'

/** Title of a session list item, whatever shape the projections put it in. */
export const titleOf = item => {
  const raw = item.projections?.values?.title
  const text = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '')
  return text || '(untitled)'
}

/** Last two path segments of a workspace, for a field that has one line. */
export const shortCwd = cwd => {
  const parts = String(cwd ?? '').split(/[\\/]+/).filter(Boolean)
  return parts.slice(-2).join('/') || '?'
}

/** Compact age: 刚刚 / 12 分钟 / 3 小时 / 2 天. */
export const shortAge = timestamp => {
  if (!timestamp) return ''
  const minutes = Math.floor((Date.now() - timestamp) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时'
  return Math.floor(hours / 24) + ' 天'
}

const toolLine = (name, args) => '  ' + S.tool + ' ' + toolSummary({ name, arguments: args })

export function renderEvent(event, details = 'summary') {
  const lines = []
  const data = event?.data ?? {}
  switch (event?.type) {
    case 'assistant/message': {
      for (const block of blocksOf(event)) {
        if (block?.type === 'text' && block.text?.trim()) {
          for (const line of block.text.trimEnd().split('\n')) lines.push('  ' + line)
        } else if (block?.type === 'reasoning' && details === 'full') {
          lines.push('  ' + S.reasoning + ' ' + clip(block.text, 200))
        }
      }
      break
    }
    case 'tool/call':
      lines.push(toolLine(data.name, data.arguments))
      break
    case 'tool/ptc-dispatch':
      if (data.isError) lines.push('  ' + S.error + ' ' + data.name + ' · ' + clip(JSON.stringify(data.content), 120))
      break
    case 'job/registered':
      lines.push('  ⧗ ' + (data.kind ?? 'job') + ' · ' + clip(data.label, 70))
      break
    case 'job/settled':
      lines.push('  ⧗ ' + (data.kind ?? 'job') + ' finished · ' + clip(data.label, 60))
      break
    case 'user/message': {
      for (const block of blocksOf(event)) {
        if (block?.type === 'text') lines.push('❯ ' + clip(block.text, 160))
      }
      break
    }
    default:
      break
  }
  return lines
}

/**
 * The plain text a unit stands for, without any of the drawing: what a reader
 * means when they copy a message. Empty when the event carries no prose.
 */
export function eventText(event) {
  if (!event) return ''
  const userText = renderUserText(event)
  if (userText) return userText
  const blocks = event?.data?.message?.content ?? event?.data?.content
  if (Array.isArray(blocks)) {
    const parts = blocks.filter(block => block?.type === 'text' && String(block.text ?? '').trim()).map(block => block.text)
    if (parts.length > 0) return parts.join('\n')
  }
  if (event.type === 'tool/call') {
    const call = [event.data?.name, event.data?.arguments].filter(Boolean).join(' ')
    return call.trim()
  }
  return ''
}

/** Text of a genuine user turn: an inbox splice, or a message whose role is user. */
export function renderUserText(event) {
  if (event?.type === 'agent/inbox/spliced') {
    const parts = []
    for (const entry of event.data?.inserted ?? []) {
      for (const block of entry?.content ?? []) {
        if (block?.type === 'text' && block.text?.trim()) parts.push(block.text.trim())
      }
    }
    return parts.length ? parts.join(' ') : null
  }
  // A user/message carries role and content at the top of data; a message-shaped
  // event carries them under data.message. Both are user turns.
  const role = event?.data?.role ?? event?.data?.message?.role
  if (role !== 'user') return null
  for (const block of blocksOf(event)) if (block?.type === 'text' && block.text?.trim()) return block.text.trim()
  return null
}
