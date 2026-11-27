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
