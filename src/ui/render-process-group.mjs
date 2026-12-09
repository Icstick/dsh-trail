// Thinking/reasoning blocks and Style 2 aggregated process group rendering.
import { cleanInline, firstLine, formatDuration } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import {
  S,
  CHECK,
  RAIL,
  THIN_RAIL,
  CARET_OPEN,
  CARET_CLOSED,
  TREE_BRANCH,
  TREE_LAST,
} from '../render/symbols.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { defineLabels } from '../i18n.mjs'
import { spinGlyph } from './spin.mjs'
import { clipFlat, clipTo, padTo, visibleWidth } from './width.mjs'
import { renderInlineEditDiff } from './diff.mjs'
import {
  isFiniteNumber,
  styleStr,
  mutedStyle,
  capabilityOf,
  conciseToolAction,
  extractToolTarget,
  formatRightAlignedRow,
  formatDiffDelta,
  buildPill,
  safeElapsedMs,
  pushWrappedWithPrefix,
  pushToolArgumentLines,
  pushToolResultBody,
} from './render-tools.mjs'

// Wording for the thinking block and the aggregated process group.
const LABELS = defineLabels('renderProcessGroup', {
  // thinking block
  collapse: '收起',
  rowUnit: ' 行',
  reasoningTag: ' 推理 \u00b7 ',
  thinkingRunning: ' 思考中\u2026',
  thinkingDone: ' 思考完成',
  // process-group header
  groupDone: '工具链已完成',
  groupAwaitingApproval: '等待工具授权',
  groupRunning: '正在执行工具链',
  groupErrored: '工具链执行异常',
  stepCount: total => '(' + total + ' 步)',
  stepCountWithErrors: (total, failed) => '(' + total + ' 步 \u00b7 ' + failed + ' 失败)',
  stepDone: n => n + ' 已完成',
  stepRunning: n => n + ' 进行中',
  stepAwaitingApproval: n => n + ' 待审批',
  stepFailed: n => n + ' 失败',
  // step rows
  detachedSuffix: ' \u00b7 转后台',
  detachedOnly: '转后台',
  doneSuffix: ' 完成',
  toolFallback: '工具',
  askApproval: '请求授权',
  handled: '已处理',
})

const renderThinkingStyle1 = ({ allLines, lineCount, summary, dur, expanded, safeWidth, pal }) => {
  const out = []
  const rail = styleStr(pal, 'border', RAIL) || RAIL
  const countLabel = lineCount > 1 ? ' (' + (expanded ? LABELS.collapse : lineCount + LABELS.rowUnit) + ')' : ''
  const right = dur ? mutedStyle(pal, dur) : ''
  const rightBudget = right ? visibleWidth(right) + 2 : 0
  const prefixPlainW = visibleWidth('  ' + RAIL + ' ' + S.reasoning + LABELS.reasoningTag)
  const summaryBudget = Math.max(8, safeWidth - prefixPlainW - visibleWidth(countLabel) - rightBudget)
  const clippedSummary = clipFlat(summary, summaryBudget)
  const left = '  ' + rail + ' ' + styleStr(pal, 'reasoning', S.reasoning + LABELS.reasoningTag + clippedSummary + countLabel)
  out.push(formatRightAlignedRow(left, right, safeWidth))
  if (expanded) {
    const bodyPrefix = '  ' + rail + '   '
    for (const rawLine of allLines) {
      pushWrappedWithPrefix(out, bodyPrefix, rawLine, safeWidth, pal, 'reasoning')
    }
  }
  return out
}

const renderThinkingStyle3 = ({ allLines, lineCount, summary, dur, streaming, expanded, safeWidth, pal, cap }) => {
  const out = []
  const pill = buildPill('THINK', streaming ? 'accent' : 'reasoning', pal, cap)
  const caret = expanded ? CARET_OPEN : CARET_CLOSED
  const left = '  ' + padTo(pill, 9) + ' ' + styleStr(pal, 'reasoning', caret + ' ' + summary)
  const rightText = dur ? (lineCount + 'L \u00b7 ' + dur) : (lineCount + 'L')
  const right = mutedStyle(pal, rightText)
  out.push(formatRightAlignedRow(left, right, safeWidth))
  if (expanded) {
    const railRole = pal.accent ? 'accent' : 'reasoning'
    const bodyPrefix = '  ' + styleStr(pal, railRole, RAIL) + ' '
    for (const rawLine of allLines) {
      pushWrappedWithPrefix(out, bodyPrefix, rawLine, safeWidth, pal, 'reasoning')
    }
  }
  return out
}

const renderThinkingStyle2 = ({ allLines, lineCount, summary, dur, streaming, expanded, spinChar, safeWidth, pal }) => {
  const out = []
  const caret = expanded ? CARET_OPEN : CARET_CLOSED
  const statusText = streaming
    ? (spinChar + ' ' + S.reasoning + LABELS.thinkingRunning)
    : (S.reasoning + LABELS.thinkingDone)
  const statusRole = streaming
    ? 'accent'
    : (pal.codeHeader ? 'codeHeader' : (pal.info ? 'info' : 'reasoning'))
  const sepRole = pal.border ? 'border' : 'dim'
  const left = '  '
    + styleStr(pal, 'dim', caret)
    + ' '
    + styleStr(pal, statusRole, statusText)
    + styleStr(pal, sepRole, ' \u00b7 ')
    + styleStr(pal, 'reasoning', summary)
  const rightText = (dur ? dur + ' \u00b7 ' : '') + lineCount + LABELS.rowUnit
  const right = mutedStyle(pal, rightText)
  out.push(formatRightAlignedRow(left, right, safeWidth))
  if (expanded) {
    const thinRail = styleStr(pal, 'border', THIN_RAIL) || THIN_RAIL
    const bodyPrefix = '    ' + thinRail + ' '
    for (const rawLine of allLines) {
      pushWrappedWithPrefix(out, bodyPrefix, rawLine, safeWidth, pal, 'reasoning')
    }
  }
  return out
}

/**
 * Render a thinking/reasoning block in Style 1 (rail), Style 2 (tree), or Style 3 (pill).
 */
export function renderThinkingBlock({
  text,
  streaming = false,
  expanded = false,
  durationMs = null,
  style = 2,
  spin = null,
  width = 80,
  palette = null,
  capability = null,
} = {}) {
  if (typeof text !== 'string') return []
  const clean = stripTerminalControls(text, { preserveNewlines: true }).trimEnd()
  if (!clean.trim()) return []

  const pal = palette ?? {}
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 80
  const s = normalizeProcessStyle(style)
  const cap = capabilityOf(pal, capability)
  const allLines = clean.split('\n')
  const lineCount = allLines.length
  const summary = firstLine(clean)
  const dur = isFiniteNumber(durationMs) ? formatDuration(durationMs) : ''
  const spinChar = spinGlyph(spin ?? 0)

  if (s === 1) {
    return renderThinkingStyle1({ allLines, lineCount, summary, dur, expanded, safeWidth, pal })
  }
  if (s === 3) {
    return renderThinkingStyle3({ allLines, lineCount, summary, dur, streaming, expanded, safeWidth, pal, cap })
  }
  return renderThinkingStyle2({ allLines, lineCount, summary, dur, streaming, expanded, spinChar, safeWidth, pal })
}

const summarizeProcessSteps = (visibleSteps, group, now) => {
  let doneCount = 0
  let runningCount = 0
  let errorCount = 0
  let approvalCount = 0
  for (const step of visibleSteps) {
    if (step.status === 'running') runningCount += 1
    else if (step.status === 'approval') approvalCount += 1
    else if (step.status === 'error') errorCount += 1
    else doneCount += 1
  }
  const hasPending = runningCount > 0 || approvalCount > 0

  let groupMs = isFiniteNumber(group?.durationMs) ? group.durationMs : null
  if (groupMs === null) {
    let minStart = null
    let maxEnd = null
    let sumDur = 0
    let hasDur = false
    for (const step of visibleSteps) {
      if (isFiniteNumber(step.startedAt)) {
        minStart = minStart === null ? step.startedAt : Math.min(minStart, step.startedAt)
      }
      if (isFiniteNumber(step.endedAt)) {
        maxEnd = maxEnd === null ? step.endedAt : Math.max(maxEnd, step.endedAt)
      }
      if (isFiniteNumber(step.durationMs)) {
        sumDur += step.durationMs
        hasDur = true
      }
    }
    if (hasPending) {
      groupMs = safeElapsedMs(minStart, null, now)
    } else if (minStart !== null && maxEnd !== null) {
      groupMs = Math.max(0, maxEnd - minStart)
    } else if (hasDur) {
      groupMs = sumDur
    }
  }
  return {
    total: visibleSteps.length,
    doneCount,
    runningCount,
    errorCount,
    approvalCount,
    hasPending,
    groupElapsed: isFiniteNumber(groupMs) ? formatDuration(groupMs) : '',
  }
}

const formatProcessGroupHeader = (summary, collapsed, spinChar, safeWidth, pal) => {
  const { total, doneCount, runningCount, errorCount, approvalCount, hasPending, groupElapsed } = summary
  let headIcon = CHECK
  let headCol = 'success'
  let headTitle = LABELS.groupDone
  if (approvalCount > 0) {
    headIcon = S.approval
    headCol = 'warning'
    headTitle = LABELS.groupAwaitingApproval
  } else if (runningCount > 0) {
    headIcon = spinChar
    headCol = 'accent'
    headTitle = LABELS.groupRunning
  } else if (errorCount > 0) {
    headIcon = S.error
    headCol = 'error'
    headTitle = LABELS.groupErrored
  }

  let countLabel
  if (collapsed) {
    countLabel = errorCount > 0
      ? LABELS.stepCountWithErrors(total, errorCount)
      : LABELS.stepCount(total)
  } else if (runningCount > 0 || approvalCount > 0 || errorCount > 0) {
    const parts = []
    if (doneCount > 0) parts.push(LABELS.stepDone(doneCount))
    if (runningCount > 0) parts.push(LABELS.stepRunning(runningCount))
    if (approvalCount > 0) parts.push(LABELS.stepAwaitingApproval(approvalCount))
    if (errorCount > 0) parts.push(LABELS.stepFailed(errorCount))
    countLabel = '(' + parts.join(' \u00b7 ') + ')'
  } else {
    countLabel = LABELS.stepCount(total)
  }

  const caret = collapsed ? CARET_CLOSED : CARET_OPEN
  const titleRole = hasPending ? 'accent' : (errorCount > 0 ? 'error' : 'reasoning')
  const countRole = hasPending
    ? 'accent'
    : (errorCount > 0 ? 'error' : (pal.systemMuted ? 'systemMuted' : 'dim'))
  const leftHead = '  '
    + styleStr(pal, 'dim', caret)
    + ' '
    + styleStr(pal, headCol, headIcon)
    + ' '
    + styleStr(pal, titleRole, headTitle)
    + ' '
    + styleStr(pal, countRole, countLabel)
  const rightHead = groupElapsed ? mutedStyle(pal, groupElapsed) : ''
  return formatRightAlignedRow(leftHead, rightHead, safeWidth)
}

const formatStepRow = (step, branch, spinChar, safeWidth, pal, now) => {
  const stIcon = step.status === 'running'
    ? spinChar
    : step.status === 'error'
      ? S.error
      : step.status === 'approval'
        ? S.approval
        : step.status === 'detached'
          ? '\u21b3'
          : CHECK
  const stCol = step.status === 'running'
    ? 'accent'
    : step.status === 'error'
      ? 'error'
      : step.status === 'approval'
        ? 'warning'
        : step.status === 'detached'
          ? 'job'
          : 'success'

  let verb = ''
  let verbCol = 'tool'
  let target = ''
  if (step.kind === 'tool') {
    verb = step.verb || conciseToolAction(step.name)
    target = step.target ?? extractToolTarget(step.data)
  } else if (step.kind === 'ptc') {
    verb = 'ptc'
    verbCol = 'accent'
    const baseTarget = step.target || cleanInline(step.name, 'tool')
    target = step.status === 'detached' ? (baseTarget + LABELS.detachedSuffix) : baseTarget
  } else if (step.kind === 'job') {
    verb = 'job'
    verbCol = 'job'
    const baseTarget = cleanInline(step.kindName, 'job')
      + (step.status === 'done' && !step.label ? LABELS.doneSuffix : '')
      + (step.label ? ' \u00b7 ' + step.label : '')
    target = step.status === 'detached' ? (baseTarget + LABELS.detachedSuffix) : baseTarget
  } else if (step.kind === 'subagent') {
    verb = 'subagent'
    verbCol = 'accent'
    target = cleanInline(step.name, 'subagent') + (step.status === 'done' ? LABELS.doneSuffix : '')
  } else if (step.kind === 'approval') {
    verb = 'approval'
    verbCol = 'warning'
    const toolLabel = cleanInline(step.toolName, LABELS.toolFallback)
    const stText = step.status === 'approval' ? LABELS.askApproval : (step.outcomeLabel || LABELS.handled)
    target = toolLabel + ' ' + stText
  }

  const diffDelta = formatDiffDelta(step.diffSummary, pal)
  const stepMs = isFiniteNumber(step.durationMs)
    ? step.durationMs
    : (step.status === 'running' ? safeElapsedMs(step.startedAt, null, now) : null)
  const stepDur = isFiniteNumber(stepMs) ? formatDuration(stepMs) : ''

  const leftRow = '  '
    + (styleStr(pal, 'border', branch) || branch)
    + ' '
    + styleStr(pal, stCol, stIcon)
    + ' '
    + styleStr(pal, verbCol, verb)
    + (target ? ' ' + mutedStyle(pal, target) : '')
    + (diffDelta ? ' ' + diffDelta : '')
  const rightRow = stepDur ? mutedStyle(pal, stepDur) : ''
  return formatRightAlignedRow(leftRow, rightRow, safeWidth)
}

const renderPtcChildren = (lines, children, contPrefix, safeWidth, pal) => {
  for (let j = 0; j < children.length; j += 1) {
    const child = children[j]
    const cLast = j === children.length - 1
    const cBranch = cLast ? TREE_LAST : TREE_BRANCH
    const cIcon = child.detached ? '\u21b3' : (child.isError ? S.error : CHECK)
    const cCol = child.detached ? 'job' : (child.isError ? 'error' : 'success')
    const cVerb = conciseToolAction(child.name)
    const cBaseTarget = child.target ?? ''
    const cTarget = child.detached
      ? (cBaseTarget ? cBaseTarget + LABELS.detachedSuffix : LABELS.detachedOnly)
      : cBaseTarget
    const cRow = contPrefix
      + (styleStr(pal, 'border', cBranch) || cBranch)
      + ' '
      + styleStr(pal, cCol, cIcon)
      + ' '
      + styleStr(pal, 'tool', cVerb)
      + (cTarget ? ' ' + mutedStyle(pal, cTarget) : '')
    lines.push(visibleWidth(cRow) <= safeWidth ? cRow : clipTo(cRow, safeWidth, { ellipsis: '\u2026' }))
  }
}

const renderProcessStep = (lines, step, isLast, modes, { borderRail, spinChar, safeWidth, pal, now }) => {
  const { callMode, resultMode, approvalMode, subagentMode } = modes
  const branch = isLast ? TREE_LAST : TREE_BRANCH
  const contPrefix = '  ' + (isLast ? '   ' : borderRail + '  ')
  const pushLine = line => lines.push(line)

  lines.push(formatStepRow(step, branch, spinChar, safeWidth, pal, now))

  // Nested PTC dispatches under run_code/ptc parent step
  if (Array.isArray(step.ptcChildren) && step.ptcChildren.length > 0) {
    renderPtcChildren(lines, step.ptcChildren, contPrefix, safeWidth, pal)
  }

  // F13: Inline simplified red/green edit diff preview (automatically [] when width <= 80)
  if (step.diffSummary) {
    const diffLines = renderInlineEditDiff(step.diffSummary, {
      width: safeWidth,
      palette: pal,
      indent: contPrefix,
    })
    for (const dl of diffLines) lines.push(dl)
  }

  // Expanded arguments when toolCall === 'full'
  if (step.kind === 'tool' && callMode === 'full' && step.data?.arguments && !step.diffSummary) {
    pushToolArgumentLines(pushLine, contPrefix, step.data.arguments, 8, safeWidth, pal)
  }

  // Expanded result body when toolResult === 'summary' | 'full' (NO /details hint spam)
  if (step.kind === 'tool' && step.resultText && step.resultText.trim()) {
    pushToolResultBody(pushLine, contPrefix, step.resultText, resultMode, safeWidth, pal, step.isError ? 'error' : 'dim')
  }

  // Pending approval reason lines
  if (step.kind === 'approval' && step.status === 'approval' && step.reason) {
    const cleanReason = stripTerminalControls(step.reason, { preserveNewlines: true })
    const reasonLines = cleanReason.split('\n').map(l => l.trim()).filter(Boolean)
    const maxR = approvalMode === 'full' ? 12 : 4
    for (const rl of reasonLines.slice(0, maxR)) {
      const row = contPrefix + mutedStyle(pal, rl)
      lines.push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }))
    }
  }

  // Subagent inline task detail
  if (step.kind === 'subagent' && subagentMode === 'inline' && step.task) {
    const row = contPrefix + mutedStyle(pal, step.task)
    lines.push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }))
  }
}

/**
 * Render a Style 2 (tree) aggregated process group (header + optional child branches + inline diff).
 */
export function renderProcessGroup(group, ctx = {}) {
  const {
    palette,
    C,
    level = () => 'summary',
    width = 80,
    spin = null,
    now = null,
    collapsed = false,
  } = ctx
  const pal = palette ?? C ?? {}
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 80
  const spinChar = spinGlyph(spin ?? 0)
  const rawSteps = Array.isArray(group?.steps) ? group.steps : []

  const visibleSteps = rawSteps.filter(step => {
    if (!step) return false
    if (step.kind === 'tool' || step.kind === 'ptc') return level('toolCall') !== 'hidden'
    if (step.kind === 'job') return level('job') !== 'hidden'
    if (step.kind === 'approval') return level('approval') !== 'hidden'
    if (step.kind === 'subagent') return level('subagent') !== 'hidden'
    return true
  })
  if (visibleSteps.length === 0) return []

  const summary = summarizeProcessSteps(visibleSteps, group, now)
  const lines = [formatProcessGroupHeader(summary, collapsed, spinChar, safeWidth, pal)]
  if (collapsed) return lines

  const modes = {
    callMode: level('toolCall'),
    resultMode: level('toolResult'),
    approvalMode: level('approval'),
    subagentMode: level('subagent'),
  }
  const borderRail = styleStr(pal, 'border', THIN_RAIL) || THIN_RAIL
  for (let i = 0; i < visibleSteps.length; i += 1) {
    renderProcessStep(lines, visibleSteps[i], i === visibleSteps.length - 1, modes, {
      borderRail,
      spinChar,
      safeWidth,
      pal,
      now,
    })
  }
  return lines
}
