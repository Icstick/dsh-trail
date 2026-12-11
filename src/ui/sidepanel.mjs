// The right-hand panel, shown only at the wide breakpoint. It holds the
// numbers you want to glance at rather than read: pending inbox alerts, context,
// model, session (+ async git dirty status), parallel agents, recent activity,
// work-state progress, and mascot with priority-based elastic height pruning.
import { visibleWidth, clipFlat, clipTo, padTo } from './width.mjs'
import { breakpoint, sidePanelWidth } from './responsive.mjs'
import { rawTextOf, shortCwd } from '../render/text.mjs'
import { cleanInline, formatDuration } from '../render/text-utils.mjs'
import { S, CHECK } from '../render/symbols.mjs'
import { classifyInboxOrUserEvent, parseWorkState } from './background.mjs'
import {
  selectSessionMetrics,
  selectRecentActivity,
  resolveGitStatusSummary,
  formatGitStatusText,
} from './session-metrics.mjs'
import { isChromaticPalette } from './ansi.mjs'
import { renderPixelSprite, MASCOT_POSES } from './ascii-art.mjs'
import { artPackOf } from './art-pack.mjs'
import { normalizeDrawerTab, renderDrawerTabBar } from './sidepanel-drawer.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('sidepanel', {
  pendingAlert: '待答',
  pendingCountHint: n => n + ' 条待答 · /inbox',
  pendingItemFallback: '等待确认',
  context: '上下文',
  model: '模型',
  session: '会话',
  parallel: '并行',
  parallelMore: n => '… 另有 ' + n + ' 个',
  recent: '近期改动',
  recentActivity: '近期活动',
  progress: '当前进展',
  mascot: '看板娘',
  alertHigh: '高水位 · 建议新开/压缩',
  alertNear: '接近上限',
  moreHistory: '更多可加载',
  statePending: '待答',
  stateError: '报错',
  stateRunning: '运行中',
  sessionFallback: '会话',
  bgJobs: n => n + ' job',
  bgAgents: n => n + ' agent',
  todosDone: (done, total) => done + '/' + total + ' 完成',
})

// Section marks. Geometric / VS15-safe shapes that stay one cell wide.
const SECTION_ICONS = {
  pendingAlert: S.approval,
  context: '▤',
  model: '◈',
  session: '▣',
  parallel: '◉',
  recent: '✎',
  recentActivity: '✎',
  progress: '◎',
  mascot: S.reasoning,
}

const MAX_PARALLEL_ROWS = 4

// Counts are read at a glance, not counted on fingers: 190572 is noise next to
// 190.6k, and the pair only needs to be comparable.
const compactNum = value => {
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value ?? '?')
  const abs = Math.abs(n)
  if (abs < 10000) return String(Math.round(n))
  if (abs < 1000000) return (n / 1000).toFixed(1).replace(/\.0$/u, '') + 'k'
  return (n / 1000000).toFixed(1).replace(/\.0$/u, '') + 'M'
}

const bar = (percent, cells, pack = 'default') => {
  if (pack === 'engineering') {
    const track = Math.max(2, cells - 2)
    const filled = Math.max(0, Math.min(track, Math.round((percent / 100) * track)))
    return '[' + '\u2588'.repeat(filled) + '\u2591'.repeat(track - filled) + ']'
  }
  if (pack === 'atelier') {
    const clamped = Math.max(0, Math.min(100, percent))
    const exact = (clamped / 100) * cells
    const full = Math.floor(exact)
    const hasMid = full < cells && (exact - full) >= 0.25 && clamped > 0 && clamped < 100
    const empty = Math.max(0, cells - full - (hasMid ? 1 : 0))
    return '\u2593'.repeat(full) + (hasMid ? '\u2592' : '') + '\u2591'.repeat(empty)
  }
  const filled = Math.max(0, Math.min(cells, Math.round((percent / 100) * cells)))
  return '\u2593'.repeat(filled) + '\u2591'.repeat(cells - filled)
}

const extractLatestWorkState = events => {
  if (!Array.isArray(events)) return null
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (classifyInboxOrUserEvent(event) !== 'work-state') continue
    // rawTextOf reads every shape a spliced entry can arrive in; the hand-rolled
    // loop that used to live here only knew two of them.
    const ws = parseWorkState(rawTextOf(event))
    if (ws && (ws.goal || ws.next)) return ws
  }
  return null
}

const shortFileLabel = rawPath => {
  const clean = cleanInline(rawPath)
  if (!clean) return ''
  const parts = clean.split(/[\\/]+/u).map(s => s.trim()).filter(Boolean)
  if (parts.length === 0) return clean
  return parts.length <= 2 ? parts.join('/') : parts.slice(-2).join('/')
}

/**
 * @returns {{ body: string[], width: number } | null} null when there is no room
 */
export function sidePanel(state, extra = {}, columns = 0, {
  palette = null,
  sidepanelWorkState = true,
  maxRows = 0,
  now = Date.now(),
  mascotPose = null,
  capability = null,
  drawer = null,
  inboxCount = 0,
  inboxItems = [],
  parallelSessions = [],
  gitStatus = undefined,
  isLocalHost = true,
  onGitStatusUpdate = null,
  showTabs = true,
} = {}) {
  if (breakpoint(columns) !== 'wide') return null
  const width = sidePanelWidth(columns)
  const inner = Math.max(8, width - 3)
  const lineMax = Math.max(8, width - 2)
  const C = palette && palette.reset ? palette : null
  const safeMaxRows = Number.isFinite(Number(maxRows)) && Number(maxRows) > 0
    ? Math.floor(Number(maxRows))
    : 0
  const safeInboxCount = Math.max(0, Math.trunc(Number(inboxCount) || 0))
  const drawerTab = drawer ? normalizeDrawerTab(drawer.tab) : 'status'
  const drawerFocused = Boolean(drawer?.focused)

  if (drawer && (drawerTab === 'monitor' || drawerTab === 'files' || drawerTab === 'git')) {
    const tabHeader = showTabs
      ? renderDrawerTabBar(lineMax, C, {
        tab: drawerTab,
        focused: drawerFocused,
        includeDivider: safeMaxRows === 0 || safeMaxRows >= 6,
        inboxCount: safeInboxCount,
      })
      : []
    const panelHeight = safeMaxRows > 0 ? Math.max(4, safeMaxRows - tabHeader.length) : 20
    const panelLines = typeof drawer.renderPanelBody === 'function'
      ? drawer.renderPanelBody(lineMax, C, { height: panelHeight, focused: drawerFocused })
      : []
    const combined = [...tabHeader, ...panelLines.map(line => clipTo(line, lineMax))]
    const body = safeMaxRows > 0 ? combined.slice(0, safeMaxRows) : combined
    return { body, width }
  }

  const pack = artPackOf(palette)

  const renderHeading = (key, { colorOverride = null, forceIcon = false } = {}) => {
    const text = LABELS[key] ?? key
    if (pack === 'engineering') {
      const cleanLabel = clipFlat(text, inner)
      const rem = Math.max(0, inner - visibleWidth(cleanLabel) - 1)
      if (C) {
        const hCol = colorOverride || C.heading || C.bold || ''
        const bCol = C.border || C.dim || ''
        if (rem >= 2 && bCol && hCol) {
          return hCol + cleanLabel + C.reset + bCol + ' ' + '\u2500'.repeat(rem) + C.reset
        }
        return hCol + clipFlat(rem >= 2 ? cleanLabel + ' ' + '\u2500'.repeat(rem) : cleanLabel, inner) + C.reset
      }
      return clipFlat(rem >= 2 ? cleanLabel + ' ' + '\u2500'.repeat(rem) : cleanLabel, inner)
    }
    const icon = SECTION_ICONS[key]
    const label = pack === 'atelier' && !forceIcon
      ? S.reasoning + ' ' + text
      : (icon ? icon + ' ' + text : text)
    const title = clipFlat(label, inner)
    if (!C) return title
    const hCol = colorOverride || C.heading || C.bold || ''
    return hCol ? hCol + title + C.reset : title
  }

  // One column for every label, so the values line up instead of stepping in
  // and out with the length of the word in front of them.
  const LABEL_W = 7
  const makeField = (label, value, valColor = null) => {
    const cleanLabel = clipFlat(label, LABEL_W)
    const prefix = '  ' + padTo(cleanLabel, LABEL_W) + ' '
    const budget = Math.max(1, inner - visibleWidth(prefix))
    const cleanVal = clipFlat(String(value ?? ''), budget)
    const plain = clipTo(prefix + cleanVal, lineMax)
    if (C) {
      // `dim` is SGR 2, which most terminals render as barely-there. The panel is
      // for glancing, not squinting, so labels use the muted *colour* instead.
      const labelCol = C.systemMuted || C.dim || ''
      const valCol = valColor || C.assistantText || C.assistant || ''
      return (labelCol ? labelCol + prefix + C.reset : prefix) + (valCol ? valCol + cleanVal + C.reset : cleanVal)
    }
    return plain
  }

  const paintLine = (text, color) => {
    const clipped = clipTo(text, lineMax)
    return C && color ? color + clipped + C.reset : clipped
  }

  // 1. Top compact 1-row tab bar (single pass, no divider)
  const tabHeader = showTabs && (safeMaxRows === 0 || safeMaxRows >= 4)
    ? renderDrawerTabBar(lineMax, C, {
      tab: 'status',
      focused: drawerFocused,
      includeDivider: false,
      inboxCount: safeInboxCount,
    })
    : []

  // 2. Block: pendingAlert (⚖︎ 待答)
  const pendingAlertLines = []
  if (safeInboxCount > 0) {
    const alertCol = C ? (C.warning || C.error || C.accent || '') : ''
    pendingAlertLines.push(renderHeading('pendingAlert', { colorOverride: alertCol, forceIcon: true }))
    pendingAlertLines.push(paintLine('  ' + LABELS.pendingCountHint(safeInboxCount), alertCol))
    const top = Array.isArray(inboxItems) && inboxItems.length > 0 ? inboxItems[0] : null
    if (top && typeof top === 'object') {
      const req = top.request && typeof top.request === 'object' ? top.request : null
      const eventObj = top.event && typeof top.event === 'object' ? top.event : null
      const toolName = cleanInline(
        req?.toolName
        ?? top.toolName
        ?? eventObj?.data?.toolName
        ?? eventObj?.data?.name
        ?? top.title
        ?? '',
      )
      const rawSid = String(top.agentId ?? top.sessionId ?? '').replace(/^session-/u, '')
      const shortId = cleanInline(rawSid).slice(0, 6)
      const promptText = cleanInline(
        top.questions?.[0]?.question
        ?? eventObj?.data?.questions?.[0]?.question
        ?? req?.displayReason?.zh
        ?? req?.displayReason?.en
        ?? req?.reason
        ?? top.prompt
        ?? top.question
        ?? top.reason
        ?? '',
      )
      const summary = [toolName || promptText || LABELS.pendingItemFallback, shortId ? '#' + shortId : '']
        .filter(Boolean)
        .join(' \u00b7 ')
      if (summary) {
        pendingAlertLines.push(paintLine('  ' + clipFlat(summary, inner), C ? (C.assistantText || C.assistant || alertCol) : ''))
      }
    }
  }

  // 3. Block: core (context + model + session)
  const { contextPressure: ctxInfo, timing, bgCounts: bg } = selectSessionMetrics(state, extra, now)

  const contextLines = [renderHeading('context')]
  if (ctxInfo) {
    const { percent, projectedTokens, contextWindow } = ctxInfo
    const warn = percent >= 85 ? ' !' : ''
    const barText = bar(percent, Math.max(6, inner - 8 - warn.length), pack) + ' ' + percent + '%' + warn
    const line = clipTo('  ' + barText, lineMax)
    if (C) {
      const col = percent >= 90 ? (C.error || '') : percent >= 70 ? (C.warning || '') : (C.accent || C.success || '')
      contextLines.push(col ? '  ' + col + line.slice(2) + C.reset : line)
    } else {
      contextLines.push(line)
    }
    contextLines.push(makeField('tokens', compactNum(projectedTokens) + ' / ' + compactNum(contextWindow)))
    if (percent >= 85) {
      const alertText = percent >= 90 ? LABELS.alertHigh : LABELS.alertNear
      const alertCol = percent >= 90 ? (C?.error || '') : (C?.warning || '')
      contextLines.push(makeField('alert', alertText, alertCol))
    }
  } else {
    contextLines.push(makeField('tokens', '?'))
  }

  const modelLines = [renderHeading('model')]
  const selection = state?.projections?.modelSelection
  const model = selection?.next ?? selection?.lastUsed
  modelLines.push(makeField('name', cleanInline(model?.model ?? '?', '?')))
  if (model?.reasoningEffort) modelLines.push(makeField('effort', cleanInline(model.reasoningEffort)))
  const usage = state?.projections?.tokenUsage
  if (usage?.outputTokens !== undefined) modelLines.push(makeField('out', compactNum(usage.outputTokens)))

  const sessionLines = [renderHeading('session')]
  if (state?.header?.cwd) sessionLines.push(makeField('cwd', shortCwd(state.header.cwd)))

  let branchText = null
  let branchDirty = false
  if (gitStatus !== undefined) {
    if (typeof gitStatus === 'string') {
      branchText = cleanInline(gitStatus) || null
      branchDirty = Boolean(branchText && /\([M?]\d+/u.test(branchText))
    } else if (gitStatus && typeof gitStatus === 'object') {
      branchDirty = Boolean(gitStatus.dirty || (Number(gitStatus.modified) || 0) > 0 || (Number(gitStatus.untracked) || 0) > 0)
      branchText = cleanInline(
        gitStatus.dirtyText
        || (gitStatus.branch
          ? formatGitStatusText(gitStatus.branch, gitStatus.modified, gitStatus.untracked)
          : ''),
      ) || null
    }
  } else if (state?.header?.cwd) {
    const summary = resolveGitStatusSummary(state.header.cwd, {
      isLocal: isLocalHost,
      now,
      onUpdate: onGitStatusUpdate,
    })
    if (summary?.dirtyText) {
      branchText = summary.dirtyText
      branchDirty = Boolean(summary.dirty)
    } else if (state?.header?.gitBranch) {
      branchText = cleanInline(state.header.gitBranch) || null
    }
  } else if (state?.header?.gitBranch) {
    branchText = cleanInline(state.header.gitBranch) || null
  }
  if (branchText) {
    const branchCol = branchDirty ? (C?.warning || C?.accent || null) : (C?.info || C?.accent || null)
    sessionLines.push(makeField('branch', branchText, branchCol))
  }

  sessionLines.push(makeField('events', state?.events?.length ?? 0))
  sessionLines.push(makeField('preset', cleanInline(state?.header?.agentPreset ?? '?', '?')))
  if (extra?.queueSize) sessionLines.push(makeField('queue', extra.queueSize))
  if (bg.jobs > 0 || bg.agents > 0) {
    sessionLines.push(makeField(
      'active',
      [bg.jobs > 0 ? LABELS.bgJobs(bg.jobs) : '', bg.agents > 0 ? LABELS.bgAgents(bg.agents) : ''].filter(Boolean).join(' \u00b7 '),
      C?.job || C?.accent || null,
    ))
  }
  if (extra?.running) {
    if (timing.elapsedMs !== null) sessionLines.push(makeField('elapsed', formatDuration(timing.elapsedMs)))
    if (timing.rateCps !== null) sessionLines.push(makeField('rate', timing.rateCps + ' c/s', C?.info || null))
  } else if (timing.lastTurnDurationMs !== null) {
    sessionLines.push(makeField('last', formatDuration(timing.lastTurnDurationMs)))
    if (timing.rateCps !== null) sessionLines.push(makeField('rate', timing.rateCps + ' c/s'))
  }
  if (state?.hasMore) sessionLines.push(makeField('history', LABELS.moreHistory))

  const coreWithBlanks = [...contextLines, '', ...modelLines, '', ...sessionLines]
  const coreCompact = [...contextLines, ...modelLines, ...sessionLines]

  // 4. Block: parallel (◉ 并行)
  const parallelLines = []
  const parallelList = Array.isArray(parallelSessions) ? parallelSessions.filter(Boolean) : []
  if (parallelList.length > 0) {
    parallelLines.push(renderHeading('parallel'))
    const hasOverflow = parallelList.length > MAX_PARALLEL_ROWS
    const shown = hasOverflow ? parallelList.slice(0, MAX_PARALLEL_ROWS - 1) : parallelList
    for (const item of shown) {
      const status = item.status
      let glyph = '\u25cb'
      let glyphCol = C ? (C.systemMuted || C.dim || '') : ''
      if (status === 'pending' || item.hasPending) {
        glyph = S.approval
        glyphCol = C ? (C.warning || C.error || '') : ''
      } else if (status === 'error' || item.lastError) {
        glyph = S.error
        glyphCol = C ? (C.error || '') : ''
      } else if (status === 'running' || item.running) {
        glyph = '\u25cf'
        glyphCol = C ? (C.accent || C.success || '') : ''
      } else if (status === 'done') {
        glyph = CHECK
        glyphCol = C ? (C.success || '') : ''
      }
      const subPrefix = (item.isSubagent || item.origin === 'subagent') ? '\u21b3 ' : ''
      const shortId = item.id ? '#' + cleanInline(String(item.id).replace(/^session-/u, '')).slice(0, 6) : ''
      const title = cleanInline(item.title || item.name || shortId || LABELS.sessionFallback, LABELS.sessionFallback)
      const detail = cleanInline(
        item.pendingTool
        || item.currentTool
        || item.tool
        || (status === 'pending' ? LABELS.statePending : status === 'error' ? LABELS.stateError : (item.running ? LABELS.stateRunning : '')),
      )
      const textBudget = Math.max(4, lineMax - 4)
      const rawBody = subPrefix + title + (detail ? ' \u00b7 ' + detail : '')
      const fittedBody = clipFlat(rawBody, textBudget)
      const glyphSeg = C && glyphCol ? glyphCol + glyph + C.reset : glyph
      const bodyCol = C ? (C.assistantText || C.assistant || '') : ''
      const bodySeg = C && bodyCol ? bodyCol + fittedBody + C.reset : fittedBody
      parallelLines.push(clipTo('  ' + glyphSeg + ' ' + bodySeg, lineMax))
    }
    if (hasOverflow) {
      const moreText = LABELS.parallelMore(parallelList.length - shown.length)
      parallelLines.push(paintLine('  ' + clipFlat(moreText, inner), C ? (C.systemMuted || C.dim || '') : ''))
    }
  }

  // 5. Block: recent (✎ 近期改动 / 活动) — zero extra RPC
  const recentLines = []
  const { recentFiles, recentTools } = selectRecentActivity(state, { maxFiles: 5, maxTools: 4 })
  if (recentFiles.length > 0 || recentTools.length > 0) {
    recentLines.push(renderHeading(recentFiles.length > 0 ? 'recent' : 'recentActivity'))
    for (const file of recentFiles) {
      const add = Math.max(0, Number(file.additions) || 0)
      const del = Math.max(0, Number(file.deletions) || 0)
      const deltaPartsPlain = []
      if (add > 0) deltaPartsPlain.push('+' + add)
      if (del > 0) deltaPartsPlain.push('-' + del)
      const deltaPlain = deltaPartsPlain.join(' ')
      const deltaW = deltaPlain ? visibleWidth(deltaPlain) + 1 : 0
      const pathBudget = Math.max(6, lineMax - 4 - deltaW)
      const pathText = clipFlat(shortFileLabel(file.path) || cleanInline(file.path), pathBudget)
      const bullet = C && C.tool ? C.tool + '\u2022' + C.reset : '\u2022'
      const pathSeg = C && (C.assistantText || C.assistant)
        ? (C.assistantText || C.assistant) + pathText + C.reset
        : pathText
      let deltaSeg = ''
      if (deltaPlain) {
        if (C) {
          const styledParts = []
          if (add > 0) styledParts.push(C.success ? C.success + '+' + add + C.reset : '+' + add)
          if (del > 0) styledParts.push(C.error ? C.error + '-' + del + C.reset : '-' + del)
          deltaSeg = ' ' + styledParts.join(' ')
        } else {
          deltaSeg = ' ' + deltaPlain
        }
      }
      recentLines.push(clipTo('  ' + bullet + ' ' + pathSeg + deltaSeg, lineMax))
    }
    for (const tool of recentTools) {
      const icon = tool.ok ? CHECK : S.error
      const iconCol = tool.ok ? (C?.success || '') : (C?.error || '')
      const iconSeg = C && iconCol ? iconCol + icon + C.reset : icon
      const label = cleanInline(tool.verb || tool.name, 'tool')
      const target = tool.target ? ' ' + cleanInline(tool.target) : ''
      const bodyText = clipFlat(label + target, Math.max(6, lineMax - 4))
      const bodyCol = tool.ok ? (C?.systemMuted || C?.dim || '') : (C?.error || '')
      const bodySeg = C && bodyCol ? bodyCol + bodyText + C.reset : bodyText
      recentLines.push(clipTo('  ' + iconSeg + ' ' + bodySeg, lineMax))
    }
  }

  // 6. Block: progress (◎ 当前进展)
  const progressLines = []
  if (sidepanelWorkState !== false) {
    const ws = extractLatestWorkState(state?.events)
    const projGoal = clipFlat(
      String(state?.projections?.goal?.objective ?? state?.projections?.goal?.title ?? (typeof state?.projections?.goal === 'string' ? state.projections.goal : '')),
      inner,
    )
    const todos = Array.isArray(state?.projections?.todos) ? state.projections.todos : []
    if (ws || projGoal || todos.length > 0) {
      progressLines.push(renderHeading('progress'))
      if (ws?.goal || projGoal) progressLines.push(makeField('goal', ws?.goal || projGoal))
      if (ws?.next) progressLines.push(makeField('next', ws.next))
      if (todos.length > 0) {
        const doneCount = todos.filter(t => t?.status === 'completed').length
        progressLines.push(makeField(
          'todos',
          LABELS.todosDone(doneCount, todos.length),
          doneCount === todos.length ? (C?.success || null) : (C?.accent || null),
        ))
        const activeTodo = todos.find(t => t?.status === 'in_progress') ?? todos.find(t => t?.status !== 'completed')
        if (activeTodo?.content) progressLines.push(makeField('doing', activeTodo.content, C?.info || null))
      }
    }
  }

  // 7. Block: mascot (✦︎ 看板娘)
  const mascotLines = []
  if (mascotPose && Object.hasOwn(MASCOT_POSES, mascotPose)) {
    const poseSpec = MASCOT_POSES[mascotPose]
    mascotLines.push(renderHeading('mascot'))
    mascotLines.push(makeField('mood', poseSpec.label))
    const cap = isChromaticPalette(C) ? (capability || 'truecolor') : 'none'
    const miniRows = renderPixelSprite(poseSpec.compact, cap)
    for (const r of miniRows) {
      mascotLines.push(clipTo('  ' + r, lineMax))
    }
  }

  // Priority-based elastic layout & bottom-anchoring:
  // pendingAlert > core > parallel > recent > progress > mascot
  const out = []
  const contentBudget = safeMaxRows > 0 ? Math.max(0, safeMaxRows - tabHeader.length) : Infinity

  if (pendingAlertLines.length > 0) {
    if (pendingAlertLines.length + 1 + coreWithBlanks.length <= contentBudget) {
      out.push(...pendingAlertLines, '', ...coreWithBlanks)
    } else if (pendingAlertLines.length + coreCompact.length <= contentBudget) {
      out.push(...pendingAlertLines, ...coreCompact)
    } else {
      out.push(...pendingAlertLines.slice(0, contentBudget))
      const rem = Math.max(0, contentBudget - out.length)
      if (rem > 0) out.push(...coreCompact.slice(0, rem))
    }
  } else {
    if (coreWithBlanks.length <= contentBudget) {
      out.push(...coreWithBlanks)
    } else if (coreCompact.length <= contentBudget) {
      out.push(...coreCompact)
    } else {
      out.push(...coreCompact.slice(0, contentBudget))
    }
  }

  let stoppedByBudget = out.length >= contentBudget
  for (const block of [parallelLines, recentLines, progressLines]) {
    if (block.length === 0) continue
    if (stoppedByBudget) break
    const sep = out.length > 0 ? 1 : 0
    const needed = block.length + sep
    if (safeMaxRows === 0 || out.length + needed <= contentBudget) {
      if (sep) out.push('')
      out.push(...block)
    } else {
      stoppedByBudget = true
    }
  }

  if (!stoppedByBudget && mascotLines.length > 0) {
    const sep = out.length > 0 ? 1 : 0
    const needed = mascotLines.length + sep
    if (safeMaxRows === 0) {
      if (sep) out.push('')
      out.push(...mascotLines)
    } else if (out.length + needed <= contentBudget) {
      const usedRows = tabHeader.length + out.length + mascotLines.length
      const padBlank = Math.max(sep, safeMaxRows - usedRows)
      for (let i = 0; i < padBlank; i += 1) out.push('')
      out.push(...mascotLines)
    }
  }

  const combined = [...tabHeader, ...out]
  const body = safeMaxRows > 0 ? combined.slice(0, safeMaxRows) : combined

  return { body, width }
}

/** Total columns a pane needs when the panel is showing. */
export const panelOverhead = panel => (panel ? panel.width + 1 : 0)

export { visibleWidth }
