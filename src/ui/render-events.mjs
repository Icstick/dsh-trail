// One function per event kind. The caller owns the line buffer and the running
// state (collapsed hint, approval id map); this module only decides what an
// event looks like.
import { markdownLines } from './markdown.mjs'
import { cleanInline, firstLine, toolSummary, formatDuration } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { S, HOURGLASS } from '../render/symbols.mjs'
import { clipFlat, clipTo } from './width.mjs'
import { artPackOf } from './art-pack.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent } from './background.mjs'

/**
 * Shared assistant Markdown pipeline used by both committed `assistant/message`
 * events and live `assistant-stream` chunks so streaming never jumps on commit.
 */
export function renderAssistantMarkdownLines(text, {
  push,
  C,
  width = 80,
  streaming = false,
  syntaxHighlight = true,
  codeBlockPrefix = true,
  codeBlockNumbers = false,
  codeBlockCounter = null,
  osc8 = true,
} = {}) {
  const pal = C ?? {}
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 80
  const items = markdownLines(text, {
    width: Math.max(1, safeWidth - 2),
    palette: pal,
    streaming,
    osc8,
    syntaxHighlight,
    codeBlockPrefix,
    codeBlockNumbers,
    codeBlockCounter,
  })
  const hasSgr = line => line.includes('\x1b[') && Boolean(pal.reset)

  for (const item of items) {
    if (item.kind === 'heading') {
      const lvl = item.meta?.level ?? 1
      const hCol = lvl === 1
        ? (pal.heading || ((pal.bold ?? '') + (pal.assistant ?? '')))
        : lvl === 2
          ? (pal.accent || pal.heading || ((pal.bold ?? '') + (pal.assistant ?? '')))
          : ((pal.bold ?? '') + (pal.assistant ?? ''))
      push('  ' + item.line, hCol)
    } else if (item.kind === 'code') {
      if (item.meta?.codeHeader) {
        push('  ' + item.line, hasSgr(item.line) ? '' : (pal.codeHeader || pal.reasoning))
      } else {
        push('  ' + item.line, hasSgr(item.line) ? '' : (pal.codeText || pal.reasoning))
      }
    } else if (item.kind === 'quote') {
      push('  ' + item.line, hasSgr(item.line) ? '' : (pal.quoteText || pal.dim))
    } else if (item.kind === 'hr') {
      push('  ' + item.line, pal.border || pal.dim)
    } else if (item.kind === 'table') {
      push('  ' + item.line, hasSgr(item.line) ? '' : (pal.assistantText || pal.assistant))
    } else {
      push('  ' + item.line, pal.assistantText || pal.assistant)
    }
  }
}

/**
 * @param event one journal event
 * @param ctx { push, C, palette, level, width, state, approvalTools, syntaxHighlight, codeBlockPrefix, osc8 }
 *   state.collapsedHintShown is read and written: a run of collapsed results
 *   shares one hint, so the flag has to survive between events.
 */
export function renderEvent(event, ctx) {
  const {
    push,
    C,
    palette,
    level,
    width,
    state,
    approvalTools,
    syntaxHighlight = true,
    codeBlockPrefix = true,
    codeBlockNumbers = false,
    osc8 = true,
  } = ctx
  const pal = palette ?? C ?? {}
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 80

  switch (event?.type) {
    case 'assistant/message': {
      const data = event.data ?? {}
      const codeBlockCounter = { value: 0 }
      // Reasoning and the answer ride in the same assistant message. Without a
      // break the working-out runs straight into what was actually said, so the
      // reader cannot tell where the answer starts.
      let lastBlockKind = null
      const markBlock = kind => {
        if (lastBlockKind && lastBlockKind !== kind) push('', null)
        lastBlockKind = kind
      }
      for (const block of data.message?.content ?? []) {
        if (block?.type === 'text' && block.text?.trim()) {
          markBlock('text')
          renderAssistantMarkdownLines(block.text.trimEnd(), {
            push,
            C: pal,
            width: safeWidth,
            streaming: false,
            syntaxHighlight,
            codeBlockPrefix,
            codeBlockNumbers,
            codeBlockCounter,
            osc8,
          })
        } else if (block?.type && block.type !== 'text' && block.type !== 'reasoning' && block.type !== 'tool-call') {
          const attachmentMode = level('attachment')
          const typeLabel = cleanInline(block.type, 'attachment')
          const detail = attachmentMode === 'full'
            ? ' \u00b7 ' + clipFlat(JSON.stringify(block), Math.max(16, safeWidth - 10))
            : ''
          const pack = artPackOf(pal)
          const attPrefix = pack === 'engineering' ? '  [att] ' : (pack === 'atelier' ? '  \u25c7 ' : '  \ud83d\udcce ')
          markBlock('text')
          push(attPrefix + typeLabel + detail, pal.dim)
        } else if (block?.type === 'reasoning' && block.text?.trim()) {
          const mode = level('reasoning')
          if (mode === 'hidden') continue
          markBlock('reasoning')
          if (mode === 'full') {
            const clean = stripTerminalControls(block.text.trimEnd(), { preserveNewlines: true })
            for (const line of clean.split('\n')) push('  ' + S.reasoning + ' ' + line, pal.reasoning)
          } else {
            push('  ' + S.reasoning + ' ' + firstLine(block.text), pal.reasoning)
          }
        }
      }
      break
    }
    case 'approval/asked': {
      const data = event.data ?? {}
      const tool = cleanInline(data.toolName ?? data.tool, '工具')
      if (data.id) approvalTools.set(data.id, tool)
      const appMode = level('approval')
      if (appMode === 'hidden') break
      push('  ' + S.approval + ' ' + tool + ' 请求授权', pal.dim)
      const cleanReason = stripTerminalControls(data.reason ?? '', { preserveNewlines: true })
      const reasonLines = cleanReason.split('\n').map(line => line.trim()).filter(Boolean)
      const maxLines = appMode === 'full' ? 12 : 4
      for (const line of reasonLines.slice(0, maxLines)) {
        push('    ' + clipFlat(line, Math.max(20, safeWidth - 6)), pal.dim)
      }
      break
    }
    case 'approval/decided': {
      if (level('approval') === 'hidden') break
      const data = event.data ?? {}
      const outcome = cleanInline(data.outcome)
      const tool = data.id ? approvalTools.get(data.id) : null
      const label = outcome === 'allowed-once'
        ? '已允许（本次）'
        : outcome === 'rejected' ? '已拒绝' : outcome ? '已' + outcome : '已处理'
      push('  ' + S.approval + ' ' + (tool ? tool + ' ' : '') + label, pal.dim)
      break
    }
    case 'approval/policy': {
      if (level('approval') === 'hidden') break
      const policy = cleanInline(event.data?.policy)
      if (policy === 'ask') push('  ' + S.approval + ' 审批策略：每次询问', pal.dim)
      else if (policy === 'never') push('  ' + S.approval + ' 审批策略：从不询问', pal.dim)
      break
    }
    case 'tool/call': {
      const mode = level('toolCall')
      if (event.data?.callId && typeof event.time === 'number') state.toolStarted.set(event.data.callId, event.time)
      if (mode === 'hidden') break
      push('  ' + S.tool + '  ' + toolSummary(event.data), pal.tool)
      if (mode === 'full' && event.data?.arguments) {
        const raw = typeof event.data.arguments === 'string'
          ? event.data.arguments
          : JSON.stringify(event.data.arguments)
        const clean = stripTerminalControls(raw, { preserveNewlines: true })
        const budget = Math.max(12, safeWidth - 8)
        for (const line of clean.split('\n').slice(0, 12)) {
          push('     ' + clipTo(line, budget, { ellipsis: '\u2026' }), pal.reasoning)
        }
      }
      break
    }
    case 'tool/result': {
      const mode = level('toolResult')
      const message = event.data?.message ?? {}
      const rawText = (message.content ?? [])
        .filter(block => block?.type === 'text')
        .map(block => block.text ?? '')
        .join('\n')
      const text = stripTerminalControls(rawText, { preserveNewlines: true })
      if (!text.trim()) break
      const color = message.isError ? pal.error : pal.dim
      const startedAt = message.toolCallId ? state.toolStarted.get(message.toolCallId) : undefined
      const ms = typeof startedAt === 'number' && typeof event.time === 'number' ? event.time - startedAt : null
      const took = ms === null ? '' : '  ' + formatDuration(ms)
      const trBranch = artPackOf(pal) === 'engineering'
        ? '  \u2514 '
        : (artPackOf(pal) === 'atelier' ? '  \u2570\u2500 ' : '  \u21b3 ')
      if (mode === 'collapsed') {
        if (!state.collapsedHintShown) {
          const count = text.trimEnd().split('\n').length
          push(trBranch + count + ' 行结果已折叠（/details toolResult summary 展开）' + took, pal.dim)
          state.collapsedHintShown = true
        }
        break
      }
      state.collapsedHintShown = false
      if (mode === 'summary') {
        push(trBranch + firstLine(text) + took, color)
      } else {
        const all = text.trimEnd().split('\n')
        const shown = all.slice(0, 40)
        const budget = Math.max(20, safeWidth - 8)
        for (const line of shown) push('     ' + clipTo(line, budget, { ellipsis: '\u2026' }), color)
        if (all.length > shown.length) push('     \u2026 ' + (all.length - shown.length) + ' 行未显示', color)
      }
      break
    }
    case 'tool/ptc-dispatch': {
      if (level('toolCall') === 'hidden') break
      const data = event.data ?? {}
      const name = cleanInline(data.name ?? data.toolName, 'tool')
      if (data.isError) {
        const rawErr = typeof data.content === 'string' ? data.content : JSON.stringify(data.content ?? '')
        push('    ' + S.error + ' ' + name + ' \u00b7 ' + clipFlat(rawErr, Math.min(100, Math.max(20, safeWidth - 12))), pal.error)
      } else {
        // The arguments object is where the useful bit lives: the host sends
        // `content` as a block array, so keying off it alone rendered every
        // nested call as a bare "\u00b7 read" with no path and no pattern.
        const summary = toolSummary(data)
        const fallback = typeof data.content === 'string' ? firstLine(data.content) : ''
        const clippedFallback = fallback ? clipFlat(fallback, Math.min(70, Math.max(16, safeWidth - 12))) : ''
        const body = summary === name && clippedFallback ? name + ' \u00b7 ' + clippedFallback : summary
        push('    \u00b7 ' + body, pal.systemMuted || pal.dim)
      }
      break
    }
    case 'job/registered': {
      if (level('job') === 'hidden') break
      const kind = cleanInline(event.data?.kind, 'job')
      const label = clipFlat(event.data?.label, Math.min(70, Math.max(16, safeWidth - 14)))
      push('  ' + HOURGLASS + ' ' + kind + (label ? ' \u00b7 ' + label : ''), pal.job)
      break
    }
    case 'job/settled': {
      if (level('job') === 'hidden') break
      const kind = cleanInline(event.data?.kind, 'job')
      const label = event.data?.label ? clipFlat(event.data.label, Math.min(60, Math.max(16, safeWidth - 16))) : ''
      push('  ' + HOURGLASS + ' ' + kind + ' 完成' + (label ? ' \u00b7 ' + label : ''), pal.job)
      break
    }
    case 'turn/error':
    case 'agent/error': {
      const errorMode = level('error')
      if (errorMode === 'full') {
        const clean = stripTerminalControls(JSON.stringify(event.data ?? {}, null, 1), { preserveNewlines: true })
        const budget = Math.max(20, safeWidth - 6)
        for (const line of clean.split('\n').slice(0, 24)) {
          push('  ' + S.error + ' ' + clipTo(line, budget, { ellipsis: '\u2026' }), pal.error)
        }
      } else {
        const data = event.data ?? {}
        const message = data.message ?? data.error?.message ?? data.reason ?? data
        const text = typeof message === 'string' ? message : JSON.stringify(message)
        push('  ' + S.error + ' ' + clipFlat(text, Math.min(120, Math.max(20, safeWidth - 6))), pal.error)
      }
      break
    }
    case 'subagent/start':
      if (level('subagent') === 'inline') {
        const name = cleanInline(event.data?.name ?? event.data?.descriptor?.name, 'started')
        push('  \u2937 子代理 ' + name, pal.dim)
      }
      break
    case 'subagent/end':
      if (level('subagent') === 'inline') push('  \u2937 子代理结束', pal.dim)
      break
    case 'agent/inbox/spliced':
    case 'user/message': {
      if (classifyInboxOrUserEvent(event) !== 'user') {
        const sysMode = level('system')
        if (sysMode !== 'hidden') {
          const mode = sysMode === 'full' ? 'full' : 'collapsed'
          for (const bgLine of renderBackgroundEvent(event, { mode, width: safeWidth, palette: pal })) {
            push(bgLine, '')
          }
        }
      }
      break
    }
    default:
      break
  }
}
