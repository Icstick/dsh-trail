// One function per event kind. The caller owns the line buffer and the running
// state (collapsed hint, approval id map); this module only decides what an
// event looks like.
import { markdownLines } from './markdown.mjs'
import { firstLine, clip, toolSummary, formatDuration } from '../render/text-utils.mjs'
import { S } from '../render/symbols.mjs'

/**
 * @param event one journal event
 * @param ctx { push, C, level, width, state, approvalTools }
 *   state.collapsedHintShown is read and written: a run of collapsed results
 *   shares one hint, so the flag has to survive between events.
 */
export function renderEvent(event, ctx) {
  const { push, C, level, width, state, approvalTools } = ctx
  switch (event.type) {
    case 'assistant/message': {
      const data = event.data ?? {}
      for (const block of data.message?.content ?? []) {
        if (block?.type === 'text' && block.text?.trim()) {
          for (const item of markdownLines(block.text.trimEnd())) {
            if (item.kind === 'heading') push('  ' + item.line, C.bold + C.assistant)
            else if (item.kind === 'code') push('  ' + item.line, C.reasoning)
            else push('  ' + item.line, C.assistant)
          }
        } else if (block?.type && block.type !== 'text' && block.type !== 'reasoning' && block.type !== 'tool-call') {
          // tool-call blocks used to print as "📎 tool-call" and then again as the
          // ⚙ line below: one call, two rows, the first one meaningless.
          const attachmentMode = level('attachment')
          push('  \ud83d\udcce ' + block.type + (attachmentMode === 'full' ? ' · ' + firstLine(JSON.stringify(block)) : ''), C.dim)
        } else if (block?.type === 'reasoning' && block.text?.trim()) {
          const mode = level('reasoning')
          if (mode === 'hidden') continue
          if (mode === 'full') {
            for (const line of block.text.trimEnd().split('\n')) push('  ' + S.reasoning + ' ' + line, C.reasoning)
          } else {
            push('  ' + S.reasoning + ' ' + firstLine(block.text), C.reasoning)
          }
        }
      }
      break
    }
    case 'approval/asked': {
      const data = event.data ?? {}
      const tool = data.toolName ?? data.tool ?? '工具'
      if (data.id) approvalTools.set(data.id, tool)
      push('  ' + S.approval + ' ' + tool + ' 请求授权', C.dim)
      // The reason is multi-line and carries the evidence id on its own line;
      // showing only the first line loses what the decision is actually about.
      const reasonLines = String(data.reason ?? '').split('\n').map(line => line.trim()).filter(Boolean)
      for (const line of reasonLines.slice(0, 4)) push('    ' + line.slice(0, 96), C.dim)
      break
    }
    case 'approval/decided': {
      const data = event.data ?? {}
      const outcome = data.outcome ?? ''
      const tool = data.id ? approvalTools.get(data.id) : null
      const label = outcome === 'allowed-once'
        ? '已允许（本次）'
        : outcome === 'rejected' ? '已拒绝' : outcome ? '已' + outcome : '已处理'
      push('  ' + S.approval + ' ' + (tool ? tool + ' ' : '') + label, C.dim)
      break
    }
    case 'approval/policy': {
      const policy = event.data?.policy ?? ''
      if (policy === 'ask') push('  ' + S.approval + ' 审批策略：每次询问', C.dim)
      else if (policy === 'never') push('  ' + S.approval + ' 审批策略：从不询问', C.dim)
      break
    }
    case 'tool/call': {
      const mode = level('toolCall')
      // Remember when it started so the result can report how long it took.
      if (event.data?.callId && typeof event.time === 'number') state.toolStarted.set(event.data.callId, event.time)
      if (mode === 'hidden') break
      push('  ' + S.tool + ' ' + toolSummary(event.data), C.tool)
      if (mode === 'full' && event.data?.arguments) {
        const raw = typeof event.data.arguments === 'string' ? event.data.arguments : JSON.stringify(event.data.arguments)
        for (const line of raw.split('\n').slice(0, 12)) push('     ' + line.slice(0, Math.max(12, width - 8)), C.reasoning)
      }
      break
    }
    case 'tool/result': {
      const mode = level('toolResult')
      const message = event.data?.message ?? {}
      const text = (message.content ?? []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')
      if (!text.trim()) break
      const color = message.isError ? C.error : C.dim
      // Wall time from the matching tool/call, when both timestamps are known.
      const startedAt = message.toolCallId ? state.toolStarted.get(message.toolCallId) : undefined
      const ms = typeof startedAt === 'number' && typeof event.time === 'number' ? event.time - startedAt : null
      const took = ms === null ? '' : '  ' + formatDuration(ms)
      if (mode === 'collapsed') {
        // Show that something is here rather than nothing, and only the first of
        // a run of collapsed results gets the hint or the screen fills with it.
        if (!state.collapsedHintShown) {
          const count = text.trimEnd().split('\n').length
          push('  \u21b3 ' + count + ' 行结果已折叠（/details toolResult summary 展开）' + took, C.dim)
          state.collapsedHintShown = true
        }
        break
      }
      state.collapsedHintShown = false
      if (mode === 'summary') {
        push('  \u21b3 ' + firstLine(text) + took, color)
      } else {
        const all = text.trimEnd().split('\n')
        const shown = all.slice(0, 40)
        for (const line of shown) push('     ' + line.slice(0, Math.max(20, width - 8)), color)
        if (all.length > shown.length) push('     \u2026 ' + (all.length - shown.length) + ' 行未显示', color)
      }
      break
    }
    case 'tool/ptc-dispatch': {
      // The inner calls of a run_code turn: without these the transcript shows
      // "run_code" and nothing about what it actually ran.
      if (level('toolCall') === 'hidden') break
      const data = event.data ?? {}
      const name = data.name ?? data.toolName ?? 'tool'
      if (data.isError) {
        push('    ' + S.error + ' ' + name + ' · ' + clip(JSON.stringify(data.content ?? ''), 100), C.error)
      } else {
        const hint = typeof data.content === 'string' ? firstLine(data.content) : ''
        push('    \u00b7 ' + name + (hint ? ' · ' + clip(hint, 70) : ''), C.dim)
      }
      break
    }
    case 'job/registered':
      push('  \u29d7 ' + (event.data?.kind ?? 'job') + ' · ' + clip(event.data?.label, 70), C.job)
      break
    case 'job/settled':
      // The label is what makes this line answerable: "pwsh 完成" without it does
      // not say which of three running jobs just finished.
      push('  \u29d7 ' + (event.data?.kind ?? 'job') + ' 完成' + (event.data?.label ? ' · ' + clip(event.data.label, 60) : ''), C.job)
      break
    case 'turn/error':
    case 'agent/error': {
      const errorMode = level('error')
      if (errorMode === 'full') {
        for (const line of JSON.stringify(event.data ?? {}, null, 1).split('\n').slice(0, 24)) push('  ' + S.error + ' ' + line, C.error)
      } else {
        const data = event.data ?? {}
        const message = data.message ?? data.error?.message ?? data.reason ?? data
        push('  ' + S.error + ' ' + clip(typeof message === 'string' ? message : JSON.stringify(message), 120), C.error)
      }
      break
    }
    case 'subagent/start':
      if (level('subagent') === 'inline') {
        push('  \u2937 子代理 ' + (event.data?.name ?? event.data?.descriptor?.name ?? 'started'), C.dim)
      }
      break
    case 'subagent/end':
      if (level('subagent') === 'inline') push('  \u2937 子代理结束', C.dim)
      break
    default:
      break
  }
}