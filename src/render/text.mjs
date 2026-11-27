// Plain-text rendering: the same shape the full-screen view will draw, before any chrome.
import { blocksOf } from '../session/store.mjs'

const clip = (text, max) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat
}

function toolLine(name, args) {
  let summary = ''
  try {
    const parsed = typeof args === 'string' ? JSON.parse(args) : args
    summary = parsed?.description ?? parsed?.command ?? parsed?.path ?? parsed?.query ?? ''
  } catch { summary = String(args ?? '').slice(0, 60) }
  return '  ⚙ ' + name + (summary ? ' · ' + clip(summary, 80) : '')
}

export function renderEvent(event, details = 'summary') {
  const lines = []
  const data = event?.data ?? {}
  switch (event?.type) {
    case 'assistant/message': {
      for (const block of blocksOf(event)) {
        if (block?.type === 'text' && block.text?.trim()) {
          for (const line of block.text.trimEnd().split('\n')) lines.push('  ' + line)
        } else if (block?.type === 'reasoning' && details === 'full') {
          lines.push('  ✦ ' + clip(block.text, 200))
        }
      }
      break
    }
    case 'tool/call':
      lines.push(toolLine(data.name, data.arguments))
      break
    case 'tool/ptc-dispatch':
      if (data.isError) lines.push('  ✖ ' + data.name + ' · ' + clip(JSON.stringify(data.content), 120))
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
