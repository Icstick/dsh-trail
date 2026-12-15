import test from 'node:test'
import assert from 'node:assert/strict'
import { handleListKey } from '../src/ui/list-layer.mjs'
import { openUsageList, usageEntries } from '../src/ui/usage-list.mjs'

test('usage accepts split Host counters without double counting or treating missing parts as zero', () => {
  const parts = { uncachedInputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 5 }
  const entries = [parts, { ...parts, inputTokens: 42 }, { ...parts, cacheWriteTokens: undefined }]
    .map((tokenUsage, i) => ({ sessionId: String(i), projections: { values: { tokenUsage } } }))
  assert.deepEqual(usageEntries(entries, []).map(row => row.input), [35, 42, null])
})

test('usage counts each listed session once, respects archive and separates unknown from zero', () => {
  const ui = {}
  const items = [
    { sessionId: 'a', updatedAt: 1, projections: { tokenUsage: { inputTokens: 1000 } } },
    { sessionId: 'a', updatedAt: 2, projections: { values: { tokenUsage: { inputTokens: 0, outputTokens: -1 } } } },
    { sessionId: 'b', origin: 'subagent' },
    { sessionId: 'c', projections: { tokenUsage: { outputTokens: 800 } } },
  ]
  const panes = ['a', 'b'].map(sessionId => ({
    sessionId, state: { projections: { tokenUsage: { inputTokens: NaN, outputTokens: 23 } } },
  }))
  const list = openUsageList(ui, items, panes, { isArchived: id => id === 'c' })
  assert.equal(list.rows.length, 2)
  assert.match(list.title, /输入 0 \(1\/2\).*输出 23 \(1\/2\)/u)
  assert.match(list.rows[0].label, /输出 —/u)
  assert.deepEqual(usageEntries([], panes), [])
})

test('usage filter recalculates totals and details distinguish last used from next model', () => {
  const ui = {}
  const list = openUsageList(ui, [
    { sessionId: 'a', projections: {
      tokenUsage: { inputTokens: 70 }, contextPressure: { projectedTokens: 60, contextWindow: 80 },
      modelSelection: { lastUsed: { model: 'Alpha' }, next: { model: 'Beta' } },
    } },
    { sessionId: 'b', projections: { tokenUsage: { inputTokens: 45 } } },
  ], [])
  assert.match(list.title, /115 \(2\/2\)/u)
  for (const key of '/alpha') handleListKey(ui, key)
  assert.match(list.title, /70 \(1\/1\).*— \(0\/1\)/u)
  handleListKey(ui, '\r')
  const text = ui.list.rows.map(row => row.label).join(' ')
  assert.match(text, /60 \/ 80 \(75%\).*最近使用 Alpha.*下次模型 Beta/u)
  handleListKey(ui, '\r')
  assert.equal(ui.list, list)
  assert.equal(list.filter, 'alpha')
})
