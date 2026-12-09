// The slash commands that reach outside the composer. Everything they touch
// arrives in one context object, so they can be driven without a terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { runCommand, formatNoteError, notifyNote, extractCodeBlocks, extractEventCodeBlocks, extractStreamingCodeBlocks } from '../src/ui/commands-run.mjs'
import { buildUnits, createFoldState } from '../src/ui/view.mjs'
import { CATEGORIES } from '../src/ui/detail.mjs'
import { createAppearanceStore } from '../src/ui/appearance-store.mjs'
import { visibleWidth, stripAnsi } from '../src/ui/width.mjs'
import { listLines, handleListKey } from '../src/ui/list-layer.mjs'
import { createSplitController } from '../src/ui/session-split.mjs'
import { createPaneManager } from '../src/ui/pane-manager.mjs'
import { buildSessionIndex, filterSessions } from '../src/ui/session-index.mjs'

const setup = (projections = {}, rpcResult = { items: [] }, overrides = {}) => {
  const seen = { redraws: 0, exits: 0, timers: 0, opened: [], splitOpened: [] }
  const calls = []
  const appearance = createAppearanceStore({ env: {} })
  const ctx = {
    state: { projections },
    appearance,
    details: appearance.details,
    rpc: async (method, args) => {
      calls.push({ method, args })
      return overrides[method] ?? rpcResult
    },
    ui: { popupOverride: null, completions: [], completionIndex: 0 },
    extra: { note: '' },
    noteTimer: () => { seen.timers += 1 },
    redraw: () => { seen.redraws += 1 },
    panes: {
      activeSessionPane: () => ({ sessionId: ctx.sessionId }),
      retargetPane: (_target, id) => { seen.opened.push(id) },
      openSplit: id => { seen.splitOpened.push(id) },
    },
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
  // One heading per workspace, newest workspace first; its Sessions sit under it.
  const labels = ctx.ui.list.rows.map(entry => entry.label)
  assert.equal(labels.length, 4, labels.join(' | '))
  assert.match(labels[0], /^\u25be codex_workspace\/dsh-trail  1$/)
  assert.equal(labels[1].startsWith('\u2514 '), true, labels[1])
  assert.match(labels[1], /same title/)
  // shortCwd keeps the drive letter when the path is only one segment deep.
  assert.match(labels[2], /^\u25be D:\/DSH_workspace  1$/)
  assert.match(labels[3], /same title/)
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
  // Group heading plus the one Session that matched.
  assert.equal(ctx.ui.list.rows.length, 2)
  assert.match(ctx.ui.list.rows[0].label, /^\u25be D:\/a  1$/)
  assert.match(ctx.ui.list.rows[1].label, /beta task/)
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
    loaded: true,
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
  assert.equal(ctx.ui.list.rows.length, 2, 'one group heading plus its Session')
  assert.match(ctx.ui.list.rows[1].label, /visible one/)
  assert.match(ctx.ui.list.title, /隐藏 1 条归档/)
})


test('/sessions folds one workspace group and keeps it folded across re-renders', async () => {
  const { ctx, seen } = setup({}, { items: [
    row('session-a1', 'D:/alpha', 'alpha one', 3),
    row('session-a2', 'D:/alpha', 'alpha two', 2),
    row('session-b1', 'D:/beta', 'beta one', 1),
  ] })
  await runCommand('/sessions', ctx)
  const labels = () => ctx.ui.list.rows.map(entry => entry.label)
  // Newest workspace first, its Sessions under it, newest first.
  assert.equal(labels().length, 5, labels().join(' | '))
  assert.match(labels()[0], /^\u25be D:\/beta  1$/)
  assert.match(labels()[2], /^\u25be D:\/alpha  2$/)
  assert.match(labels()[3], /alpha two/)
  assert.match(labels()[4], /alpha one/)
  assert.equal(labels()[3].startsWith('\u251c '), true, labels()[3])
  assert.equal(labels()[4].startsWith('\u2514 '), true, 'the last row of a group closes the tree')

  // The cursor lands on the heading that was just toggled.
  const redraws = seen.redraws
  await ctx.ui.list.rows[2].onEnter()
  assert.equal(seen.redraws, redraws + 1)
  assert.equal(labels().length, 3)
  assert.match(labels()[2], /^\u25b8 D:\/alpha  2$/)
  assert.equal(labels().join('\n').includes('alpha one'), false)

  // Folding survives a re-render: /sessions rebuilds the panel from the Host.
  await runCommand('/sessions', ctx)
  assert.equal(labels().length, 3, labels().join(' | '))
  assert.match(labels()[2], /^\u25b8 D:\/alpha  2$/)

  // Enter again expands it, and Enter on a Session row opens that Session.
  await ctx.ui.list.rows[2].onEnter()
  assert.equal(labels().length, 5)
  await ctx.ui.list.rows[1].onEnter()
  assert.deepEqual(seen.opened, ['session-b1'])
})

test('/sessions hides subagent Sessions by default, counts them, and --all shows them', async () => {
  const subagentRow = (sessionId, cwd, title, minutesAgo) => ({
    sessionId, cwd, updatedAt: Date.now() - minutesAgo * 60_000,
    origin: 'subagent', parentSessionId: 'session-real',
    projections: { values: { title } },
  })
  const { ctx, seen } = setup({}, { items: [
    row('session-old', 'D:/a', 'archived task', 3),
    row('session-real', 'D:/a', 'real task', 2),
    subagentRow('abc123', 'D:/a', 'subagent task', 1),
  ] })
  ctx.workspaces = registry(['session-old'])
  await runCommand('/sessions', ctx)
  const hiddenView = ctx.ui.list.rows.map(entry => entry.label).join('\n')
  assert.equal(hiddenView.includes('subagent task'), false)
  assert.equal(hiddenView.includes('real task'), true)
  assert.match(ctx.ui.list.title, /隐藏 1 条归档 · 1 条子代理/)

  await runCommand('/sessions --all', ctx)
  const allView = ctx.ui.list.rows.map(entry => entry.label).join('\n')
  assert.equal(allView.includes('subagent task'), true)
  assert.match(ctx.ui.list.title, /含子代理/)
  // The subagent Session is still a row you can open (newest member first).
  await ctx.ui.list.rows[1].onEnter()
  assert.deepEqual(seen.opened, ['abc123'])
})

test('/sessions says the archived set is unknown until the workspace baseline lands', async () => {
  const { ctx } = setup({}, { items: [row('session-a', 'D:/a', 'task', 1)] })
  // A live registry before its baseline: archived is empty because nothing has
  // arrived, not because nothing is archived.
  ctx.workspaces = { state: { items: [], archived: new Set(), pinned: [], loaded: false, isArchived: () => false } }
  await runCommand('/sessions', ctx)
  assert.match(ctx.ui.list.title, /归档未知/)
})

test('/sessions -a is the same switch as --all, and does not swallow a query that contains -a', async () => {
  const { ctx } = setup({}, { items: [
    row('session-real', 'D:/a', 'real task', 2),
    { sessionId: 'abc123', origin: 'subagent', parentSessionId: 'session-real', cwd: 'D:/a', updatedAt: Date.now() - 60_000, projections: { values: { title: 'child task' } } },
  ] })
  ctx.workspaces = registry([], [])
  await runCommand('/sessions -a', ctx)
  assert.equal(ctx.ui.list.rows.map(row => row.label).join('\n').includes('child task'), true)
  assert.match(ctx.ui.list.title, /含子代理/)
})

test('/sessions and the picker agree on what a query matches, and in what order', async () => {
  // The two surfaces share filterSessions, but /sessions re-groups the rows.
  // This is the case that used to split them: a title hit in an old workspace
  // vs a cwd hit in a newer one.
  const items = [
    row('s-title', 'D:/old', 'trail notes', 10),
    row('s-cwd', 'D:/trail/proj', 'nothing here', 1),
    row('s-id', 'D:/other', 'unrelated', 5),
  ]
  const indexed = buildSessionIndex(items).entries
  const fromPicker = filterSessions(indexed, 'trail').matched
  assert.deepEqual(fromPicker.map(entry => entry.id), ['s-title', 's-cwd'])

  const { ctx } = setup({}, { items })
  ctx.workspaces = registry([], [])
  await runCommand('/sessions trail', ctx)
  const panel = ctx.ui.list.rows.map(entry => entry.label).join('\n')
  // Every matched row appears, in the picker's order, even across group headings.
  let cursor = -1
  for (const entry of fromPicker) {
    const at = panel.indexOf(entry.title, cursor + 1)
    assert.ok(at > cursor, 'row out of order: ' + entry.title + '\n' + panel)
    cursor = at
  }
  assert.equal(panel.includes('unrelated'), false)

  // A doubled space is folded on both surfaces now.
  const folded = setup({}, { items })
  folded.ctx.workspaces = registry([], [])
  await runCommand('/sessions trail  notes', folded.ctx)
  assert.ok(folded.ctx.ui.list.rows.map(row => row.label).join('\n').includes('trail notes'))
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
  // The borrowed composer records which session's queue it came from: the edit is
  // only valid there, whatever pane is focused when Enter is pressed later.
  assert.deepEqual(ctx.ui.editing, { itemId: 'item-0', sessionId: 'session-test' })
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
  assert.deepEqual([...ctx.ui.folded.keys()], ['e7'], 'the newest unit that drew lines, not the newest event')
  assert.equal(ctx.ui.folded.get('e7'), 'collapse')
  assert.match(ctx.extra.note, /已折叠最后一条（e7）/)
  await runCommand('/fold', ctx)
  assert.equal(ctx.ui.folded.size, 0)
  assert.match(ctx.extra.note, /已展开最后一条/)
})

test('/unfold clears every folded unit at once', async () => {
  const { ctx } = setup()
  ctx.state.events = [{ seq: 1, type: 'user/message', data: {} }]
  ctx.ui.folded = createFoldState({ e1: 'collapse', e2: 'collapse' })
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
  assert.deepEqual([...ctx.ui.folded.keys()], ['e5'])
  assert.equal(ctx.ui.folded.get('e5'), 'collapse')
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

test('formatNoteError strips terminal controls and clips by CJK display width', () => {
  const err = new Error('\u001b]0;evil\u0007坏消息\r\n继续' + '中'.repeat(40))
  const out = formatNoteError('操作失败：', err, 30)
  assert.equal(out.includes('\u001b'), false)
  assert.equal(out.includes('\r'), false)
  assert.equal(out.includes('\n'), false)
  assert.ok(visibleWidth(out) <= 30, 'width=' + visibleWidth(out))
  assert.ok(out.startsWith('操作失败：坏消息 继续'))
  assert.ok(out.endsWith('\u2026'))

  // Tight budget smaller than prefix still respects maxCols
  const tight = formatNoteError('前缀很长：', '错误', 6)
  assert.ok(visibleWidth(tight) <= 6)
})

test('notifyNote routes to ctx.toast.show when available and falls back to extra.note otherwise', () => {
  const toasts = []
  const toastCtx = {
    toast: { show: (msg, opts) => toasts.push({ msg, opts }) },
    paneIndex: 1,
    extra: { note: 'untouched' },
    noteTimer: () => { throw new Error('noteTimer should not run when toast exists') },
  }
  notifyNote(toastCtx, '提示\u001b[31m消息\u001b[0m\n换行', { level: 'success' })
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].msg, '提示消息 换行')
  assert.deepEqual(toasts[0].opts, { level: 'success', paneIndex: 1 })
  assert.equal(toastCtx.extra.note, 'untouched')

  let timerCalls = 0
  const legacyCtx = { extra: { note: '' }, noteTimer: () => { timerCalls += 1 } }
  notifyNote(legacyCtx, '回退\u0007通知', { level: 'warn' })
  assert.equal(legacyCtx.extra.note, '回退通知')
  assert.equal(timerCalls, 1)
})

test('/help aligns keys and commands with padTo and respects CJK width', async () => {
  const { ctx } = setup()
  await runCommand('/help', ctx)
  const cmdRows = ctx.ui.list.rows.filter(r => r.label.startsWith('/'))
  assert.ok(cmdRows.length > 5)
  for (const r of cmdRows) {
    const idx = r.label.indexOf('  ')
    assert.ok(idx > 0)
  }
  const sepIdx = ctx.ui.list.rows.findIndex(r => r.label === '')
  assert.ok(sepIdx > 0)
})

test('/details lists all 9 categories aligned by padTo, handles trailing space, preserves scrollOffset, and supports system', async () => {
  const { ctx, seen } = setup()
  await runCommand('/details   ', ctx)
  assert.equal(ctx.ui.list.rows.length, CATEGORIES.length)
  assert.equal(CATEGORIES.length, 9)
  const labels = ctx.ui.list.rows.map(r => r.label)
  // Every category column + level column aligns to 12 + 11 = 23 cols before '('
  for (const label of labels) {
    const openParen = label.indexOf('(')
    assert.equal(visibleWidth(label.slice(0, openParen)), 23, label)
  }

  // Simulate scrolled viewport and cycle the last item (approval) in-place
  ctx.ui.list.index = 8
  ctx.ui.list.scrollOffset = 3
  const redrawsBefore = seen.redraws
  await ctx.ui.list.rows[8].onEnter()
  assert.equal(ctx.details.get('approval'), 'full')
  assert.equal(ctx.ui.list.scrollOffset, 3)
  assert.equal(ctx.ui.list.index, 8)
  assert.ok(seen.redraws > redrawsBefore)

  // /details system hidden|collapsed|full
  await runCommand('/details system hidden', ctx)
  assert.equal(ctx.details.get('system'), 'hidden')
  assert.match(ctx.extra.note, /system=hidden/)
  await runCommand('/details system full', ctx)
  assert.equal(ctx.details.get('system'), 'full')

  // Malformed unknown category is sanitized in popupOverride
  await runCommand('/details \u001b[2Jbad', ctx)
  assert.equal(ctx.ui.popupOverride.join('\n').includes('\u001b'), false)
  assert.match(ctx.ui.popupOverride[0], /未知类别：bad/)
})

test('/queue row keystrokes d and s handle RPC errors safely without unhandled rejections', async () => {
  const toasts = []
  let updateError = null
  const { ctx, seen } = setup({}, {})
  ctx.rpc = async (method) => {
    if (method === 'session/state') return queued(['正常\u001b]0;bad\u0007排队内容'])
    if (method === 'session/updateQueue' && updateError) throw updateError
    return { queue: [] }
  }
  ctx.toast = { show: (msg, opts) => toasts.push({ msg, opts }) }
  ctx.paneIndex = 0
  await runCommand('/queue', ctx)
  assert.equal(ctx.ui.list.rows[0].label.includes('\u001b'), false)

  updateError = new Error('\u001b[31mqueue-item-not-found')
  const redrawsBefore = seen.redraws
  await ctx.ui.list.rows[0].keystrokes.d()
  assert.equal(seen.redraws, redrawsBefore + 1)
  assert.equal(toasts[toasts.length - 1].opts.level, 'warn')
  assert.match(toasts[toasts.length - 1].msg, /不在队列里/)

  updateError = new Error('\u001b]2;x\u0007服务器出错' + '啊'.repeat(50))
  await ctx.ui.list.rows[0].keystrokes.s()
  assert.equal(toasts[toasts.length - 1].opts.level, 'error')
  assert.equal(toasts[toasts.length - 1].msg.includes('\u001b'), false)
  assert.ok(visibleWidth(toasts[toasts.length - 1].msg) <= 60)

  // keystrokes.e preserves newlines while stripping control sequences
  const { ctx: eCtx } = setup({}, {}, { 'session/state': queued(['第一行\u001b[2J\n第二行']) })
  await runCommand('/queue', eCtx)
  eCtx.ui.list.rows[0].keystrokes.e()
  assert.equal(eCtx.ui.input, '第一行\n第二行')
})

test('/workspace and /model and /sessions sanitize control characters in labels and notes', async () => {
  const { ctx } = setup({}, {
    items: [row('session-1', 'D:/\u001b[31mproj', '\u001b]0;evil\u0007中文任务标题' + '字'.repeat(20), 1)],
  })
  ctx.workspaces = registry([], [{ workspaceId: 'w1', path: 'D:/\u001b[31mproj', title: '工作区\u001b[2J名称', sessionIds: [] }])
  await runCommand('/workspace', ctx)
  assert.equal(ctx.ui.list.rows[0].label.includes('\u001b'), false)
  await runCommand('/workspace rename 1 \u001b[31m新标题', ctx)
  assert.equal(ctx.extra.note.includes('\u001b'), false)
  assert.match(ctx.extra.note, /已改名：新标题/)

  await runCommand('/sessions', ctx)
  for (const entry of ctx.ui.list.rows) assert.equal(entry.label.includes('\u001b'), false)
  // The long title is clipped on the member row; the group heading stays short.
  assert.ok(ctx.ui.list.rows[1].label.includes('\u2026'))

  const { ctx: mCtx } = setup({}, {}, {
    'session/modelCatalog': {
      groups: [{ id: 'p\u001b[31m1', models: [{ id: 'm\u00071', name: '模型\u001b[2J' }] }],
    },
  })
  await runCommand('/model', mCtx)
  assert.equal(mCtx.ui.list.rows[0].label.includes('\u001b'), false)
  assert.equal(mCtx.ui.list.rows[0].label.includes('\u0007'), false)
})

test('/copy handles missing events, stream fallback, and /copy code [n] pure code extraction', async () => {
  const written = []
  const original = process.stdout.write.bind(process.stdout)
  process.stdout.write = chunk => { written.push(chunk); return true }
  try {
    // Missing state.events should not throw
    const { ctx: emptyCtx } = setup()
    delete emptyCtx.state.events
    await runCommand('/copy', emptyCtx)
    assert.match(emptyCtx.extra.note, /没有可复制的文字/)

    // Streaming fallback when anchored on 'stream'
    const { ctx: streamCtx } = setup()
    streamCtx.state.events = []
    streamCtx.state.streaming = new Map([['s1', { done: false, text: '说明\n```js\nconst a = 1\n```\n' }]])
    streamCtx.ui.anchor = 'stream'
    await runCommand('/copy', streamCtx)
    assert.equal(written.length, 1)

    // /copy code & /copy code 2 extract pure code with zero fences/gutters/SGR
    const md = [
      '说明文字',
      '```js',
      'const x = 1',
      '```',
      '中间文字',
      '~~~~python',
      'def hi():',
      '  return "ok"',
      '~~~~',
    ].join('\n')
    const { ctx: codeCtx } = setup()
    codeCtx.state.events = [
      { seq: 10, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: md }] } } },
    ]
    codeCtx.ui.anchor = 'e10'
    await runCommand('/copy code', codeCtx)
    const firstB64 = written[1].slice('\u001b]52;c;'.length, -1)
    assert.equal(Buffer.from(firstB64, 'base64').toString('utf8'), 'const x = 1')

    await runCommand('/copy code 2', codeCtx)
    const secondB64 = written[2].slice('\u001b]52;c;'.length, -1)
    const decoded2 = Buffer.from(secondB64, 'base64').toString('utf8')
    assert.equal(decoded2, 'def hi():\n  return "ok"')
    assert.equal(decoded2.includes('\u258e'), false)
    assert.equal(decoded2.includes('\u256d'), false)
    assert.equal(decoded2.includes('\u2502'), false)
    assert.equal(decoded2.includes('\u001b'), false)

    // ui.selectedCodeBlock on anchored unit copies code block directly on /copy
    codeCtx.ui.selectedCodeBlock = { unitId: 'e10', blockIndex: 2 }
    await runCommand('/copy', codeCtx)
    const thirdB64 = written[3].slice('\u001b]52;c;'.length, -1)
    assert.equal(Buffer.from(thirdB64, 'base64').toString('utf8'), 'def hi():\n  return "ok"')

    // Out-of-range block index
    await runCommand('/copy code 9', codeCtx)
    assert.match(codeCtx.extra.note, /没有第 9 个代码块/)

    // Unclosed fence and nested 4-backtick fence
    const blocks = extractCodeBlocks('````md\n```inner```\n````\n```ts\nlet y = 2')
    assert.deepEqual(blocks, ['```inner```', 'let y = 2'])

    // /copy code without index defaults to block 1 even when ui.selectedCodeBlock points elsewhere
    const md2 = [
      '````md',
      '```js',
      'const nested = true;',
      '```',
      '````',
      '~~~py',
      'print("tilde")',
      '~~~',
    ].join('\n')
    const { ctx: scopedCtx } = setup()
    scopedCtx.state.events = [
      { seq: 11, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: md2 }] } } },
    ]
    scopedCtx.ui.anchor = 'e11'
    scopedCtx.ui.selectedCodeBlock = { unitId: 'e11', blockIndex: 2 }
    await runCommand('/copy code', scopedCtx)
    const b4 = written[written.length - 1].slice('\u001b]52;c;'.length, -1)
    assert.equal(Buffer.from(b4, 'base64').toString('utf8'), '```js\nconst nested = true;\n```')

    scopedCtx.ui.selectedCodeBlock = { unitId: 'e5', blockIndex: 2 }
    await runCommand('/copy code', scopedCtx)
    const b5 = written[written.length - 1].slice('\u001b]52;c;'.length, -1)
    assert.equal(Buffer.from(b5, 'base64').toString('utf8'), '```js\nconst nested = true;\n```')
  } finally {
    process.stdout.write = original
  }
})

test('/model panel onEnter and keystrokes.g catch RPC errors cleanly without unhandled rejections', async () => {
  const toasts = []
  let failWith = null
  const { ctx, seen } = setup({}, {}, catalog)
  ctx.rpc = async (method, args) => {
    if (method === 'session/modelCatalog') return catalog['session/modelCatalog']
    if (failWith) throw failWith
    return {}
  }
  ctx.toast = { show: (msg, opts) => toasts.push({ msg, opts }) }
  await runCommand('/model', ctx)

  failWith = new Error('\u001b]2;evil\u0007选择失败')
  const redraws1 = seen.redraws
  await ctx.ui.list.rows[0].onEnter()
  assert.equal(seen.redraws, redraws1 + 1)
  assert.equal(toasts[toasts.length - 1].opts.level, 'error')
  assert.match(toasts[toasts.length - 1].msg, /模型操作失败：选择失败/)

  failWith = new Error('全局写入拒绝')
  const redraws2 = seen.redraws
  await ctx.ui.list.rows[0].keystrokes.g()
  assert.equal(seen.redraws, redraws2 + 1)
  assert.equal(toasts[toasts.length - 1].opts.level, 'error')
  assert.match(toasts[toasts.length - 1].msg, /模型操作失败：全局写入拒绝/)
})

test('/new opens workspace picker when workspaces are registered, supports /new <index>, and /help documents @ references', async () => {
  const { ctx, seen, calls } = setup({}, {}, { 'session/create': { sessionId: 'session-ws-pick' } })
  ctx.state.header = { cwd: 'D:/ws-b' }
  ctx.workspaces = registry([], [
    { workspaceId: 'ws-a', path: 'D:/ws-a', title: 'Alpha', sessionIds: ['s1'] },
    { workspaceId: 'ws-b', path: 'D:/ws-b', title: 'Beta', sessionIds: [] },
  ])

  await runCommand('/new', ctx)
  assert.ok(ctx.ui.list, 'opened workspace picker list layer')
  assert.match(ctx.ui.list.title, /选择工作区新建会话/)
  assert.equal(ctx.ui.list.rows.length, 2)
  assert.equal(ctx.ui.list.index, 1, 'pre-selects current session workspace Beta')

  await ctx.ui.list.rows[0].onEnter()
  const firstCreate = calls.find(c => c.method === 'session/create')
  assert.deepEqual(firstCreate.args.request, { workspaceId: 'ws-a' })
  assert.deepEqual(seen.opened, ['session-ws-pick'])

  // /new 2 creates directly in workspace #2
  await runCommand('/new 2', ctx)
  const secondCreate = calls.filter(c => c.method === 'session/create')[1]
  assert.deepEqual(secondCreate.args.request, { workspaceId: 'ws-b' })

  // /help mentions @ file/directory reference syntax
  await runCommand('/help', ctx)
  assert.ok(ctx.ui.list.rows.some(r => r.label.includes('@路径')))
})
test('/sessions supports keystroke s to open in split pane and /home triggers goHome', async () => {
  let wentHome = 0
  const { ctx, seen } = setup({}, {
    items: [row('session-1', 'D:/a', 'First', 2), row('session-2', 'D:/b', 'Second', 1)],
  })
  ctx.goHome = () => { wentHome += 1 }

  await runCommand('/sessions', ctx)
  assert.equal(ctx.ui.list.index, 1)
  assert.match(ctx.ui.list.hint, /s 分屏打开/)
  const firstRow = ctx.ui.list.rows.find(r => r.label.includes('First'))
  assert.ok(firstRow?.keystrokes?.s)
  firstRow.keystrokes.s()
  assert.deepEqual(seen.splitOpened, ['session-1'])
  assert.equal(ctx.ui.list, null)

  assert.equal(await runCommand('/home', ctx), true)
  assert.equal(wentHome, 1)
})

test('/split supports picker, new, and keyword lookup', async () => {
  const pickerCalls = []
  const { ctx, seen, calls } = setup({}, {
    items: [row('session-alpha', 'D:/a', '前端样式修复', 2), row('session-beta', 'D:/b', '后端连接重构', 1)],
  }, {
    'session/create': { sessionId: 'session-split-new' },
  })
  ctx.openSplitPicker = ori => { pickerCalls.push(ori) }

  await runCommand('/split', ctx)
  await runCommand('/split horizontal', ctx)
  assert.deepEqual(pickerCalls, [null, 'horizontal'])

  await runCommand('/split new', ctx)
  assert.ok(calls.some(c => c.method === 'session/create'))
  assert.deepEqual(seen.splitOpened, ['session-split-new'])

  await runCommand('/split 后端', ctx)
  assert.deepEqual(seen.splitOpened, ['session-split-new', 'session-beta'])
})

test('/find searches loaded events and jumps to seq on Enter, and /theme + /border + /export work cleanly', async () => {
  const jumped = []
  const written = []
  const { ctx } = setup()
  ctx.appearance.setOuterBorder(false)
  ctx.state.header = { id: 'session-find01', title: '测试导出', cwd: 'D:/proj' }
  ctx.state.events = [
    { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '请检查路由错误' }] } },
    { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已定位到路由关键词命中' }] } } },
    { seq: 3, type: 'tool/call', data: { name: 'read_file', arguments: { path: 'src/main.mjs' } } },
  ]
  ctx.jumpToSeq = seq => { jumped.push(seq); return true }
  ctx.writeFile = (p, content) => { written.push({ path: p, content }) }

  await runCommand('/find 路由', ctx)
  assert.ok(ctx.ui.list)
  assert.equal(ctx.ui.list.rows.length, 2)
  ctx.ui.list.rows[0].onEnter()
  assert.deepEqual(jumped, [2])
  assert.equal(ctx.ui.anchor, 'e2')
  assert.equal(ctx.ui.list, null)

  await runCommand('/theme nord-mist', ctx)
  assert.equal(ctx.appearance.themeName, 'nord-mist')
  await runCommand('/theme', ctx)
  assert.equal(ctx.ui.list.rows.length, 6)
  ctx.ui.list.rows[2].onEnter()
  assert.equal(ctx.appearance.themeName, 'catppuccin-mocha')

  await runCommand('/border on', ctx)
  assert.equal(ctx.appearance.outerBorder, true)
  await runCommand('/border', ctx)
  assert.equal(ctx.appearance.outerBorder, false)

  await runCommand('/export notes.md --tools', ctx)
  assert.equal(written.length, 1)
  assert.match(written[0].path, /notes\.md$/)
  assert.match(written[0].content, /## 用户/)
  assert.match(written[0].content, /请检查路由错误/)
  assert.match(written[0].content, /工具调用 `read_file`/)
})

test('M3 commands: /find highlight+clear+--next/--prev, /copy channel reporting, /export html/json/validation, /recent, /mascot', async () => {
  const { ctx } = setup()
  const jumped = []
  const jumpSearchCalls = []
  const recentCalls = []
  const written = []

  ctx.state.events = [
    { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '排查 route 问题' }] } },
    { seq: 2, type: 'tool/ptc-dispatch', data: { name: 'grep', content: 'src/route.mjs:10' } },
    { seq: 3, type: 'turn/error', data: { message: 'route timeout' } },
    {
      seq: 4,
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: '```js\nconst r = 1\n```' }] } },
    },
  ]
  ctx.jumpToSeq = seq => { jumped.push(seq); return true }
  ctx.jumpSearch = d => { jumpSearchCalls.push(d); return true }
  ctx.openRecentSwitcher = async () => { recentCalls.push(true) }
  ctx.writeFile = (p, content) => { written.push({ path: p, content }) }

  // 1. /find matches tool/ptc-dispatch + turn/error + sets ui.search, --next/--prev delegates, empty /find clears
  await runCommand('/find route', ctx)
  assert.equal(ctx.ui.search.query, 'route')
  assert.equal(ctx.ui.search.matches.length, 3)
  await runCommand('/find --next', ctx)
  await runCommand('/find --prev', ctx)
  assert.deepEqual(jumpSearchCalls, [1, -1])
  await runCommand('/find', ctx)
  assert.equal(ctx.ui.search, null)
  assert.match(ctx.extra.note, /已清除搜索高亮/)

  // 2. /copy & /copy code channel reporting via ctx.copy
  ctx.copy = () => ({ ok: true, bytes: 11, channel: 'system', tool: 'pbcopy' })
  await runCommand('/copy code 1', ctx)
  assert.match(ctx.extra.note, /系统剪贴板/)
  ctx.copy = () => ({ ok: true, bytes: 11, channel: 'osc52' })
  await runCommand('/copy', ctx)
  assert.match(ctx.extra.note, /OSC52/)

  // 3. /export HTML, JSON, --format validation & unknown flag rejection
  await runCommand('/export report.html --tools', ctx)
  assert.match(written[0].path, /report\.html$/)
  assert.ok(written[0].content.startsWith('<!DOCTYPE html>'))
  assert.ok(written[0].content.includes('route timeout') === false) // only user/assistant/tool_call/tool_error

  await runCommand('/export --format json --tools', ctx)
  assert.match(written[1].path, /\.json$/)
  const jsonOut = JSON.parse(written[1].content)
  assert.equal(jsonOut.counts.toolCalls, 1)

  await runCommand('/export --format xml', ctx)
  assert.match(ctx.extra.note, /导出失败/)
  await runCommand('/export --bogus', ctx)
  assert.match(ctx.extra.note, /未知选项/)

  // 4. /recent & /split recent
  await runCommand('/recent', ctx)
  await runCommand('/split recent', ctx)
  assert.equal(recentCalls.length, 2)

  // 5. /mascot list, preview, pose, auto, invalid
  await runCommand('/mascot', ctx)
  assert.ok(ctx.ui.list)
  assert.equal(ctx.ui.list.rows.length, 5)
  ctx.ui.list.rows[2].onEnter()
  assert.equal(ctx.appearance.mascotMode, 'slacking')

  await runCommand('/mascot preview duo', ctx)
  assert.ok(Array.isArray(ctx.ui.popupOverride))
  assert.ok(ctx.ui.popupOverride[0].includes('双人互动'))

  await runCommand('/mascot auto', ctx)
  assert.equal(ctx.appearance.mascotMode, 'auto')
  await runCommand('/mascot invalid', ctx)
  assert.match(ctx.extra.note, /用法：\/mascot/)
})

test('regression F8-3 & F8-1: /copy reports clipboard unavailability separately from empty content and extracts multi-block assistant/message code blocks', async () => {
  // F8-3: When OSC52 and system clipboard both fail, report clipboard unavailability (not "没有可复制...")
  const toasts = []
  const { ctx } = setup()
  ctx.toast = { show: (msg, opts) => toasts.push({ msg, opts }) }
  ctx.osc52Available = false
  ctx.clipboardExec = () => ({ status: 1 })
  ctx.state.events = [
    {
      seq: 1,
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: '```js\nconst unclosed = 1' },
            { type: 'text', text: '```py\nprint(2)\n```' },
          ],
        },
      },
    },
  ]

  await runCommand('/copy code 1', ctx)
  assert.equal(toasts.at(-1).msg, '复制失败：剪贴板不可用，可改用 dsh-trail copy test')
  assert.equal(toasts.at(-1).opts.level, 'error')

  await runCommand('/copy', ctx)
  assert.equal(toasts.at(-1).msg, '复制失败：剪贴板不可用，可改用 dsh-trail copy test')
  assert.equal(toasts.at(-1).opts.level, 'error')

  // write-failed via custom copy fn also reports clipboard unavailability with CLI fallback
  ctx.copy = () => ({ ok: false, reason: 'write-failed', channel: 'none' })
  await runCommand('/copy code 1', ctx)
  assert.equal(toasts.at(-1).msg, '复制失败：剪贴板不可用，可改用 dsh-trail copy test')

  // D7: header.id shortId takes precedence; absent id falls back to <id>
  ctx.state.header = { id: 'session-ffa83ac91234' }
  await runCommand('/copy', ctx)
  assert.equal(toasts.at(-1).msg, '复制失败：剪贴板不可用，可改用 dsh-trail copy ffa83ac9')
  assert.equal(toasts.at(-1).opts.level, 'error')
  await runCommand('/copy code 1', ctx)
  assert.equal(toasts.at(-1).msg, '复制失败：剪贴板不可用，可改用 dsh-trail copy ffa83ac9')
  assert.equal(toasts.at(-1).opts.level, 'error')

  ctx.state.header = null
  ctx.sessionId = ''
  await runCommand('/copy', ctx)
  assert.equal(toasts.at(-1).msg, '复制失败：剪贴板不可用，可改用 dsh-trail copy <id>')
  assert.equal(toasts.at(-1).opts.level, 'error')
  await runCommand('/copy code 1', ctx)
  assert.equal(toasts.at(-1).msg, '复制失败：剪贴板不可用，可改用 dsh-trail copy <id>')
  assert.equal(toasts.at(-1).opts.level, 'error')
  ctx.sessionId = 'session-test'

  // too-long keeps its specific warning
  ctx.copy = () => ({ ok: false, reason: 'too-long', bytes: 99999, channel: 'none' })
  await runCommand('/copy code 1', ctx)
  assert.match(toasts.at(-1).msg, /代码块过长/)
  assert.equal(toasts.at(-1).opts.level, 'warn')
  await runCommand('/copy', ctx)
  assert.match(toasts.at(-1).msg, /内容过长/)
  assert.equal(toasts.at(-1).opts.level, 'warn')

  // empty reason reserves "没有可复制..."
  ctx.copy = () => ({ ok: false, reason: 'empty' })
  await runCommand('/copy code 1', ctx)
  assert.equal(toasts.at(-1).msg, '没有可复制的代码块')
  await runCommand('/copy', ctx)
  assert.equal(toasts.at(-1).msg, '没有可复制的文字')

  // F8-1: extractEventCodeBlocks extracts 2 blocks even when block 1 has an unclosed fence
  assert.deepEqual(extractEventCodeBlocks(ctx.state.events[0]), ['const unclosed = 1', 'print(2)'])
  const copied = []
  ctx.copy = (text) => { copied.push(text); return { ok: true, bytes: Buffer.byteLength(text), channel: 'osc52' } }
  await runCommand('/copy code 2', ctx)
  assert.deepEqual(copied, ['print(2)'])
  assert.match(toasts.at(-1).msg, /已复制代码块/)
})

test('regression F8-4: extractStreamingCodeBlocks and /copy align with multi-entry state.streaming when first entry has an unclosed fence', async () => {
  const toasts = []
  const copied = []
  const { ctx } = setup()
  ctx.toast = { show: (msg, opts) => toasts.push({ msg, opts }) }
  ctx.copy = (text) => {
    copied.push(text)
    return { ok: true, bytes: Buffer.byteLength(text), channel: 'osc52' }
  }
  ctx.state.events = []
  ctx.state.streaming = new Map([
    ['attempt-1', { text: '```js\nconst s1 = 1', reasoning: '', done: false }],
    ['attempt-done', { text: '```ts\nconst ignored = true\n```', reasoning: '', done: true }],
    ['attempt-2', { text: '```py\nprint(2)\n```', reasoning: '', done: false }],
  ])

  assert.deepEqual(extractStreamingCodeBlocks(ctx.state), ['const s1 = 1', 'print(2)'])

  // 1. Anchored to stream: /copy code 2 extracts block from attempt-2
  ctx.ui.anchor = 'stream'
  await runCommand('/copy code 2', ctx)
  assert.deepEqual(copied, ['print(2)'])
  assert.match(toasts.at(-1).msg, /已复制代码块/)

  // 2. Unanchored fallback to streaming: /copy code 2 extracts block from attempt-2
  ctx.ui.anchor = null
  await runCommand('/copy code 2', ctx)
  assert.deepEqual(copied, ['print(2)', 'print(2)'])

  // 3. /copy with selectedCodeBlock on stream copies the selected block #2
  ctx.ui.anchor = 'stream'
  ctx.ui.selectedCodeBlock = { unitId: 'stream', blockIndex: 2 }
  await runCommand('/copy', ctx)
  assert.deepEqual(copied, ['print(2)', 'print(2)', 'print(2)'])
})

test('/layout, /style, /events, and /help live appearance commands validate args, open pickers, and update state', async () => {
  const { ctx } = setup()
  const toasts = []
  ctx.toast = { show: (msg, opts) => toasts.push({ msg, opts }) }

  // /help documents /layout, /style, and /copy CLI fallback
  assert.equal(await runCommand('/help', ctx), true)
  const helpLabels = ctx.ui.list.rows.map(r => r.label).join('\n')
  assert.match(helpLabels, /\/layout/)
  assert.match(helpLabels, /\/style/)
  assert.match(helpLabels, /\/copy.*dsh-trail copy/)
  ctx.ui.list = null

  // Direct /layout variants and aliases
  assert.equal(await runCommand('/layout B', ctx), true)
  assert.equal(ctx.appearance.statusBarLayout, 'B')
  assert.equal(toasts.at(-1).opts.level, 'success')

  assert.equal(await runCommand('/layout split-anchor', ctx), true)
  assert.equal(ctx.appearance.statusBarLayout, 'C')

  assert.equal(await runCommand('/layout top-double', ctx), true)
  assert.equal(ctx.appearance.statusBarLayout, 'B')

  assert.equal(await runCommand('/layout id off', ctx), true)
  assert.equal(ctx.appearance.showSessionId, false)
  assert.equal(await runCommand('/layout id', ctx), true)
  assert.equal(ctx.appearance.showSessionId, true)
  assert.equal(await runCommand('/layout branch off', ctx), true)
  assert.equal(ctx.appearance.showBranch, false)
  assert.equal(await runCommand('/layout spark off', ctx), true)
  assert.equal(ctx.appearance.showSparkline, false)
  assert.equal(await runCommand('/layout spark on', ctx), true)
  assert.equal(ctx.appearance.showSparkline, true)

  // Invalid /layout args warn without mutating state
  assert.equal(await runCommand('/layout bogus', ctx), true)
  assert.equal(ctx.appearance.statusBarLayout, 'B')
  assert.equal(toasts.at(-1).opts.level, 'warn')
  assert.equal(await runCommand('/layout id maybe', ctx), true)
  assert.equal(ctx.appearance.showSessionId, true)
  assert.equal(toasts.at(-1).opts.level, 'warn')

  // Bare /layout opens interactive picker
  assert.equal(await runCommand('/layout', ctx), true)
  assert.ok(ctx.ui.list)
  assert.equal(ctx.ui.list.rows.length, 5)
  ctx.ui.list.rows[0].onEnter() // switch back to C
  assert.equal(ctx.appearance.statusBarLayout, 'C')
  assert.equal(ctx.ui.list, null)

  // Direct /style and /events variants + aliases
  assert.equal(await runCommand('/style 1', ctx), true)
  assert.equal(ctx.appearance.processStyle, 1)
  assert.equal(toasts.at(-1).opts.level, 'success')

  assert.equal(await runCommand('/events 3', ctx), true)
  assert.equal(ctx.appearance.processStyle, 3)

  assert.equal(await runCommand('/style rail', ctx), true)
  assert.equal(ctx.appearance.processStyle, 1)
  assert.equal(await runCommand('/style tree', ctx), true)
  assert.equal(ctx.appearance.processStyle, 2)
  assert.equal(await runCommand('/events pill', ctx), true)
  assert.equal(ctx.appearance.processStyle, 3)

  // Invalid /style / /events args warn without mutating state
  assert.equal(await runCommand('/style bogus', ctx), true)
  assert.equal(ctx.appearance.processStyle, 3)
  assert.equal(toasts.at(-1).opts.level, 'warn')
  assert.equal(await runCommand('/events 9', ctx), true)
  assert.equal(ctx.appearance.processStyle, 3)
  assert.equal(toasts.at(-1).opts.level, 'warn')

  // Bare /style opens interactive picker
  assert.equal(await runCommand('/style', ctx), true)
  assert.ok(ctx.ui.list)
  assert.equal(ctx.ui.list.rows.length, 3)
  ctx.ui.list.rows[1].onEnter() // select style 2
  assert.equal(ctx.appearance.processStyle, 2)
  assert.equal(ctx.ui.list, null)
})

test('/fold passes active processStyle to lastVisibleUnitId and cleanly toggles Style 2 member IDs', async () => {
  const { ctx } = setup()
  ctx.appearance.setProcessStyle(1)
  ctx.ui.folded = createFoldState()
  ctx.state.events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
    { seq: 3, type: 'tool/call', time: 1200, data: { callId: 'c2', name: 'read_file', arguments: { path: 'b.mjs' } } },
    { seq: 4, type: 'tool/result', time: 1300, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: 'ok2' }] } } },
  ]

  // Style 1: /fold targets the last Style 1 unit ('e3')
  assert.equal(await runCommand('/fold', ctx), true)
  assert.equal(ctx.ui.folded.has('e3'), true)
  assert.match(ctx.extra.note, /已折叠最后一条（e3）/)

  // Switch to Style 2: group 'e1' stays collapsed; /fold clears 'e3' fold override and expands canonical group 'e1', then collapses it back
  ctx.appearance.setProcessStyle(2)
  assert.equal(buildUnits(ctx.state, { width: 120, details: ctx.details.values, theme: null, processStyle: 2, folded: ctx.ui.folded })[0].collapsed, true)
  assert.equal(await runCommand('/fold', ctx), true)
  assert.equal(ctx.ui.folded.has('e3'), false)
  assert.equal(ctx.ui.folded.has('e1'), true)
  assert.match(ctx.extra.note, /已展开最后一条（e1）/)

  assert.equal(await runCommand('/fold', ctx), true)
  assert.equal(ctx.ui.folded.size, 0)
  assert.match(ctx.extra.note, /已折叠最后一条（e1）/)

  // Style 3: /fold targets the last Style 3 unit ('e3')
  ctx.appearance.setProcessStyle(3)
  assert.equal(await runCommand('/fold', ctx), true)
  assert.equal(ctx.ui.folded.has('e3'), true)
  assert.match(ctx.extra.note, /已折叠最后一条（e3）/)
})

test('/fold toast polarity matches visual collapsed/expanded state on settled Style 2 process groups', async () => {
  const { ctx } = setup()
  ctx.appearance.setProcessStyle(2)
  ctx.ui.folded = createFoldState()
  ctx.state.events = [
    { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
    { seq: 2, type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
    { seq: 3, type: 'tool/call', time: 1200, data: { callId: 'c2', name: 'read_file', arguments: { path: 'b.mjs' } } },
    { seq: 4, type: 'tool/result', time: 1300, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: 'ok2' }] } } },
  ]

  // Initially settled Style 2 group is auto-collapsed
  assert.equal(buildUnits(ctx.state, { width: 120, details: ctx.details.values, theme: null, processStyle: 2, folded: ctx.ui.folded })[0].collapsed, true)

  // First /fold expands the settled Style 2 group -> toast must report 已展开
  assert.equal(await runCommand('/fold', ctx), true)
  assert.equal(ctx.ui.folded.has('e1'), true)
  assert.equal(buildUnits(ctx.state, { width: 120, details: ctx.details.values, theme: null, processStyle: 2, folded: ctx.ui.folded })[0].collapsed, false)
  assert.match(ctx.extra.note, /已展开最后一条（e1）/)

  // Second /fold collapses it back -> toast must report 已折叠
  assert.equal(await runCommand('/fold', ctx), true)
  assert.equal(ctx.ui.folded.size, 0)
  assert.equal(buildUnits(ctx.state, { width: 120, details: ctx.details.values, theme: null, processStyle: 2, folded: ctx.ui.folded })[0].collapsed, true)
  assert.match(ctx.extra.note, /已折叠最后一条（e1）/)

  // Anchored member ID 'e3' expands canonical group 'e1' -> toast reports 已展开选中的那条（e1）
  ctx.ui.anchor = 'e3'
  assert.equal(await runCommand('/fold', ctx), true)
  assert.equal(buildUnits(ctx.state, { width: 120, details: ctx.details.values, theme: null, processStyle: 2, folded: ctx.ui.folded })[0].collapsed, false)
  assert.match(ctx.extra.note, /已展开选中的那条（e1）/)

  assert.equal(await runCommand('/fold', ctx), true)
  assert.equal(buildUnits(ctx.state, { width: 120, details: ctx.details.values, theme: null, processStyle: 2, folded: ctx.ui.folded })[0].collapsed, true)
  assert.match(ctx.extra.note, /已折叠选中的那条（e1）/)
})

test('regression BUG-T3-5: /copy and /copy code match anchored events lacking numeric seq (e0, e1)', async () => {
  const { ctx } = setup()
  const copied = []
  ctx.copy = value => {
    copied.push(value)
    return { ok: true, channel: 'osc52', bytes: Buffer.byteLength(value) }
  }
  ctx.state.events = [
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'First no-seq\n```js\nconst first = 1\n```' }] } } },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Second seq=2\n```js\nconst second = 2\n```' }] } } },
  ]
  ctx.ui.anchor = 'e0'

  assert.equal(await runCommand('/copy', ctx), true)
  assert.equal(copied[0], 'First no-seq\n```js\nconst first = 1\n```')

  assert.equal(await runCommand('/copy code', ctx), true)
  assert.equal(copied[1], 'const first = 1')
})

// A palette with only the roles this path touches, so a test cannot pass because
// some unrelated colour happened to be in the frame.
const paintPalette = { accent: '\u001b[1;36m', selectionFg: '\u001b[97m', reset: '\u001b[0m', dim: '\u001b[2m' }

test('/sessions paints a title hit after the row is clipped, and nothing else moves', async () => {
  // A title long enough that the panel clips it: the paint has to happen on the
  // clipped cell, or the cut would land inside the SGR span.
  const { ctx } = setup({}, { items: [
    row('session-aa', 'D:/a', 'beta task ' + '很长'.repeat(20), 2),
    row('session-bb', 'D:/a', 'alpha task', 1),
  ] })
  await runCommand('/sessions beta', ctx)
  const list = ctx.ui.list
  const member = list.rows[1]
  assert.match(member.label, /beta task/)
  // Rows stay plain text: the panel is what sanitizes them, and the colour is
  // added on top of the clipped row, never smuggled through the label.
  assert.equal(member.label.includes('\u001b'), false, 'the label stays plain text')
  assert.ok(Array.isArray(member.parts), 'a title hit hands the panel paintable parts')

  // The same panel with the parts removed: what the colour is not allowed to have
  // changed. Rendered twice, because the order that matters is "clip, then paint"
  // and only the narrow width actually clips.
  const renderBoth = () => {
    const on = [100, 40].map(width => listLines(ctx.ui, { width, palette: paintPalette }))
    const savedParts = list.rows.map(entry => entry.parts)
    for (const entry of list.rows) delete entry.parts
    const off = [100, 40].map(width => listLines(ctx.ui, { width, palette: paintPalette }))
    list.rows.forEach((entry, index) => { if (savedParts[index]) entry.parts = savedParts[index] })
    return { on, off }
  }
  const { on, off } = renderBoth()

  ;[0, 1].forEach(caseIndex => {
    const painted = on[caseIndex]
    const plain = off[caseIndex]
    assert.equal(painted.length, plain.length, 'the card grew or shrank with colour on')
    const hitAt = plain.findIndex(line => stripAnsi(line).includes('beta task'))
    assert.ok(hitAt >= 0, 'the row is in the panel')
    assert.ok(painted[hitAt].includes(paintPalette.accent), 'the hit is painted: ' + JSON.stringify(painted[hitAt]))
    assert.equal(stripAnsi(painted[hitAt]), stripAnsi(plain[hitAt]), 'colour moved, text did not')
    assert.equal(visibleWidth(painted[hitAt]), visibleWidth(plain[hitAt]), 'visibleWidth moved')
    // The SGR opens right before the hit, not around the whole title.
    const at = painted[hitAt].indexOf('beta')
    assert.ok(at > 0)
    assert.match(painted[hitAt].slice(0, at), /\u001b\[[0-9;]*m$/)
  })
  // The narrow render really did clip (so the assertion above was about a
  // truncated row), and nothing pushed it past the card: a reset lost to the clip
  // shows up as an over-wide line.
  const narrowAt = off[1].findIndex(line => stripAnsi(line).includes('beta task'))
  assert.ok(narrowAt >= 0)
  assert.equal(stripAnsi(off[1][narrowAt]).includes('\u2026'), true, 'the narrow row was clipped')
  for (const line of on[1]) assert.ok(visibleWidth(line) <= 40, 'over 40 cols: ' + stripAnsi(line))
})

test('/sessions leaves a cwd hit unpainted: it sorts, it does not colour', async () => {
  const { ctx } = setup({}, { items: [row('session-cc', 'D:/projects/dsh-trail', 'nothing here', 3)] })
  await runCommand('/sessions trail', ctx)
  const member = ctx.ui.list.rows[1]
  assert.match(member.label, /dsh-trail/)
  assert.equal(member.parts, undefined, 'a cwd hit carries no parts')
  const lines = listLines(ctx.ui, { width: 100, palette: paintPalette })
  const at = lines.findIndex(line => stripAnsi(line).includes('nothing here'))
  assert.ok(at >= 0)
  // The card frame contributes resets of its own; the accent is what a paint adds.
  assert.equal(lines[at].includes(paintPalette.accent), false, 'a cwd hit is not painted')
})

test('/contrast validates args, opens 3-row interactive picker, and updates contrast via appearance store', async () => {
  const { ctx } = setup()
  const toasts = []
  ctx.toast = { show: (msg, opts) => toasts.push({ msg, opts }) }

  // /help documents /contrast
  assert.equal(await runCommand('/help', ctx), true)
  const helpLabels = ctx.ui.list.rows.map(r => r.label).join('\n')
  assert.match(helpLabels, /\/contrast/)
  ctx.ui.list = null

  // Direct /contrast arguments
  assert.equal(await runCommand('/contrast 1.15', ctx), true)
  assert.equal(ctx.appearance.contrast, 1.15)
  assert.equal(toasts.at(-1).opts.level, 'success')
  assert.match(toasts.at(-1).msg, /1\.15/)

  assert.equal(await runCommand('/contrast 0.9', ctx), true)
  assert.equal(ctx.appearance.contrast, 0.9)
  assert.equal(toasts.at(-1).opts.level, 'success')

  assert.equal(await runCommand('/contrast 1', ctx), true)
  assert.equal(ctx.appearance.contrast, 1.0)
  assert.match(toasts.at(-1).msg, /1\.0/)

  // Invalid /contrast value warns without mutating state
  assert.equal(await runCommand('/contrast 2.5', ctx), true)
  assert.equal(ctx.appearance.contrast, 1.0)
  assert.equal(toasts.at(-1).opts.level, 'warn')
  assert.match(toasts.at(-1).msg, /无效对比度/)

  assert.equal(await runCommand('/contrast bogus', ctx), true)
  assert.equal(ctx.appearance.contrast, 1.0)
  assert.equal(toasts.at(-1).opts.level, 'warn')

  // Bare /contrast opens 3-row picker
  assert.equal(await runCommand('/contrast', ctx), true)
  assert.ok(ctx.ui.list)
  assert.equal(ctx.ui.list.rows.length, 3)
  assert.match(ctx.ui.list.rows[1].label, /^● 1\.0/)
  ctx.ui.list.rows[2].onEnter()
  assert.equal(ctx.appearance.contrast, 1.15)
  assert.equal(ctx.ui.list, null)
  assert.equal(toasts.at(-1).opts.level, 'success')
})

test('/files, /git, /split files, and /split git dispatch to view/split callbacks and handle unsupported view gracefully', async () => {
  const { ctx } = setup()
  const events = []
  ctx.openFilesView = subpath => events.push(['files', subpath])
  ctx.openGitView = () => events.push(['git'])
  ctx.openFilesSplit = subpath => events.push(['split-files', subpath])
  ctx.openGitSplit = () => events.push(['split-git'])

  assert.equal(await runCommand('/files', ctx), true)
  assert.equal(await runCommand('/files src/ui', ctx), true)
  assert.equal(await runCommand('/git', ctx), true)
  assert.equal(await runCommand('/split files', ctx), true)
  assert.equal(await runCommand('/split files test/e2e', ctx), true)
  assert.equal(await runCommand('/split git', ctx), true)
  assert.deepEqual(events, [
    ['files', ''],
    ['files', 'src/ui'],
    ['git'],
    ['split-files', ''],
    ['split-files', 'test/e2e'],
    ['split-git'],
  ])

  assert.equal(await runCommand('/git extra', ctx), true)
  assert.match(ctx.extra.note, /用法：\/git/)

  const { ctx: bare } = setup()
  assert.equal(await runCommand('/files', bare), true)
  assert.match(bare.extra.note, /不支持文件浏览器/)
  assert.equal(await runCommand('/git', bare), true)
  assert.match(bare.extra.note, /不支持 Git 面板/)
  assert.equal(await runCommand('/split files', bare), true)
  assert.match(bare.extra.note, /不支持分屏文件浏览/)
  assert.equal(await runCommand('/split git', bare), true)
  assert.match(bare.extra.note, /不支持分屏 Git/)
})

test('/sessions, /model, /help, /trajectory, and /split pickers enable filterable live filtering with / and Esc', async () => {
  const { ctx } = setup(
    {
      turnOutline: [
        { turn: 1, seq: 10, prompt: 'alpha question' },
        { turn: 2, seq: 20, prompt: 'beta follow-up' },
      ],
      sessionStats: { turns: 2, steps: 4, llmMs: 1000, toolMs: 500 },
    },
    {
      items: [
        row('session-1', 'D:/ws', 'Alpha Task', 2),
        row('session-2', 'D:/ws', 'Beta Task', 1),
      ],
    },
    {
      'session/modelCatalog': {
        groups: [{ id: 'deepseek', models: [{ id: 'deepseek-chat', name: 'Chat' }, { id: 'deepseek-reasoner', name: 'R1' }] }],
      },
    },
  )

  for (const [cmd, needle] of [
    ['/sessions', 'beta'],
    ['/model', 'reason'],
    ['/help', '/split'],
    ['/trajectory', 'alpha'],
    ['/split a', 'beta'],
  ]) {
    if (cmd === '/split a') {
      // Test /split <query> multi-match picker as well as openSplitPicker
      await runCommand('/split Task', ctx)
    } else {
      await runCommand(cmd, ctx)
    }
    assert.equal(ctx.ui.list?.filterable, true, `${cmd} must enable filterable: true`)
    assert.equal(handleListKey(ctx.ui, '/'), true)
    assert.equal(ctx.ui.list.filtering, true)
    for (const ch of needle) handleListKey(ctx.ui, ch)
    assert.ok(ctx.ui.list.rows.length >= 1, `${cmd} filter "${needle}" matched at least one row`)
    assert.ok(ctx.ui.list.rows.length < ctx.ui.list.allRows.length, `${cmd} filter "${needle}" narrowed rows`)
    assert.equal(handleListKey(ctx.ui, '\u001b'), true)
    assert.equal(ctx.ui.list.filtering, false)
    assert.equal(ctx.ui.list.rows.length, ctx.ui.list.allRows.length)
    assert.equal(handleListKey(ctx.ui, '\u001b'), true)
    assert.equal(ctx.ui.list, null)
  }

  // Also verify createSplitController().openSplitPicker enables filterable: true
  const panes = createPaneManager({ initialPanes: [{ sessionId: 'session-1', state: {}, extra: {}, scroll: 0 }] })
  const splitUi = { completions: [], popupOverride: null, list: null }
  const ctrl = createSplitController({
    panes,
    rpc: async () => ({
      items: [
        row('session-1', 'D:/ws', 'Alpha Task', 2),
        row('session-2', 'D:/ws', 'Beta Task', 1),
      ],
    }),
    ui: splitUi,
    toast: { show() {} },
    screen: { layoutMetrics: null },
    workspaces: null,
    isFinished: () => false,
    requestRedraw: () => {},
  })
  await ctrl.openSplitPicker(null)
  assert.equal(splitUi.list?.filterable, true)
  handleListKey(splitUi, '/')
  for (const ch of 'beta') handleListKey(splitUi, ch)
  assert.equal(splitUi.list.rows.length, 1)
  assert.match(splitUi.list.rows[0].label, /Beta Task/)
})
