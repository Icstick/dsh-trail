import test from 'node:test'
import assert from 'node:assert/strict'
import { sidePanel, withSidePanel, panelOverhead } from '../src/ui/sidepanel.mjs'
import { visibleWidth } from '../src/ui/width.mjs'

const state = (overrides = {}) => ({
  events: Array.from({ length: 7 }, (_, i) => ({ seq: i })),
  header: { agentPreset: 'yuki' },
  projections: {
    contextPressure: { projectedTokens: 25000, contextWindow: 100000 },
    modelSelection: { lastUsed: { model: 'deepseek-flash', reasoningEffort: 'max' } },
    tokenUsage: { outputTokens: 1234 },
  },
  hasMore: false,
  ...overrides,
})

test('no panel below the wide breakpoint', () => {
  assert.equal(sidePanel(state(), {}, 80), null)
  assert.equal(sidePanel(state(), {}, 119), null)
})

test('a wide terminal gets a panel between 24 and 34 columns', () => {
  const panel = sidePanel(state(), {}, 160)
  assert.ok(panel)
  assert.ok(panel.width >= 24 && panel.width <= 34, String(panel.width))
})

test('the panel reports context percentage and tokens', () => {
  const text = sidePanel(state(), {}, 160).body.join('\n')
  assert.match(text, /上下文/)
  assert.match(text, /25%/)
  assert.match(text, /25000 \/ 100000/)
})

test('the panel reports the model and its effort', () => {
  const text = sidePanel(state(), {}, 160).body.join('\n')
  assert.match(text, /deepseek-flash/)
  assert.match(text, /max/)
})

test('the panel reports session size', () => {
  const text = sidePanel(state(), {}, 160).body.join('\n')
  assert.match(text, /7/)
  assert.match(text, /yuki/)
})

test('the panel copes with missing projections', () => {
  assert.doesNotThrow(() => sidePanel(state({ projections: {} }), {}, 160))
  const text = sidePanel(state({ projections: {} }), {}, 160).body.join('\n')
  assert.match(text, /\?/)
})

test('every panel row fits the panel width', () => {
  const panel = sidePanel(state(), { queueSize: 2 }, 160)
  for (const row of panel.body) {
    assert.ok(visibleWidth(row) <= panel.width, JSON.stringify(row) + ' is ' + visibleWidth(row))
  }
})

test('withSidePanel splices beside each body row and pads shorter ones', () => {
  const panel = sidePanel(state(), {}, 160)
  const lines = ['a', 'b']
  const spliced = withSidePanel(lines, panel, 40)
  assert.equal(spliced.length, lines.length)
  for (const row of spliced) assert.ok(row.includes('\u2502'))
})

test('withSidePanel without a panel returns the lines untouched', () => {
  const lines = ['a', 'b']
  assert.deepEqual(withSidePanel(lines, null, 40), lines)
})

test('body plus panel plus rule is exactly the pane width', () => {
  const panel = sidePanel(state(), {}, 160)
  const body = 60
  const [row] = withSidePanel(['x'], panel, body)
  assert.equal(visibleWidth(row), body + 1 + panel.width - 1)
  assert.equal(panelOverhead(panel), panel.width + 1)
})
