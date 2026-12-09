// Completion popup layer (priority 40): Tab LCP/chaining, Shift+Tab cycling, Enter/Esc.
import { normalizeKey } from './keymap.mjs'
import { applyCompletion, longestCommonPrefix } from './commands.mjs'
import { visibleWidth, clipTo, clipFlat, padTo } from './width.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('completionLayer', {
  atTitle: ' @引用 ',
  compTitle: ' 补全 ',
  atHint: ' Tab/Enter 展开或插入 · Esc 关 ',
  compHint: ' Tab/Enter ',
})

/** Compact completion menu (top thin divider + selection highlight, no rounded box). */
export function completionLines(ui, colorOrOpts = {}) {
  const list = ui?.completions ?? []
  if (list.length === 0) return []
  const opts = typeof colorOrOpts === 'object' && colorOrOpts !== null ? colorOrOpts : {}
  const width = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : 80
  const C = opts.palette ?? null

  const total = list.length
  const activeIdx = Math.max(0, Math.min(total - 1, ui?.completionIndex ?? 0))
  const winSize = Math.min(8, total)
  const start = activeIdx >= winSize ? Math.min(total - winSize, activeIdx - winSize + 1) : 0
  const slice = list.slice(start, start + winSize)

  const out = []
  const isAtList = list.some(item => item?.source === 'at')
  const label = (isAtList ? LABELS.atTitle : LABELS.compTitle) + (start + 1) + '-' + (start + slice.length) + '/' + total + ' '
  const hint = width >= 40
    ? (isAtList ? LABELS.atHint : LABELS.compHint)
    : ''
  const leftDiv = '\u2500\u2500' + label
  const rightDiv = hint ? hint + '\u2500\u2500' : ''
  const fillLen = Math.max(2, width - visibleWidth(leftDiv) - visibleWidth(rightDiv))
  const divPlain = clipTo(leftDiv + '\u2500'.repeat(fillLen) + rightDiv, width)
  const divCol = C?.reset ? (C.border || C.dim || '') : ''
  out.push(divCol ? divCol + divPlain + C.reset : divPlain)

  let colWidth = width < 60 ? Math.max(10, Math.floor(width * 0.35)) : 22
  if (isAtList && width >= 60) {
    const longest = slice.reduce((m, item) => Math.max(m, visibleWidth(clipFlat(item?.text ?? '', 48))), 22)
    colWidth = Math.min(Math.floor(width * 0.62), Math.max(22, longest + 2))
  }
  for (let i = 0; i < slice.length; i += 1) {
    const item = slice[i]
    const active = start + i === activeIdx
    const prefix = '  ' + (active ? '\u25b8 ' : '  ')
    const name = padTo(clipFlat(item?.text ?? '', colWidth), colWidth)
    const descBudget = Math.max(0, width - visibleWidth(prefix) - colWidth - 1)
    const desc = descBudget > 0 && item?.description ? ' ' + clipFlat(item.description, descBudget) : ''
    const rowPlain = clipTo(prefix + name + desc, width)
    if (C?.reset) {
      if (active) {
        const bg = C.selectionBg || C.status || ''
        const fg = C.selectionFg || C.bold || ''
        out.push(bg + fg + padTo(rowPlain, width) + C.reset)
      } else {
        const bg = C.surfacePopup || ''
        out.push(bg ? bg + rowPlain + C.reset : rowPlain)
      }
    } else {
      out.push(rowPlain)
    }
  }
  return out
}

export function createCompletionLayer({ ui, refreshCompletions, requestRedraw, submit }) {
  return {
    id: 'completion',
    priority: 40,
    lines: layerCtx => completionLines(ui, layerCtx),
    handleKey: rawKey => {
      if (!Array.isArray(ui.completions) || ui.completions.length === 0) return false
      const key = normalizeKey(rawKey)
      const size = ui.completions.length

      if (key === '\u001b[A' || key === '\u001b[B') {
        const step = key === '\u001b[A' ? -1 : 1
        const cur = Number.isInteger(ui.completionIndex) ? ui.completionIndex : 0
        ui.completionIndex = ((cur + step) % size + size) % size
        requestRedraw()
        return true
      }

      if (key === '\t' || key === '\u001b[Z') {
        const cur = Number.isInteger(ui.completionIndex) && ui.completionIndex >= 0 && ui.completionIndex < size
          ? ui.completionIndex
          : 0
        if (key === '\u001b[Z') {
          ui.completionIndex = ((cur - 1) % size + size) % size
          requestRedraw()
          return true
        }
        const picked = ui.completions[cur]
        if (picked) {
          if (size > 1 && picked.source !== 'at') {
            const lcp = longestCommonPrefix(ui.completions.map(c => c.replace))
            if (lcp.length > ui.input.length) {
              ui.input = lcp
              ui.cursor = lcp.length
              refreshCompletions()
              requestRedraw()
              return true
            }
          }
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = typeof picked.nextCursor === 'number' ? picked.nextCursor : next.length
          if (picked.source === 'at' && picked.kind === 'directory') {
            refreshCompletions()
          } else if (picked.source === 'at') {
            ui.completions = []
            ui.completionIndex = 0
          } else if (next.endsWith(' ')) {
            refreshCompletions()
          } else {
            ui.completions = []
            ui.completionIndex = 0
          }
        }
        requestRedraw()
        return true
      }

      if (key === '\r' || key === '\n') {
        const cur = Number.isInteger(ui.completionIndex) && ui.completionIndex >= 0 && ui.completionIndex < size
          ? ui.completionIndex
          : 0
        const picked = ui.completions[cur]
        if (picked?.source === 'at') {
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = typeof picked.nextCursor === 'number' ? picked.nextCursor : next.length
          if (picked.kind === 'directory') {
            refreshCompletions()
          } else {
            ui.completions = []
            ui.completionIndex = 0
          }
          requestRedraw()
          return true
        }
        if (picked) {
          const next = applyCompletion(ui.input, picked)
          ui.input = next
          ui.cursor = next.length
        }
        ui.completions = []
        ui.completionIndex = 0
        void submit()
        return true
      }

      if (key === '\u001b') {
        ui.completions = []
        ui.completionIndex = 0
        requestRedraw()
        return true
      }

      return false
    },
  }
}
