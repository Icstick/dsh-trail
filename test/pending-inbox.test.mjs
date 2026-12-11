import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createPendingInbox,
  syncPendingAndInbox,
  formatInboxItemRow,
  openInboxModal,
  DEFAULT_INBOX_MAX_ITEMS,
} from '../src/ui/pending-inbox.mjs'
import { createPending, LOCAL_DISCARD_FAILURES } from '../src/session/pending.mjs'
import { startEvents } from '../src/ui/session-events.mjs'
import { handleListKey } from '../src/ui/list-layer.mjs'
import { S } from '../src/render/symbols.mjs'

const flush = async (rounds = 12) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

const approvalFrame = (eventId, agentId, toolName = 'bash', extra = {}) => ({
  type: 'waterfall',
  eventId,
  agentId,
  event: 'approval/request',
  request: {
    toolName,
    reason: extra.reason ?? 'run command',
    ...(extra.displayReason ? { displayReason: extra.displayReason } : {}),
  },
  ...extra,
})

const questionFrame = (eventId, agentId, question = 'Proceed?') => ({
  type: 'waterfall',
  eventId,
  agentId,
  event: 'user-questions/request',
  request: {
    questions: [{ id: 'q1', question, options: [{ label: 'Yes' }, { label: 'No' }] }],
  },
})

test('createPendingInbox tracks metadata, session queries, drainForSession, and flags', () => {
  let clock = 1000
  const inbox = createPendingInbox({ now: () => ++clock })
  assert.equal(DEFAULT_INBOX_MAX_ITEMS, 128)

  assert.equal(inbox.add(approvalFrame('e1', 's1', 'edit_file')), true)
  assert.equal(inbox.add(approvalFrame('e1', 's1', 'edit_file')), false, 'dedupes eventId')
  assert.equal(inbox.add(questionFrame('e2', 's2', 'Which branch?')), true)
  assert.equal(inbox.add(approvalFrame('e3', 's1', 'bash')), true)

  assert.equal(inbox.count, 3)
  assert.equal(inbox.has('e2'), true)
  assert.equal(inbox.metaOf('e1').receivedAt, 1001)
  assert.deepEqual(inbox.forSession('s1').map(i => i.eventId), ['e1', 'e3'])

  inbox.markStale()
  inbox.recordFailure('e1')
  inbox.get('e1').selected.add('optA')

  const drained = inbox.drainForSession('s1')
  assert.deepEqual(drained.map(i => i.eventId), ['e1', 'e3'])
  assert.equal(drained[0].stale, true)
  assert.equal(drained[0].failCount, 1)
  assert.equal(drained[0].selected.has('optA'), true)
  assert.equal(drained[0].receivedAt, 1001)

  assert.equal(inbox.count, 1)
  assert.equal(inbox.first.eventId, 'e2')
  assert.equal(inbox.remove('e2'), true)
  assert.equal(inbox.count, 0)
  assert.equal(inbox.metaOf('e2'), null)
})

test('syncPendingAndInbox reconciles watched panes idempotently including replacing a tool pane', () => {
  const pending = createPending()
  const inbox = createPendingInbox()

  // Start with s1 watched, s2 in background inbox
  pending.add(approvalFrame('p1', 's1', 'read_file'))
  pending.items[0].stale = true
  pending.items[0].failCount = 2

  inbox.add(approvalFrame('i1', 's2', 'bash'))
  inbox.markStale()
  inbox.recordFailure('i1')
  inbox.get('i1').selected.add('x')

  // Currently pane 0 watches s1, pane 1 is a tool pane (monitor, sessionId: null)
  const panes = [{ kind: 'session', sessionId: 's1' }, { kind: 'monitor', sessionId: null }]
  const r1 = syncPendingAndInbox({ pending, inbox, panes })
  assert.deepEqual(r1, { movedToPending: 0, movedToInbox: 0 })
  assert.deepEqual(pending.items.map(i => i.eventId), ['p1'])
  assert.deepEqual(inbox.items.map(i => i.eventId), ['i1'])

  // Simulate openSplit replacing the tool pane with s2
  panes[1] = { kind: 'session', sessionId: 's2' }
  const r2 = syncPendingAndInbox({ pending, inbox, panes })
  assert.deepEqual(r2, { movedToPending: 1, movedToInbox: 0 })
  assert.deepEqual(pending.items.map(i => i.eventId), ['p1', 'i1'])
  assert.equal(inbox.count, 0)
  const movedItem = pending.items.find(i => i.eventId === 'i1')
  assert.equal(movedItem.stale, true)
  assert.equal(movedItem.failCount, 1)
  assert.equal(movedItem.selected.has('x'), true)

  // Idempotent on repeat
  assert.deepEqual(syncPendingAndInbox({ pending, inbox, panes }), { movedToPending: 0, movedToInbox: 0 })

  // Switch pane 0 away from s1 -> p1 moves to inbox with flags preserved
  panes[0] = { kind: 'session', sessionId: 's3' }
  const r3 = syncPendingAndInbox({ pending, inbox, panes })
  assert.deepEqual(r3, { movedToPending: 0, movedToInbox: 1 })
  assert.deepEqual(pending.items.map(i => i.eventId), ['i1'])
  assert.deepEqual(inbox.items.map(i => i.eventId), ['p1'])
  assert.equal(inbox.get('p1').stale, true)
  assert.equal(inbox.get('p1').failCount, 2)
})

test('formatInboxItemRow renders subagent parent-child, U+FE0E symbol, badges, and strips controls', () => {
  const row = formatInboxItemRow({
    eventId: 'e1',
    agentId: 'session-sub12345',
    event: 'approval/request',
    request: {
      toolName: 'bash\x1b[31m',
      displayReason: { zh: '执行\x1b]2;evil\x07构建' },
    },
    stale: true,
    inFlight: true,
    failCount: 2,
  }, {
    getSessionMeta: id => id === 'session-sub12345'
      ? { title: 'Worker\x1b[2J', origin: 'subagent', parentSessionId: 'session-parent99', parentTitle: 'Main\x07Plan' }
      : null,
  })

  assert.equal(S.approval, '\u2696\uFE0E')
  assert.ok(row.label.includes('\u2696\uFE0E'), 'approval glyph carries U+FE0E')
  assert.ok(row.label.includes('Worker'))
  assert.ok(row.label.includes('子代理'))
  assert.ok(row.label.includes('MainPlan'))
  assert.ok(row.label.includes('bash'))
  assert.ok(row.label.includes('执行构建'))
  assert.ok(row.label.includes('[已重连]'))
  assert.ok(row.label.includes('[提交中]'))
  assert.ok(row.label.includes('[失败2次]'))
  assert.equal(/\x1b|\x07/u.test(row.label), false)
  assert.ok(row.filterText.includes('MainPlan'))
  assert.ok(row.filterText.includes('bash'))

  const qRow = formatInboxItemRow({
    eventId: 'e2',
    agentId: 'session-abc',
    event: 'user-questions/request',
    questions: [{ question: 'Deploy to staging?' }],
  })
  assert.ok(qRow.label.startsWith('? '))
  assert.ok(qRow.label.includes('Deploy to staging?'))
})

test('openInboxModal supports y/n approval settle, blocks y/n on questions, Enter switch, s split, x discard, and / filter', async () => {
  const inbox = createPendingInbox()
  const pending = createPending()
  inbox.add(approvalFrame('app-1', 's-alpha', 'bash', { reason: 'run tests' }))
  inbox.add(questionFrame('q-1', 's-beta', 'Choose target env?'))
  inbox.add(approvalFrame('app-2', 's-gamma', 'write_file', { reason: 'update docs' }))

  const ui = { clientId: 'cid-1', list: null, completions: ['x'], popupOverride: {} }
  const rpcCalls = []
  const toasts = []
  const switches = []
  const splits = []
  let redraws = 0
  const panes = {
    focus: 0,
    panes: [{ kind: 'session', sessionId: 's-current' }],
    activeSessionPane() { return this.panes[0] },
    retargetPane(pane, id) { pane.sessionId = id; switches.push(id) },
  }

  const opened = openInboxModal({
    ui,
    inbox,
    pending,
    panes,
    rpc: async (method, params) => {
      rpcCalls.push({ method, params })
      if (params.eventId === 'app-2') throw new Error('rpc boom')
      return { ok: true }
    },
    notify: (msg, opts) => toasts.push({ msg, level: opts?.level }),
    redraw: () => { redraws += 1 },
    openSplit: id => {
      panes.panes.push({ kind: 'session', sessionId: id })
      splits.push(id)
    },
    getSessionMeta: id => ({ title: 'Title-' + id }),
  })

  assert.equal(opened, true)
  assert.ok(ui.list)
  assert.equal(ui.list.filterable, true)
  assert.equal(ui.list.rows.length, 3)

  // 1. y on approval item 0 (app-1) settles via $events/result
  assert.equal(handleListKey(ui, 'y'), true)
  await flush()
  assert.equal(rpcCalls.length, 1)
  assert.equal(rpcCalls[0].method, '$events/result')
  assert.deepEqual(rpcCalls[0].params, {
    clientId: 'cid-1',
    eventId: 'app-1',
    outcome: { kind: 'result', value: 'allowed-once' },
  })
  assert.equal(inbox.has('app-1'), false)
  assert.equal(ui.list.rows.length, 2)

  // 2. y/n on question item (now index 0: q-1) is blocked with hint and zero RPC
  assert.equal(handleListKey(ui, 'y'), true)
  assert.equal(handleListKey(ui, 'n'), true)
  await flush()
  assert.equal(rpcCalls.length, 1, 'must NOT submit approval on question card')
  assert.ok(toasts.some(t => t.level === 'warn' && t.msg.includes('Enter')))

  // 3. / filter narrows to app-2
  assert.equal(handleListKey(ui, '/'), true)
  for (const ch of 'write_file') assert.equal(handleListKey(ui, ch), true)
  assert.equal(ui.list.rows.length, 1)
  assert.equal(ui.list.rows[0].eventId, 'app-2')
  // Exit filter input mode with Enter? No, handleListKey treats Enter as onEnter! Esc clears filter; let's test n directly when not filtering or clear filter first
  assert.equal(handleListKey(ui, '\x1b'), true, 'Esc clears active filter')
  assert.equal(ui.list.rows.length, 2)

  // 4. Move to app-2, press x before stale/3 failures -> blocked
  assert.equal(handleListKey(ui, 'j'), true)
  assert.equal(handleListKey(ui, 'x'), true)
  assert.equal(inbox.has('app-2'), true)

  // Fail n 3 times on app-2 then x discards locally
  for (let i = 0; i < LOCAL_DISCARD_FAILURES; i += 1) {
    assert.equal(handleListKey(ui, 'n'), true)
    await flush()
  }
  assert.equal(rpcCalls.length, 1 + LOCAL_DISCARD_FAILURES)
  assert.equal(rpcCalls[1].params.outcome.value, 'rejected')
  assert.equal(inbox.get('app-2').failCount, LOCAL_DISCARD_FAILURES)

  assert.equal(handleListKey(ui, 'x'), true)
  assert.equal(inbox.has('app-2'), false)
  assert.equal(ui.list.rows.length, 1)

  // 5. Enter on remaining question q-1 switches active pane & drains to pending
  assert.equal(handleListKey(ui, '\r'), true)
  assert.equal(ui.list, null)
  assert.deepEqual(switches, ['s-beta'])
  assert.equal(inbox.count, 0)
  assert.deepEqual(pending.items.map(i => i.eventId), ['q-1'])
  assert.ok(redraws > 0)

  // 6. Test s split action on a fresh item
  inbox.add(approvalFrame('app-3', 's-delta', 'edit_file'))
  openInboxModal({
    ui, inbox, pending, panes,
    openSplit: id => {
      panes.panes.push({ kind: 'session', sessionId: id })
      splits.push(id)
    },
  })
  assert.equal(handleListKey(ui, 's'), true)
  assert.equal(ui.list, null)
  assert.deepEqual(splits, ['s-delta'])
  assert.equal(inbox.has('app-3'), false)
  assert.ok(pending.items.some(i => i.eventId === 'app-3'))

  // 7. Empty inbox shows notice and returns false
  assert.equal(openInboxModal({ ui, inbox, notify: (m, o) => toasts.push({ msg: m, level: o?.level }) }), false)
})

test('session-events routes non-watched waterfall frames to inbox, watched to pending, and cancel removes from both', async t => {
  const pending = createPending()
  const inbox = createPendingInbox()
  const ui = { clientId: null }
  const cards = []
  const inboxCards = []
  const cancels = []

  const frames = [
    { type: 'ready', clientId: 'c1' },
    approvalFrame('w1', 'watched-1', 'read_file'),
    approvalFrame('u1', 'other-1', 'bash'),
    questionFrame('u2', 'other-2', 'Continue?'),
    { type: 'cancel', eventId: 'w1' },
    { type: 'cancel', eventId: 'u1' },
    { type: 'ready', clientId: 'c2' },
  ]

  async function* openStream(opts) {
    for (const f of frames) yield f
    await new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
  }

  const handle = startEvents({
    openStream,
    BASE: 'http://127.0.0.1:2830',
    cookie: 'c=1',
    ui,
    panes: [{ sessionId: 'watched-1' }],
    pending,
    inbox,
    onCard: (_note, frame) => cards.push(frame.eventId),
    onInboxCard: frame => inboxCards.push(frame.eventId),
    onCancel: id => cancels.push(id),
  })
  t.after(() => handle.stop())

  await flush(20)
  assert.deepEqual(cards, ['w1'])
  assert.deepEqual(inboxCards, ['u1', 'u2'])
  assert.deepEqual(cancels, ['w1', 'u1'])
  assert.equal(pending.items.length, 0)
  assert.deepEqual(inbox.items.map(i => i.eventId), ['u2'])
  assert.equal(inbox.get('u2').stale, true, 'reconnect ready marks inbox stale too')
})

test('openInboxModal handles settleTimeoutMs without unhandled rejection, blocks double-press inFlight, checks ui.clientId, and settles items moved to pending mid-flight', async () => {
  // 1. ui.clientId == null blocks settle with warning and zero RPC
  const inbox = createPendingInbox()
  const pending = createPending()
  inbox.add(approvalFrame('app-no-cid', 's1', 'bash'))
  const ui = { clientId: null, list: null, completions: [], popupOverride: {} }
  const toasts = []
  let rpcCount = 0
  openInboxModal({
    ui,
    inbox,
    pending,
    rpc: async () => { rpcCount += 1; return {} },
    notify: (msg, opts) => toasts.push({ msg, level: opts?.level }),
  })
  assert.equal(handleListKey(ui, 'y'), true)
  await flush()
  assert.equal(rpcCount, 0)
  assert.equal(toasts.at(-1).level, 'warn')

  // 2. Double-press inFlight lock + settleTimeoutMs timeout without UnhandledPromiseRejection
  let unhandled = 0
  const onUnhandled = () => { unhandled += 1 }
  process.on('unhandledRejection', onUnhandled)
  try {
    ui.clientId = 'cid-ready'
    let abortSignal = null
    let slowCalls = 0
    openInboxModal({
      ui,
      inbox,
      pending,
      settleTimeoutMs: 25,
      rpc: (_method, _params, signal) => {
        slowCalls += 1
        abortSignal = signal
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      },
      notify: (msg, opts) => toasts.push({ msg, level: opts?.level }),
    })

    assert.equal(handleListKey(ui, 'y'), true)
    await flush(2)
    assert.equal(inbox.get('app-no-cid').inFlight, true)
    assert.equal(handleListKey(ui, 'y'), true, 'second press while inFlight must be ignored')
    await flush(2)
    assert.equal(slowCalls, 1)

    await new Promise(resolve => setTimeout(resolve, 60))
    await flush()
    assert.equal(abortSignal?.aborted, true)
    assert.equal(unhandled, 0)
    assert.equal(inbox.get('app-no-cid').inFlight, false)
    assert.equal(inbox.get('app-no-cid').failCount, 1)
    assert.equal(toasts.at(-1).level, 'error')
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }

  // 3. Settling an item moved from inbox -> pending mid-flight removes it cleanly on success and updates pending on failure
  const inbox2 = createPendingInbox()
  const pending2 = createPending()
  inbox2.add(approvalFrame('move-ok', 's-move', 'edit_file'))
  inbox2.add(approvalFrame('move-err', 's-move2', 'bash'))
  const ui2 = { clientId: 'cid-2', list: null, completions: [], popupOverride: {} }
  let resolveOk = null
  let rejectErr = null

  openInboxModal({
    ui: ui2,
    inbox: inbox2,
    pending: pending2,
    rpc: (_m, params) => new Promise((resolve, reject) => {
      if (params.eventId === 'move-ok') resolveOk = resolve
      else rejectErr = reject
    }),
    notify: (msg, opts) => toasts.push({ msg, level: opts?.level }),
  })

  // Start settle on move-ok, then move it into pending mid-flight
  assert.equal(handleListKey(ui2, 'y'), true)
  await flush(2)
  syncPendingAndInbox({ pending: pending2, inbox: inbox2, panes: [{ sessionId: 's-move' }] })
  assert.equal(inbox2.has('move-ok'), false)
  assert.equal(pending2.items.some(i => i.eventId === 'move-ok' && i.inFlight), true)
  resolveOk({ ok: true })
  await flush()
  assert.equal(pending2.items.some(i => i.eventId === 'move-ok'), false, 'settled mid-flight item removed from pending')

  // Start settle on move-err, move into pending mid-flight, then fail RPC -> clears inFlight + records failure on pending
  assert.equal(handleListKey(ui2, 'n'), true)
  await flush(2)
  syncPendingAndInbox({ pending: pending2, inbox: inbox2, panes: [{ sessionId: 's-move2' }] })
  assert.equal(inbox2.has('move-err'), false)
  assert.equal(pending2.items.some(i => i.eventId === 'move-err' && i.inFlight), true)
  rejectErr(new Error('late boom'))
  await flush()
  const errEntry = pending2.items.find(i => i.eventId === 'move-err')
  assert.ok(errEntry)
  assert.equal(errEntry.inFlight, false)
  assert.equal(errEntry.failCount, 1)
})
