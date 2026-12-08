// Process & transcript event renderers across Style 1 (rail), Style 2 (tree), and Style 3 (pill).
import { markdownLines } from './markdown.mjs'
import { cleanInline, firstLine, toolSummary, formatDuration } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import {
  S,
  HOURGLASS,
  CHECK,
  RAIL,
  THIN_RAIL,
  CARET_OPEN,
  CARET_CLOSED,
  TREE_BRANCH,
  TREE_LAST,
} from '../render/symbols.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { spinGlyph } from './spin.mjs'
import { clipFlat, clipTo, padTo, visibleWidth, wrap } from './width.mjs'
import { artPackOf } from './art-pack.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent } from './background.mjs'
import { extractEditDiffSummary, renderInlineEditDiff } from './diff.mjs'

// User-facing wording for tool, process-group, job, subagent and approval event lines.
const LABELS = Object.freeze({
  // thinking block and the process-group header
  collapsed: '收起',
  linesSuffix: ' 行',
  reasoning: ' 推理 \u00b7 ',
  thinking: ' 思考中\u2026',
  thinkingDone: ' 思考完成',
  chainDone: '工具链已完成',
  chainAwaiting: '等待工具授权',
  chainRunning: '正在执行工具链',
  chainFailed: '工具链执行异常',
  // process-group step counters
  stepsCount: n => '(' + n + ' 步)',
  stepsFailed: (n, failed) => '(' + n + ' 步 \u00b7 ' + failed + ' 失败)',
  partDone: ' 已完成',
  partRunning: ' 进行中',
  partApproval: ' 待审批',
  partFailed: ' 失败',
  // tool, job and subagent step rows
  doneSuffix: ' 完成',
  detached: '转后台',
  detachedSuffix: ' \u00b7 转后台',
  toolFallback: '工具',
  // approval rows
  requestAuth: '请求授权',
  allowedOnce: '已允许（本次）',
  rejected: '已拒绝',
  donePrefix: '已',
  handled: '已处理',
  policyAsk: '审批策略：每次询问',
  policyNever: '审批策略：从不询问',
  // truncated result bodies
  hiddenLines: n => '\u2026 ' + n + ' 行未显示',
  // jobs, subagents, retries, compaction and command echoes
  agentPrefix: '子代理 ',
  subagentEnd: '子代理结束',
  retryCount: (n, max) => '第 ' + n + '/' + max + ' 次',
  retryCountOnce: n => '第 ' + n + ' 次',
  retry: '接口重试',
  contextCompacted: '上下文已自动压缩',
  commandFallback: '命令',
})

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

const styleStr = (pal, role, text) => {
  if (!text) return ''
  if (!pal?.reset || !role || !pal[role]) return text
  return pal[role] + text + pal.reset
}

const mutedStyle = (pal, text) => {
  if (!text) return ''
  if (!pal?.reset) return text
  const col = pal.systemMuted || pal.dim || ''
  return col ? col + text + pal.reset : text
}

/**
 * Detect effective terminal color capability from explicit flag or palette tokens.
 */
export function capabilityOf(pal, explicitCap = null) {
  if (explicitCap === 'none' || explicitCap === 'basic16' || explicitCap === 'ansi256' || explicitCap === 'truecolor') {
    return explicitCap
  }
  if (!pal || !pal.reset) return 'none'
  const probes = [
    pal.accent, pal.tool, pal.success, pal.error,
    pal.job, pal.info, pal.reasoning, pal.statusBg, pal.codeSurface,
  ]
  for (const val of probes) {
    if (typeof val !== 'string') continue
    if (val.includes('38;2;') || val.includes('48;2;')) return 'truecolor'
  }
  for (const val of probes) {
    if (typeof val !== 'string') continue
    if (val.includes('38;5;') || val.includes('48;5;')) return 'ansi256'
  }
  return 'basic16'
}

const TOOL_VERB_ALIASES = new Map([
  ['read', 'read'],
  ['read_file', 'read'],
  ['view_file', 'read'],
  ['cat', 'read'],
  ['read_resource', 'read'],
  ['edit', 'edit'],
  ['edit_file', 'edit'],
  ['replace_file_content', 'edit'],
  ['multi_replace_file_content', 'edit'],
  ['str_replace', 'edit'],
  ['str_replace_editor', 'edit'],
  ['write', 'edit'],
  ['write_file', 'edit'],
  ['write_to_file', 'edit'],
  ['create_file', 'edit'],
  ['patch', 'edit'],
  ['apply_patch', 'edit'],
  ['bash', 'bash'],
  ['sh', 'bash'],
  ['pwsh', 'bash'],
  ['powershell', 'bash'],
  ['run_command', 'bash'],
  ['exec', 'bash'],
  ['shell', 'bash'],
  ['terminal', 'bash'],
  ['run_code', 'ptc'],
  ['ptc', 'ptc'],
  ['ptc_dispatch', 'ptc'],
  ['grep', 'grep'],
  ['grep_search', 'grep'],
  ['ripgrep', 'grep'],
  ['rg', 'grep'],
  ['glob', 'glob'],
  ['find_by_name', 'glob'],
  ['find_files', 'glob'],
  ['list_dir', 'glob'],
  ['search_web', 'web'],
  ['web_search', 'web'],
  ['fetch', 'web'],
  ['read_url_content', 'web'],
])

/**
 * Concise verb for a tool name (used in Style 2 branches and Style 3 pills).
 */
export function conciseToolAction(name) {
  const clean = cleanInline(name, 'tool')
  const lower = clean.toLowerCase()
  if (TOOL_VERB_ALIASES.has(lower)) return TOOL_VERB_ALIASES.get(lower)
  const parts = lower.split(/(?:__|::|\.|\/)/u)
  const base = parts[parts.length - 1] || lower
  if (TOOL_VERB_ALIASES.has(base)) return TOOL_VERB_ALIASES.get(base)
  return clipFlat(base || clean, 14) || 'tool'
}

const parseArgs = raw => {
  if (!raw) return null
  if (typeof raw === 'object') return raw
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * Extract the primary human-readable target/argument from tool/call or ptc data.
 */
export function extractToolTarget(data) {
  const raw = data?.arguments ?? data?.input
  const args = parseArgs(raw)
  if (args) {
    const candidates = [
      args.file_path,
      args.path,
      args.TargetFile,
      args.AbsolutePath,
      args.command,
      args.cmd,
      args.CommandLine,
      args.pattern,
      args.query,
      args.description,
      args.url,
    ]
    for (const c of candidates) {
      if (c === null || c === undefined) continue
      const clipped = clipFlat(String(c), 80)
      if (clipped) return clipped
    }
    return ''
  }
  if (typeof raw === 'string') return clipFlat(raw, 60)
  return ''
}

/**
 * Format left + right segments onto a single line within `safeWidth`.
 */
export function formatRightAlignedRow(leftStyled, rightStyled, safeWidth) {
  const w = Number.isFinite(safeWidth) && safeWidth > 0 ? safeWidth : 80
  const rightW = rightStyled ? visibleWidth(rightStyled) : 0
  if (rightW === 0 || w < rightW + 8) {
    return visibleWidth(leftStyled) <= w ? leftStyled : clipTo(leftStyled, w, { ellipsis: '\u2026' })
  }
  const leftBudget = Math.max(4, w - rightW - 2)
  const leftFit = visibleWidth(leftStyled) <= leftBudget
    ? leftStyled
    : clipTo(leftStyled, leftBudget, { ellipsis: '\u2026' })
  const gap = Math.max(1, w - visibleWidth(leftFit) - rightW)
  const row = leftFit + ' '.repeat(gap) + rightStyled
  return visibleWidth(row) <= w ? row : clipTo(row, w, { ellipsis: '\u2026' })
}

const formatDiffDelta = (diffSummary, pal) => {
  if (!diffSummary) return ''
  const added = diffSummary.added ?? diffSummary.additions ?? 0
  const removed = diffSummary.removed ?? diffSummary.deletions ?? 0
  if (added <= 0 && removed <= 0) return ''
  const parts = []
  if (added > 0) parts.push(styleStr(pal, 'success', '+' + added))
  if (removed > 0) parts.push(styleStr(pal, 'error', '-' + removed))
  return parts.join(' ')
}

const extractExtFg = sgr => {
  if (typeof sgr !== 'string') return null
  const m = /(38;2;\d+;\d+;\d+|38;5;\d+)/u.exec(sgr)
  return m ? m[1] : null
}

const extractExtBg = sgr => {
  if (typeof sgr !== 'string') return null
  const m = /(48;2;\d+;\d+;\d+|48;5;\d+)/u.exec(sgr)
  return m ? m[1] : null
}

/**
 * Build a compact Style 3 semantic pill (`<= 8` cols) from palette tokens,
 * degrading cleanly to `[TAG]` on `basic16`, `none`, or `mono` themes.
 */
export function buildPill(tagText, roleKey, pal, explicitCap = null) {
  const cap = capabilityOf(pal, explicitCap)
  const tag = cleanInline(tagText, 'TAG')
  const useTagFallback = cap === 'basic16' || cap === 'none' || !pal?.reset

  if (!useTagFallback) {
    const roleSgr = pal[roleKey] || pal.accent || pal.tool || ''
    const extFg = extractExtFg(roleSgr)
    const surfaceSgr = pal.statusBg || pal.codeSurface || pal.userSurface || ''
    const extBg = extractExtBg(surfaceSgr)
    const mixedTruecolor = cap === 'ansi256' && (extFg?.startsWith('38;2;') || extBg?.startsWith('48;2;'))
    if (extFg && !mixedTruecolor) {
      const bgCode = '48;' + extFg.slice(3)
      const fgCode = extBg
        ? ('38;' + extBg.slice(3))
        : (extFg.startsWith('38;2;') ? '38;2;17;17;27' : '38;5;232')
      const vw = visibleWidth(tag)
      const inner = ' ' + tag + (vw <= 6 ? ' ' : '')
      return (pal.bold || '') + '\x1b[' + bgCode + ';' + fgCode + 'm' + inner + pal.reset
    }
  }

  const bracketed = '[' + tag + ']'
  if (!pal?.reset || cap === 'none') return bracketed
  const col = pal[roleKey] || pal.dim || ''
  if (!col || (cap !== 'truecolor' && /(?:38|48);2;/u.test(col))) {
    const safeDim = pal.dim && !/(?:38|48);2;/u.test(pal.dim) ? pal.dim : ''
    return safeDim ? safeDim + bracketed + pal.reset : bracketed
  }
  return col + bracketed + pal.reset
}

const pillTagForVerb = (verb, statusGlyph) => {
  const map = {
    read: 'READ',
    edit: 'EDIT',
    bash: 'BASH',
    ptc: 'PTC',
    grep: 'GREP',
    glob: 'GLOB',
    web: 'WEB',
  }
  const base = map[verb] ?? 'TOOL'
  return base + ' ' + statusGlyph
}

const roleForTool = (verb, status) => {
  if (status === 'error') return 'error'
  if (status === 'approval') return 'warning'
  if (verb === 'read' || verb === 'grep' || verb === 'glob' || verb === 'web') return 'info'
  if (verb === 'ptc') return 'accent'
  return 'tool'
}

const safeElapsedMs = (startedAt, endedAt, now = null) => {
  const end = isFiniteNumber(endedAt) ? endedAt : now
  if (!isFiniteNumber(startedAt) || !isFiniteNumber(end)) return null
  if (end >= 1_000_000_000_000 && startedAt < 1_000_000_000_000) return null
  return Math.max(0, end - startedAt)
}

export const extractToolResultText = message => {
  const content = message?.content
  if (typeof content === 'string') {
    return stripTerminalControls(content, { preserveNewlines: true })
  }
  if (!Array.isArray(content)) return ''
  const rawText = content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
  return stripTerminalControls(rawText, { preserveNewlines: true })
}
const extractResultText = extractToolResultText

const pushWrappedWithPrefix = (lines, prefix, text, safeWidth, pal, role) => {
  const prefixW = visibleWidth(prefix)
  const budget = Math.max(8, safeWidth - prefixW)
  const clean = stripTerminalControls(String(text ?? ''), { preserveNewlines: true })
  for (const rawLine of clean.split('\n')) {
    const wrapped = rawLine === '' ? [''] : wrap(rawLine, budget)
    for (const part of wrapped) {
      const styledPart = role ? styleStr(pal, role, part) : part
      const row = prefix + styledPart
      lines.push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }))
    }
  }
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
  const out = []

  if (s === 1) {
    const rail = styleStr(pal, 'border', RAIL) || RAIL
    const countLabel = lineCount > 1 ? ' (' + (expanded ? LABELS.collapsed : lineCount + LABELS.linesSuffix) + ')' : ''
    const right = dur ? mutedStyle(pal, dur) : ''
    const rightBudget = right ? visibleWidth(right) + 2 : 0
    const prefixPlainW = 13 // "  ▏ ✦︎ 推理 · "
    const summaryBudget = Math.max(8, safeWidth - prefixPlainW - visibleWidth(countLabel) - rightBudget)
    const clippedSummary = clipFlat(summary, summaryBudget)
    const left = '  ' + rail + ' ' + styleStr(pal, 'reasoning', S.reasoning + LABELS.reasoning + clippedSummary + countLabel)
    out.push(formatRightAlignedRow(left, right, safeWidth))
    if (expanded) {
      const bodyPrefix = '  ' + rail + '   '
      for (const rawLine of allLines) {
        pushWrappedWithPrefix(out, bodyPrefix, rawLine, safeWidth, pal, 'reasoning')
      }
    }
    return out
  }

  if (s === 3) {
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

  // Style 2 (tree, default)
  const caret = expanded ? CARET_OPEN : CARET_CLOSED
  const statusText = streaming
    ? (spinChar + ' ' + S.reasoning + LABELS.thinking)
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
  const rightText = (dur ? dur + ' \u00b7 ' : '') + lineCount + LABELS.linesSuffix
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
 * Render a Style 2 (tree) aggregated process group (header + optional child branches + inline diff).
 */
export function renderProcessGroup(group, ctx = {}) {
  const {
    palette,
    C,
    capability = null,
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
  const groupElapsed = isFiniteNumber(groupMs) ? formatDuration(groupMs) : ''

  let headIcon = CHECK
  let headCol = 'success'
  let headTitle = LABELS.chainDone
  if (approvalCount > 0) {
    headIcon = S.approval
    headCol = 'warning'
    headTitle = LABELS.chainAwaiting
  } else if (runningCount > 0) {
    headIcon = spinChar
    headCol = 'accent'
    headTitle = LABELS.chainRunning
  } else if (errorCount > 0) {
    headIcon = S.error
    headCol = 'error'
    headTitle = LABELS.chainFailed
  }

  let countLabel
  if (collapsed) {
    countLabel = errorCount > 0
      ? LABELS.stepsFailed(visibleSteps.length, errorCount)
      : LABELS.stepsCount(visibleSteps.length)
  } else if (runningCount > 0 || approvalCount > 0 || errorCount > 0) {
    const parts = []
    if (doneCount > 0) parts.push(doneCount + LABELS.partDone)
    if (runningCount > 0) parts.push(runningCount + LABELS.partRunning)
    if (approvalCount > 0) parts.push(approvalCount + LABELS.partApproval)
    if (errorCount > 0) parts.push(errorCount + LABELS.partFailed)
    countLabel = '(' + parts.join(' \u00b7 ') + ')'
  } else {
    countLabel = LABELS.stepsCount(visibleSteps.length)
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

  const lines = [formatRightAlignedRow(leftHead, rightHead, safeWidth)]
  if (collapsed) return lines

  const callMode = level('toolCall')
  const resultMode = level('toolResult')
  const approvalMode = level('approval')
  const subagentMode = level('subagent')
  const borderRail = styleStr(pal, 'border', THIN_RAIL) || THIN_RAIL

  for (let i = 0; i < visibleSteps.length; i += 1) {
    const step = visibleSteps[i]
    const isLast = i === visibleSteps.length - 1
    const branch = isLast ? TREE_LAST : TREE_BRANCH
    const contPrefix = '  ' + (isLast ? '   ' : borderRail + '  ')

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
      const stText = step.status === 'approval' ? LABELS.requestAuth : (step.outcomeLabel || LABELS.handled)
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
    lines.push(formatRightAlignedRow(leftRow, rightRow, safeWidth))

    // Nested PTC dispatches under run_code/ptc parent step
    if (Array.isArray(step.ptcChildren) && step.ptcChildren.length > 0) {
      for (let j = 0; j < step.ptcChildren.length; j += 1) {
        const child = step.ptcChildren[j]
        const cLast = j === step.ptcChildren.length - 1
        const cBranch = cLast ? TREE_LAST : TREE_BRANCH
        const cIcon = child.detached ? '\u21b3' : (child.isError ? S.error : CHECK)
        const cCol = child.detached ? 'job' : (child.isError ? 'error' : 'success')
        const cVerb = conciseToolAction(child.name)
        const cBaseTarget = child.target ?? ''
        const cTarget = child.detached
          ? (cBaseTarget ? cBaseTarget + LABELS.detachedSuffix : LABELS.detached)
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
      const raw = typeof step.data.arguments === 'string'
        ? step.data.arguments
        : JSON.stringify(step.data.arguments)
      const cleanArgs = stripTerminalControls(raw, { preserveNewlines: true })
      const argLines = cleanArgs.split('\n').slice(0, 8)
      for (const al of argLines) {
        pushWrappedWithPrefix(lines, contPrefix, al, safeWidth, pal, 'reasoning')
      }
    }

    // Expanded result body when toolResult === 'summary' | 'full' (NO /details hint spam)
    if (step.kind === 'tool' && step.resultText && step.resultText.trim()) {
      const resCol = step.isError ? 'error' : 'dim'
      if (resultMode === 'summary') {
        const one = contPrefix + styleStr(pal, resCol, firstLine(step.resultText))
        lines.push(visibleWidth(one) <= safeWidth ? one : clipTo(one, safeWidth, { ellipsis: '\u2026' }))
      } else if (resultMode === 'full') {
        const all = step.resultText.trimEnd().split('\n')
        const shown = all.slice(0, 40)
        for (const rl of shown) pushWrappedWithPrefix(lines, contPrefix, rl, safeWidth, pal, resCol)
        if (all.length > shown.length) {
          const restNotice = contPrefix + styleStr(pal, resCol, LABELS.hiddenLines(all.length - shown.length))
          lines.push(visibleWidth(restNotice) <= safeWidth ? restNotice : clipTo(restNotice, safeWidth, { ellipsis: '\u2026' }))
        }
      }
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

  return lines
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

const renderStyle1Row = (push, pal, safeWidth, glyph, glyphRole, label, labelRole, rightText = '') => {
  const rail = styleStr(pal, 'border', RAIL) || RAIL
  const left = '  ' + rail + ' ' + styleStr(pal, glyphRole, glyph) + ' ' + (labelRole ? styleStr(pal, labelRole, label) : label)
  const right = rightText ? mutedStyle(pal, rightText) : ''
  push(formatRightAlignedRow(left, right, safeWidth), null)
}

const renderStyle3Row = (push, pal, cap, safeWidth, tagText, pillRole, bodyStyled, rightText = '') => {
  const pill = buildPill(tagText, pillRole, pal, cap)
  const left = '  ' + padTo(pill, 9) + ' ' + bodyStyled
  const right = rightText ? mutedStyle(pal, rightText) : ''
  push(formatRightAlignedRow(left, right, safeWidth), null)
}

/**
 * Render one journal event (supports processStyle 1=rail, 2=tree, 3=pill).
 */
export function renderEvent(event, ctx) {
  const {
    push,
    C,
    palette,
    level = () => 'summary',
    width = 80,
    state,
    approvalTools,
    syntaxHighlight = true,
    codeBlockPrefix = true,
    codeBlockNumbers = false,
    osc8 = true,
    processStyle = 2,
    capability = null,
    spin = null,
    now = null,
    pairedResult = null,
    pairedStart = null,
    pairedEnd = null,
    pairedDecided = null,
    isPending = undefined,
    thinkingExpanded = undefined,
  } = ctx ?? {}

  const pal = palette ?? C ?? {}
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 80
  const style = normalizeProcessStyle(processStyle)
  const cap = capabilityOf(pal, capability)
  const spinChar = spinGlyph(spin ?? 0)

  switch (event?.type) {
    case 'assistant/message': {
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
          const durMs = isFiniteNumber(block.durationMs) ? block.durationMs : (isFiniteNumber(data.reasoningDurationMs) ? data.reasoningDurationMs : null)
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
      break
    }

    case 'approval/asked': {
      const data = event.data ?? {}
      const tool = cleanInline(data.toolName ?? data.tool, LABELS.toolFallback)
      if (data.id && approvalTools) approvalTools.set(data.id, tool)
      const appMode = level('approval')
      if (appMode === 'hidden') break

      const decided = pairedDecided ?? null
      const outcome = decided ? cleanInline(decided.data?.outcome) : ''
      const settled = Boolean(decided)
      const isRejected = outcome === 'rejected'
      const label = !settled
        ? LABELS.requestAuth
        : (outcome === 'allowed-once' ? LABELS.allowedOnce : isRejected ? LABELS.rejected : outcome ? LABELS.donePrefix + outcome : LABELS.handled)
      const durMs = settled ? safeElapsedMs(event.time, decided.time, null) : safeElapsedMs(event.time, null, now)
      const dur = isFiniteNumber(durMs) ? formatDuration(durMs) : ''

      if (style === 1) {
        const icon = !settled ? S.approval : (isRejected ? S.error : CHECK)
        const role = !settled ? 'warning' : (isRejected ? 'error' : 'success')
        renderStyle1Row(push, pal, safeWidth, icon, role, tool + ' ' + label, 'dim', dur)
      } else if (style === 3) {
        const icon = !settled ? S.approval : (isRejected ? S.error : CHECK)
        const role = !settled ? 'warning' : (isRejected ? 'error' : 'success')
        renderStyle3Row(push, pal, cap, safeWidth, 'AUTH ' + icon, role, styleStr(pal, 'dim', tool + ' ' + label), dur)
      } else {
        const icon = !settled ? S.approval : (isRejected ? S.error : CHECK)
        const role = !settled ? 'warning' : (isRejected ? 'error' : 'success')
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
      break
    }

    case 'approval/decided': {
      if (level('approval') === 'hidden') break
      const data = event.data ?? {}
      const outcome = cleanInline(data.outcome)
      const tool = data.id && approvalTools ? approvalTools.get(data.id) : null
      const label = outcome === 'allowed-once'
        ? LABELS.allowedOnce
        : outcome === 'rejected' ? LABELS.rejected : outcome ? LABELS.donePrefix + outcome : LABELS.handled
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
      const mode = level('toolCall')
      const callId = event.data?.callId
      if (callId && state?.toolStarted && isFiniteNumber(event.time)) {
        state.toolStarted.set(callId, event.time)
      }
      if (callId && state) {
        if (!state.toolCalls) state.toolCalls = new Map()
        state.toolCalls.set(callId, event.data)
      }
      if (mode === 'hidden') break

      const rawName = cleanInline(event.data?.name ?? event.data?.toolName, 'tool')
      const verb = conciseToolAction(rawName)
      const target = extractToolTarget(event.data)
      const diffSummary = extractEditDiffSummary(event.data, pairedResult?.data ?? null)
      const diffDelta = formatDiffDelta(diffSummary, pal)

      const resMsg = pairedResult?.data?.message ?? null
      const resText = resMsg ? extractResultText(resMsg) : ''
      const resLineCount = resText.trim() ? resText.trimEnd().split('\n').length : 0
      const isErr = Boolean(resMsg?.isError)
      const hasResult = Boolean(pairedResult)
      const running = hasResult ? false : (isPending !== undefined ? Boolean(isPending) : (spin !== null))

      const stIcon = hasResult ? (isErr ? S.error : CHECK) : (running ? spinChar : S.tool)
      const stCol = hasResult ? (isErr ? 'error' : 'success') : (running ? 'accent' : 'tool')

      const ms = hasResult
        ? safeElapsedMs(event.time, pairedResult.time, null)
        : (running ? safeElapsedMs(event.time, null, now) : null)
      const dur = isFiniteNumber(ms) ? formatDuration(ms) : ''

      if (style === 1) {
        const rightParts = []
        if (hasResult && resLineCount > 0) rightParts.push(resLineCount + ' lines')
        if (dur) rightParts.push(dur)
        const label = styleStr(pal, 'tool', rawName)
          + (target ? ' ' + mutedStyle(pal, target) : '')
          + (diffDelta ? ' ' + diffDelta : '')
        renderStyle1Row(push, pal, safeWidth, stIcon, stCol, label, null, rightParts.join(' \u00b7 '))

        const rail = styleStr(pal, 'border', RAIL) || RAIL
        const bodyPrefix = '  ' + rail + '   '
        if (mode === 'full' && event.data?.arguments) {
          const raw = typeof event.data.arguments === 'string'
            ? event.data.arguments
            : JSON.stringify(event.data.arguments)
          const argOut = []
          for (const al of stripTerminalControls(raw, { preserveNewlines: true }).split('\n').slice(0, 12)) {
            pushWrappedWithPrefix(argOut, bodyPrefix, al, safeWidth, pal, 'reasoning')
          }
          for (const l of argOut) push(l, null)
        }
        if (hasResult && resText.trim()) {
          const resMode = level('toolResult')
          const resCol = isErr ? 'error' : 'dim'
          if (resMode === 'summary') {
            const row = bodyPrefix + styleStr(pal, resCol, firstLine(resText))
            push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
          } else if (resMode === 'full') {
            const all = resText.trimEnd().split('\n')
            const resOut = []
            for (const rl of all.slice(0, 40)) pushWrappedWithPrefix(resOut, bodyPrefix, rl, safeWidth, pal, resCol)
            for (const l of resOut) push(l, null)
            if (all.length > 40) {
              push(clipTo(bodyPrefix + styleStr(pal, resCol, LABELS.hiddenLines(all.length - 40)), safeWidth, { ellipsis: '\u2026' }), null)
            }
          }
        }
      } else if (style === 3) {
        const tag = pillTagForVerb(verb, hasResult ? (isErr ? S.error : CHECK) : (running ? spinChar : S.tool))
        const pillRole = roleForTool(verb, hasResult ? (isErr ? 'error' : 'done') : (running ? 'running' : 'done'))
        const body = (target ? styleStr(pal, 'assistant', target) : styleStr(pal, 'dim', rawName))
          + (diffDelta ? ' ' + diffDelta : '')
        const rightParts = []
        if (hasResult && resLineCount > 0) rightParts.push(resLineCount + 'L')
        if (dur) rightParts.push(dur)
        renderStyle3Row(push, pal, cap, safeWidth, tag, pillRole, body, rightParts.join(' \u00b7 '))

        const bodyPrefix = '  ' + padTo('', 9) + ' '
        if (mode === 'full' && event.data?.arguments) {
          const raw = typeof event.data.arguments === 'string'
            ? event.data.arguments
            : JSON.stringify(event.data.arguments)
          const argOut = []
          for (const al of stripTerminalControls(raw, { preserveNewlines: true }).split('\n').slice(0, 12)) {
            pushWrappedWithPrefix(argOut, bodyPrefix, al, safeWidth, pal, 'reasoning')
          }
          for (const l of argOut) push(l, null)
        }
        if (hasResult && resText.trim()) {
          const resMode = level('toolResult')
          const resCol = isErr ? 'error' : 'dim'
          if (resMode === 'summary') {
            const row = bodyPrefix + styleStr(pal, resCol, firstLine(resText))
            push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
          } else if (resMode === 'full') {
            const all = resText.trimEnd().split('\n')
            const resOut = []
            for (const rl of all.slice(0, 40)) pushWrappedWithPrefix(resOut, bodyPrefix, rl, safeWidth, pal, resCol)
            for (const l of resOut) push(l, null)
            if (all.length > 40) {
              push(clipTo(bodyPrefix + styleStr(pal, resCol, LABELS.hiddenLines(all.length - 40)), safeWidth, { ellipsis: '\u2026' }), null)
            }
          }
        }
      } else {
        // Style 2 standalone fallback
        const left = '  ' + styleStr(pal, stCol, stIcon) + ' ' + styleStr(pal, 'tool', verb)
          + (target ? ' ' + mutedStyle(pal, target) : '')
          + (diffDelta ? ' ' + diffDelta : '')
        push(formatRightAlignedRow(left, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
        if (diffSummary) {
          for (const dl of renderInlineEditDiff(diffSummary, { width: safeWidth, palette: pal, indent: '    ' })) {
            push(dl, null)
          }
        }
        if (mode === 'full' && event.data?.arguments) {
          const raw = typeof event.data.arguments === 'string'
            ? event.data.arguments
            : JSON.stringify(event.data.arguments)
          const argOut = []
          for (const al of stripTerminalControls(raw, { preserveNewlines: true }).split('\n').slice(0, 12)) {
            pushWrappedWithPrefix(argOut, '    ', al, safeWidth, pal, 'reasoning')
          }
          for (const l of argOut) push(l, null)
        }
      }
      break
    }

    case 'tool/result': {
      const mode = level('toolResult')
      const message = event.data?.message ?? {}
      const text = extractResultText(message)
      if (!text.trim()) break
      const isErr = Boolean(message.isError)
      const resCol = isErr ? 'error' : 'dim'
      const startedAt = message.toolCallId && state?.toolStarted ? state.toolStarted.get(message.toolCallId) : undefined
      const ms = isFiniteNumber(startedAt) && isFiniteNumber(event.time) ? Math.max(0, event.time - startedAt) : null
      const dur = ms === null ? '' : formatDuration(ms)
      const all = text.trimEnd().split('\n')

      // Never emit legacy '↳ X 行结果已折叠（/details toolResult summary 展开）' boilerplate.
      if (mode === 'collapsed') {
        if (state) state.collapsedHintShown = false
        if (!isErr) break
      } else if (state) {
        state.collapsedHintShown = false
      }

      if (style === 1) {
        const rail = styleStr(pal, 'border', RAIL) || RAIL
        const icon = isErr ? S.error : CHECK
        const iconCol = isErr ? 'error' : 'success'
        const metric = all.length + ' lines' + (dur ? ' \u00b7 ' + dur : '')
        if (mode === 'summary' || (mode === 'collapsed' && isErr)) {
          renderStyle1Row(push, pal, safeWidth, icon, iconCol, firstLine(text), resCol, metric)
        } else {
          renderStyle1Row(push, pal, safeWidth, icon, iconCol, 'result', resCol, metric)
          const resOut = []
          for (const rl of all.slice(0, 40)) pushWrappedWithPrefix(resOut, '  ' + rail + '   ', rl, safeWidth, pal, resCol)
          for (const l of resOut) push(l, null)
          if (all.length > 40) {
            push(clipTo('  ' + rail + '   ' + styleStr(pal, resCol, LABELS.hiddenLines(all.length - 40)), safeWidth, { ellipsis: '\u2026' }), null)
          }
        }
      } else if (style === 3) {
        const metric = all.length + 'L' + (dur ? ' \u00b7 ' + dur : '')
        if (mode === 'summary' || (mode === 'collapsed' && isErr)) {
          renderStyle3Row(push, pal, cap, safeWidth, isErr ? 'ERR ' + S.error : 'TOOL ' + CHECK, isErr ? 'error' : 'tool', styleStr(pal, resCol, firstLine(text)), metric)
        } else {
          renderStyle3Row(push, pal, cap, safeWidth, isErr ? 'ERR ' + S.error : 'TOOL ' + CHECK, isErr ? 'error' : 'tool', styleStr(pal, resCol, firstLine(text)), metric)
          const resOut = []
          for (const rl of all.slice(0, 40)) pushWrappedWithPrefix(resOut, '  ' + padTo('', 9) + ' ', rl, safeWidth, pal, resCol)
          for (const l of resOut) push(l, null)
          if (all.length > 40) {
            push(clipTo('  ' + padTo('', 9) + ' ' + styleStr(pal, resCol, LABELS.hiddenLines(all.length - 40)), safeWidth, { ellipsis: '\u2026' }), null)
          }
        }
      } else {
        if (mode === 'summary' || (mode === 'collapsed' && isErr)) {
          const left = '  ' + styleStr(pal, isErr ? 'error' : 'success', isErr ? S.error : CHECK) + ' ' + styleStr(pal, resCol, firstLine(text))
          push(formatRightAlignedRow(left, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
        } else {
          const resOut = []
          for (const rl of all.slice(0, 40)) pushWrappedWithPrefix(resOut, '    ', rl, safeWidth, pal, resCol)
          for (const l of resOut) push(l, null)
          if (all.length > 40) {
            push(clipTo('    ' + styleStr(pal, resCol, LABELS.hiddenLines(all.length - 40)), safeWidth, { ellipsis: '\u2026' }), null)
          }
        }
      }
      break
    }

    case 'tool/ptc-dispatch': {
      if (level('toolCall') === 'hidden') break
      const data = event.data ?? {}
      const name = cleanInline(data.name ?? data.toolName, 'tool')
      const verb = conciseToolAction(name)
      const target = extractToolTarget(data)
      const fallback = typeof data.content === 'string' ? firstLine(data.content) : ''
      const summary = target || (fallback ? clipFlat(fallback, Math.min(70, Math.max(16, safeWidth - 16))) : '')
      const isErr = Boolean(data.isError)
      const icon = isErr ? S.error : CHECK
      const role = isErr ? 'error' : 'success'

      if (style === 1) {
        const rail = styleStr(pal, 'border', RAIL) || RAIL
        const row = '  ' + rail + '   \u00b7 ' + styleStr(pal, role, icon) + ' ' + styleStr(pal, 'tool', verb)
          + (summary ? ' ' + mutedStyle(pal, summary) : '')
        push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
      } else if (style === 3) {
        const body = styleStr(pal, isErr ? 'error' : 'dim', verb + (summary ? ' \u00b7 ' + summary : ''))
        renderStyle3Row(push, pal, cap, safeWidth, 'PTC ' + icon, isErr ? 'error' : 'accent', body, '')
      } else {
        const row = '    ' + styleStr(pal, role, icon) + ' ' + styleStr(pal, 'tool', verb)
          + (summary ? ' ' + mutedStyle(pal, summary) : '')
        push(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }), null)
      }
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
      } else {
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
      const body = (name ? name + ' ' : '') + LABELS.subagentEnd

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
        ? LABELS.retryCount(attempt, maxAttempts)
        : (isFiniteNumber(attempt) ? LABELS.retryCountOnce(attempt) : '')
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
        renderStyle1Row(push, pal, safeWidth, S.reasoning, 'accent', LABELS.contextCompacted, 'reasoning', dur)
      } else if (style === 3) {
        renderStyle3Row(push, pal, cap, safeWidth, 'COMPACT', 'accent', styleStr(pal, 'reasoning', LABELS.contextCompacted), dur)
      } else {
        const row = '  ' + styleStr(pal, 'accent', S.reasoning) + ' ' + styleStr(pal, 'reasoning', LABELS.contextCompacted)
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
