// A panel you can walk around in: the same layer the popups already use, with a
// cursor, sliding viewport, and a few keys. Commands build the rows and the
// actions; this module only moves the cursor and forwards keys, so nothing about
// the Host leaks in here.
//
// Row shape: { label, parts?, onEnter?, keystrokes?: { d: fn, s: fn, ... } }
// `parts` is [{ text, match? }] for a row that wants its match painted: the
// panel clips the join and only then colours it. `label` stays the plain text.
// Panel shape lives on ui.list: { title, index, scrollOffset, pageSize, rows, hint, onKey? }
import { cleanInline } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipWithEllipsis, graphemeWidth, padTo, segmentGraphemes, visibleWidth } from './width.mjs'
import { normalizeKey } from './keymap.mjs'
import { renderCard, cardDimensions } from './card.mjs'
import { artPackOf } from './art-pack.mjs'
import { paintMatch } from './session-index.mjs'

// One part of a row: sanitized, folded to single spaces, but not trimmed -- the
// seams between parts are the caller's spacing and they have to survive.
const partText = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ')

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

const clampViewport = (list, viewSize = DEFAULT_VIEW_SIZE) => {
  const rows = Array.isArray(list?.rows) ? list.rows : []
  const len = rows.length
  if (len === 0) {
    list.index = 0
    list.scrollOffset = 0
    return
  }
  const size = Math.max(1, Math.floor(Number(viewSize) || DEFAULT_VIEW_SIZE))
  const idx = Number.isFinite(list.index) ? Math.floor(list.index) : 0
  list.index = Math.max(0, Math.min(len - 1, idx))
  let offset = Number.isInteger(list.scrollOffset) ? list.scrollOffset : 0
  if (list.index < offset) offset = list.index
  if (list.index >= offset + size) offset = list.index - size + 1
  const maxOffset = Math.max(0, len - size)
  list.scrollOffset = Math.max(0, Math.min(maxOffset, offset))
}

export function openList(ui, { title, rows, hint = '', onKey = null, pageSize = 10 }) {
  ui.list = {
    title: title ?? '',
    rows: Array.isArray(rows) ? rows : [],
    index: 0,
    scrollOffset: 0,
    pageSize: Math.max(1, Math.floor(Number(pageSize) || 10)),
    lastViewSize: DEFAULT_VIEW_SIZE,
    hint: hint ?? '',
    onKey,
  }
  return ui.list
}

export function closeList(ui) { ui.list = null }

export function move(list, delta) {
  if (!list || !Array.isArray(list.rows) || list.rows.length === 0) return
  const len = list.rows.length
  const step = Math.trunc(Number(delta) || 0)
  list.index = (((Number(list.index) || 0) + step) % len + len) % len
  clampViewport(list, list.lastViewSize ?? DEFAULT_VIEW_SIZE)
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
  const { innerWidth } = cardDimensions(width, 84)
  let innerBudget = Infinity
  let viewSize
  if (maxRows != null) {
    const maxTotal = Math.max(3, Math.floor(Number(maxRows) || 10))
    innerBudget = Math.max(1, maxTotal - 2)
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

  clampViewport(list, viewSize)
  if (maxRows != null && innerBudget >= 3 && rows.length > viewSize && viewSize < DEFAULT_VIEW_SIZE) {
    const curAbove = (list.scrollOffset ?? 0) > 0 ? 1 : 0
    const curBelow = (list.scrollOffset ?? 0) + viewSize < rows.length ? 1 : 0
    if (viewSize + curAbove + curBelow < innerBudget) {
      const candidate = viewSize + 1
      const probe = { index: list.index, scrollOffset: list.scrollOffset, rows }
      clampViewport(probe, candidate)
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

  const bodyRows = []
  const canTwoIndicators = innerBudget >= 3
  const canOneIndicator = innerBudget === 2
  if (canTwoIndicators && above > 0) {
    const label = clipWithEllipsis('\u25b2 \u4e0a\u65b9\u8fd8\u6709 ' + above + ' \u9879', innerWidth)
    bodyRows.push(dim + label + reset)
  } else if (canOneIndicator && above > 0 && below === 0) {
    const label = clipWithEllipsis('\u25b2 \u4e0a\u65b9\u8fd8\u6709 ' + above + ' \u9879', innerWidth)
    bodyRows.push(dim + label + reset)
  }

  const selMark = artPackOf(palette) === 'engineering'
    ? '\u25aa'
    : (artPackOf(palette) === 'atelier' ? '\u25c8' : '\u25b8')
  const accent = palette?.accent || palette?.heading || ''
  visible.forEach((row, idx) => {
    const globalIdx = offset + idx
    const parts = Array.isArray(row?.parts) && row.parts.length > 0 ? row.parts : null
    const cleanLabel = parts
      ? cleanInline(parts.map(part => partText(part?.text)).join(''))
      : cleanInline(row?.label ?? '')
    const isSelected = globalIdx === list.index
    const prefix = innerWidth >= 4
      ? (isSelected ? ' ' + selMark + ' ' : '   ')
      : (innerWidth >= 2 ? (isSelected ? selMark : ' ') : '')
    const textBudget = Math.max(0, innerWidth - visibleWidth(prefix))
    // The match is painted over whatever the row already carries, so when it
    // ends it has to hand the row's own style back -- a bare reset on a selected
    // row would drop the selection background for everything after the match.
    const rowStyle = isSelected && (selBg || selFg) ? selBg + selFg : ''
    const paint = (text, needle) =>
      (needle && accent ? paintMatch(text, String(needle), accent, rowStyle || reset || '\x1b[0m') : text)
    const clippedParts = parts && textBudget > 0 ? clipParts(parts, textBudget, paint) : null
    const text = clippedParts !== null
      ? prefix + clippedParts
      : (textBudget > 0
        ? prefix + clipWithEllipsis(cleanLabel, textBudget)
        : clipWithEllipsis(cleanLabel || prefix, innerWidth))
    if (isSelected && (selBg || selFg)) {
      bodyRows.push(selBg + selFg + padTo(text, innerWidth) + reset)
    } else {
      bodyRows.push(text)
    }
  })

  if (canTwoIndicators && below > 0) {
    const label = clipWithEllipsis('\u25bc \u4e0b\u65b9\u8fd8\u6709 ' + below + ' \u9879', innerWidth)
    bodyRows.push(dim + label + reset)
  } else if (canOneIndicator && below > 0) {
    const rawInd = above > 0
      ? '\u25b2' + above + ' \u25bc' + below
      : '\u25bc \u4e0b\u65b9\u8fd8\u6709 ' + below + ' \u9879'
    const label = clipWithEllipsis(rawInd, innerWidth)
    bodyRows.push(dim + label + reset)
  }

  const badge = rows.length > viewSize ? (list.index + 1) + '/' + rows.length : ''
  return renderCard({
    title: list.title,
    badge,
    rows: bodyRows,
    hint: list.hint,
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

  if (key === '\u001b[A' || key === 'k') { move(list, -1); return true }
  if (key === '\u001b[B' || key === 'j') { move(list, 1); return true }
  if (key === '\u001b[5~') {
    if (rows.length > 0) {
      list.index = Math.max(0, (list.index || 0) - pageStep)
      clampViewport(list, viewSize)
    }
    return true
  }
  if (key === '\u001b[6~') {
    if (rows.length > 0) {
      list.index = Math.min(rows.length - 1, (list.index || 0) + pageStep)
      clampViewport(list, viewSize)
    }
    return true
  }
  if (key === '\u001b[H') {
    if (rows.length > 0) {
      list.index = 0
      clampViewport(list, viewSize)
    }
    return true
  }
  if (key === '\u001b[F') {
    if (rows.length > 0) {
      list.index = rows.length - 1
      clampViewport(list, viewSize)
    }
    return true
  }
  if (key === '\u001b') { closeList(ui); return true }
  if (key === '\r' || key === '\n') {
    const row = rows[list.index]
    if (row?.onEnter) { void row.onEnter(); return true }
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
