import { defineLabels } from '../i18n.mjs'
import { cleanInline, normalizeSession } from '../session/session-index.mjs'
import { resolveContextPressure } from './session-metrics.mjs'
import { openList } from './list-layer.mjs'
import { clipWithEllipsis } from './width.mjs'

const LABELS = defineLabels('usageList', {
  title: '用量统计', input: '输入', output: '输出', context: '上下文',
  model: '最近使用', next: '下次模型', hint: 'Enter 详情 · Esc 关闭',
  back: 'Enter 返回 · Esc 关闭',
})

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
function inputTotal(usage) {
  if (usage?.inputTokens != null) return count(usage.inputTokens)
  const parts = [usage?.uncachedInputTokens, usage?.cacheReadTokens, usage?.cacheWriteTokens]
  if (parts.some(value => count(value) === null)) return null
  return count(parts.reduce((sum, value) => sum + value, 0))
}
const values = projections => projections?.values ?? projections ?? {}
const modelName = selection => cleanInline(selection?.model)
const fullModel = selection => modelName(selection)
  ? [cleanInline(selection.provider), modelName(selection)].filter(Boolean).join('/') : '—'

// session/list is the snapshot of record. A pane may supply projections the
// list omitted, but its counters must never be added to the same session twice.
export function usageEntries(items, panes, registry) {
  const loaded = new Map(panes.filter(p => p.sessionId && p.state)
    .map(p => [p.sessionId, values(p.state.projections)]))
  const unique = new Map()
  for (const item of items) {
    const session = normalizeSession(item)
    const { id } = session
    if (!id || registry?.isArchived?.(id) || unique.get(id)?.updatedAt >= session.updatedAt) continue
    const remote = values(item.projections)
    const fallback = loaded.get(id)
    const usage = remote.tokenUsage ?? fallback?.tokenUsage
    const selection = remote.modelSelection ?? fallback?.modelSelection
    const contextPressure = remote.contextPressure ?? fallback?.contextPressure
    unique.set(id, {
      ...session, input: inputTotal(usage), output: count(usage?.outputTokens),
      context: resolveContextPressure({ projections: { contextPressure } }),
      last: selection?.lastUsed, next: selection?.next,
    })
  }
  return [...unique.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

function titleFor(rows) {
  const total = key => {
    const known = rows.filter(row => row.entry[key] !== null)
    const sum = known.reduce((n, row) => n + BigInt(row.entry[key]), 0n)
    return (known.length ? String(sum) : '—') + ' (' + known.length + '/' + rows.length + ')'
  }
  return LABELS.title + ' · ' + LABELS.input + ' ' + total('input') + ' · ' + LABELS.output + ' ' + total('output')
}

export function openUsageList(ui, items, panes, registry) {
  const entries = usageEntries(items, panes, registry)
  if (!entries.length) return null
  const rows = entries.map(entry => {
    const { id, title, cwd, input, output, context, last, next } = entry
    const percent = context ? context.percent + '%' : '—'
    const tokens = LABELS.input + ' ' + (input ?? '—') + ' · ' + LABELS.output + ' ' + (output ?? '—')
    const label = [clipWithEllipsis(title, 20), tokens, 'ctx ' + percent, modelName(last) || '—'].join(' · ')
    return {
      entry, label, filterText: [title, id, cwd, fullModel(last)].join(' '),
      onEnter: () => {
        const details = [
          tokens,
          LABELS.context + ' ' + (context ? context.projectedTokens + ' / ' + context.contextWindow + ' (' + percent + ')' : '—'),
          LABELS.model + ' ' + fullModel(last),
          LABELS.next + ' ' + fullModel(next),
          id, cwd,
        ].filter(Boolean)
        openList(ui, {
          title, hint: LABELS.back,
          rows: details.map(label => ({ label, onEnter: () => { ui.list = list } })),
        })
      },
    }
  })
  const list = openList(ui, { title: titleFor(rows), rows, hint: LABELS.hint, filterable: true })
  list.filterRows = needle => {
    const matched = rows.filter(row => row.filterText.toLowerCase().includes(needle))
    list.title = titleFor(matched)
    return matched
  }
  return list
}
