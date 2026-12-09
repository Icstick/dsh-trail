// Plain-text rendering: the same shape the full-screen view will draw, before any chrome.
import { blocksOf } from '../session/store.mjs'
import { stripTerminalControls } from './sanitize.mjs'
import { clip, toolSummary, cleanInline } from './text-utils.mjs'
import { S, HOURGLASS } from './symbols.mjs'
import { defineLabels } from '../i18n.mjs'

// Compact age strings: 刚刚 / 12 分钟 / 3 小时 / 2 天.
const LABELS = defineLabels('renderText', {
  justNow: '刚刚',
  minutesSuffix: ' 分钟',
  hoursSuffix: ' 小时',
  daysSuffix: ' 天',
  jobFinished: ' 已完成',
})

/** Title of a session list item, whatever shape the projections put it in. */
export const titleOf = item => {
  const raw = item?.projections?.values?.title ?? item?.projections?.title ?? item?.header?.title
  const text = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '')
  return cleanInline(text, '(untitled)')
}

/** Last two path segments of a workspace, for a field that has one line. */
export const shortCwd = cwd => {
  const clean = stripTerminalControls(cwd, { preserveNewlines: false })
  const parts = clean.split(/[\\/]+/).map(s => s.trim()).filter(Boolean)
  return parts.slice(-2).join('/') || '?'
}

/** Compact age: 刚刚 / 12 分钟 / 3 小时 / 2 天. */
export const shortAge = timestamp => {
  if (timestamp === null || timestamp === undefined || timestamp === '' || typeof timestamp === 'boolean') return ''
  const ts = Number(timestamp)
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const minutes = Math.floor((Date.now() - ts) / 60000)
  if (minutes < 1) return LABELS.justNow
  if (minutes < 60) return minutes + LABELS.minutesSuffix
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + LABELS.hoursSuffix
  return Math.floor(hours / 24) + LABELS.daysSuffix
}

const toolLine = (name, args) => '  ' + S.tool + ' ' + toolSummary({ name, arguments: args })

export function renderEvent(event, details = 'summary') {
  const lines = []
  const data = event?.data ?? {}
  switch (event?.type) {
    case 'assistant/message': {
      for (const block of blocksOf(event)) {
        if (block?.type === 'text' && block.text != null) {
          const clean = stripTerminalControls(block.text, { preserveNewlines: true }).trimEnd()
          if (clean.trim()) {
            for (const line of clean.split('\n')) lines.push('  ' + line)
          }
        } else if (block?.type === 'reasoning' && details === 'full') {
          const text = clip(block.text, 200)
          if (text) lines.push('  ' + S.reasoning + ' ' + text)
        }
      }
      break
    }
    case 'tool/call':
      lines.push(toolLine(data.name, data.arguments))
      break
    case 'tool/ptc-dispatch':
      if (data.isError) {
        const name = cleanInline(data.name ?? 'tool', 'tool')
        const rawContent = typeof data.content === 'string' ? data.content : JSON.stringify(data.content ?? '')
        const msg = clip(rawContent, 120)
        lines.push('  ' + S.error + ' ' + name + (msg ? ' · ' + msg : ''))
      }
      break
    case 'job/registered': {
      const kind = cleanInline(data.kind ?? 'job', 'job')
      const label = clip(data.label, 70)
      lines.push('  ' + HOURGLASS + ' ' + kind + (label ? ' · ' + label : ''))
      break
    }
    case 'job/settled': {
      const kind = cleanInline(data.kind ?? 'job', 'job')
      const label = clip(data.label, 60)
      lines.push('  ' + HOURGLASS + ' ' + kind + LABELS.jobFinished + (label ? ' · ' + label : ''))
      break
    }
    case 'user/message': {
      for (const block of blocksOf(event)) {
        if (block?.type === 'text') {
          const line = clip(block.text, 160)
          if (line) lines.push('❯ ' + line)
        }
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
export function eventText(event, sanitize) {
  if (!event) return ''
  const tier = sanitize ?? { tier: 'display' }
  const userText = renderUserText(event, tier)
  if (userText) return userText
  const blocks = blocksOf(event)
  if (blocks.length > 0) {
    const parts = []
    for (const block of blocks) {
      if (block?.type === 'text' && block.text != null) {
        const clean = stripTerminalControls(block.text, tier)
        if (clean.trim()) parts.push(clean)
      }
    }
    if (parts.length > 0) return parts.join('\n')
  }
  if (event.type === 'tool/call') {
    const name = event.data?.name != null ? cleanInline(event.data.name) : ''
    const rawArgs = event.data?.arguments
    const argsStr = rawArgs == null ? '' : (typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs))
    const args = argsStr ? stripTerminalControls(argsStr, tier).trim() : ''
    return [name, args].filter(Boolean).join(' ').trim()
  }
  return ''
}


/**
 * The raw prose of an event, whatever shape the harness chose to send it in.
 *
 * A spliced inbox entry can carry its text as `entry.text`, as content blocks, or
 * — for a plain message — under `data.text`. Three modules used to answer this
 * question with three different readers, so the same event could show one text in
 * the transcript, another in the side panel, and a third in an export.
 *
 * `sanitize` is the usual tier option: display by default, `{ tier: 'archive' }`
 * from an exporter or a copy path.
 */
export function rawTextOf(event, sanitize) {
  const tier = sanitize ?? { tier: 'display' }
  // The splice branch runs first, on purpose. renderUserText reads only the
  // content-block shape, so asking it first would short-circuit on a splice that
  // mixes `entry.text` and content blocks and silently drop the text entries.
  if (event?.type === 'agent/inbox/spliced') {
    const parts = []
    const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted : []
    for (const entry of inserted) {
      if (typeof entry?.text === 'string' && entry.text.trim()) parts.push(entry.text)
      const content = Array.isArray(entry?.content) ? entry.content : []
      for (const block of content) {
        if (block?.type === 'text' && block.text != null) parts.push(String(block.text))
      }
    }
    if (parts.length) return stripTerminalControls(parts.join('\n'), tier).trim()
  }
  const fromUser = renderUserText(event, tier)
  if (fromUser) return fromUser
  const content = event?.data?.message?.content ?? event?.data?.content
  if (Array.isArray(content)) {
    const parts = content.filter(b => b?.type === 'text' && b.text != null).map(b => String(b.text))
    return stripTerminalControls(parts.join('\n'), tier).trim()
  }
  if (typeof event?.data?.text === 'string') {
    return stripTerminalControls(event.data.text, tier).trim()
  }
  return ''
}

/** Text of a genuine user turn: an inbox splice, or a message whose role is user. */
export function renderUserText(event, sanitize) {
  const tier = sanitize ?? { tier: 'display' }
  if (event?.type === 'agent/inbox/spliced') {
    const parts = []
    const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted : []
    for (const entry of inserted) {
      const content = Array.isArray(entry?.content) ? entry.content : []
      for (const block of content) {
        if (block?.type === 'text' && block.text != null) {
          const clean = stripTerminalControls(block.text, tier).trim()
          if (clean) parts.push(clean)
        }
      }
    }
    return parts.length ? parts.join(' ') : null
  }
  // A user/message carries role and content at the top of data; a message-shaped
  // event carries them under data.message. Both are user turns.
  const role = event?.data?.role ?? event?.data?.message?.role
  if (role !== 'user') return null
  const parts = []
  for (const block of blocksOf(event)) {
    if (block?.type === 'text' && block.text != null) {
      const clean = stripTerminalControls(block.text, tier).trim()
      if (clean) parts.push(clean)
    }
  }
  return parts.length ? parts.join('\n') : null
}
