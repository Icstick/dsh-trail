// /quit has to end the process. Restoring the terminal alone left a live process
// holding the Host connection, which is exactly what the first PTY run showed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createActions } from '../src/ui/session-actions.mjs'

const ctxFor = ui => {
  const calls = { restored: 0, redraw: 0, notes: [] }
  const actions = createActions({
    rpc: async () => ({}),
    ui,
    panes: [{ sessionId: 'session-1', refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {},
    redraw: () => { calls.redraw += 1 },
    restore: () => { calls.restored += 1 },
    openInPane: () => () => {},
    get focus() { return 0 },
    get state() { return {} },
    get extra() { return { note: '', running: false, queueSize: 0 } },
  })
  return { actions, calls }
}

test('/quit restores the terminal and then exits the process', async () => {
  const original = process.exit
  let exited = 0
  process.exit = () => { exited += 1 }
  try {
    const ui = { input: '/quit', completions: [], completionsKind: 'command', completionIndex: 0, steer: false }
    const { actions, calls } = ctxFor(ui)
    await actions.submit()
    assert.equal(calls.restored, 1, 'the terminal is handed back first')
    assert.equal(exited, 1, 'and then the process ends')
    assert.equal(ui.input, '')
  } finally {
    process.exit = original
  }
})

test('a failed send puts the draft back in the composer', async () => {
  const ui = { input: 'half a thought', completions: [], completionsKind: 'command', completionIndex: 0, steer: false }
  const extra = { note: '', running: false, queueSize: 0 }
  const actions = createActions({
    rpc: async () => { throw new Error('ECONNRESET') },
    ui,
    panes: [{ sessionId: 'session-1', refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return 0 }, get state() { return {} }, get extra() { return extra },
  })
  await actions.submit()
  assert.equal(ui.input, 'half a thought', 'the text is not lost')
  assert.match(extra.note, /发送失败/)
})

test('while editing a queued item, Enter replaces it instead of sending a prompt', async () => {
  const calls = []
  const ui = { input: '改写后的文字', completions: [], completionsKind: 'command', completionIndex: 0, steer: false, editing: { itemId: 'item-7' } }
  const extra = { note: '', running: false, queueSize: 0 }
  const actions = createActions({
    rpc: async (method, args) => { calls.push({ method, args }); return {} },
    ui,
    panes: [{ sessionId: 'session-1', refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return 0 }, get state() { return {} }, get extra() { return extra },
  })
  await actions.submit()
  const edit = calls.find(call => call.method === 'session/updateQueue')
  assert.deepEqual(edit.args.request, {
    sessionId: 'session-1', itemId: 'item-7',
    action: { kind: 'edit', content: [{ type: 'text', text: '改写后的文字' }] },
  })
  assert.equal(calls.some(call => call.method === 'session/prompt'), false, 'nothing was sent as a prompt')
  assert.equal(ui.editing, null)
  assert.equal(ui.input, '')
})

test('an edit whose item already started says so instead of relaying the code', async () => {
  const ui = { input: '太晚了', completions: [], completionsKind: 'command', completionIndex: 0, steer: false, editing: { itemId: 'item-9' } }
  const extra = { note: '', running: false, queueSize: 0 }
  const actions = createActions({
    rpc: async () => { throw new Error('session/updateQueue: session/queue-item-not-found — gone') },
    ui,
    panes: [{ sessionId: 'session-1', refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return 0 }, get state() { return {} }, get extra() { return extra },
  })
  await actions.submit()
  assert.match(extra.note, /已经开始跑了/)
})

test('an empty replacement cancels the edit without touching the Host', async () => {
  const calls = []
  const ui = { input: '   ', completions: [], completionsKind: 'command', completionIndex: 0, steer: false, editing: { itemId: 'item-7' } }
  const extra = { note: '', running: false, queueSize: 0 }
  const actions = createActions({
    rpc: async (method, args) => { calls.push({ method, args }); return {} },
    ui,
    panes: [{ sessionId: 'session-1', refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return 0 }, get state() { return {} }, get extra() { return extra },
  })
  await actions.submit()
  assert.equal(calls.length, 0)
  assert.equal(ui.editing, null)
})
