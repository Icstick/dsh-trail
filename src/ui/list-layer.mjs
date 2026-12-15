// A panel you can walk around in: the same layer the popups already use, with a
// cursor, sliding viewport, optional '/' live filter, and a few keys. Commands
// build the rows and the actions; this module only moves the cursor, filters,
// and forwards keys, so nothing about the Host leaks in here.
//
// Row shape: { label, parts?, filterText?, onEnter?, keystrokes?: { d: fn, s: fn, ... } }
// `parts` is [{ text, match? }] for a row that wants its match painted: the
// panel clips the join and only then colours it. `label` stays the plain text.
// Panel shape lives on ui.list: { title, allRows, rows, index, scrollOffset, pageSize, hint, onKey?, filterable?, filtering?, filter? }
import { cleanInline } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipWithEllipsis, graphemeWidth, padTo, segmentGraphemes, visibleWidth } from './width.mjs'
import { normalizeKey } from './keymap.mjs'
import { renderCard, cardDimensions } from './card.mjs'
import { artPackOf } from './art-pack.mjs'
import { paintMatch } from './session-index.mjs'
import { clampViewport } from './raw-screen.mjs'
import { isPrintable, editLineKey } from './input-editor.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('listLayer', {
  aboveMore: n => '\u25b2 \u4e0a\u65b9\u8fd8\u6709 ' + n + ' \u9879',
  belowMore: n => '\u25bc \u4e0b\u65b9\u8fd8\u6709 ' + n + ' \u9879',
  compactIndicators: (above, below) => '\u25b2' + above + ' \u25bc' + below,
  filterPrompt: '/ ',
  filterPlaceholder: '输入关键词过滤…',
  noMatches: '  无匹配项',
  filterHintTag: ' · / 过滤',
  filteringHint: '输入过滤 · ↑↓ 选 · Enter 确认 · Esc 退过滤',
})

// One part of a row: sanitized, folded to single spaces, but not trimmed -- the
// seams between parts are the caller's spacing and they have to survive.
const partText = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ')

const rowPlainLabel = row => {
  const parts = Array.isArray(row?.parts) && row.parts.length > 0 ? row.parts : null
  return parts
    ? cleanInline(parts.map(part => partText(part?.text)).join(''))
    : cleanInline(row?.label ?? '')
}

const rowSearchText = row => {
  if (typeof row?.filterText === 'string' && row.filterText !== '') {
    return cleanInline(row.filterText)
  }
  return rowPlainLabel(row)
}

/**
 * Clip a row that arrived as `parts` ([{ text, match? }]) and paint what is left.
 *
 * The parts are joined, measured and clipped as one plain string, and only the
 * surviving graphemes are wrapped in colour. Clipping after colouring is what
 * breaks here: the clip can cut the reset off the end and the colour then runs
 * into whatever is drawn next. Returns null when the joined text would not
 * sanitize to itself (a trim or a fold that moved the seams), so the caller can
 * fall back to the plain label.
 */
const clipParts = (parts, budget, paint) => {
  const joined = parts.map(part => partText(part?.text)).join('')
  if (joined === '' || cleanInline(joined) !== joined) return null
  const ellipsis = '\u2026'
  const ellipsisWidth = visibleWidth(ellipsis)
  // Same budget arithmetic as clipTo: the ellipsis is charged up front, and only
  // a too-small budget spends it on text instead.
  const width = visibleWidth(joined)
  const inner = width > budget ? (ellipsisWidth <= budget ? budget - ellipsisWidth : budget) : budget
  if (inner < 0) return null
  let used = 0
  let out = ''
  let overflow = false
  for (const part of parts) {
    let kept = ''
    for (const seg of segmentGraphemes(partText(part?.text))) {
      const segWidth = graphemeWidth(seg, used)
      if (used + segWidth > inner) { overflow = true; break }
      kept += seg
      used += segWidth
    }
    if (kept !== '') out += paint(kept, part?.match)
    if (overflow) break
  }
  return width > inner ? out + ellipsis : out
}

const DEFAULT_VIEW_SIZE = 12

export { clampViewport }

const applyListFilter = list => {
  const all = Array.isArray(list.allRows) ? list.allRows : (Array.isArray(list.rows) ? list.rows : [])
  const needle = cleanInline(list.filter ?? '').trim().toLowerCase()
  list.rows = list.filterRows ? list.filterRows(needle) : needle
    ? all.filter(row => rowSearchText(row).toLowerCase().includes(needle))
    : all
  list.index = 0
  list.scrollOffset = 0
  clampViewport(list, list.lastViewSize ?? DEFAULT_VIEW_SIZE, DEFAULT_VIEW_SIZE)
}

export function openList(ui, { title, rows, hint = '', onKey = null, pageSize = 10, filterable = false }) {
  const allRows = Array.isArray(rows) ? rows : []
  ui.list = {
    title: title ?? '',
    allRows,
    rows: allRows,
    index: 0,
    scrollOffset: 0,
    pageSize: Math.max(1, Math.floor(Number(pageSize) || 10)),
    lastViewSize: DEFAULT_VIEW_SIZE,
    hint: hint ?? '',
    onKey,
    filterable: Boolean(filterable),
    filtering: false,
    filter: '',
  }
  return ui.list
}

export function closeList(ui) { ui.list = null }

export function move(list, delta) {
  if (!list || !Array.isArray(list.rows) || list.rows.length === 0) return
  const len = list.rows.length
  const step = Math.trunc(Number(delta) || 0)
  list.index = (((Number(list.index) || 0) + step) % len + len) % len
  clampViewport(list, list.lastViewSize ?? DEFAULT_VIEW_SIZE, DEFAULT_VIEW_SIZE)
}

/** Lines for the layer stack, rendered as a bounded rounded card with viewport scrolling. */
export function listLines(ui, options = {}) {
  const list = ui?.list
  if (!list) return []

  const opts = typeof options === 'number' ? { maxVisibleRows: options } : (options ?? {})
  const width = opts.width ?? 80
  const palette = opts.palette ?? null
  const maxRows = opts.maxRows ?? null
  const maxVisibleRows = opts.maxVisibleRows ?? DEFAULT_VIEW_SIZE

  const rows = Array.isArray(list.rows) ? list.rows : []
  const filterActive = Boolean(list.filterable && (list.filtering || list.filter))
  const needle = list.filterable ? cleanInline(list.filter ?? '').trim() : ''
  const highlight = list.highlightQuery?.(needle) ?? needle
  const maxTotal = maxRows != null ? Math.max(3, Math.floor(Number(maxRows) || 10)) : Infinity
  const showFilterBar = filterActive && maxTotal >= 4

  const { innerWidth } = cardDimensions(width, 84)
  let innerBudget = Infinity
  let viewSize
  if (maxRows != null) {
    innerBudget = Math.max(1, maxTotal - 2 - (showFilterBar ? 1 : 0))
    if (rows.length <= innerBudget) {
      viewSize = Math.max(1, Math.min(DEFAULT_VIEW_SIZE, rows.length))
    } else if (innerBudget <= 2) {
      viewSize = 1
    } else {
      viewSize = Math.max(1, Math.min(DEFAULT_VIEW_SIZE, innerBudget - 2))
    }
  } else {
    viewSize = Math.max(1, Math.min(DEFAULT_VIEW_SIZE, Math.floor(Number(maxVisibleRows) || DEFAULT_VIEW_SIZE)))
  }

  clampViewport(list, viewSize, DEFAULT_VIEW_SIZE)
  if (maxRows != null && innerBudget >= 3 && rows.length > viewSize && viewSize < DEFAULT_VIEW_SIZE) {
    const curAbove = (list.scrollOffset ?? 0) > 0 ? 1 : 0
    const curBelow = (list.scrollOffset ?? 0) + viewSize < rows.length ? 1 : 0
    if (viewSize + curAbove + curBelow < innerBudget) {
      const candidate = viewSize + 1
      const probe = { index: list.index, scrollOffset: list.scrollOffset, rows }
      clampViewport(probe, candidate, DEFAULT_VIEW_SIZE)
      const nextAbove = probe.scrollOffset > 0 ? 1 : 0
      const nextBelow = probe.scrollOffset + candidate < rows.length ? 1 : 0
      if (candidate + nextAbove + nextBelow <= innerBudget) {
        viewSize = candidate
        list.index = probe.index
        list.scrollOffset = probe.scrollOffset
      }
    }
  }
  list.lastViewSize = viewSize

  const offset = list.scrollOffset ?? 0
  const visible = rows.slice(offset, offset + viewSize)
  const above = offset
  const below = Math.max(0, rows.length - (offset + visible.length))

  const dim = palette?.dim ?? ''
  const reset = palette?.reset ?? ''
  const selBg = palette?.selectionBg ?? ''
  const selFg = palette?.selectionFg || palette?.accent || ''
  const accent = palette?.accent || palette?.heading || ''

  const bodyRows = []
  if (showFilterBar) {
    const rawFilter = (list.filterPrompt ?? LABELS.filterPrompt)
      + (list.filter ? cleanInline(list.filter) : LABELS.filterPlaceholder)
    const clippedFilter = clipWithEllipsis(rawFilter, innerWidth)
    const filterCol = list.filter ? accent : dim
    bodyRows.push(filterCol ? filterCol + clippedFilter + reset : clippedFilter)
  }

  const canTwoIndicators = innerBudget >= 3
  const canOneIndicator = innerBudget === 2
  if (canTwoIndicators && above > 0) {
    const label = clipWithEllipsis(LABELS.aboveMore(above), innerWidth)
    bodyRows.push(dim + label + reset)
  } else if (canOneIndicator && above > 0 && below === 0) {
    const label = clipWithEllipsis(LABELS.aboveMore(above), innerWidth)
    bodyRows.push(dim + label + reset)
  }

  const selMark = artPackOf(palette) === 'engineering'
    ? '\u25aa'
    : (artPackOf(palette) === 'atelier' ? '\u25c8' : '\u25b8')

  if (rows.length === 0 && showFilterBar) {
    bodyRows.push(dim + clipWithEllipsis(list.emptyText ?? LABELS.noMatches, innerWidth) + reset)
  }

  visible.forEach((row, idx) => {
    const globalIdx = offset + idx
    const parts = !needle && Array.isArray(row?.parts) && row.parts.length > 0 ? row.parts : null
    const cleanLabel = rowPlainLabel(row)
    const isSelected = globalIdx === list.index
    const prefix = innerWidth >= 4
      ? (isSelected ? ' ' + selMark + ' ' : '   ')
      : (innerWidth >= 2 ? (isSelected ? selMark : ' ') : '')
    const textBudget = Math.max(0, innerWidth - visibleWidth(prefix))
    // The match is painted over whatever the row already carries, so when it
    // ends it has to hand the row's own style back -- a bare reset on a selected
    // row would drop the selection background for everything after the match.
    const rowStyle = isSelected && (selBg || selFg) ? selBg + selFg : ''
    const paint = (text, matchNeedle) =>
      (matchNeedle && accent ? paintMatch(text, String(matchNeedle), accent, rowStyle || reset || '\x1b[0m') : text)
    const clippedParts = parts && textBudget > 0 ? clipParts(parts, textBudget, paint) : null
    let text
    if (clippedParts !== null) {
      text = prefix + clippedParts
    } else if (textBudget > 0) {
      const clippedLabel = clipWithEllipsis(cleanLabel, textBudget)
      text = prefix + (highlight ? paint(clippedLabel, highlight) : clippedLabel)
    } else {
      text = clipWithEllipsis(cleanLabel || prefix, innerWidth)
    }
    if (isSelected && (selBg || selFg)) {
      bodyRows.push(selBg + selFg + padTo(text, innerWidth) + reset)
    } else {
      bodyRows.push(text)
    }
  })

  if (canTwoIndicators && below > 0) {
    const label = clipWithEllipsis(LABELS.belowMore(below), innerWidth)
    bodyRows.push(dim + label + reset)
  } else if (canOneIndicator && below > 0) {
    const rawInd = above > 0
      ? LABELS.compactIndicators(above, below)
      : LABELS.belowMore(below)
    const label = clipWithEllipsis(rawInd, innerWidth)
    bodyRows.push(dim + label + reset)
  }

  const totalAll = Array.isArray(list.allRows) ? list.allRows.length : rows.length
  const badge = filterActive
    ? (rows.length > 0 ? (list.index + 1) + '/' + rows.length : '0/' + totalAll)
    : (rows.length > viewSize ? (list.index + 1) + '/' + rows.length : '')
  const baseHint = list.hint ?? ''
  const hint = list.filtering
    ? (list.filteringHint || LABELS.filteringHint)
    : (list.filterable && baseHint && !baseHint.includes('/') ? baseHint + LABELS.filterHintTag : baseHint)

  return renderCard({
    title: list.title,
    badge,
    rows: bodyRows,
    hint,
    width,
    palette,
    borderRole: 'borderFocus',
  })
}

/**
 * @returns true when the key belonged to the panel
 */
export function handleListKey(ui, rawKey) {
  const list = ui?.list
  if (!list) return false
  const rows = Array.isArray(list.rows) ? list.rows : []
  const key = normalizeKey(rawKey)
  const viewSize = list.lastViewSize ?? DEFAULT_VIEW_SIZE
  const pageStep = Math.max(1, Math.min(list.pageSize ?? 10, viewSize))

  if (key === '\u001b[A' || (!list.filtering && key === 'k')) { move(list, -1); return true }
  if (key === '\u001b[B' || (!list.filtering && key === 'j')) { move(list, 1); return true }
  if (key === '\u001b[5~') {
    if (rows.length > 0) {
      list.index = Math.max(0, (list.index || 0) - pageStep)
      clampViewport(list, viewSize, DEFAULT_VIEW_SIZE)
    }
    return true
  }
  if (key === '\u001b[6~') {
    if (rows.length > 0) {
      list.index = Math.min(rows.length - 1, (list.index || 0) + pageStep)
      clampViewport(list, viewSize, DEFAULT_VIEW_SIZE)
    }
    return true
  }
  if (key === '\u001b[H') {
    if (rows.length > 0) {
      list.index = 0
      clampViewport(list, viewSize, DEFAULT_VIEW_SIZE)
    }
    return true
  }
  if (key === '\u001b[F') {
    if (rows.length > 0) {
      list.index = rows.length - 1
      clampViewport(list, viewSize, DEFAULT_VIEW_SIZE)
    }
    return true
  }
  if (key === '\u001b') {
    if (list.filterable && (list.filtering || list.filter)) {
      list.filtering = false
      if (list.filter) {
        list.filter = ''
        applyListFilter(list)
      }
      return true
    }
    closeList(ui)
    return true
  }
  if (key === '\r' || key === '\n') {
    const row = rows[list.index]
    if (row?.onEnter) { void row.onEnter(); return true }
    return Boolean(list.filtering && rows.length === 0)
  }

  if (list.filterable && !list.filtering && key === '/') {
    list.filtering = true
    return true
  }

  if (list.filterable && list.filtering) {
    if (key === '\u007f' || key === '\b' || key === '\u0015' || key === '\u0017' || key === '\u001b\u007f' || key === '\u001b\b') {
      const curText = String(list.filter ?? '')
      const res = editLineKey(curText, curText.length, key, { multiline: false })
      if (res.matched) {
        if (res.changed) {
          list.filter = res.text
          applyListFilter(list)
        }
        return true
      }
    }
    if (isPrintable(key)) {
      list.filter = String(list.filter ?? '') + key
      applyListFilter(list)
      return true
    }
    return false
  }

  // A row may claim a letter (d for delete, s for steer); the panel asks the row
  // first, then the panel-level handler.
  const row = rows[list.index]
  const action = row?.keystrokes?.[key] ?? row?.keystrokes?.[rawKey]
  if (action) { void action(); return true }
  if (list.onKey && list.onKey(key, row, list)) return true
  return false
}

/** The layer entry that session-view pushes into the stack. */
export function createListLayer(ui) {
  return {
    id: 'list',
    priority: 20,
    modal: true,
    lines: ctx => listLines(ui, ctx),
    handleKey: key => handleListKey(ui, key),
  }
}
