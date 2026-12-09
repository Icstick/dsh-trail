// Export a session transcript cleanly to Markdown, plus shared structured extraction.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { rawTextOf, eventText } from '../render/text.mjs'
import { classifyInboxOrUserEvent } from '../session/classify.mjs'
import { defineLabels } from '../i18n.mjs'

// Export text is `archive`: it leaves the terminal and has to read back the way
// it was written. A Makefile or a Go file whose tabs arrived as two spaces is a
// different file, and the terminal's column arithmetic does not apply here.
//
// Labels written into exported Markdown.
const LABELS = defineLabels('exportMd', {
  cwdLine: '- 工作目录: `',
  exportedAtLine: '- 导出时间: `',
  headingUser: '## 用户',
  headingAssistant: '## 助手',
  toolCallPrefix: '> 工具调用 `',
  toolErrorPrefix: '> 工具报错: `',
})

const cleanBlock = value =>
  stripTerminalControls(String(value ?? ''), { tier: 'archive' }).trim()

/**
 * Extract sanitized session metadata and transcript entries for Markdown, HTML, and JSON exporters.
 * @param state SessionState
 * @param options { sessionId?: string, includeTools?: boolean, exportedAt?: Date | string }
 */
export function extractSessionExportData(state, { sessionId, includeTools = false, exportedAt = new Date() } = {}) {
  const rawProjTitle = state?.projections?.title ?? state?.projections?.values?.title
  const projTitle = cleanInline(typeof rawProjTitle === 'string' ? rawProjTitle : (rawProjTitle?.title ?? rawProjTitle?.text ?? ''))
  const title = projTitle || cleanInline(state?.header?.title) || '(untitled)'
  const sid = cleanInline(sessionId || state?.header?.id || 'unknown')
  const cwd = cleanInline(state?.header?.cwd || '')
  const ts = exportedAt instanceof Date ? exportedAt.toISOString() : cleanInline(String(exportedAt))
  const withTools = Boolean(includeTools)

  const entries = []
  const counts = { user: 0, assistant: 0, toolCalls: 0, toolErrors: 0 }

  for (const event of state?.events ?? []) {
    if (!event) continue
    const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : null
    const time = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : null

    if (event.type === 'user/message' || event.type === 'agent/inbox/spliced') {
      if (classifyInboxOrUserEvent(event) !== 'user') continue
      const text = cleanBlock(rawTextOf(event, { tier: 'archive' }))
      if (!text) continue
      counts.user += 1
      entries.push({ kind: 'user', seq, time, text })
      continue
    }
    if (event.type === 'assistant/message') {
      const text = cleanBlock(eventText(event, { tier: 'archive' }))
      if (!text) continue
      counts.assistant += 1
      entries.push({ kind: 'assistant', seq, time, text })
      continue
    }
    if (withTools && (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch')) {
      const name = cleanInline(event.data?.name ?? event.data?.toolName ?? 'tool')
      const args = cleanBlock(
        typeof event.data?.arguments === 'string'
          ? event.data.arguments
          : JSON.stringify(event.data?.arguments ?? event.data?.input ?? {}),
      )
      counts.toolCalls += 1
      entries.push({ kind: 'tool_call', seq, time, name, arguments: args })
      continue
    }
    if (withTools && (event.type === 'tool/error' || event.type === 'tool/result')) {
      // A failed tool reports through tool/result with isError set (sometimes on
      // data, sometimes on data.message); only tool/error was being captured, so
      // the export showed a call that produced no result and no reason.
      const failed = event.type === 'tool/error'
        || Boolean(event.data?.isError)
        || Boolean(event.data?.failed)
        || Boolean(event.data?.message?.isError)
      if (failed) {
        const raw = event.data?.error
          ?? event.data?.message?.error
          ?? event.data?.message?.text
          ?? (typeof event.data?.message === 'string' ? event.data.message : '')
        const msg = cleanInline(raw ?? '')
        if (msg) {
          counts.toolErrors += 1
          entries.push({ kind: 'tool_error', seq, time, error: msg })
        }
      }
    }
  }

  const selection = state?.projections?.modelSelection
  const activeModel = selection?.next ?? selection?.lastUsed ?? null
  const pressure = state?.projections?.contextPressure
  const usage = state?.projections?.tokenUsage
  const stats = state?.projections?.sessionStats

  return {
    sessionId: sid,
    title,
    cwd,
    exportedAt: ts,
    includeTools: withTools,
    metadata: {
      agentPreset: cleanInline(state?.header?.agentPreset ?? '') || null,
      model: activeModel
        ? {
            provider: activeModel.provider ? cleanInline(activeModel.provider) : null,
            model: activeModel.model ? cleanInline(activeModel.model) : null,
            reasoningEffort: activeModel.reasoningEffort ? cleanInline(activeModel.reasoningEffort) : null,
          }
        : null,
      contextPressure: pressure && typeof pressure === 'object'
        ? {
            projectedTokens: typeof pressure.projectedTokens === 'number' ? pressure.projectedTokens : null,
            contextWindow: typeof pressure.contextWindow === 'number' ? pressure.contextWindow : null,
          }
        : null,
      tokenUsage: usage && typeof usage === 'object' ? { ...usage } : null,
      sessionStats: stats && typeof stats === 'object' ? { ...stats } : null,
    },
    entries,
    counts,
  }
}

/**
 * Format loaded session events into a clean Markdown document.
 * @param state SessionState
 * @param options { sessionId?: string, includeTools?: boolean, exportedAt?: Date }
 */
export function formatSessionMarkdown(state, { sessionId, includeTools = false, exportedAt = new Date() } = {}) {
  const data = extractSessionExportData(state, { sessionId, includeTools, exportedAt })
  const out = [
    '# ' + data.title,
    '',
    '- Session ID: `' + data.sessionId + '`',
    ...(data.cwd ? [LABELS.cwdLine + data.cwd + '`'] : []),
    LABELS.exportedAtLine + data.exportedAt + '`',
    '',
    '---',
    '',
  ]

  for (const entry of data.entries) {
    if (entry.kind === 'user') {
      out.push(LABELS.headingUser, '', entry.text, '')
    } else if (entry.kind === 'assistant') {
      out.push(LABELS.headingAssistant, '', entry.text, '')
    } else if (entry.kind === 'tool_call') {
      out.push(LABELS.toolCallPrefix + entry.name + '`' + (entry.arguments ? ': `' + cleanInline(entry.arguments).slice(0, 120) + '`' : ''), '')
    } else if (entry.kind === 'tool_error') {
      out.push(LABELS.toolErrorPrefix + entry.error.slice(0, 160) + '`', '')
    }
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
