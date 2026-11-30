// Export a session transcript cleanly to Markdown.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { renderUserText, eventText } from '../render/text.mjs'
import { classifyInboxOrUserEvent } from './background.mjs'

const cleanBlock = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: true }).trim()

/**
 * Format loaded session events into a clean Markdown document.
 * @param state SessionState
 * @param options { sessionId?: string, includeTools?: boolean, exportedAt?: Date }
 */
export function formatSessionMarkdown(state, { sessionId, includeTools = false, exportedAt = new Date() } = {}) {
  const rawProjTitle = state?.projections?.title ?? state?.projections?.values?.title
  const projTitle = cleanInline(typeof rawProjTitle === 'string' ? rawProjTitle : (rawProjTitle?.title ?? rawProjTitle?.text ?? ''))
  const title = projTitle || cleanInline(state?.header?.title) || '(untitled)'
  const sid = cleanInline(sessionId || state?.header?.id || 'unknown')
  const cwd = cleanInline(state?.header?.cwd || '')
  const ts = exportedAt instanceof Date ? exportedAt.toISOString() : String(exportedAt)

  const out = [
    '# ' + title,
    '',
    '- Session ID: `' + sid + '`',
    ...(cwd ? ['- 工作目录: `' + cwd + '`'] : []),
    '- 导出时间: `' + ts + '`',
    '',
    '---',
    '',
  ]

  for (const event of state?.events ?? []) {
    if (!event) continue
    if (event.type === 'user/message' || event.type === 'agent/inbox/spliced') {
      if (classifyInboxOrUserEvent(event) !== 'user') continue
      const text = cleanBlock(renderUserText(event))
      if (!text) continue
      out.push('## 用户', '', text, '')
      continue
    }
    if (event.type === 'assistant/message') {
      const text = cleanBlock(eventText(event))
      if (!text) continue
      out.push('## 助手', '', text, '')
      continue
    }
    if (includeTools && (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch')) {
      const name = cleanInline(event.data?.name ?? event.data?.toolName ?? 'tool')
      const args = cleanBlock(
        typeof event.data?.arguments === 'string'
          ? event.data.arguments
          : JSON.stringify(event.data?.arguments ?? event.data?.input ?? {}),
      )
      out.push('> 工具调用 `' + name + '`' + (args ? ': `' + cleanInline(args).slice(0, 120) + '`' : ''), '')
      continue
    }
    if (includeTools && event.type === 'tool/error') {
      const msg = cleanInline(event.data?.error ?? event.data?.message ?? '')
      if (msg) out.push('> 工具报错: `' + msg.slice(0, 160) + '`', '')
    }
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
