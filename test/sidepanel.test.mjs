import test from 'node:test'
import assert from 'node:assert/strict'
import { sidePanel, panelOverhead } from '../src/ui/sidepanel.mjs'
import { padTo, visibleWidth, stripAnsi } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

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

test('a wide terminal gets a panel between 26 and 40 columns', () => {
  const panel = sidePanel(state(), {}, 160)
  assert.ok(panel)
  assert.ok(panel.width >= 26 && panel.width <= 40, String(panel.width))
})

test('the panel reports context percentage and tokens', () => {
  const text = sidePanel(state(), {}, 160).body.join('\n')
  assert.match(text, /上下文/)
  assert.match(text, /25%/)
  assert.match(text, /25k \/ 100k/, 'counts are compacted for glancing, not counted')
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

test('every panel row fits within width - 2 (inner = width - 3) even with CJK & control chars', () => {
  const pal = paletteOf(createTheme('catppuccin-mocha', { capability: 'truecolor' }), 'truecolor')
  const panel = sidePanel(state({
    header: { agentPreset: '御影\x1b]2;evil\x07工作区预设超长名称' },
    projections: {
      contextPressure: { projectedTokens: 25000, contextWindow: 100000 },
      modelSelection: { lastUsed: { model: '深度求索模型超长名称测试\x1b[31m', reasoningEffort: '高强度推理' } },
    },
  }), { queueSize: 2 }, 160, { palette: pal })
  for (const row of panel.body) {
    assert.ok(visibleWidth(row) <= panel.width - 2, JSON.stringify(row) + ' is ' + visibleWidth(row))
    assert.equal(row.includes('\x1b]2;'), false)
  }
})

test('sidepanel extracts latest [work-state] 当前进展 and honours sidepanelWorkState=false', () => {
  const events = [
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 第一步\nnext: 旧任务' }] }] } },
    { seq: 2, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 完成视觉重塑\nnext: 跑全量测试' }] }] } },
  ]
  const shown = sidePanel(state({ events }), {}, 160)
  const plain = shown.body.map(stripAnsi).join('\n')
  assert.match(plain, /当前进展/)
  assert.match(plain, /完成视觉重塑/)
  assert.match(plain, /跑全量测试/)

  const hidden = sidePanel(state({ events }), {}, 160, { sidepanelWorkState: false })
  assert.equal(hidden.body.join('\n').includes('当前进展'), false)
})

test('body plus panel plus rule is exactly the pane width', () => {
  const panel = sidePanel(state(), {}, 160)
  const body = 60
  const row = padTo('x', body) + '\u2502' + padTo(panel.body[0] ?? '', panel.width - 1)
  assert.equal(visibleWidth(row), body + 1 + panel.width - 1)
  assert.equal(panelOverhead(panel), panel.width + 1)
})

test('a panel row is padded to exactly the panel width', () => {
  const panel = sidePanel(state(), {}, 160)
  for (const row of panel.body) assert.equal(visibleWidth(padTo(row, panel.width - 1)), panel.width - 1)
})

test('sidePanel starts at row 0 without leading spacer, renders short cwd, and compacts spacers under tight maxRows', () => {
  const st = state({ header: { agentPreset: 'yuki', cwd: 'D:\\repo\\dsh-trail' } })
  const full = sidePanel(st, {}, 160)
  assert.match(stripAnsi(full.body[0]), /\[◎总览\].*◉并行.*📁文件.*⎇Git/)
  assert.match(stripAnsi(full.body[1]), /^\u25a4 上下文/)
  assert.ok(full.body.some(line => stripAnsi(line).includes('repo/dsh-trail')))

  const compact = sidePanel(st, {}, 160, { maxRows: 8 })
  assert.ok(compact.body.length <= 8)
  assert.equal(compact.body.includes(''), false)
  assert.match(stripAnsi(compact.body[0]), /\[◎总览\].*◉并行.*📁文件.*⎇Git/)
  assert.match(stripAnsi(compact.body[1]), /^\u25a4 上下文/)
})

test('sidePanel shows high-watermark alert >= 85%, live/post timing stats, safe ? fallback, and optional mascotPose', () => {
  const high = sidePanel(
    state({ projections: { contextPressure: { projectedTokens: 92000, contextWindow: 100000 } } }),
    { running: true, turnStartedAt: 1000, streamStartedAt: 1000, streamUpdatedAt: 2000, streamChars: 80 },
    160,
    { now: 3000, mascotPose: 'working' },
  )
  const plainHigh = high.body.map(stripAnsi).join('\n')
  assert.match(plainHigh, /92% !/)
  assert.match(plainHigh, /高水位/)
  assert.match(plainHigh, /elapsed\s+2\.0s/)
  assert.match(plainHigh, /rate\s+40 c\/s/)
  assert.match(plainHigh, /看板娘/)
  assert.match(plainHigh, /认真干活/)

  const post = sidePanel(
    state({ projections: { contextPressure: { projectedTokens: 86, contextWindow: 100 } } }),
    { running: false, lastTurnDurationMs: 1500, lastStreamRateCps: 30 },
    160,
  )
  const plainPost = post.body.map(stripAnsi).join('\n')
  assert.match(plainPost, /接近上限/)
  assert.match(plainPost, /last\s+1\.5s/)
  assert.equal(plainPost.includes('看板娘'), false)

  const invalid = sidePanel(
    state({ projections: { contextPressure: { projectedTokens: 10, contextWindow: 0 } } }),
    {},
    160,
  )
  assert.equal(invalid.body.map(stripAnsi).join('\n').includes('NaN'), false)
  assert.match(invalid.body.map(stripAnsi).join('\n'), /tokens\s+\?/)
})

test('sidePanel renders active background jobs/agents in 会话 and projections goal/todos in 当前进展', () => {
  const st = state({
    events: [
      { seq: 1, type: 'job/registered', data: { jobId: 'j1' } },
      { seq: 2, type: 'job/registered', data: { jobId: 'j2' } },
      { seq: 3, type: 'job/settled', data: { jobId: 'j1' } },
      { seq: 4, type: 'subagent/start', data: { subagentId: 'a1' } },
      { seq: 5, type: 'subagent/start', data: { subagentId: 'a2' } },
    ],
    projections: {
      contextPressure: { projectedTokens: 25000, contextWindow: 100000 },
      modelSelection: { lastUsed: { model: 'deepseek-flash' } },
      goal: { objective: 'Stabilize live projections' },
      todos: [
        { id: '1', content: 'Fix store', status: 'completed' },
        { id: '2', content: 'Update sidepanel', status: 'in_progress' },
        { id: '3', content: 'Run tests', status: 'pending' },
      ],
    },
  })
  const plain = sidePanel(st, {}, 160).body.map(stripAnsi).join('\n')
  assert.match(plain, /active\s+1 job · 2 agent/)
  assert.match(plain, /当前进展/)
  assert.match(plain, /goal\s+Stabilize live/)
  assert.match(plain, /todos\s+1\/3 完成/)
  assert.match(plain, /doing\s+Update sidepanel/)

  // When all todos are completed and goal is cleared, doing is omitted and todos still renders
  const doneState = state({
    events: [
      { seq: 1, type: 'job/registered', data: { jobId: 'j1' } },
      { seq: 2, type: 'job/settled', data: { jobId: 'j1' } },
    ],
    projections: {
      todos: [{ id: '1', content: 'All done', status: 'completed' }],
    },
  })
  const donePlain = sidePanel(doneState, {}, 160).body.map(stripAnsi).join('\n')
  assert.equal(donePlain.includes('active'), false)
  assert.match(donePlain, /todos\s+1\/1 完成/)
  assert.equal(donePlain.includes('doing'), false)

  // sidepanelWorkState=false hides 当前进展 even with projections goal/todos
  const hidden = sidePanel(st, {}, 160, { sidepanelWorkState: false }).body.map(stripAnsi).join('\n')
  assert.equal(hidden.includes('当前进展'), false)
})

test('sidePanel remains byte-identical when drawer is absent or inactive, and draws tab header when active', () => {
  const st = state({ header: { agentPreset: 'yuki', cwd: 'D:\\repo\\dsh-trail' } })
  const pal = paletteOf(createTheme('catppuccin-mocha', { capability: 'truecolor' }), 'truecolor')
  const baseline = sidePanel(st, {}, 160, { palette: pal, now: 1000 })
  const inactive = sidePanel(st, {}, 160, {
    palette: pal,
    now: 1000,
    drawer: { tab: 'status', active: false, focused: false, isActive: () => false },
  })
  assert.deepEqual(inactive, baseline)

  const statusActive = sidePanel(st, {}, 160, {
    palette: pal,
    now: 1000,
    maxRows: 12,
    drawer: { tab: 'status', active: true, focused: true, isActive: () => true },
  })
  assert.ok(statusActive.body.length <= 12)
  assert.match(stripAnsi(statusActive.body[0]), /\[◎总览\].*◉并行.*📁文件.*⎇Git/)
  assert.ok(statusActive.body.some(row => stripAnsi(row).includes('上下文')))
  for (const row of statusActive.body) {
    assert.ok(visibleWidth(row) <= statusActive.width - 2, 'status drawer row fits width - 2')
  }

  const filesActive = sidePanel(st, {}, 160, {
    palette: pal,
    maxRows: 10,
    drawer: {
      tab: 'files',
      active: true,
      focused: true,
      isActive: () => true,
      renderPanelBody: (w, _p, { height }) => {
        assert.equal(w, filesActiveWidthExpected(160))
        assert.ok(height <= 8)
        return ['文件浏览 · ./', '  a/', '▸ hello.js']
      },
    },
  })
  function filesActiveWidthExpected(cols) {
    return sidePanel(st, {}, cols).width - 2
  }
  assert.match(stripAnsi(filesActive.body[0]), /◎总览.*◉并行.*\[📁文件\].*⎇Git/)
  assert.ok(filesActive.body.some(row => stripAnsi(row).includes('hello.js')))
  for (const row of filesActive.body) {
    assert.ok(visibleWidth(row) <= filesActive.width - 2, 'files drawer row fits width - 2')
  }
})
