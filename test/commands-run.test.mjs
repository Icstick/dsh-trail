// The slash commands that reach outside the composer. Everything they touch
// arrives in one context object, so they can be driven without a terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { runCommand } from '../src/ui/commands-run.mjs'
import { createDetails } from '../src/ui/detail.mjs'

const setup = (projections = {}, rpcResult = { items: [] }, overrides = {}) => {
  const seen = { redraws: 0, exits: 0, timers: 0, opened: [] }
  const calls = []
  const ctx = {
    state: { projections },
    details: createDetails(),
    rpc: async (method, args) => {
      calls.push({ method, args })
      return overrides[method] ?? rpcResult
    },
    ui: { popupOverride: null, completions: [], completionIndex: 0 },
    extra: { note: '' },
    noteTimer: () => { seen.timers += 1 },
    redraw: () => { seen.redraws += 1 },
    openInPane: id => { seen.opened.push(id) },
    exit: () => { seen.exits += 1 },
    quit: () => { seen.exits += 1 },
    sessionId: 'session-test',
  }
  return { ctx, seen, calls }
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

const catalog = {
  'session/modelCatalog': {
    groups: [
      { id: 'deepseek-official', name: 'DeepSeek API', models: [
        { id: 'deepseek-flash', name: 'V4.1 Flash' },
        { id: 'deepseek-pro', name: 'V4.1 Pro' },
      ] },
    ],
  },
}

test('/model lists the catalogue with numbers and marks the current model', async () => {
  const { ctx } = setup(
    { modelSelection: { lastUsed: { provider: 'deepseek-official', model: 'deepseek-flash' } } },
    {}, catalog,
  )
  await runCommand('/model', ctx)
  assert.match(ctx.ui.list.title, /模型 2 个/)
  assert.match(ctx.ui.list.rows[0].label, /● deepseek-official\/deepseek-flash/)
  assert.match(ctx.ui.list.rows[1].label, /○ deepseek-official\/deepseek-pro/)
  assert.match(ctx.ui.list.rows[1].label, /V4\.1 Pro/)
  assert.match(ctx.ui.list.hint, /g 设全局默认/)
})

test('/model <n> selects the nth model of the catalogue', async () => {
  const { ctx, calls } = setup({}, {}, catalog)
  await runCommand('/model', ctx)
  await runCommand('/model 2', ctx)
  const select = calls.find(call => call.method === 'session/selectModel')
  assert.deepEqual(select.args.request, {
    sessionId: 'session-test', provider: 'deepseek-official', model: 'deepseek-pro',
  })
  assert.equal(ctx.ui.popupOverride, null, 'the panel closes once a model is picked')
  assert.match(ctx.extra.note, /deepseek-pro/)
})

test('/model provider model effort selects explicitly', async () => {
  const { ctx, calls } = setup({}, {}, catalog)
  await runCommand('/model deepseek-official deepseek-pro max', ctx)
  const select = calls.find(call => call.method === 'session/selectModel')
  assert.equal(select.args.request.reasoningEffort, 'max')
})

test('/model reports an index that is not in the catalogue', async () => {
  const { ctx } = setup({}, {}, catalog)
  await runCommand('/model 9', ctx)
  assert.match(ctx.extra.note, /没有第 9 个模型|模型操作失败/)
})

test('/rename sends the new title and reports what the Host accepted', async () => {
  const { ctx, calls } = setup({}, {}, {
    'session/rename': { title: 'renamed by test', seq: 42 },
  })
  await runCommand('/rename renamed by test', ctx)
  const call = calls.find(entry => entry.method === 'session/rename')
  assert.deepEqual(call.args.request, { sessionId: 'session-test', title: 'renamed by test' })
  assert.match(ctx.extra.note, /renamed by test/)
})

test('/rename without a title explains the usage instead of calling the Host', async () => {
  const { ctx, calls } = setup()
  await runCommand('/rename   ', ctx)
  assert.equal(calls.length, 0)
  assert.match(ctx.extra.note, /用法/)
})

test('/fork opens the new session in the pane it came from', async () => {
  const { ctx, seen, calls } = setup({}, {}, { 'session/fork': { sessionId: 'session-new' } })
  await runCommand('/fork', ctx)
  assert.equal(calls.find(call => call.method === 'session/fork').args.request.sessionId, 'session-test')
  assert.deepEqual(seen.opened, ['session-new'])
})

test('/fork passes atSeq when one is given', async () => {
  const { ctx, calls } = setup({}, {}, { 'session/fork': { sessionId: 'session-new' } })
  await runCommand('/fork 120', ctx)
  assert.equal(calls.find(call => call.method === 'session/fork').args.request.atSeq, 120)
})

test('/fork reports a Host refusal without opening anything', async () => {
  const { ctx, seen } = setup({}, {}, {})
  ctx.rpc = async () => { throw new Error('session/fork-unavailable') }
  await runCommand('/fork', ctx)
  assert.deepEqual(seen.opened, [])
  assert.match(ctx.extra.note, /fork 失败/)
})

test('/sessions labels each row with the workspace it belongs to', async () => {
  const { ctx } = setup({}, { items: [
    row('session-b', 'D:\\DSH_workspace', 'same title', 2),
    row('session-a', 'D:\\codex_workspace\\dsh-trail', 'same title', 1),
  ] })
  await runCommand('/sessions', ctx)
  assert.match(ctx.ui.list.rows[0].label, /codex_workspace\/dsh-trail/)
  assert.match(ctx.ui.list.rows[1].label, /DSH_workspace/)
})

test('/trajectory summarises turns, steps and time', async () => {
  const { ctx } = setup({
    sessionStats: { turns: 12, steps: 340, llmMs: 123456, toolMs: 65000 },
    turnOutline: [{ turn: 11, prompt: 'eleventh' }, { turn: 12, prompt: 'twelfth' }],
  })
  assert.equal(await runCommand('/trajectory', ctx), true)
  assert.match(ctx.ui.list.title, /12 轮/)
  assert.match(ctx.ui.list.title, /340 步/)
  assert.equal(ctx.ui.list.rows.length, 2, 'one row per turn')
  assert.match(ctx.ui.list.title, /123\.5s/)
  assert.match(ctx.ui.list.title, /65\.0s/)
  assert.ok(ctx.ui.list.rows[0].label.includes('twelfth'), 'newest turn first')
})

test('/traj is an alias for /trajectory', async () => {
  const { ctx } = setup({ sessionStats: { turns: 1, steps: 2, llmMs: 0, toolMs: 0 }, turnOutline: [{ turn: 1, seq: 4, prompt: 'one' }] })
  assert.equal(await runCommand('/traj', ctx), true)
  assert.equal(ctx.ui.list.rows.length, 1)
})

test('/trajectory with no outline says so instead of showing an empty panel', async () => {
  const { ctx } = setup({})
  await runCommand('/trajectory', ctx)
  assert.ok(ctx.ui.popupOverride.some(line => line.includes('还没有轮次记录')))
})

test('/details with no argument lists the categories in a panel', async () => {
  const { ctx } = setup()
  await runCommand('/details', ctx)
  const panel = ctx.ui.list.rows.map(row => row.label).join('\n')
  for (const category of ['reasoning', 'toolCall', 'toolResult']) {
    assert.ok(panel.includes(category), category)
  }
  assert.match(ctx.ui.list.rows[0].label, /summary/)
  assert.match(ctx.ui.list.hint, /Enter/)
})

test('Enter on a detail row cycles that category and leaves the others alone', async () => {
  const { ctx } = setup()
  ctx.details.set('reasoning', 'summary')
  await runCommand('/details', ctx)
  const before = ctx.details.get('toolCall')
  await ctx.ui.list.rows[3].onEnter()   // error
  assert.equal(ctx.details.get('error'), 'full', 'error goes line -> full')
  assert.equal(ctx.details.get('toolCall'), before, 'untouched')
  assert.match(ctx.extra.note, /error = full/)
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
    items: [row('session-aa', 'D:/a', 'alpha task', 2), row('session-bb', 'D:/a', 'beta task', 1)],
  })
  await runCommand('/sessions beta', ctx)
  assert.equal(ctx.ui.list.rows.length, 1)
  assert.match(ctx.ui.list.rows[0].label, /beta task/)
  assert.match(ctx.ui.list.title, /会话 1 个/)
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

test('/new creates a Session in the given directory and opens it in the pane', async () => {
  const { ctx, seen, calls } = setup({}, {}, { 'session/create': { sessionId: 'session-new' } })
  await runCommand('/new D:/work', ctx)
  assert.equal(calls.find(call => call.method === 'session/create').args.request.cwd, 'D:/work')
  assert.deepEqual(seen.opened, ['session-new'])
  assert.match(ctx.extra.note, /已新建/)
})

test('/new without a directory reuses the current Session directory', async () => {
  const { ctx, calls } = setup({}, {}, { 'session/create': { sessionId: 'session-x' } })
  ctx.state.header = { cwd: 'D:/here' }
  await runCommand('/new', ctx)
  assert.equal(calls.find(call => call.method === 'session/create').args.request.cwd, 'D:/here')
})

test('/archive archives the focused Session', async () => {
  const { ctx, calls } = setup({}, {}, { 'workspace/archiveSession': { archivedSessionIds: ['session-test'] } })
  await runCommand('/archive', ctx)
  assert.equal(calls[0].method, 'workspace/archiveSession')
  assert.equal(calls[0].args.request.sessionId, 'session-test')
  assert.match(ctx.extra.note, /已归档/)
})

test('/archive explains a running Session instead of relaying the machine code', async () => {
  const { ctx } = setup({}, {})
  ctx.rpc = async () => { throw new Error('workspace/archiveSession: workspace/session-active — busy') }
  await runCommand('/archive', ctx)
  assert.match(ctx.extra.note, /Ctrl\+C/)
})

test('/unarchive reverses it', async () => {
  const { ctx, calls } = setup({}, {}, { 'workspace/unarchiveSession': { archivedSessionIds: [] } })
  await runCommand('/unarchive', ctx)
  assert.equal(calls[0].method, 'workspace/unarchiveSession')
  assert.match(ctx.extra.note, /已取消归档/)
})

test('/model global <n> writes the Host-wide default', async () => {
  const { ctx, calls } = setup({}, {}, catalog)
  await runCommand('/model', ctx)
  await runCommand('/model global 2', ctx)
  const mutate = calls.find(call => call.method === 'settings/mutate')
  assert.equal(mutate.args.ns, 'agent-default-model')
  assert.deepEqual(mutate.args.ops, [
    { op: 'set', path: ['provider'], value: 'deepseek-official' },
    { op: 'set', path: ['model'], value: 'deepseek-pro' },
  ])
  assert.match(ctx.extra.note, /全局默认/)
})

const registry = (archived = [], workspaces = []) => ({
  state: {
    items: workspaces,
    archived: new Set(archived),
    pinned: [],
    isArchived: id => archived.includes(id),
  },
})

// A session/list row carries its title under projections.values, and updatedAt is
// epoch milliseconds -- both matter now that the panel prints them.
const row = (sessionId, cwd, title, minutesAgo = 1) => ({
  sessionId, cwd, updatedAt: Date.now() - minutesAgo * 60_000,
  projections: { values: { title } },
})

test('/sessions hides archived Sessions and says how many', async () => {
  const { ctx } = setup({}, { items: [
    row('session-a', 'D:/a', 'archived one', 2),
    row('session-b', 'D:/a', 'visible one', 1),
  ] })
  ctx.workspaces = registry(['session-a'])
  await runCommand('/sessions', ctx)
  assert.equal(ctx.ui.list.rows.length, 1)
  assert.match(ctx.ui.list.rows[0].label, /visible one/)
  assert.match(ctx.ui.list.title, /隐藏 1 条归档/)
})

test('/workspace counts the Sessions a reader can open, archived ones aside', async () => {
  const { ctx } = setup()
  ctx.workspaces = registry(['s2'], [
    { workspaceId: 'w1', path: 'D:/a', title: 'A', sessionIds: ['s1', 's2'] },
  ])
  await runCommand('/workspace', ctx)
  assert.equal(ctx.ui.list.rows.length, 1)
  assert.match(ctx.ui.list.rows[0].label, /A/)
  assert.match(ctx.ui.list.rows[0].label, /1 个会话/)
  assert.match(ctx.ui.list.rows[0].label, /1 归档/)
  assert.equal(ctx.ui.list.index, 0)
})

test('/workspace with every Session archived shows zero, not the total', async () => {
  const { ctx } = setup()
  ctx.workspaces = registry(['s1', 's2'], [
    { workspaceId: 'w1', path: 'D:/a', title: 'A', sessionIds: ['s1', 's2'] },
  ])
  await runCommand('/workspace', ctx)
  assert.match(ctx.ui.list.rows[0].label, /0 个会话/)
  assert.match(ctx.ui.list.rows[0].label, /2 归档/)
})

test('/workspace without a registry explains what to do', async () => {
  const { ctx } = setup()
  ctx.workspaces = registry()
  await runCommand('/workspace', ctx)
  assert.match(ctx.extra.note, /还没有工作区/)
})

test('/workspace <n> opens the newest Session in that directory', async () => {
  const { ctx, seen, calls } = setup({}, { items: [
    { sessionId: 'session-old', cwd: 'D:/a', title: 'old', updatedAt: 10 },
    { sessionId: 'session-new', cwd: 'D:/a', title: 'new', updatedAt: 20 },
    { sessionId: 'session-other', cwd: 'D:/b', title: 'other', updatedAt: 30 },
  ] })
  ctx.workspaces = registry([], [{ workspaceId: 'w1', path: 'D:/a', title: 'A', sessionIds: [] }])
  await runCommand('/workspace 1', ctx)
  assert.deepEqual(seen.opened, ['session-new'])
  assert.equal(calls.some(call => call.method === 'session/create'), false)
})

test('/workspace <n> creates a Session when the workspace has none left', async () => {
  const { ctx, seen, calls } = setup({}, { items: [
    { sessionId: 'session-archived', cwd: 'D:/a', title: 'gone', updatedAt: 10 },
  ] }, { 'session/create': { sessionId: 'session-fresh' } })
  ctx.workspaces = registry(['session-archived'], [{ workspaceId: 'w1', path: 'D:/a', title: 'A', sessionIds: [] }])
  await runCommand('/workspace 1', ctx)
  assert.equal(calls.find(call => call.method === 'session/create').args.request.workspaceId, 'w1')
  assert.deepEqual(seen.opened, ['session-fresh'])
})

test('/workspace new creates one and reports which happened', async () => {
  const { ctx, calls } = setup({}, {}, { 'workspace/create': { created: true, workspace: { workspaceId: 'w9', title: 'nine', path: 'D:/nine' } } })
  ctx.workspaces = registry()
  await runCommand('/workspace new D:/nine', ctx)
  assert.equal(calls[0].method, 'workspace/create')
  assert.equal(calls[0].args.request.path, 'D:/nine')
  assert.match(ctx.extra.note, /已建工作区.*nine/)
})

test('/workspace new says so when the directory is already registered', async () => {
  const { ctx } = setup({}, {}, { 'workspace/create': { created: false, workspace: { workspaceId: 'w1', title: 'one' } } })
  ctx.workspaces = registry()
  await runCommand('/workspace new D:/one', ctx)
  assert.match(ctx.extra.note, /已经在册/)
})

test('/workspace new without a path explains the usage', async () => {
  const { ctx, calls } = setup()
  ctx.workspaces = registry()
  await runCommand('/workspace new', ctx)
  assert.equal(calls.length, 0)
  assert.match(ctx.extra.note, /用法/)
})

test('/workspace rename sends the new title', async () => {
  const { ctx, calls } = setup({}, {}, { 'workspace/rename': { workspace: { workspaceId: 'w1', title: 'renamed' } } })
  ctx.workspaces = registry([], [{ workspaceId: 'w1', path: 'D:/a', title: 'A', sessionIds: [] }])
  await runCommand('/workspace rename 1 renamed', ctx)
  const call = calls.find(entry => entry.method === 'workspace/rename')
  assert.deepEqual(call.args.request, { workspaceId: 'w1', title: 'renamed' })
  assert.match(ctx.extra.note, /已改名/)
})

test('/workspace delete asks once with what is at stake, then deletes', async () => {
  const { ctx, calls } = setup({}, {}, { 'workspace/delete': { deleted: true } })
  ctx.workspaces = registry([], [{ workspaceId: 'w1', path: 'D:/a', title: 'A', sessionIds: ['s1', 's2'] }])
  await runCommand('/workspace delete 1', ctx)
  assert.equal(calls.length, 0, 'the first ask does nothing')
  assert.match(ctx.extra.note, /2 个会话/)
  assert.match(ctx.extra.note, /只是取消分组/)
  assert.match(ctx.extra.note, /delete 1 yes/)
  await runCommand('/workspace delete 1 yes', ctx)
  assert.equal(calls[0].method, 'workspace/delete')
  assert.equal(calls[0].args.request.workspaceId, 'w1')
  assert.match(ctx.extra.note, /已取消分组/)
})

test('/workspace delete on a missing index explains instead of throwing', async () => {
  const { ctx, calls } = setup()
  ctx.workspaces = registry()
  await runCommand('/workspace delete 3 yes', ctx)
  assert.equal(calls.length, 0)
  assert.match(ctx.extra.note, /用法/)
})

const queued = (texts, placement = 'queued') => ({
  queue: texts.map((text, index) => ({
    id: 'item-' + index, placement, rpcId: 'rpc-' + index,
    content: [{ type: 'text', text }],
  })),
})

test('/queue lists what is waiting, with the placement of each item', async () => {
  const { ctx } = setup({}, {}, { 'session/state': queued(['第一条排队', '第二条排队']) })
  await runCommand('/queue', ctx)
  assert.match(ctx.ui.list.title, /队列 2 条/)
  assert.deepEqual(ctx.ui.list.rows.map(row => row.label), ['排队  第一条排队', '排队  第二条排队'])
  assert.match(ctx.ui.list.hint, /d 删/)
})

test('/queue says so when nothing is waiting', async () => {
  const { ctx } = setup({}, {}, { 'session/state': { queue: [] } })
  await runCommand('/queue', ctx)
  assert.match(ctx.ui.popupOverride.join('\n'), /没有排队的内容/)
})

test('/queue rm addresses the item by its id and re-reads the queue', async () => {
  const responses = [
    queued(['甲', '乙']),
    { queue: [{ id: 'item-1', placement: 'queued', content: [{ type: 'text', text: '乙' }] }] },
  ]
  const seen = []
  const { ctx } = setup({}, {})
  ctx.rpc = async (method, args) => {
    seen.push({ method, args })
    if (method === 'session/state') return responses.shift()
    return { accepted: true }
  }
  await runCommand('/queue rm 1', ctx)
  const call = seen.find(entry => entry.method === 'session/updateQueue')
  assert.deepEqual(call.args.request, { sessionId: 'session-test', itemId: 'item-0', action: { kind: 'remove' } })
  assert.deepEqual(ctx.ui.list.rows.map(row => row.label), ['排队  乙'])
  assert.match(ctx.extra.note, /剩 1 条/)
})

test('/queue steer turns a queued item into steering, and says where it lands', async () => {
  const { ctx, calls } = setup({}, {}, { 'session/state': queued(['甲']) })
  await runCommand('/queue steer 1', ctx)
  const call = calls.find(entry => entry.method === 'session/updateQueue')
  assert.equal(call.args.request.action.kind, 'steer')
  // A steered item moves to the back of the queue, not to the front: saying
  // "插话" alone reads like it goes next.
  assert.match(ctx.extra.note, /队尾/)
})

test('/queue labels a steered item by the word the Host actually uses', async () => {
  const { ctx } = setup({}, {}, { 'session/state': queued(['甲', '乙'], 'steering') })
  await runCommand('/queue', ctx)
  assert.deepEqual(ctx.ui.list.rows.map(row => row.label), ['插话  甲', '插话  乙'])
})

test('/queue edit replaces the text of one item', async () => {
  const { ctx, calls } = setup({}, {}, { 'session/state': queued(['旧文字']) })
  await runCommand('/queue edit 1 换个说法', ctx)
  const call = calls.find(entry => entry.method === 'session/updateQueue')
  assert.deepEqual(call.args.request.action, { kind: 'edit', content: [{ type: 'text', text: '换个说法' }] })
})

test('/queue rejects an index that is not there, without calling the Host', async () => {
  const { ctx, calls } = setup({}, {}, { 'session/state': queued(['只有一条']) })
  await runCommand('/queue rm 5', ctx)
  assert.equal(calls.some(entry => entry.method === 'session/updateQueue'), false)
  assert.match(ctx.extra.note, /没有第 5 条/)
})

const twoWorkspaces = () => registry([], [
  { workspaceId: 'w1', path: 'D:/a', title: 'A', sessionIds: [] },
  { workspaceId: 'w2', path: 'D:/b', title: 'B', sessionIds: [] },
])

test('/workspace up moves one in front of its neighbour', async () => {
  const { ctx, calls } = setup({}, {}, { 'workspace/insertBefore': { value: null } })
  ctx.workspaces = twoWorkspaces()
  await runCommand('/workspace up 2', ctx)
  assert.deepEqual(calls[0].args.request, { workspaceId: 'w2', beforeWorkspaceId: 'w1' })
  assert.match(ctx.extra.note, /已上移：B/)
})

test('/workspace down moves one behind its neighbour', async () => {
  const { ctx, calls } = setup({}, {}, { 'workspace/insertBefore': { value: null } })
  ctx.workspaces = twoWorkspaces()
  await runCommand('/workspace down 1', ctx)
  assert.deepEqual(calls[0].args.request, { workspaceId: 'w2', beforeWorkspaceId: 'w1' })
  assert.match(ctx.extra.note, /已下移：A/)
})

test('/workspace up at the top does nothing and says why', async () => {
  const { ctx, calls } = setup()
  ctx.workspaces = twoWorkspaces()
  await runCommand('/workspace up 1', ctx)
  assert.equal(calls.length, 0)
  assert.match(ctx.extra.note, /已经在最上面/)
})

test('/workspace down at the bottom does nothing and says why', async () => {
  const { ctx, calls } = setup()
  ctx.workspaces = twoWorkspaces()
  await runCommand('/workspace down 2', ctx)
  assert.equal(calls.length, 0)
  assert.match(ctx.extra.note, /已经在最下面/)
})

test('a row in the model panel selects that model on Enter', async () => {
  const { ctx, calls } = setup({}, {}, catalog)
  await runCommand('/model', ctx)
  ctx.ui.list.index = 1
  await ctx.ui.list.rows[1].onEnter()
  const select = calls.find(call => call.method === 'session/selectModel')
  assert.deepEqual(select.args.request, { sessionId: 'session-test', provider: 'deepseek-official', model: 'deepseek-pro' })
  assert.equal(ctx.ui.list, null, 'the panel closes once a model is picked')
})

test('g on a model row writes the global default', async () => {
  const { ctx, calls } = setup({}, {}, catalog)
  await runCommand('/model', ctx)
  await ctx.ui.list.rows[0].keystrokes.g()
  const mutate = calls.find(call => call.method === 'settings/mutate')
  assert.equal(mutate.args.ns, 'agent-default-model')
  assert.deepEqual(mutate.args.ops.map(op => op.value), ['deepseek-official', 'deepseek-flash'])
})

test('selecting a model updates the projection the status bar reads', async () => {
  const { ctx } = setup({ modelSelection: { lastUsed: { provider: 'deepseek-official', model: 'deepseek-flash' } } }, {}, {
    'session/modelCatalog': catalog['session/modelCatalog'],
    'session/selectModel': { selected: { provider: 'deepseek-official', model: 'deepseek-pro' } },
  })
  await runCommand('/model', ctx)
  await ctx.ui.list.rows[1].onEnter()
  assert.equal(ctx.state.projections.modelSelection.next.model, 'deepseek-pro')
})

test('e on a queued row hands the text back to the composer', async () => {
  const { ctx } = setup({}, {}, { 'session/state': queued(['改写我这一条']) })
  await runCommand('/queue', ctx)
  await ctx.ui.list.rows[0].keystrokes.e()
  assert.deepEqual(ctx.ui.editing, { itemId: 'item-0' })
  assert.equal(ctx.ui.input, '改写我这一条')
  assert.equal(ctx.ui.list, null, 'the panel closes so the composer has the keys')
  assert.match(ctx.extra.note, /编辑排队项/)
})

test('/fold folds the newest message and toggles back', async () => {
  const { ctx } = setup()
  ctx.state.events = [
    { seq: 6, type: 'turn/start', data: {} },                      // draws nothing
    { seq: 7, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '有内容' }] } } },
    { seq: 8, type: 'turn/end', data: {} },                        // draws nothing
  ]
  await runCommand('/fold', ctx)
  assert.deepEqual([...ctx.ui.folded], ['e7'], 'the newest unit that drew lines, not the newest event')
  assert.match(ctx.extra.note, /已折叠最后一条（e7）/)
  await runCommand('/fold', ctx)
  assert.equal(ctx.ui.folded.size, 0)
  assert.match(ctx.extra.note, /已展开最后一条/)
})

test('/unfold clears every folded unit at once', async () => {
  const { ctx } = setup()
  ctx.state.events = [{ seq: 1, type: 'user/message', data: {} }]
  ctx.ui.folded = new Set(['e1', 'e2'])
  await runCommand('/unfold', ctx)
  assert.equal(ctx.ui.folded.size, 0)
  assert.match(ctx.extra.note, /已展开全部/)
})

test('/fold on an empty Session says so instead of throwing', async () => {
  const { ctx } = setup()
  ctx.state.events = []
  await runCommand('/fold', ctx)
  assert.equal(ctx.ui.folded.size, 0)
  assert.match(ctx.extra.note, /还没有可折叠的内容/)
})

test('Enter on a turn row asks the view to jump to that seq', async () => {
  const calls = []
  const { ctx } = setup({ turnOutline: [
    { turn: 11, seq: 300, prompt: 'eleventh' },
    { turn: 12, seq: 420, prompt: 'twelfth' },
  ], sessionStats: { turns: 12, steps: 340, llmMs: 0, toolMs: 0 } })
  ctx.jumpToSeq = seq => { calls.push(seq); return true }
  await runCommand('/trajectory', ctx)
  assert.deepEqual(ctx.ui.list.rows.map(row => row.label.split('  ')[0]), ['# 12', '# 11'], 'newest first')
  await ctx.ui.list.rows[0].onEnter()
  assert.deepEqual(calls, [420])
  assert.equal(ctx.ui.list, null)
  assert.match(ctx.extra.note, /已跳到第 12 轮/)
})

test('a jump that misses says the turn is not loaded instead of pretending', async () => {
  const { ctx } = setup({ turnOutline: [{ turn: 3, seq: 9, prompt: 'three' }], sessionStats: {} })
  ctx.jumpToSeq = () => false
  await runCommand('/trajectory', ctx)
  await ctx.ui.list.rows[0].onEnter()
  assert.match(ctx.extra.note, /不在已加载的历史里/)
})

test('/fold folds the selected unit, not the last one', async () => {
  const { ctx } = setup()
  ctx.state.events = [
    { seq: 5, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'older' }] } } },
    { seq: 9, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'newer' }] } } },
  ]
  ctx.ui.anchor = 'e5'
  await runCommand('/fold', ctx)
  assert.deepEqual([...ctx.ui.folded], ['e5'])
  assert.match(ctx.extra.note, /选中的那条（e5）/)
})

test('/copy writes one OSC52 sequence for the selected message', async () => {
  const written = []
  const original = process.stdout.write.bind(process.stdout)
  process.stdout.write = chunk => { written.push(chunk); return true }
  try {
    const { ctx } = setup()
    ctx.state.events = [
      { seq: 5, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '老内容' }] } } },
      { seq: 9, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '新内容' }] } } },
    ]
    ctx.ui.anchor = 'e5'
    await runCommand('/copy', ctx)
    assert.equal(written.length, 1)
    assert.ok(written[0].startsWith('\u001b]52;c;'))
    assert.ok(written[0].includes(Buffer.from('老内容').toString('base64')), 'the anchored message, not the newest')
    assert.match(ctx.extra.note, /已复制/)
  } finally {
    process.stdout.write = original
  }
})

test('/copy falls back to the newest message with prose', async () => {
  const written = []
  const original = process.stdout.write.bind(process.stdout)
  process.stdout.write = chunk => { written.push(chunk); return true }
  try {
    const { ctx } = setup()
    ctx.state.events = [
      { seq: 5, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '最新的' }] } } },
      { seq: 6, type: 'turn/end', data: {} },
    ]
    await runCommand('/copy', ctx)
    assert.ok(written[0].includes(Buffer.from('最新的').toString('base64')))
  } finally {
    process.stdout.write = original
  }
})
