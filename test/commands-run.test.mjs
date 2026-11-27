// The slash commands that reach outside the composer. Everything they touch
// arrives in one context object, so they can be driven without a terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { runCommand } from '../src/ui/commands-run.mjs'
import { createDetails } from '../src/ui/detail.mjs'

const setup = (projections = {}, rpcResult = { items: [] }) => {
  const seen = { redraws: 0, exits: 0, timers: 0 }
  const ctx = {
    state: { projections },
    details: createDetails(),
    rpc: async () => rpcResult,
    ui: { popupOverride: null, completions: [], completionsKind: 'command', completionIndex: 0 },
    extra: { note: '' },
    noteTimer: () => { seen.timers += 1 },
    redraw: () => { seen.redraws += 1 },
    openInPane: () => () => {},
    exit: () => { seen.exits += 1 },
    quit: () => { seen.exits += 1 },
  }
  return { ctx, seen }
}

test('an unknown command is not handled, so it can become a prompt', async () => {
  const { ctx } = setup()
  assert.equal(await runCommand('/nope', ctx), false)
  assert.equal(await runCommand('plain text', ctx), false)
})

test('/quit exits', async () => {
  const { ctx, seen } = setup()
  assert.equal(await runCommand('/quit', ctx), true)
  assert.equal(seen.exits, 1)
})

test('/model shows a panel with provider, model and effort', async () => {
  const { ctx } = setup({ modelSelection: { lastUsed: { provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'high' } } })
  await runCommand('/model', ctx)
  const panel = ctx.ui.popupOverride.join('\n')
  assert.match(panel, /deepseek\/deepseek-flash/)
  assert.match(panel, /high/)
})

test('/model prefers the pending selection over the last used one', async () => {
  const { ctx } = setup({
    modelSelection: { lastUsed: { provider: 'a', model: 'old' }, next: { provider: 'b', model: 'new' } },
  })
  await runCommand('/model', ctx)
  assert.match(ctx.ui.popupOverride.join('\n'), /b\/new/)
})

test('/model includes output tokens and context pressure', async () => {
  const { ctx } = setup({
    modelSelection: { lastUsed: { provider: 'p', model: 'm' } },
    tokenUsage: { outputTokens: 1234 },
    contextPressure: { projectedTokens: 100, contextWindow: 1000 },
  })
  await runCommand('/model', ctx)
  const panel = ctx.ui.popupOverride.join('\n')
  assert.match(panel, /1234/)
  assert.match(panel, /100 \/ 1000/)
})

test('/model says so when nothing has been selected', async () => {
  const { ctx } = setup({})
  await runCommand('/model', ctx)
  assert.match(ctx.ui.popupOverride.join('\n'), /还没有选过模型/)
})

test('/trajectory summarises turns, steps and time', async () => {
  const { ctx } = setup({
    sessionStats: { turns: 12, steps: 340, llmMs: 123456, toolMs: 65000 },
    turnOutline: [{ turn: 11, prompt: 'eleventh' }, { turn: 12, prompt: 'twelfth' }],
  })
  assert.equal(await runCommand('/trajectory', ctx), true)
  const panel = ctx.ui.popupOverride
  assert.ok(Array.isArray(panel))
  assert.match(panel[0], /12 轮/)
  assert.match(panel[0], /340 步/)
  assert.match(panel[0], /123\.5s/)
  assert.match(panel[0], /65\.0s/)
  assert.ok(panel.some(line => line.includes('twelfth')))
})

test('/traj is an alias for /trajectory', async () => {
  const { ctx } = setup({ sessionStats: { turns: 1, steps: 2, llmMs: 0, toolMs: 0 } })
  assert.equal(await runCommand('/traj', ctx), true)
  assert.ok(Array.isArray(ctx.ui.popupOverride))
})

test('/trajectory with no outline says so instead of showing an empty panel', async () => {
  const { ctx } = setup({})
  await runCommand('/trajectory', ctx)
  assert.ok(ctx.ui.popupOverride.some(line => line.includes('还没有轮次记录')))
})

test('/details with no argument lists the categories in a panel', async () => {
  const { ctx } = setup()
  await runCommand('/details', ctx)
  const panel = ctx.ui.popupOverride.join('\n')
  for (const category of ['reasoning', 'toolCall', 'toolResult']) {
    assert.ok(panel.includes(category), category)
  }
  assert.match(ctx.extra.note, /Esc/)
})

test('/details <category> reports the current level and the alternatives in a panel', async () => {
  const { ctx } = setup()
  await runCommand('/details reasoning', ctx)
  const panel = ctx.ui.popupOverride.join('\n')
  assert.match(panel, /summary/)
  assert.match(panel, /hidden/)
})

test('/details <category> <level> sets it', async () => {
  const { ctx } = setup()
  await runCommand('/details reasoning full', ctx)
  assert.equal(ctx.details.get('reasoning'), 'full')
  assert.match(ctx.extra.note, /reasoning=full/)
})

test('/details rejects an unknown category with the list', async () => {
  const { ctx } = setup()
  await runCommand('/details nonsense', ctx)
  assert.match(ctx.ui.popupOverride.join('\n'), /未知类别/)
})

test('/sessions filters by title and fills the completion list', async () => {
  const { ctx } = setup({}, {
    items: [
      { sessionId: 'session-aa', projections: { values: { title: 'alpha task' } } },
      { sessionId: 'session-bb', projections: { values: { title: 'beta task' } } },
    ],
  })
  await runCommand('/sessions beta', ctx)
  assert.equal(ctx.ui.completionsKind, 'session')
  assert.equal(ctx.ui.completions.length, 1)
  assert.equal(ctx.ui.completions[0].sessionId, 'session-bb')
})

test('/sessions with no match says so', async () => {
  const { ctx } = setup({}, { items: [{ sessionId: 'session-aa', projections: { values: { title: 'alpha' } } }] })
  await runCommand('/sessions zzz', ctx)
  assert.match(ctx.extra.note, /没有匹配/)
})

test('/sessions reports a failed lookup instead of throwing', async () => {
  const { ctx } = setup()
  ctx.rpc = async () => { throw new Error('boom') }
  assert.equal(await runCommand('/sessions', ctx), true)
  assert.match(ctx.extra.note, /搜索失败/)
})