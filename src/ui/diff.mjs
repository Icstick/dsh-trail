// Diff blocks: a fenced `diff` should read like a diff, not like code.
//
// Two levels of signal. The line marker (+/-/@@) decides the colour, and when a
// removed line is followed by an added one the changed middle of both is
// emphasised — that is what makes a one-token edit visible at a glance instead of
// making the reader compare two nearly identical lines.
//
// Like syntax.mjs this is strictly zero-mutation: stripAnsi(line) === the input.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipFlat, clipTo, visibleWidth } from './width.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('diff', {
  moreLines: n => '\u2026 另有 ' + n + ' 行',
})

export const DIFF_LANGUAGES = Object.freeze(['diff', 'patch', 'udiff'])

export const isDiffLanguage = lang =>
  DIFF_LANGUAGES.includes(String(lang ?? '').trim().toLowerCase())

const kindOf = line => {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('\\')) return 'meta'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

const isLowSurrogate = code => code >= 0xdc00 && code <= 0xdfff

/**
 * Where two strings start and stop agreeing. `start` counts characters shared at
 * the front; `endA`/`endB` are the exclusive ends of the differing run.
 */
export function changedSpan(a, b) {
  const left = String(a ?? '')
  const right = String(b ?? '')
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1
  if (start > 0 && (isLowSurrogate(left.charCodeAt(start)) || isLowSurrogate(right.charCodeAt(start)))) {
    start -= 1
  }
  let endA = left.length
  let endB = right.length
  while (endA > start && endB > start && left[endA - 1] === right[endB - 1]) {
    endA -= 1
    endB -= 1
  }
  if (
    (endA < left.length && isLowSurrogate(left.charCodeAt(endA)))
    || (endB < right.length && isLowSurrogate(right.charCodeAt(endB)))
  ) {
    endA = Math.min(left.length, endA + 1)
    endB = Math.min(right.length, endB + 1)
  }
  return { startA: start, endA, startB: start, endB }
}

const renderOne = (raw, kind, palette, { emphasis = null, codeBlockPrefix = true } = {}) => {
  const pal = palette || {}
  const reset = pal.reset || ''
  const codeCol = reset ? (pal.codeText || '') : ''
  const color = kind === 'add' ? (pal.success || codeCol)
    : kind === 'del' ? (pal.error || codeCol)
      : kind === 'meta' ? (pal.codeHeader || pal.systemMuted || codeCol)
        : kind === 'hunk' ? (pal.systemMuted || pal.accent || codeCol)
          : codeCol
  if (!reset) return (codeBlockPrefix !== false ? '\u258e ' : '') + raw

  const surface = pal.codeSurface || ''
  const gutter = pal.codeGutter || ''
  const bold = pal.bold || ''
  let body = raw
  if (emphasis && (kind === 'add' || kind === 'del')) {
    const [start, end] = emphasis
    if (end > start) {
      body = raw.slice(0, start)
        + (bold ? bold + color + raw.slice(start, end) + reset + surface + color : raw.slice(start, end))
        + raw.slice(end)
    }
  }
  const prefix = codeBlockPrefix !== false
    ? (gutter ? gutter + '\u258e' + reset + surface + color + ' ' : color + '\u258e ')
    : ''
  return surface + prefix + body + reset
}

/**
 * Render a whole fenced diff.
 * @returns {{line: string, kind: 'code', meta: object}[]}
 */
export function renderDiffBlock(lines, options = {}) {
  const palette = options.palette ?? null
  const rows = (Array.isArray(lines) ? lines : []).map(raw => ({
    raw: String(raw ?? ''),
    kind: kindOf(String(raw ?? '')),
    emphasis: null,
  }))

  // Pair each run of removals with the run of additions that follows it.
  let index = 0
  while (index < rows.length) {
    if (rows[index].kind !== 'del') { index += 1; continue }
    let delEnd = index
    while (delEnd < rows.length && rows[delEnd].kind === 'del') delEnd += 1
    let addEnd = delEnd
    while (addEnd < rows.length && rows[addEnd].kind === 'add') addEnd += 1
    const pairs = Math.min(delEnd - index, addEnd - delEnd)
    for (let k = 0; k < pairs; k += 1) {
      const removed = rows[index + k]
      const added = rows[delEnd + k]
      const span = changedSpan(removed.raw.slice(1), added.raw.slice(1))
      removed.emphasis = [span.startA + 1, span.endA + 1]
      added.emphasis = [span.startB + 1, span.endB + 1]
    }
    index = Math.max(addEnd, delEnd)
  }

  return rows.map(row => ({
    line: renderOne(row.raw, row.kind, palette, {
      emphasis: row.emphasis,
      codeBlockPrefix: options.codeBlockPrefix,
    }),
    kind: 'code',
    meta: { lang: 'diff', blockIndex: options.blockIndex },
  }))
}

const EDIT_TOOL_NAMES = new Set([
  'edit',
  'edit_file',
  'str_replace',
  'str_replace_editor',
  'replace_file_content',
  'multi_replace_file_content',
  'write',
  'write_file',
  'write_to_file',
  'create_file',
  'patch',
  'apply_patch',
])

const baseToolKey = name => {
  const raw = String(name ?? '').trim().toLowerCase()
  if (!raw) return ''
  const parts = raw.split(/(?:__|::|\.|\/)/u)
  return parts[parts.length - 1] || raw
}

export const isEditToolName = name => {
  const raw = String(name ?? '').trim().toLowerCase()
  if (!raw) return false
  return EDIT_TOOL_NAMES.has(raw) || EDIT_TOOL_NAMES.has(baseToolKey(raw))
}

const parseArgsObject = rawArgs => {
  if (!rawArgs) return null
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return rawArgs
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
    try {
      const parsed = JSON.parse(trimmed)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }
  return null
}

const splitCleanLines = text => {
  if (text === null || text === undefined) return []
  const clean = stripTerminalControls(String(text), { preserveNewlines: true }).replace(/\r\n?/gu, '\n')
  return clean.split('\n')
}

const trimSharedContext = (oldLines, newLines) => {
  let start = 0
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start += 1
  }
  let endOld = oldLines.length
  let endNew = newLines.length
  while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld -= 1
    endNew -= 1
  }
  return {
    oldLines: oldLines.slice(start, endOld),
    newLines: newLines.slice(start, endNew),
  }
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u

const parseUnifiedDiffPairs = diffText => {
  const lines = splitCleanLines(diffText)
  const pairs = []
  let oldLines = []
  let newLines = []
  let inHunk = false
  let oldRem = 0
  let newRem = 0
  let hasCounts = false
  const flush = () => {
    if (oldLines.length > 0 || newLines.length > 0) {
      pairs.push({ oldLines, newLines })
      oldLines = []
      newLines = []
    }
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const hunkMatch = HUNK_RE.exec(line)
    if (hunkMatch || line.startsWith('@@')) {
      flush()
      inHunk = true
      if (hunkMatch) {
        oldRem = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2])
        newRem = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4])
        hasCounts = true
      } else {
        oldRem = 0
        newRem = 0
        hasCounts = false
      }
      continue
    }
    if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('Index: ')) {
      flush()
      inHunk = false
      hasCounts = false
      oldRem = 0
      newRem = 0
      continue
    }
    if (!inHunk) {
      if (line.startsWith('--- ') || line.startsWith('+++ ') || line === '---' || line === '+++') {
        flush()
        continue
      }
    } else if (
      line.startsWith('--- ')
      && lines[i + 1]?.startsWith('+++ ')
      && (!hasCounts || lines[i + 2]?.startsWith('@@'))
    ) {
      flush()
      inHunk = false
      hasCounts = false
      oldRem = 0
      newRem = 0
      continue
    }
    if (line.startsWith('\\')) {
      continue
    }
    if (line.startsWith('-')) {
      if (newLines.length > 0) flush()
      oldLines.push(line.slice(1))
      if (hasCounts && oldRem > 0) oldRem -= 1
    } else if (line.startsWith('+')) {
      newLines.push(line.slice(1))
      if (hasCounts && newRem > 0) newRem -= 1
    } else {
      flush()
      if (hasCounts && (line.startsWith(' ') || (inHunk && line === ''))) {
        if (oldRem > 0) oldRem -= 1
        if (newRem > 0) newRem -= 1
      }
    }
    if (inHunk && hasCounts && oldRem === 0 && newRem === 0) {
      inHunk = false
      hasCounts = false
    }
  }
  flush()
  return pairs
}

const firstNonEmptyLine = lines => {
  for (const line of lines) {
    if (String(line ?? '').trim().length > 0) return line
  }
  return lines[0] ?? ''
}

/**
 * Extract line additions/deletions and trimmed hunks from an edit/write/patch tool call.
 */
export function extractEditStats(toolName, rawArgs, toolResultData = null) {
  const isEdit = isEditToolName(toolName)
  const empty = {
    isEdit,
    added: 0,
    removed: 0,
    additions: 0,
    deletions: 0,
    pairs: [],
    delLine: '',
    addLine: '',
  }
  if (!isEdit) return empty

  const args = parseArgsObject(rawArgs) ?? {}
  const pairs = []

  const pushPair = (oldVal, newVal) => {
    const oldRaw = oldVal == null ? [] : splitCleanLines(oldVal)
    const newRaw = newVal == null ? [] : splitCleanLines(newVal)
    const trimmed = trimSharedContext(oldRaw, newRaw)
    if (trimmed.oldLines.length > 0 || trimmed.newLines.length > 0) {
      pairs.push(trimmed)
    }
  }

  const editList = Array.isArray(args.edits)
    ? args.edits
    : (Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : null)
  if (editList) {
    for (const item of editList) {
      if (!item || typeof item !== 'object') continue
      const oldVal = item.old_string ?? item.oldString ?? item.oldText ?? item.TargetContent ?? item.search ?? ''
      const newVal = item.new_string ?? item.newString ?? item.newText ?? item.ReplacementContent ?? item.replace ?? ''
      pushPair(oldVal, newVal)
    }
  }

  const hasSingleOld = args.old_string !== undefined || args.oldString !== undefined
    || args.oldText !== undefined || args.TargetContent !== undefined || args.search !== undefined
  const hasSingleNew = args.new_string !== undefined || args.newString !== undefined
    || args.newText !== undefined || args.ReplacementContent !== undefined || args.replace !== undefined
  if (pairs.length === 0 && (hasSingleOld || hasSingleNew)) {
    const oldVal = args.old_string ?? args.oldString ?? args.oldText ?? args.TargetContent ?? args.search ?? ''
    const newVal = args.new_string ?? args.newString ?? args.newText ?? args.ReplacementContent ?? args.replace ?? ''
    pushPair(oldVal, newVal)
  }

  const patchText = args.diff ?? args.patch ?? args.udiff
    ?? toolResultData?.diff ?? toolResultData?.patch ?? toolResultData?.metadata?.diff
  if (pairs.length === 0 && typeof patchText === 'string' && patchText.trim()) {
    pairs.push(...parseUnifiedDiffPairs(patchText))
  }

  const writeContent = args.content ?? args.CodeContent ?? args.text
  if (pairs.length === 0 && typeof writeContent === 'string') {
    const lines = splitCleanLines(writeContent)
    if (lines.length > 0 && !(lines.length === 1 && lines[0] === '')) {
      pairs.push({ oldLines: [], newLines: lines })
    }
  }

  let added = 0
  let removed = 0
  for (const p of pairs) {
    removed += p.oldLines.length
    added += p.newLines.length
  }

  const firstPair = pairs[0]
  const delLine = firstPair && firstPair.oldLines.length > 0 ? firstNonEmptyLine(firstPair.oldLines) : ''
  const addLine = firstPair && firstPair.newLines.length > 0 ? firstNonEmptyLine(firstPair.newLines) : ''

  return {
    isEdit: true,
    added,
    removed,
    additions: added,
    deletions: removed,
    pairs,
    delLine,
    addLine,
  }
}

/**
 * Convenience wrapper accepting `(toolCallData, toolResultData)`.
 * Returns null if the call is not an edit or carries no diff changes.
 */
export function extractEditDiffSummary(toolCallData, toolResultData = null) {
  if (!toolCallData || typeof toolCallData !== 'object') return null
  const name = toolCallData.name ?? toolCallData.toolName
  const rawArgs = toolCallData.arguments ?? toolCallData.input
  const stats = extractEditStats(name, rawArgs, toolResultData)
  if (!stats.isEdit || (stats.added === 0 && stats.removed === 0 && stats.pairs.length === 0)) {
    return null
  }
  return stats
}

/**
 * Keep the SGR colour runs embedded in an indent (the Style 2 process-tree rail is
 * pre-painted by the caller) and strip every other terminal control from the text
 * between them, so the rail keeps its colour instead of being flattened.
 */
function keepIndentSgr(text) {
  const source = String(text ?? '')
  const parts = []
  let last = 0
  for (const match of source.matchAll(/\u001b\[[0-9;]*m/g)) {
    parts.push(stripTerminalControls(source.slice(last, match.index), { preserveNewlines: false }))
    parts.push(match[0])
    last = match.index + match[0].length
  }
  parts.push(stripTerminalControls(source.slice(last), { preserveNewlines: false }))
  return parts.join('')
}

/**
 * Compact inline simplified red/green edit diff preview for Style 2 expanded edit steps.
 * Auto-hidden (`[]`) when `width <= 80` (narrow screens and narrow split panes).
 */
export function renderInlineEditDiff(statsOrArgs, options = {}) {
  const {
    width = 120,
    palette = null,
    maxLines = 4,
    indent = '     ',
    toolName = 'edit',
  } = options ?? {}

  if (!Number.isFinite(width) || width <= 80) return []
  if (!statsOrArgs) return []

  const stats = (typeof statsOrArgs === 'object' && Array.isArray(statsOrArgs.pairs))
    ? statsOrArgs
    : extractEditStats(toolName, statsOrArgs)
  if (!stats.isEdit) return []

  const pairs = stats.pairs ?? []
  const hasAnyLine = pairs.some(p => p.oldLines.length > 0 || p.newLines.length > 0) || Boolean(stats.delLine || stats.addLine)
  if (!hasAnyLine) return []

  const pal = palette ?? {}
  const reset = pal.reset || ''
  const delCol = reset ? (pal.error || '') : ''
  const addCol = reset ? (pal.success || '') : ''
  const mutedCol = reset ? (pal.systemMuted || pal.dim || '') : ''

  const rawIndent = String(indent ?? '     ')
  const safeIndent = stripTerminalControls(rawIndent, { preserveNewlines: false })
  const indentW = visibleWidth(safeIndent)
  const displayIndent = safeIndent === rawIndent ? safeIndent : keepIndentSgr(rawIndent)
  const avail = Math.max(8, width - indentW)

  const singlePair = pairs.length === 1 ? pairs[0] : null
  const isSingleOneLiner = Boolean(
    singlePair
    && singlePair.oldLines.length <= 1
    && singlePair.newLines.length <= 1
    && stats.delLine !== ''
    && stats.addLine !== '',
  )

  if (isSingleOneLiner && avail >= 24) {
    const arrow = ' \u2192 '
    const fixedW = 2 + visibleWidth(arrow) + 2 // "- " + " → " + "+ "
    const sideBudget = Math.max(6, Math.floor((avail - fixedW) / 2))
    const rightBudget = Math.max(6, avail - fixedW - sideBudget)
    const delText = clipFlat(stats.delLine, sideBudget)
    const addText = clipFlat(stats.addLine, rightBudget)
    const delSeg = delCol ? (delCol + '- ' + delText + reset) : ('- ' + delText)
    const arrowSeg = mutedCol ? (mutedCol + arrow + reset) : arrow
    const addSeg = addCol ? (addCol + '+ ' + addText + reset) : ('+ ' + addText)
    const line = displayIndent + delSeg + arrowSeg + addSeg
    return [visibleWidth(line) <= width ? line : clipTo(line, width, { ellipsis: '\u2026' })]
  }

  const allDel = []
  const allAdd = []
  for (const p of pairs) {
    for (const l of p.oldLines) allDel.push(l)
    for (const l of p.newLines) allAdd.push(l)
  }
  if (allDel.length === 0 && stats.delLine) allDel.push(stats.delLine)
  if (allAdd.length === 0 && stats.addLine) allAdd.push(stats.addLine)

  const cap = Math.max(1, Math.trunc(maxLines))
  const delCap = allAdd.length === 0 ? cap : Math.max(1, Math.ceil(cap / 2))
  const shownDel = allDel.slice(0, delCap)
  const addCap = Math.max(0, cap - shownDel.length)
  const shownAdd = allAdd.slice(0, addCap > 0 ? addCap : (allDel.length === 0 ? cap : 0))
  const omitted = (allDel.length - shownDel.length) + (allAdd.length - shownAdd.length)

  const out = []
  const lineBudget = Math.max(6, avail - 2)
  for (const raw of shownDel) {
    const text = clipFlat(raw, lineBudget)
    const row = displayIndent + (delCol ? delCol + '- ' + text + reset : '- ' + text)
    out.push(visibleWidth(row) <= width ? row : clipTo(row, width, { ellipsis: '\u2026' }))
  }
  for (const raw of shownAdd) {
    const text = clipFlat(raw, lineBudget)
    const row = displayIndent + (addCol ? addCol + '+ ' + text + reset : '+ ' + text)
    out.push(visibleWidth(row) <= width ? row : clipTo(row, width, { ellipsis: '\u2026' }))
  }
  if (omitted > 0) {
    const notice = LABELS.moreLines(omitted)
    const row = displayIndent + (mutedCol ? mutedCol + notice + reset : notice)
    out.push(visibleWidth(row) <= width ? row : clipTo(row, width, { ellipsis: '\u2026' }))
  }
  return out
}
