// The right-hand panel, shown only at the wide breakpoint. It holds the
// numbers you want to glance at rather than read: how full the context is,
// which model is answering, how big the Session is, and latest work-state.
import { visibleWidth, clipFlat, clipTo, padTo } from './width.mjs'
import { breakpoint, sidePanelWidth } from './responsive.mjs'
import { renderUserText, shortCwd } from '../render/text.mjs'
import { formatDuration } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { classifyInboxOrUserEvent, parseWorkState } from './background.mjs'
import { resolveContextPressure, resolveTimingStats } from './view.mjs'
import { countActiveBackground } from './status-bar.mjs'
import { renderPixelSprite, MASCOT_POSES } from './ascii-art.mjs'
import { artPackOf } from './art-pack.mjs'

const CHROMATIC_SGR_RE = /(?:^|\[|;)(?:3[0-8]|4[0-8]|9[0-7]|10[0-7])(?:;|m|$)/
const isMonoPal = pal => Boolean(
  pal && !['user', 'assistant', 'tool', 'job', 'error', 'accent', 'heading', 'border'].some(
    k => CHROMATIC_SGR_RE.test(String(pal[k] ?? '')),
  ),
)

// Section marks. Geometric shapes rather than pictographs: they stay one cell
// wide in a monospace font and read as part of the same family as ● ◇ ▓.
const SECTION_ICONS = {
  '上下文': '▤',   // 上下文 ▤
  '模型': '◈',         // 模型   ◈
  '会话': '▣',         // 会话   ▣
  '当前进展': '◎', // 当前进展 ◎
  '看板娘': '✦︎', // 看板娘 ✦︎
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
    let text = renderUserText(event)
    if (!text && event?.type === 'agent/inbox/spliced') {
      const parts = []
      for (const entry of event.data?.inserted ?? []) {
        if (typeof entry?.text === 'string') parts.push(entry.text)
        for (const b of entry?.content ?? []) if (b?.type === 'text' && b.text != null) parts.push(String(b.text))
      }
      text = stripTerminalControls(parts.join('\n'), { preserveNewlines: true })
    }
    const ws = parseWorkState(text)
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
} = {}) {
  if (breakpoint(columns) !== 'wide') return null
  const width = sidePanelWidth(columns)
  const inner = Math.max(8, width - 3)
  const C = palette && palette.reset ? palette : null
  const pack = artPackOf(palette)
  const rows = []

  const heading = text => {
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
    const icon = SECTION_ICONS[text]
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

  const ctxInfo = resolveContextPressure(state)
  heading('上下文')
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
      const alertText = percent >= 90 ? '高水位 · 建议新开/压缩' : '接近上限'
      const alertCol = percent >= 90 ? (C?.error || '') : (C?.warning || '')
      field('alert', alertText, alertCol)
    }
  } else {
    field('tokens', '?')
  }

  heading('模型')
  const selection = state?.projections?.modelSelection
  const model = selection?.next ?? selection?.lastUsed
  field('name', model?.model ?? '?')
  if (model?.reasoningEffort) field('effort', model.reasoningEffort)
  const usage = state?.projections?.tokenUsage
  if (usage?.outputTokens !== undefined) field('out', compactNum(usage.outputTokens))

  const timing = resolveTimingStats(state, extra, now)
  heading('会话')
  if (state?.header?.cwd) field('cwd', shortCwd(state.header.cwd))
  field('events', state?.events?.length ?? 0)
  field('preset', state?.header?.agentPreset ?? '?')
  if (extra?.queueSize) field('queue', extra.queueSize)
  const bg = countActiveBackground(state)
  if (bg.jobs > 0 || bg.agents > 0) {
    field(
      'active',
      [bg.jobs > 0 ? bg.jobs + ' job' : '', bg.agents > 0 ? bg.agents + ' agent' : ''].filter(Boolean).join(' · '),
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
  if (state?.hasMore) field('history', '更多可加载')

  if (sidepanelWorkState !== false) {
    const ws = extractLatestWorkState(state?.events)
    const projGoal = clipFlat(
      String(state?.projections?.goal?.objective ?? state?.projections?.goal?.title ?? (typeof state?.projections?.goal === 'string' ? state.projections.goal : '')),
      inner,
    )
    const todos = Array.isArray(state?.projections?.todos) ? state.projections.todos : []
    if (ws || projGoal || todos.length > 0) {
      heading('当前进展')
      if (ws?.goal || projGoal) field('goal', ws?.goal || projGoal)
      if (ws?.next) field('next', ws.next)
      if (todos.length > 0) {
        const doneCount = todos.filter(t => t?.status === 'completed').length
        field('todos', doneCount + '/' + todos.length + ' 完成', doneCount === todos.length ? (C?.success || null) : (C?.accent || null))
        const activeTodo = todos.find(t => t?.status === 'in_progress') ?? todos.find(t => t?.status !== 'completed')
        if (activeTodo?.content) field('doing', activeTodo.content, C?.info || null)
      }
    }
  }

  if (mascotPose && Object.hasOwn(MASCOT_POSES, mascotPose)) {
    const poseSpec = MASCOT_POSES[mascotPose]
    heading('看板娘')
    field('mood', poseSpec.label)
    if (maxRows === 0 || rows.length + 4 <= maxRows) {
      const cap = C && !isMonoPal(C) ? (capability || 'truecolor') : 'none'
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
