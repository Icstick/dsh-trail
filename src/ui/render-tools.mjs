// Tool call, result, pill, and shared row formatting helpers.
import { cleanInline, firstLine, formatDuration } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { S, CHECK, RAIL } from '../render/symbols.mjs'
import { spinGlyph } from './spin.mjs'
import { clipFlat, clipTo, padTo, visibleWidth, wrap } from './width.mjs'
import { extractEditDiffSummary, renderInlineEditDiff } from './diff.mjs'

// Wording for the tool result overflow notice.
const LABELS = Object.freeze({
  hiddenLines: n => '\u2026 ' + n + ' 行未显示',
})

export const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

export const styleStr = (pal, role, text) => {
  if (!text) return ''
  if (!pal?.reset || !role || !pal[role]) return text
  return pal[role] + text + pal.reset
}

export const mutedStyle = (pal, text) => {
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

export const formatDiffDelta = (diffSummary, pal) => {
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

export const safeElapsedMs = (startedAt, endedAt, now = null) => {
  const end = isFiniteNumber(endedAt) ? endedAt : now
  if (!isFiniteNumber(startedAt) || !isFiniteNumber(end)) return null
  if (end >= 1_000_000_000_000 && startedAt < 1_000_000_000_000) return null
  return Math.max(0, end - startedAt)
}

/**
 * Extract plain, sanitized text from a tool result message payload.
 */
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

export const pushWrappedWithPrefix = (lines, prefix, text, safeWidth, pal, role) => {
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

export const renderStyle1Row = (push, pal, safeWidth, glyph, glyphRole, label, labelRole, rightText = '') => {
  const rail = styleStr(pal, 'border', RAIL) || RAIL
  const left = '  ' + rail + ' ' + styleStr(pal, glyphRole, glyph) + ' ' + (labelRole ? styleStr(pal, labelRole, label) : label)
  const right = rightText ? mutedStyle(pal, rightText) : ''
  push(formatRightAlignedRow(left, right, safeWidth), null)
}

export const renderStyle3Row = (push, pal, cap, safeWidth, tagText, pillRole, bodyStyled, rightText = '') => {
  const pill = buildPill(tagText, pillRole, pal, cap)
  const left = '  ' + padTo(pill, 9) + ' ' + bodyStyled
  const right = rightText ? mutedStyle(pal, rightText) : ''
  push(formatRightAlignedRow(left, right, safeWidth), null)
}

/**
 * Push wrapped tool argument lines up to `maxLines`.
 */
export const pushToolArgumentLines = (pushLine, prefix, rawArgs, maxLines, safeWidth, pal) => {
  const raw = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs)
  const out = []
  for (const al of stripTerminalControls(raw, { preserveNewlines: true }).split('\n').slice(0, maxLines)) {
    pushWrappedWithPrefix(out, prefix, al, safeWidth, pal, 'reasoning')
  }
  for (const line of out) pushLine(line)
}

/**
 * Push full tool result lines (capped at 40 lines with overflow count notice).
 */
export const pushFullToolResultLines = (pushLine, prefix, allLines, safeWidth, pal, resCol) => {
  const shown = allLines.slice(0, 40)
  const out = []
  for (const rl of shown) pushWrappedWithPrefix(out, prefix, rl, safeWidth, pal, resCol)
  for (const line of out) pushLine(line)
  if (allLines.length > shown.length) {
    const notice = prefix + styleStr(pal, resCol, LABELS.hiddenLines(allLines.length - shown.length))
    pushLine(visibleWidth(notice) <= safeWidth ? notice : clipTo(notice, safeWidth, { ellipsis: '\u2026' }))
  }
}

/**
 * Push tool result body lines according to `resultMode` (`summary` or `full`).
 */
export const pushToolResultBody = (pushLine, prefix, resultText, resultMode, safeWidth, pal, resCol) => {
  if (resultMode === 'summary') {
    const row = prefix + styleStr(pal, resCol, firstLine(resultText))
    pushLine(visibleWidth(row) <= safeWidth ? row : clipTo(row, safeWidth, { ellipsis: '\u2026' }))
  } else if (resultMode === 'full') {
    pushFullToolResultLines(pushLine, prefix, resultText.trimEnd().split('\n'), safeWidth, pal, resCol)
  }
}

/**
 * Render a `tool/call` event in Style 1 (rail), Style 2 (tree fallback), or Style 3 (pill).
 */
export function renderToolCallEvent(event, {
  push,
  pal,
  cap,
  style,
  safeWidth,
  level,
  state,
  spin,
  now,
  pairedResult,
  isPending,
}) {
  const mode = level('toolCall')
  const callId = event.data?.callId
  if (callId && state?.toolStarted && isFiniteNumber(event.time)) {
    state.toolStarted.set(callId, event.time)
  }
  if (callId && state) {
    if (!state.toolCalls) state.toolCalls = new Map()
    state.toolCalls.set(callId, event.data)
  }
  if (mode === 'hidden') return

  const rawName = cleanInline(event.data?.name ?? event.data?.toolName, 'tool')
  const verb = conciseToolAction(rawName)
  const target = extractToolTarget(event.data)
  const diffSummary = extractEditDiffSummary(event.data, pairedResult?.data ?? null)
  const diffDelta = formatDiffDelta(diffSummary, pal)

  const resMsg = pairedResult?.data?.message ?? null
  const resText = resMsg ? extractToolResultText(resMsg) : ''
  const resLineCount = resText.trim() ? resText.trimEnd().split('\n').length : 0
  const isErr = Boolean(resMsg?.isError)
  const hasResult = Boolean(pairedResult)
  const running = hasResult ? false : (isPending !== undefined ? Boolean(isPending) : (spin !== null))
  const spinChar = spinGlyph(spin ?? 0)

  const stIcon = hasResult ? (isErr ? S.error : CHECK) : (running ? spinChar : S.tool)
  const stCol = hasResult ? (isErr ? 'error' : 'success') : (running ? 'accent' : 'tool')

  const ms = hasResult
    ? safeElapsedMs(event.time, pairedResult.time, null)
    : (running ? safeElapsedMs(event.time, null, now) : null)
  const dur = isFiniteNumber(ms) ? formatDuration(ms) : ''
  const pushNull = line => push(line, null)

  if (style === 1 || style === 3) {
    let bodyPrefix
    if (style === 1) {
      const rightParts = []
      if (hasResult && resLineCount > 0) rightParts.push(resLineCount + ' lines')
      if (dur) rightParts.push(dur)
      const label = styleStr(pal, 'tool', rawName)
        + (target ? ' ' + mutedStyle(pal, target) : '')
        + (diffDelta ? ' ' + diffDelta : '')
      renderStyle1Row(push, pal, safeWidth, stIcon, stCol, label, null, rightParts.join(' \u00b7 '))
      const rail = styleStr(pal, 'border', RAIL) || RAIL
      bodyPrefix = '  ' + rail + '   '
    } else {
      const tag = pillTagForVerb(verb, hasResult ? (isErr ? S.error : CHECK) : (running ? spinChar : S.tool))
      const pillRole = roleForTool(verb, hasResult ? (isErr ? 'error' : 'done') : (running ? 'running' : 'done'))
      const body = (target ? styleStr(pal, 'assistant', target) : styleStr(pal, 'dim', rawName))
        + (diffDelta ? ' ' + diffDelta : '')
      const rightParts = []
      if (hasResult && resLineCount > 0) rightParts.push(resLineCount + 'L')
      if (dur) rightParts.push(dur)
      renderStyle3Row(push, pal, cap, safeWidth, tag, pillRole, body, rightParts.join(' \u00b7 '))
      bodyPrefix = '  ' + padTo('', 9) + ' '
    }

    if (mode === 'full' && event.data?.arguments) {
      pushToolArgumentLines(pushNull, bodyPrefix, event.data.arguments, 12, safeWidth, pal)
    }
    if (hasResult && resText.trim()) {
      pushToolResultBody(pushNull, bodyPrefix, resText, level('toolResult'), safeWidth, pal, isErr ? 'error' : 'dim')
    }
    return
  }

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
    pushToolArgumentLines(pushNull, '    ', event.data.arguments, 12, safeWidth, pal)
  }
}

/**
 * Render an unpaired `tool/result` event across Styles 1, 2, and 3.
 */
export function renderToolResultEvent(event, { push, pal, cap, style, safeWidth, level, state }) {
  const mode = level('toolResult')
  const message = event.data?.message ?? {}
  const text = extractToolResultText(message)
  if (!text.trim()) return
  const isErr = Boolean(message.isError)
  const resCol = isErr ? 'error' : 'dim'
  const startedAt = message.toolCallId && state?.toolStarted ? state.toolStarted.get(message.toolCallId) : undefined
  const ms = isFiniteNumber(startedAt) && isFiniteNumber(event.time) ? Math.max(0, event.time - startedAt) : null
  const dur = ms === null ? '' : formatDuration(ms)
  const all = text.trimEnd().split('\n')

  // Never emit legacy '↳ X 行结果已折叠（/details toolResult summary 展开）' boilerplate.
  if (mode === 'collapsed') {
    if (state) state.collapsedHintShown = false
    if (!isErr) return
  } else if (state) {
    state.collapsedHintShown = false
  }

  const pushNull = line => push(line, null)
  const summaryOnly = mode === 'summary' || (mode === 'collapsed' && isErr)

  if (style === 1) {
    const rail = styleStr(pal, 'border', RAIL) || RAIL
    const icon = isErr ? S.error : CHECK
    const iconCol = isErr ? 'error' : 'success'
    const metric = all.length + ' lines' + (dur ? ' \u00b7 ' + dur : '')
    if (summaryOnly) {
      renderStyle1Row(push, pal, safeWidth, icon, iconCol, firstLine(text), resCol, metric)
    } else {
      renderStyle1Row(push, pal, safeWidth, icon, iconCol, 'result', resCol, metric)
      pushFullToolResultLines(pushNull, '  ' + rail + '   ', all, safeWidth, pal, resCol)
    }
    return
  }

  if (style === 3) {
    const metric = all.length + 'L' + (dur ? ' \u00b7 ' + dur : '')
    renderStyle3Row(
      push,
      pal,
      cap,
      safeWidth,
      isErr ? 'ERR ' + S.error : 'TOOL ' + CHECK,
      isErr ? 'error' : 'tool',
      styleStr(pal, resCol, firstLine(text)),
      metric
    )
    if (!summaryOnly) {
      pushFullToolResultLines(pushNull, '  ' + padTo('', 9) + ' ', all, safeWidth, pal, resCol)
    }
    return
  }

  if (summaryOnly) {
    const left = '  ' + styleStr(pal, isErr ? 'error' : 'success', isErr ? S.error : CHECK) + ' ' + styleStr(pal, resCol, firstLine(text))
    push(formatRightAlignedRow(left, dur ? mutedStyle(pal, dur) : '', safeWidth), null)
  } else {
    pushFullToolResultLines(pushNull, '    ', all, safeWidth, pal, resCol)
  }
}

/**
 * Render a `tool/ptc-dispatch` event across Styles 1, 2, and 3.
 */
export function renderPtcDispatchEvent(event, { push, pal, cap, style, safeWidth, level }) {
  if (level('toolCall') === 'hidden') return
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
}
