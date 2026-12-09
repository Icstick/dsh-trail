// The right-hand panel, shown only at the wide breakpoint. It holds the
// numbers you want to glance at rather than read: how full the context is,
// which model is answering, how big the Session is, and latest work-state.
import { visibleWidth, clipFlat, clipTo, padTo } from './width.mjs'
import { breakpoint, sidePanelWidth } from './responsive.mjs'
import { rawTextOf, shortCwd } from '../render/text.mjs'
import { formatDuration } from '../render/text-utils.mjs'
import { classifyInboxOrUserEvent, parseWorkState } from './background.mjs'
import { selectSessionMetrics } from './session-metrics.mjs'
import { isChromaticPalette } from './ansi.mjs'
import { renderPixelSprite, MASCOT_POSES } from './ascii-art.mjs'
import { artPackOf } from './art-pack.mjs'
import { normalizeDrawerTab, renderDrawerTabBar } from './sidepanel-drawer.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('sidepanel', {
  context: '上下文',
  model: '模型',
  session: '会话',
  progress: '当前进展',
  mascot: '看板娘',
  alertHigh: '高水位 · 建议新开/压缩',
  alertNear: '接近上限',
  moreHistory: '更多可加载',
  bgJobs: n => n + ' job',
  bgAgents: n => n + ' agent',
  todosDone: (done, total) => done + '/' + total + ' 完成',
})

// Section marks. Geometric shapes rather than pictographs: they stay one cell
// wide in a monospace font and read as part of the same family as ● ◇ ▓.
const SECTION_ICONS = {
  context: '▤',
  model: '◈',
  session: '▣',
  progress: '◎',
  mascot: '✦︎',
}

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
} = {}) {
  if (breakpoint(columns) !== 'wide') return null
  const width = sidePanelWidth(columns)
  const inner = Math.max(8, width - 3)
  const C = palette && palette.reset ? palette : null
  const drawerTab = drawer ? normalizeDrawerTab(drawer.tab) : 'status'
  const drawerFocused = Boolean(drawer?.focused)
  const drawerActive = Boolean(drawer && (drawer.active || drawerFocused || drawerTab !== 'status' || drawer.isActive?.()))

  if (drawerActive) {
    const tabHeader = renderDrawerTabBar(width - 2, C, {
      tab: drawerTab,
      focused: drawerFocused,
      includeDivider: maxRows === 0 || maxRows >= 6,
    })
    if (drawerTab === 'files' || drawerTab === 'git') {
      const panelHeight = maxRows > 0 ? Math.max(4, maxRows - tabHeader.length) : 20
      const panelLines = typeof drawer.renderPanelBody === 'function'
        ? drawer.renderPanelBody(width - 2, C, { height: panelHeight, focused: drawerFocused })
        : []
      const combined = [...tabHeader, ...panelLines.map(line => clipTo(line, width - 2))]
      const body = maxRows > 0 && combined.length > maxRows ? combined.slice(0, maxRows) : combined
      return { body, width }
    }
    const statusBudget = maxRows > 0 ? Math.max(1, maxRows - tabHeader.length) : 0
    const statusRes = sidePanel(state, extra, columns, {
      palette,
      sidepanelWorkState,
      maxRows: statusBudget,
      now,
      mascotPose,
      capability,
    })
    const combined = [...tabHeader, ...(statusRes?.body ?? [])]
    const body = maxRows > 0 && combined.length > maxRows ? combined.slice(0, maxRows) : combined
    return { body, width }
  }

  const pack = artPackOf(palette)
  const rows = []

  const heading = key => {
    const text = LABELS[key] ?? key
    if (rows.length > 0) rows.push('')
    if (pack === 'engineering') {
      const cleanLabel = clipFlat(text, inner)
      const rem = Math.max(0, inner - visibleWidth(cleanLabel) - 1)
      if (C) {
        const hCol = C.heading || C.bold || ''
        const bCol = C.border || C.dim || ''
        if (rem >= 2 && bCol && hCol) {
          rows.push(hCol + cleanLabel + C.reset + bCol + ' ' + '\u2500'.repeat(rem) + C.reset)
        } else {
          rows.push(hCol + clipFlat(rem >= 2 ? cleanLabel + ' ' + '\u2500'.repeat(rem) : cleanLabel, inner) + C.reset)
        }
      } else {
        rows.push(clipFlat(rem >= 2 ? cleanLabel + ' ' + '\u2500'.repeat(rem) : cleanLabel, inner))
      }
      return
    }
    const icon = SECTION_ICONS[key]
    const label = pack === 'atelier'
      ? '\u2726\uFE0E ' + text
      : (icon ? icon + ' ' + text : text)
    const title = clipFlat(label, inner)
    rows.push(C ? (C.heading || C.bold || '') + title + C.reset : title)
  }

  // One column for every label, so the values line up instead of stepping in
  // and out with the length of the word in front of them.
  const LABEL_W = 7
  const field = (label, value, valColor = null) => {
    const cleanLabel = clipFlat(label, LABEL_W)
    const prefix = '  ' + padTo(cleanLabel, LABEL_W) + ' '
    const budget = Math.max(1, inner - visibleWidth(prefix))
    const cleanVal = clipFlat(String(value ?? ''), budget)
    const plain = clipTo(prefix + cleanVal, width - 2)
    if (C) {
      // `dim` is SGR 2, which most terminals render as barely-there. The panel is
      // for glancing, not squinting, so labels use the muted *colour* instead.
      const labelCol = C.systemMuted || C.dim || ''
      const valCol = valColor || C.assistantText || C.assistant || ''
      rows.push((labelCol ? labelCol + prefix + C.reset : prefix) + (valCol ? valCol + cleanVal + C.reset : cleanVal))
    } else {
      rows.push(plain)
    }
  }

  const { contextPressure: ctxInfo, timing, bgCounts: bg } = selectSessionMetrics(state, extra, now)
  heading('context')
  if (ctxInfo) {
    const { percent, projectedTokens, contextWindow } = ctxInfo
    const warn = percent >= 85 ? ' !' : ''
    const barText = bar(percent, Math.max(6, inner - 8 - warn.length), pack) + ' ' + percent + '%' + warn
    const line = clipTo('  ' + barText, width - 2)
    if (C) {
      const col = percent >= 90 ? (C.error || '') : percent >= 70 ? (C.warning || '') : (C.accent || C.success || '')
      rows.push(col ? '  ' + col + line.slice(2) + C.reset : line)
    } else {
      rows.push(line)
    }
    field('tokens', compactNum(projectedTokens) + ' / ' + compactNum(contextWindow))
    if (percent >= 85) {
      const alertText = percent >= 90 ? LABELS.alertHigh : LABELS.alertNear
      const alertCol = percent >= 90 ? (C?.error || '') : (C?.warning || '')
      field('alert', alertText, alertCol)
    }
  } else {
    field('tokens', '?')
  }

  heading('model')
  const selection = state?.projections?.modelSelection
  const model = selection?.next ?? selection?.lastUsed
  field('name', model?.model ?? '?')
  if (model?.reasoningEffort) field('effort', model.reasoningEffort)
  const usage = state?.projections?.tokenUsage
  if (usage?.outputTokens !== undefined) field('out', compactNum(usage.outputTokens))

  heading('session')
  if (state?.header?.cwd) field('cwd', shortCwd(state.header.cwd))
  field('events', state?.events?.length ?? 0)
  field('preset', state?.header?.agentPreset ?? '?')
  if (extra?.queueSize) field('queue', extra.queueSize)
  if (bg.jobs > 0 || bg.agents > 0) {
    field(
      'active',
      [bg.jobs > 0 ? LABELS.bgJobs(bg.jobs) : '', bg.agents > 0 ? LABELS.bgAgents(bg.agents) : ''].filter(Boolean).join(' · '),
      C?.job || C?.accent || null,
    )
  }
  if (extra?.running) {
    if (timing.elapsedMs !== null) field('elapsed', formatDuration(timing.elapsedMs))
    if (timing.rateCps !== null) field('rate', timing.rateCps + ' c/s', C?.info || null)
  } else if (timing.lastTurnDurationMs !== null) {
    field('last', formatDuration(timing.lastTurnDurationMs))
    if (timing.rateCps !== null) field('rate', timing.rateCps + ' c/s')
  }
  if (state?.hasMore) field('history', LABELS.moreHistory)

  if (sidepanelWorkState !== false) {
    const ws = extractLatestWorkState(state?.events)
    const projGoal = clipFlat(
      String(state?.projections?.goal?.objective ?? state?.projections?.goal?.title ?? (typeof state?.projections?.goal === 'string' ? state.projections.goal : '')),
      inner,
    )
    const todos = Array.isArray(state?.projections?.todos) ? state.projections.todos : []
    if (ws || projGoal || todos.length > 0) {
      heading('progress')
      if (ws?.goal || projGoal) field('goal', ws?.goal || projGoal)
      if (ws?.next) field('next', ws.next)
      if (todos.length > 0) {
        const doneCount = todos.filter(t => t?.status === 'completed').length
        field('todos', LABELS.todosDone(doneCount, todos.length), doneCount === todos.length ? (C?.success || null) : (C?.accent || null))
        const activeTodo = todos.find(t => t?.status === 'in_progress') ?? todos.find(t => t?.status !== 'completed')
        if (activeTodo?.content) field('doing', activeTodo.content, C?.info || null)
      }
    }
  }

  if (mascotPose && Object.hasOwn(MASCOT_POSES, mascotPose)) {
    const poseSpec = MASCOT_POSES[mascotPose]
    heading('mascot')
    field('mood', poseSpec.label)
    if (maxRows === 0 || rows.length + 4 <= maxRows) {
      const cap = isChromaticPalette(C) ? (capability || 'truecolor') : 'none'
      const miniRows = renderPixelSprite(poseSpec.compact, cap)
      for (const r of miniRows) {
        rows.push(clipTo('  ' + r, width - 2))
      }
    }
  }

  const body = maxRows > 0 && rows.length > maxRows
    ? rows.filter(r => r !== '').slice(0, maxRows)
    : rows

  return { body, width }
}

/** Total columns a pane needs when the panel is showing. */
export const panelOverhead = panel => (panel ? panel.width + 1 : 0)

export { visibleWidth }
