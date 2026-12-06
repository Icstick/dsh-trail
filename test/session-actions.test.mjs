// /quit has to end the process. Restoring the terminal alone left a live process
// holding the Host connection, which is exactly what the first PTY run showed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createActions } from '../src/ui/session-actions.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { visibleWidth } from '../src/ui/width.mjs'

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
    const ui = { input: '/quit', completions: [], completionIndex: 0, steer: false }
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
  const ui = { input: 'half a thought', completions: [], completionIndex: 0, steer: false }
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
  const ui = { input: '改写后的文字', completions: [], completionIndex: 0, steer: false, editing: { itemId: 'item-7' } }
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
  const ui = { input: '太晚了', completions: [], completionIndex: 0, steer: false, editing: { itemId: 'item-9' } }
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
  const ui = { input: '   ', completions: [], completionIndex: 0, steer: false, editing: { itemId: 'item-7' } }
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
  assert.equal(ui.cursor, 0)
})

test('submit keeps ui.cursor synchronized on completion, clear, and failed-send restore', async () => {
  const ui = {
    input: '/st',
    cursor: 3,
    completions: [{ text: '/steer', replace: '/steer ' }],
    completionIndex: 0,
    steer: false,
  }
  const extra = { note: '', running: false, queueSize: 0 }
  const actions = createActions({
    rpc: async () => { throw new Error('boom\x1b]0;bad\x07\n' + '👨\u200d👩\u200d👧'.repeat(30)) },
    ui,
    panes: [{ sessionId: 'session-1', extra, refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return 0 }, get state() { return {} }, get extra() { return extra },
  })
  await actions.submit()
  assert.equal(ui.steer, true)
  assert.equal(ui.input, '')
  assert.equal(ui.cursor, 0)

  ui.input = 'hello 世界'
  ui.cursor = 8
  await actions.submit()
  assert.equal(ui.input, 'hello 世界')
  assert.equal(ui.cursor, 'hello 世界'.length)
  assert.equal(ui.steer, false)
  assert.equal(extra.note.includes('\x1b'), false)
  assert.equal(extra.note.includes('\n'), false)
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(extra.note), false)
})

test('toast is used when provided and targetPane is captured before prompt RPC', async () => {
  const ui = { input: 'go', cursor: 2, completions: [], completionIndex: 0, steer: false }
  let focus = 0
  const refreshed = []
  const toasts = []
  const panes = [
    { sessionId: 's-0', extra: { note: '', running: true, queueSize: 0 }, refreshQueue: async () => { refreshed.push(0) } },
    { sessionId: 's-1', extra: { note: '', running: false, queueSize: 0 }, refreshQueue: async () => { refreshed.push(1) } },
  ]
  const actions = createActions({
    rpc: async () => {
      // Focus changes mid-RPC; queue refresh and note should still reflect pane 0!
      focus = 1
      return { accepted: true }
    },
    ui,
    panes,
    details: { get: () => 'line', set: () => null, describe: () => '' },
    toast: { show: (text, opts) => toasts.push({ text, opts }) },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return focus },
    get state() { return {} },
    get extra() { return panes[focus].extra },
  })

  await actions.submit()
  assert.deepEqual(refreshed, [0])
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].text, '已排队')
  assert.equal(toasts[0].opts.level, 'success')
})

test('Tier5 Finding 5: /mascot preview duo via createActions uses current palette, capability, and width', async () => {
  const ui = { input: '/mascot preview duo', cursor: 19, completions: [], completionIndex: 0, steer: false, popupOverride: null }
  const extra = { note: '', running: false, queueSize: 0 }
  let currentTheme = createTheme('midnight', { capability: 'truecolor' })
  let currentWidth = 40

  const actions = createActions({
    rpc: async () => ({}),
    ui,
    panes: [{ sessionId: 'session-1', extra, refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {},
    redraw: () => {},
    restore: () => {},
    openInPane: () => () => {},
    getMascotMode: () => 'idle',
    setMascotMode: () => 'idle',
    getPalette: () => paletteOf(currentTheme, currentTheme.capability),
    getCapability: () => currentTheme.capability,
    getWidth: () => currentWidth,
    get focus() { return 0 },
    get state() { return {} },
    get extra() { return extra },
  })

  await actions.submit()
  assert.ok(Array.isArray(ui.popupOverride) && ui.popupOverride.length > 5)
  assert.equal(ui.popupOverride.some(line => line.includes('\x1b[38;2;')), true, 'must include truecolor ANSI escapes')
  for (const line of ui.popupOverride) {
    assert.ok(visibleWidth(line) <= 40, `line exceeds width 40: ${visibleWidth(line)}`)
  }
})
test('an edit borrowed from another session is dropped instead of sent to the focused one', async () => {
  const calls = []
  const ui = {
    input: '改写后的文字', cursor: 6, completions: [], completionIndex: 0, steer: false,
    // Borrowed while session-0 was focused; the pane moved on since.
    editing: { itemId: 'item-3', sessionId: 'session-0' },
  }
  const extra = { note: '', running: false, queueSize: 0 }
  const toasts = []
  const actions = createActions({
    rpc: async (method, args) => { calls.push({ method, args }); return {} },
    ui,
    panes: [{ sessionId: 'session-1', extra, refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    toast: { show: (text, opts) => toasts.push({ text, opts }) },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return 0 }, get state() { return {} }, get extra() { return extra },
  })
  await actions.submit()
  assert.equal(calls.some(call => call.method === 'session/updateQueue'), false, 'nothing is sent to another session')
  assert.equal(calls.some(call => call.method === 'session/prompt'), false, 'and it is not sent as a prompt either')
  assert.match(toasts.at(-1).text, /已切换会话/)
  assert.equal(ui.editing, null)
  assert.equal(ui.input, '')
})

test('an edit that stayed in its own session is still sent', async () => {
  const calls = []
  const ui = {
    input: '改写后的文字', cursor: 6, completions: [], completionIndex: 0, steer: false,
    editing: { itemId: 'item-3', sessionId: 'session-1' },
  }
  const extra = { note: '', running: false, queueSize: 0 }
  const actions = createActions({
    rpc: async (method, args) => { calls.push({ method, args }); return {} },
    ui,
    panes: [{ sessionId: 'session-1', extra, refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return 0 }, get state() { return {} }, get extra() { return extra },
  })
  await actions.submit()
  const edit = calls.find(call => call.method === 'session/updateQueue')
  assert.deepEqual(edit.args.request, {
    sessionId: 'session-1', itemId: 'item-3',
    action: { kind: 'edit', content: [{ type: 'text', text: '改写后的文字' }] },
  })
})

test('a slash command note carries the focused pane index in a split', async () => {
  const ui = { input: '/theme bogus', cursor: 12, completions: [], completionIndex: 0, steer: false }
  const extra = { note: '', running: false, queueSize: 0 }
  const toasts = []
  const panes = [
    { sessionId: 's-0', extra, refreshQueue: async () => {} },
    { sessionId: 's-1', extra, refreshQueue: async () => {} },
  ]
  const actions = createActions({
    rpc: async () => ({}),
    ui,
    panes,
    details: { get: () => 'line', set: () => null, describe: () => '' },
    toast: { show: (text, opts) => toasts.push({ text, opts }) },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    get focus() { return 1 },
    get state() { return {} },
    get extra() { return panes[1].extra },
  })
  await actions.submit()
  assert.match(toasts.at(-1).text, /未知主题/)
  assert.equal(toasts.at(-1).opts.paneIndex, 1, 'the toast lands on the focused pane, not the first one')
})

test('/copy writes the OSC52 sequence to the injected stream', async () => {
  const chunks = []
  const stream = { isTTY: true, write: chunk => { chunks.push(String(chunk)); return true } }
  const ui = { input: '/copy', cursor: 5, completions: [], completionIndex: 0, steer: false }
  const extra = { note: '', running: false, queueSize: 0 }
  const state = {
    events: [{
      seq: 1,
      type: 'user/message',
      time: 1,
      data: { role: 'user', content: [{ type: 'text', text: '复制这段文字' }] },
    }],
  }
  const actions = createActions({
    rpc: async () => ({}),
    ui,
    panes: [{ sessionId: 'session-1', extra, refreshQueue: async () => {} }],
    details: { get: () => 'line', set: () => null, describe: () => '' },
    noteTimer: () => {}, redraw: () => {}, restore: () => {}, openInPane: () => () => {},
    stream,
    osc52Available: true,
    get focus() { return 0 },
    get state() { return state },
    get extra() { return extra },
  })
  await actions.submit()
  assert.ok(chunks.join('').includes('\u001b]52;'), 'the view stream receives the copy, not process.stdout')
})
