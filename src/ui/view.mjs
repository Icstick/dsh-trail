// Turn session state into logical lines. One renderer, reused by the plain-text
// tail and the full-screen view so both show the same thing.
import { renderUserText } from '../render/text.mjs'
import { markdownLines } from './markdown.mjs'
import { visibleWidth } from './width.mjs'

const DEFAULT_C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  user: '\x1b[36m', assistant: '\x1b[37m', tool: '\x1b[33m',
  job: '\x1b[35m', error: '\x1b[31m', reasoning: '\x1b[90m', status: '\x1b[7m',
}

const ansi = value => (value ? '\x1b[' + value + 'm' : '')

/** A theme only lights up the roles it names; anything else keeps the default. */
function paletteOf(theme) {
  if (!theme?.values) return DEFAULT_C
  const pick = key => ansi(theme.values[key]) || DEFAULT_C[key]
  return {
    reset: DEFAULT_C.reset,
    bold: DEFAULT_C.bold,
    status: DEFAULT_C.status,
    dim: pick('dim'),
    user: pick('user'),
    assistant: pick('assistant'),
    tool: pick('tool'),
    job: pick('job'),
    error: pick('error'),
    reasoning: pick('reasoning'),
  }
}

export function buildLines(state, { width, details, theme }) {
  const C = paletteOf(theme)
  // C2: consecutive collapsed tool results share one hint.
  let collapsedHintShown = false
  // approval id -> tool name, so a decision can name what it decided.
  const approvalTools = new Map()
  const level = category => details?.[category] ?? 'summary'
  const lines = []
  const push = (text, color) => lines.push(color ? color + text + C.reset : text)
  for (const event of state.events) {
    const userText = renderUserText(event)
    if (userText) {
      // A left rule and a blank line above make the turn boundary readable at a
      // glance; without it every message runs into the previous answer.
      push('', null)
      userText.split('\n').forEach((line, index) => {
        push('\u258e ' + (index === 0 ? '\u276f ' : '  ') + line, C.user)
      })
      push('', null)
      continue
    }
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
          } else if (block?.type && block.type !== 'text' && block.type !== 'reasoning') {
            const attachmentMode = level('attachment')
            push('  \ud83d\udcce ' + block.type + (attachmentMode === 'full' ? ' · ' + firstLine(JSON.stringify(block)) : ''), C.dim)
          } else if (block?.type === 'reasoning' && block.text?.trim()) {
            const mode = level('reasoning')
            if (mode === 'hidden') continue
            if (mode === 'full') {
              for (const line of block.text.trimEnd().split('\n')) push('  ✦ ' + line, C.reasoning)
            } else {
              push('  ✦ ' + firstLine(block.text), C.reasoning)
            }
          }
        }
        break
      }
      case 'approval/asked': {
        const data = event.data ?? {}
        const tool = data.toolName ?? data.tool ?? '工具'
        if (data.id) approvalTools.set(data.id, tool)
        push('  \u2696 ' + tool + ' 请求授权', C.dim)
        // The reason is multi-line and carries the evidence id on its own line;
        // showing only the first line loses what the decision is actually about.
        const reasonLines = String(data.reason ?? '').split('\n').map(l => l.trim()).filter(Boolean)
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
        // Carry the tool through so a decision reads on its own instead of
        // needing the matching request thirty lines up to make sense.
        push('  \u2696 ' + (tool ? tool + ' ' : '') + label, C.dim)
        break
      }
      case 'approval/policy': {
        const policy = event.data?.policy ?? ''
        if (policy === 'ask') push('  \u2696 审批策略：每次询问', C.dim)
        else if (policy === 'never') push('  \u2696 审批策略：从不询问', C.dim)
        break
      }
      case 'tool/call': {
        const mode = level('toolCall')
        if (mode === 'hidden') break
        push('  ⚙ ' + toolSummary(event.data), C.tool)
        if (mode === 'full' && event.data?.arguments) {
          const raw = typeof event.data.arguments === 'string' ? event.data.arguments : JSON.stringify(event.data.arguments)
          for (const line of raw.split('\n').slice(0, 12)) push('     ' + line.slice(0, width - 8), C.reasoning)
        }
        break
      }
      case 'tool/result': {
        const mode = level('toolResult')
        const message = event.data?.message ?? {}
        const text = (message.content ?? []).filter(b => b?.type === 'text').map(b => b.text ?? '').join('\n')
        if (!text.trim()) break
        const color = message.isError ? C.error : C.dim
        if (mode === 'collapsed') {
          // C1: show that something is here, not nothing. C2: only the first of a
          // run of collapsed results gets the hint, or the screen fills with it.
          if (!collapsedHintShown) {
            const count = text.trimEnd().split('\n').length
            push('  \u21b3 ' + count + ' 行结果已折叠（/details toolResult summary 展开）', C.dim)
            collapsedHintShown = true
          }
          break
        }
        collapsedHintShown = false
        if (mode === 'summary') {
          push('  ↳ ' + firstLine(text), color)
        } else {
          const lines = text.trimEnd().split('\n')
          const shown = lines.slice(0, 40)
          for (const line of shown) push('     ' + line.slice(0, Math.max(20, width - 8)), color)
          if (lines.length > shown.length) push('     … ' + (lines.length - shown.length) + ' 行未显示', color)
        }
        break
      }
      case 'job/registered':
        push('  ⧗ ' + (event.data?.kind ?? 'job') + ' · ' + clip(event.data?.label, 70), C.job)
        break
      case 'job/settled':
        push('  ⧗ ' + (event.data?.kind ?? 'job') + ' 完成', C.job)
        break
      case 'turn/error':
      case 'agent/error': {
        const errorMode = level('error')
        if (errorMode === 'full') {
          for (const line of JSON.stringify(event.data ?? {}, null, 1).split('\n').slice(0, 24)) push('  ✖ ' + line, C.error)
        } else {
          const data = event.data ?? {}
          const message = data.message ?? data.error?.message ?? data.reason ?? data
          push('  ✖ ' + clip(typeof message === 'string' ? message : JSON.stringify(message), 120), C.error)
        }
        break
      }
      case 'subagent/start':
        if (level('subagent') === 'inline') push('  \u2937 子代理 ' + (event.data?.name ?? event.data?.descriptor?.name ?? 'started'), C.dim)
        break
      case 'subagent/end':
        if (level('subagent') === 'inline') push('  \u2937 子代理结束', C.dim)
        break
      default:
        break
    }
  }
  const streamMode = level('reasoning')
  for (const [, entry] of state.streaming ?? []) {
    if (entry.done) continue
    if (entry.text) for (const line of entry.text.split('\n')) push('  ' + line, C.assistant)
    if (entry.reasoning && streamMode !== 'hidden') {
      push('  ✦ ' + (streamMode === 'full' ? entry.reasoning.trimEnd() : firstLine(entry.reasoning)), C.reasoning)
    }
  }
  return lines
}

function firstLine(text) {
  const flat = String(text).replace(/\s+/g, ' ').trim()
  return flat.length > 100 ? flat.slice(0, 99) + '…' : flat
}

function clip(text, max) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat
}

function toolSummary(data) {
  let summary = ''
  try {
    const args = typeof data?.arguments === 'string' ? JSON.parse(data.arguments) : data?.arguments
    summary = args?.description ?? args?.command ?? args?.path ?? ''
  } catch { summary = String(data?.arguments ?? '').slice(0, 60) }
  return (data?.name ?? 'tool') + (summary ? ' · ' + clip(summary, 80) : '')
}

/** Command list shown above the input line; at most eight rows. */
export function completionLines(ui, color) {
  const list = ui.completions ?? []
  if (list.length === 0) return []
  return list.slice(0, 8).map((item, index) => {
    const cursor = index === ui.completionIndex ? '\u25b8 ' : '  '
    const name = item.text.padEnd(22)
    return '  ' + cursor + name + item.description
  })
}

/** Popup area: an explicit panel if one is open, otherwise command completion. */
export function popupLines(ui) {
  if (ui.popupOverride?.length > 0) return ui.popupOverride
  return completionLines(ui)
}

/**
 * Three zones, like the TUIs people compare us to: identity on the left, running
 * state on the right, note appended. With a width the two sides are pushed apart;
 * without one it degrades to a single joined line.
 */
export function statusBar(state, extra, width = 0) {
  const left = []
  const right = []
  left.push(extra.connected ? '\u25cf 已连接' : '\u25cb 断开')
  left.push(String(state.header?.id ?? '').replace('session-', '').slice(0, 8))
  left.push(state.events.length + ' 条')
  const selection = state.projections?.modelSelection
  const model = selection?.next ?? selection?.lastUsed
  if (model?.model) left.push(model.model)
  if (state.header?.agentPreset) left.push(state.header.agentPreset)

  const pressure = state.projections?.contextPressure
  if (pressure?.contextWindow) {
    const percent = Math.round((pressure.projectedTokens / pressure.contextWindow) * 100)
    right.push('ctx ' + percent + '%')
  }
  if (extra.queueSize > 0) right.push('队列 ' + extra.queueSize)
  if (state.hasMore) right.push('更多历史')
  if (extra.running) right.push('\u27f3 运行中')
  if (extra.note) right.push(extra.note)

  let leftText = left.join(' · ')
  const rightText = right.join(' · ')
  if (!width) return leftText + ' · ' + rightText
  // The right zone carries running state, so it always survives; the identity on
  // the left gives way when the terminal is narrow.
  const room = Math.max(4, width - visibleWidth(rightText) - 2)
  while (leftText.length > 0 && visibleWidth(leftText) > room) leftText = leftText.slice(0, -1)
  const gap = Math.max(1, width - visibleWidth(leftText) - visibleWidth(rightText))
  return leftText + ' '.repeat(gap) + rightText
}
