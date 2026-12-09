// Process & transcript event renderers across Style 1 (rail), Style 2 (tree), and Style 3 (pill).
import { markdownLines } from './markdown.mjs'
import { cleanInline, firstLine, formatDuration } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { S, CHECK, RAIL } from '../render/symbols.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { spinGlyph } from './spin.mjs'
import { clipFlat, clipTo, padTo, visibleWidth } from './width.mjs'
import { artPackOf } from './art-pack.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent } from './background.mjs'
import {
  isFiniteNumber,
  styleStr,
  mutedStyle,
  capabilityOf,
  conciseToolAction,
  extractToolTarget,
  formatRightAlignedRow,
  buildPill,
  extractToolResultText,
  safeElapsedMs,
  pushWrappedWithPrefix,
  renderStyle1Row,
  renderStyle3Row,
  renderToolCallEvent,
  renderToolResultEvent,
  renderPtcDispatchEvent,
} from './render-tools.mjs'
import {
  renderThinkingBlock,
  renderProcessGroup,
} from './render-process-group.mjs'
import { defineLabels } from '../i18n.mjs'

// Wording for the approval, job, agent, retry and compaction rows.
const LABELS = defineLabels('renderEvents', {
  // approval rows
  allowedOnce: '已允许（本次）',
  rejected: '已拒绝',
  handled: '已处理',
  handledAs: outcome => '已' + outcome,
  toolFallback: '工具',
  askApproval: '请求授权',
  policyAsk: '审批策略：每次询问',
  policyNever: '审批策略：从不询问',
  // job / agent rows
  doneSuffix: ' 完成',
  agentPrefix: '子代理 ',
  agentEnded: '子代理结束',
  // retry / compaction rows
  retry: '接口重试',
  retryOf: (attempt, total) => '第 ' + attempt + '/' + total + ' 次',
  retryAttempt: attempt => '第 ' + attempt + ' 次',
  compacted: '上下文已自动压缩',
  commandFallback: '命令',
})

export {
  capabilityOf,
  conciseToolAction,
  extractToolTarget,
  formatRightAlignedRow,
  buildPill,
  extractToolResultText,
  renderThinkingBlock,
  renderProcessGroup,
}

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

const renderAssistantMessageEvent = (event, rc, meta) => {
  const {
    push, pal, cap, style, safeWidth, level,
    syntaxHighlight, codeBlockPrefix, codeBlockNumbers, osc8, spin,
  } = rc
  const thinkingExpanded = meta?.thinkingExpanded
  const data = event.data ?? {}
  const codeBlockCounter = { value: 0 }
  let lastBlockKind = null
  const markBlock = kind => {
    if (lastBlockKind && lastBlockKind !== kind) push('', null)
    lastBlockKind = kind
  }
  for (const block of (Array.isArray(data.message?.content) ? data.message.content : [])) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      const cleanText = stripTerminalControls(block.text, { preserveNewlines: true }).trimEnd()
      if (!cleanText.trim()) continue
      markBlock('text')
      renderAssistantMarkdownLines(cleanText, {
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
      const pack = artPackOf(pal)
      const attPrefix = pack === 'engineering' ? '  [att] ' : '  \u25c7 '
      const head = attPrefix + typeLabel
      let detail = ''
      if (attachmentMode === 'full') {
        const avail = safeWidth - visibleWidth(head) - 3
        if (avail >= 4) {
          detail = ' \u00b7 ' + clipFlat(JSON.stringify(block), avail)
        }
      }
      const line = clipTo(head + detail, safeWidth, { ellipsis: '\u2026' })
      markBlock('text')
      push(line, pal.dim)
    } else if (block?.type === 'reasoning' && typeof block.text === 'string') {
      const mode = level('reasoning')
      if (mode === 'hidden') continue
      const expanded = thinkingExpanded !== undefined ? Boolean(thinkingExpanded) : (mode === 'full')
      const durMs = isFiniteNumber(block.durationMs)
        ? block.durationMs
        : (isFiniteNumber(data.reasoningDurationMs) ? data.reasoningDurationMs : null)
      const tLines = renderThinkingBlock({
        text: block.text,
        streaming: false,
        expanded,
        durationMs: durMs,
        style,
        spin,
        width: safeWidth,
        palette: pal,
        capability: cap,
      })
      if (tLines.length === 0) continue
      markBlock('reasoning')
      for (const l of tLines) push(l, null)
    }
  }
}

const approvalOutcomeLabel = outcome => (
  outcome === 'allowed-once'
    ? LABELS.allowedOnce
    : outcome === 'rejected'
      ? LABELS.rejected
      : outcome ? LABELS.handledAs(outcome) : LABELS.handled
)

const renderApprovalAskedEvent = (event, rc, meta) => {
  const { push, pal, cap, style, safeWidth, level, approvalTools, now } = rc
  const pairedDecided = meta?.pairedDecided ?? null
  const data = event.data ?? {}
  const tool = cleanInline(data.toolName ?? data.tool, LABELS.toolFallback)
  if (data.id && approvalTools) approvalTools.set(data.id, tool)
  const appMode = level('approval')
  if (appMode === 'hidden') return

  const decided = pairedDecided ?? null
  const outcome = decided ? cleanInline(decided.data?.outcome) : ''
  const settled = Boolean(decided)
  const isRejected = outcome === 'rejected'
  const label = !settled ? LABELS.askApproval : approvalOutcomeLabel(outcome)
  const durMs = settled ? safeElapsedMs(event.time, decided.time, null) : safeElapsedMs(event.time, null, now)
  const dur = isFiniteNumber(durMs) ? formatDuration(durMs) : ''
  const icon = !settled ? S.approval : (isRejected ? S.error : CHECK)
  const role = !settled ? 'warning' : (isRejected ? 'error' : 'success')

  if (style === 1) {
    renderStyle1Row(push, pal, safeWidth, icon, role, tool + ' ' + label, 'dim', dur)
  } else if (style === 3) {
    renderStyle3Row(push, pal, cap, safeWidth, 'AUTH ' + icon, role, styleStr(pal, 'dim', tool + ' ' + label), dur)
  } else {
    const row = '  ' + styleStr(pal, role, icon) + ' ' + styleStr(pal, 'dim', tool + ' ' + label)
    push(formatRightAlignedRow(row, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
  }

  if (!settled) {
    const cleanReason = stripTerminalControls(data.reason ?? '', { preserveNewlines: true })
    const reasonLines = cleanReason.split('\n').map(line => line.trim()).filter(Boolean)
    const maxLines = appMode === 'full' ? 12 : 4
    const rail = style === 1 ? (styleStr(pal, 'border', RAIL) || RAIL) : ''
    const prefix = style === 1 ? ('  ' + rail + '   ') : '    '
    for (const line of reasonLines.slice(0, maxLines)) {
      const row = prefix + mutedStyle(pal, clipFlat(line, Math.max(16, safeWidth - visibleWidth(prefix) - 1)))
      push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
    }
  }
}

const renderErrorEvent = (event, { push, pal, cap, style, safeWidth, level }) => {
  const errorMode = level('error')
  if (errorMode === 'full') {
    const clean = stripTerminalControls(JSON.stringify(event.data ?? {}, null, 1), { preserveNewlines: true })
    const lines = clean.split('\n').slice(0, 24)
    for (let i = 0; i < lines.length; i += 1) {
      if (style === 1) {
        renderStyle1Row(push, pal, safeWidth, i === 0 ? S.error : ' ', 'error', lines[i], 'error', '')
      } else if (style === 3 && i === 0) {
        renderStyle3Row(push, pal, cap, safeWidth, 'ERR ' + S.error, 'error', styleStr(pal, 'error', lines[i]), '')
      } else if (style === 3) {
        push(clipTo('  ' + padTo('', 9) + ' ' + styleStr(pal, 'error', lines[i]), safeWidth, { ellipsis: '\u2026' }), null)
      } else {
        push(clipTo('  ' + styleStr(pal, 'error', S.error + ' ' + lines[i]), safeWidth, { ellipsis: '\u2026' }), null)
      }
    }
    return
  }

  const data = event.data ?? {}
  const message = data.message ?? data.error?.message ?? data.reason ?? data
  const text = cleanInline(typeof message === 'string' ? message : JSON.stringify(message), 'error')
  if (style === 1) {
    renderStyle1Row(push, pal, safeWidth, S.error, 'error', text, 'error', '')
  } else if (style === 3) {
    renderStyle3Row(push, pal, cap, safeWidth, 'ERR ' + S.error, 'error', styleStr(pal, 'error', text), '')
  } else {
    const row = '  ' + styleStr(pal, 'error', S.error + ' ' + text)
    push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
  }
}

function normalizeRenderContext(rawCtx) {
  const ctx = rawCtx ?? {}
  const pal = ctx.palette ?? ctx.C ?? {}
  const safeWidth = Number.isFinite(ctx.width) && ctx.width > 0 ? ctx.width : 80
  const style = normalizeProcessStyle(ctx.processStyle ?? 2)
  const cap = capabilityOf(pal, ctx.capability ?? null)
  const spin = ctx.spin ?? null
  return {
    push: ctx.push,
    pal,
    cap,
    style,
    safeWidth,
    level: ctx.level ?? (() => 'summary'),
    state: ctx.state,
    approvalTools: ctx.approvalTools,
    syntaxHighlight: ctx.syntaxHighlight ?? true,
    codeBlockPrefix: ctx.codeBlockPrefix ?? true,
    codeBlockNumbers: ctx.codeBlockNumbers ?? false,
    osc8: ctx.osc8 ?? true,
    spin,
    spinChar: spinGlyph(spin ?? 0),
    now: ctx.now ?? null,
  }
}

/**
 * Render one journal event (supports processStyle 1=rail, 2=tree, 3=pill).
 */
export function renderEvent(event, rawCtx, rawMeta = null) {
  const rc = normalizeRenderContext(rawCtx)
  const meta = rawMeta ?? rawCtx ?? {}
  const { push, pal, cap, style, safeWidth, level, approvalTools, spinChar, now } = rc
  const { pairedStart = null, pairedEnd = null } = meta

  switch (event?.type) {
    case 'assistant/message': {
      renderAssistantMessageEvent(event, rc, meta)
      break
    }

    case 'approval/asked': {
      renderApprovalAskedEvent(event, rc, meta)
      break
    }

    case 'approval/decided': {
      if (level('approval') === 'hidden') break
      const data = event.data ?? {}
      const outcome = cleanInline(data.outcome)
      const tool = data.id && approvalTools ? approvalTools.get(data.id) : null
      const label = approvalOutcomeLabel(outcome)
      const isRejected = outcome === 'rejected'
      const icon = isRejected ? S.error : CHECK
      const role = isRejected ? 'error' : 'success'
      const text = (tool ? tool + ' ' : '') + label

      if (style === 1) {
        renderStyle1Row(push, pal, safeWidth, icon, role, text, 'dim', '')
      } else if (style === 3) {
        renderStyle3Row(push, pal, cap, safeWidth, 'AUTH ' + icon, role, styleStr(pal, 'dim', text), '')
      } else {
        const row = '  ' + styleStr(pal, role, S.approval) + ' ' + styleStr(pal, 'dim', text)
        push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
      }
      break
    }

    case 'approval/policy': {
      if (level('approval') === 'hidden') break
      const policy = cleanInline(event.data?.policy)
      if (policy !== 'ask' && policy !== 'never') break
      const msg = policy === 'ask' ? LABELS.policyAsk : LABELS.policyNever
      if (style === 1) {
        renderStyle1Row(push, pal, safeWidth, S.approval, 'dim', msg, 'dim', '')
      } else if (style === 3) {
        renderStyle3Row(push, pal, cap, safeWidth, 'AUTH ' + S.approval, 'dim', styleStr(pal, 'dim', msg), '')
      } else {
        const row = '  ' + S.approval + ' ' + msg
        push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: safeWidth >= 4 ? '\u2026' : '' }), pal.dim)
      }
      break
    }

    case 'tool/call': {
      renderToolCallEvent(event, rc, meta)
      break
    }

    case 'tool/result': {
      renderToolResultEvent(event, rc)
      break
    }

    case 'tool/ptc-dispatch': {
      renderPtcDispatchEvent(event, rc)
      break
    }

    case 'job/registered': {
      if (level('job') === 'hidden') break
      const kind = cleanInline(event.data?.kind, 'job')
      const label = clipFlat(event.data?.label, Math.min(70, Math.max(16, safeWidth - 16)))
      const settled = Boolean(pairedEnd)
      const isErr = Boolean(pairedEnd?.data?.isError || pairedEnd?.data?.failed)
      const icon = settled ? (isErr ? S.error : CHECK) : spinChar
      const role = settled ? (isErr ? 'error' : 'success') : 'job'
      const durMs = settled
        ? safeElapsedMs(event.time, pairedEnd.time, null)
        : safeElapsedMs(event.time, null, now)
      const dur = isFiniteNumber(durMs) ? formatDuration(durMs) : ''
      const body = kind + (settled && !label ? LABELS.doneSuffix : '') + (label ? ' \u00b7 ' + label : '')

      if (style === 1) {
        renderStyle1Row(push, pal, safeWidth, icon, role, 'job ' + body, 'job', dur)
      } else if (style === 3) {
        renderStyle3Row(push, pal, cap, safeWidth, 'JOB ' + icon, settled && isErr ? 'error' : 'job', styleStr(pal, 'job', body), dur)
      } else {
        const row = '  ' + styleStr(pal, role, icon) + ' ' + styleStr(pal, 'job', 'job ' + body)
        push(formatRightAlignedRow(row, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
      }
      break
    }

    case 'job/settled': {
      if (level('job') === 'hidden') break
      const kind = cleanInline(event.data?.kind, 'job')
      const label = event.data?.label ? clipFlat(event.data.label, Math.min(60, Math.max(16, safeWidth - 18))) : ''
      const isErr = Boolean(event.data?.isError || event.data?.failed)
      const icon = isErr ? S.error : CHECK
      const role = isErr ? 'error' : 'success'
      const body = kind + LABELS.doneSuffix + (label ? ' \u00b7 ' + label : '')

      if (style === 1) {
        renderStyle1Row(push, pal, safeWidth, icon, role, 'job ' + body, 'job', '')
      } else if (style === 3) {
        renderStyle3Row(push, pal, cap, safeWidth, 'JOB ' + icon, isErr ? 'error' : 'job', styleStr(pal, 'job', body), '')
      } else {
        const row = '  ' + styleStr(pal, role, icon) + ' ' + styleStr(pal, 'job', body)
        push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
      }
      break
    }

    case 'turn/error':
    case 'agent/error': {
      renderErrorEvent(event, rc)
      break
    }

    case 'subagent/start': {
      const subMode = level('subagent')
      if (subMode === 'hidden') break
      const name = cleanInline(event.data?.name ?? event.data?.descriptor?.name, 'subagent')
      const task = subMode === 'inline' ? cleanInline(event.data?.task ?? event.data?.description ?? '') : ''
      const settled = Boolean(pairedEnd)
      const isErr = Boolean(pairedEnd?.data?.isError)
      const icon = settled ? (isErr ? S.error : CHECK) : spinChar
      const role = settled ? (isErr ? 'error' : 'success') : 'accent'
      const durMs = settled
        ? safeElapsedMs(event.time, pairedEnd.time, null)
        : safeElapsedMs(event.time, null, now)
      const dur = isFiniteNumber(durMs) ? formatDuration(durMs) : ''
      const body = name + (settled ? LABELS.doneSuffix : '') + (task ? ' \u00b7 ' + task : '')

      if (style === 1) {
        renderStyle1Row(push, pal, safeWidth, icon, role, 'agent ' + body, 'dim', dur)
      } else if (style === 3) {
        renderStyle3Row(push, pal, cap, safeWidth, 'AGENT ' + icon, settled && isErr ? 'error' : 'accent', styleStr(pal, 'dim', body), dur)
      } else {
        const row = '  ' + styleStr(pal, role, icon) + ' ' + styleStr(pal, 'dim', LABELS.agentPrefix + body)
        push(formatRightAlignedRow(row, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
      }
      break
    }

    case 'subagent/end': {
      const subMode = level('subagent')
      if (subMode === 'hidden') break
      const name = cleanInline(event.data?.name ?? event.data?.descriptor?.name, '')
      const isErr = Boolean(event.data?.isError)
      const icon = isErr ? S.error : CHECK
      const role = isErr ? 'error' : 'success'
      const body = (name ? name + ' ' : '') + LABELS.agentEnded

      if (style === 1) {
        renderStyle1Row(push, pal, safeWidth, icon, role, body, 'dim', '')
      } else if (style === 3) {
        renderStyle3Row(push, pal, cap, safeWidth, 'AGENT ' + icon, isErr ? 'error' : 'accent', styleStr(pal, 'dim', body), '')
      } else {
        const row = '  ' + styleStr(pal, role, icon) + ' ' + styleStr(pal, 'dim', body)
        push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
      }
      break
    }

    case 'llm/retry': {
      if (level('system') === 'hidden') break
      const data = event.data ?? {}
      const attempt = data.attempt ?? data.retryCount ?? data.count ?? data.n
      const maxAttempts = data.maxAttempts ?? data.maxRetries ?? data.limit ?? data.total
      const countText = isFiniteNumber(attempt) && isFiniteNumber(maxAttempts)
        ? LABELS.retryOf(attempt, maxAttempts)
        : (isFiniteNumber(attempt) ? LABELS.retryAttempt(attempt) : '')
      const suffix = countText ? (' \u00b7 ' + countText) : ''
      const ms = pairedStart ? safeElapsedMs(pairedStart.time, event.time, null) : null
      const dur = isFiniteNumber(ms) ? formatDuration(ms) : ''

      if (style === 1) {
        const label = styleStr(pal, 'warning', LABELS.retry) + (suffix ? mutedStyle(pal, suffix) : '')
        renderStyle1Row(push, pal, safeWidth, '\u21bb', 'warning', label, null, dur)
      } else if (style === 3) {
        const body = styleStr(pal, 'warning', LABELS.retry) + (suffix ? mutedStyle(pal, suffix) : '')
        renderStyle3Row(push, pal, cap, safeWidth, 'RETRY', 'warning', body, dur)
      } else {
        const row = '  ' + styleStr(pal, 'warning', '\u21bb ' + LABELS.retry) + (suffix ? mutedStyle(pal, suffix) : '')
        push(formatRightAlignedRow(row, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
      }
      break
    }

    case 'compaction/summary': {
      if (level('system') === 'hidden') break
      const data = event.data ?? {}
      const startTime = pairedStart?.time
      const endTime = pairedEnd?.time ?? event.time
      const ms = isFiniteNumber(startTime) && isFiniteNumber(endTime)
        ? safeElapsedMs(startTime, endTime, null)
        : null
      const dur = isFiniteNumber(ms) ? formatDuration(ms) : ''

      if (style === 1) {
        renderStyle1Row(push, pal, safeWidth, S.reasoning, 'accent', LABELS.compacted, 'reasoning', dur)
      } else if (style === 3) {
        renderStyle3Row(push, pal, cap, safeWidth, 'COMPACT', 'accent', styleStr(pal, 'reasoning', LABELS.compacted), dur)
      } else {
        const row = '  ' + styleStr(pal, 'accent', S.reasoning) + ' ' + styleStr(pal, 'reasoning', LABELS.compacted)
        push(formatRightAlignedRow(row, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
      }

      if (level('system') === 'full') {
        const rawSummary = data.summary ?? data.text ?? data.content ?? data.message?.content
        let summaryText = ''
        if (typeof rawSummary === 'string') {
          summaryText = rawSummary
        } else if (Array.isArray(rawSummary)) {
          summaryText = rawSummary
            .filter(b => b?.type === 'text' && typeof b.text === 'string')
            .map(b => b.text)
            .join('\n')
        }
        const cleanSummary = stripTerminalControls(summaryText, { preserveNewlines: true }).trim()
        if (cleanSummary) {
          const rail = style === 1 ? (styleStr(pal, 'border', RAIL) || RAIL) : ''
          const bodyPrefix = style === 1 ? ('  ' + rail + '   ') : '    '
          const out = []
          for (const sl of cleanSummary.split('\n').slice(0, 24)) {
            pushWrappedWithPrefix(out, bodyPrefix, sl, safeWidth, pal, 'reasoning')
          }
          for (const l of out) push(l, null)
        }
      }
      break
    }

    case 'command/done': {
      const data = event.data ?? {}
      const rawOut = typeof data.text === 'string'
        ? data.text
        : (typeof data.output === 'string'
          ? data.output
          : (typeof data.result === 'string'
            ? data.result
            : (typeof data.content === 'string' ? data.content : '')))
      const cleanOut = stripTerminalControls(rawOut, { preserveNewlines: true }).trim()
      if (!cleanOut) break

      const rawName = cleanInline(data.name ?? data.command ?? pairedStart?.data?.name ?? pairedStart?.data?.command ?? '', '')
      const cmdName = rawName.replace(/^\/+/u, '')
      const cmdPart = cmdName ? ('/' + cmdName) : LABELS.commandFallback
      const summary = firstLine(cleanOut)
      const ms = pairedStart ? safeElapsedMs(pairedStart.time, event.time, null) : null
      const dur = isFiniteNumber(ms) ? formatDuration(ms) : ''

      if (style === 1) {
        const body = styleStr(pal, 'info', cmdPart) + mutedStyle(pal, ' \u00b7 ' + summary)
        renderStyle1Row(push, pal, safeWidth, '\u276f', 'accent', body, null, dur)
      } else if (style === 3) {
        const body = styleStr(pal, 'info', cmdPart) + mutedStyle(pal, ' \u00b7 ' + summary)
        renderStyle3Row(push, pal, cap, safeWidth, 'CMD', 'accent', body, dur)
      } else {
        const row = '  ' + styleStr(pal, 'accent', '\u276f') + ' ' + styleStr(pal, 'info', cmdPart) + mutedStyle(pal, ' \u00b7 ' + summary)
        push(formatRightAlignedRow(row, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
      }
      break
    }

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
