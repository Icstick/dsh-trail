import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createFocusTracker,
  resolveNotifyProtocol,
  buildDesktopNotification,
  createDesktopNotifier,
} from '../src/ui/desktop-notify.mjs'
import { Screen } from '../src/ui/screen.mjs'
import { createPane } from '../src/ui/pane.mjs'

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

test('createFocusTracker tracks DECSET 1004 \\x1b[I and \\x1b[O sequences', () => {
  const changes = []
  const tracker = createFocusTracker({ onChange: val => changes.push(val) })
  assert.equal(tracker.focused, true)
  assert.equal(tracker.isFocused(), true)

  assert.equal(tracker.handleSequence('a'), false)
  assert.equal(tracker.handleSequence('\x1b[A'), false)
  assert.deepEqual(changes, [])

  assert.equal(tracker.handleSequence('\x1b[O'), true)
  assert.equal(tracker.focused, false)
  assert.equal(tracker.isFocused(), false)

  assert.equal(tracker.handleSequence('\x1b[I'), true)
  assert.equal(tracker.focused, true)
  assert.deepEqual(changes, [false, true])

  tracker.reset(false)
  assert.equal(tracker.isFocused(), false)
})

test('resolveNotifyProtocol respects explicit protocols and auto-detects terminal env', () => {
  assert.equal(resolveNotifyProtocol('off', {}), 'off')
  assert.equal(resolveNotifyProtocol('OSC9', {}), 'osc9')
  assert.equal(resolveNotifyProtocol('osc777', {}), 'osc777')
  assert.equal(resolveNotifyProtocol('both', {}), 'both')

  assert.equal(resolveNotifyProtocol('auto', { KITTY_WINDOW_ID: '1' }), 'osc777')
  assert.equal(resolveNotifyProtocol('auto', { VTE_VERSION: '7000' }), 'osc777')
  assert.equal(resolveNotifyProtocol('auto', { TERM_PROGRAM: 'WezTerm' }), 'osc777')
  assert.equal(resolveNotifyProtocol('auto', { TERM_PROGRAM: 'kitty' }), 'osc777')

  assert.equal(resolveNotifyProtocol('auto', { WT_SESSION: 'guid' }), 'osc9')
  assert.equal(resolveNotifyProtocol('auto', { TERM_PROGRAM: 'iTerm.app' }), 'osc9')
  assert.equal(resolveNotifyProtocol('auto', { TERM_PROGRAM: 'ghostty' }), 'osc9')
  assert.equal(resolveNotifyProtocol('auto', { TERM_PROGRAM: 'mintty' }), 'osc9')
  assert.equal(resolveNotifyProtocol('auto', {}), 'osc9')
})

test('buildDesktopNotification guards OSC 9 4; prefix, OSC 777 ; title delimiter, and strips terminal controls', () => {
  assert.equal(buildDesktopNotification('Title', 'Body', { protocol: 'off' }), '')
  assert.equal(buildDesktopNotification('', '', { protocol: 'osc9' }), '')

  // OSC 9 must not emit `4;` right after `\x1b]9;`
  const osc9Collision = buildDesktopNotification('4;50', 'progress spoof', { protocol: 'osc9' })
  assert.ok(osc9Collision.startsWith('\x1b]9;'))
  assert.ok(osc9Collision.endsWith('\x07'))
  assert.equal(osc9Collision.startsWith('\x1b]9;4;'), false, 'must guard 4; prefix collision')

  // OSC 777 must sanitize `;` in title so title cannot split notify args
  const osc777 = buildDesktopNotification('Main;Sub\x1b[31m', 'Body\x1b]2;hijack\x07Line', { protocol: 'osc777' })
  assert.ok(osc777.startsWith('\x1b]777;notify;'))
  assert.ok(osc777.endsWith('\x07'))
  const inner = osc777.slice('\x1b]777;notify;'.length, -1)
  const parts = inner.split(';')
  assert.equal(parts.length, 2, 'title semicolon must be replaced so OSC 777 has exactly title;body')
  assert.equal(parts[0].includes('\x1b'), false)
  assert.equal(parts[1].includes('\x1b'), false)
  assert.equal(parts[1].includes('\x07'), false)

  // Both emits osc9 followed by osc777
  const both = buildDesktopNotification('Alert', 'Done', { protocol: 'both' })
  assert.ok(both.includes('\x1b]9;'))
  assert.ok(both.includes('\x1b]777;notify;'))
})

test('createDesktopNotifier mutes when focused or disabled, dedupes, clears on focus, and enforces turn threshold/error rules', () => {
  let focused = true
  const writes = []
  const notifier = createDesktopNotifier({
    isFocused: () => focused,
    enabled: true,
    protocol: 'osc9',
    turnThresholdMs: 10_000,
    write: seq => writes.push(seq),
  })

  // Focused -> muted
  assert.equal(notifier.notifyPending({ eventId: 'e1', sessionTitle: 'S1', toolName: 'bash', isApproval: true }), false)
  assert.equal(notifier.notifyTurnEnd({ turnKey: 't1', sessionTitle: 'S1', durationMs: 25_000, isError: false }), false)
  assert.equal(writes.length, 0)

  // Blur -> active
  focused = false
  assert.equal(notifier.notifyPending({ eventId: 'e1', sessionTitle: 'S1', toolName: 'bash', isApproval: true }), true)
  assert.equal(writes.length, 1)
  // Dedupe same eventId
  assert.equal(notifier.notifyPending({ eventId: 'e1', sessionTitle: 'S1', toolName: 'bash', isApproval: true }), false)
  assert.equal(writes.length, 1)

  // Short normal turn (< 10s) stays silent
  assert.equal(notifier.notifyTurnEnd({ turnKey: 't-short', sessionTitle: 'S1', durationMs: 9_999, isError: false }), false)
  assert.equal(writes.length, 1)

  // Long normal turn (>= 10s) notifies
  assert.equal(notifier.notifyTurnEnd({ turnKey: 't-long', sessionTitle: 'S1', durationMs: 10_000, isError: false }), true)
  assert.equal(writes.length, 2)
  // Dedupe same turnKey
  assert.equal(notifier.notifyTurnEnd({ turnKey: 't-long', sessionTitle: 'S1', durationMs: 12_000, isError: false }), false)
  assert.equal(writes.length, 2)

  // Error interruption notifies immediately even if duration < 10s or null
  assert.equal(notifier.notifyTurnEnd({ turnKey: 't-err', sessionTitle: 'S1', durationMs: 120, isError: true, errorMessage: 'boom' }), true)
  assert.equal(writes.length, 3)
  assert.ok(writes[2].includes('boom'))

  // Clear dedupe on focus return allows re-notifying same id after blurring again
  notifier.clearDedupe()
  assert.equal(notifier.notifyPending({ eventId: 'e1', sessionTitle: 'S1', toolName: 'bash', isApproval: true }), true)
  assert.equal(writes.length, 4)

  // Disabled notifier always silent
  const disabled = createDesktopNotifier({ isFocused: () => false, enabled: false, write: seq => writes.push(seq) })
  assert.equal(disabled.notifyPending({ eventId: 'e9', isApproval: true }), false)
  assert.equal(disabled.notifyTurnEnd({ turnKey: 't9', isError: true }), false)
  assert.equal(writes.length, 4)
})

test('Screen.enter() and Screen.exit() emit DECSET 1004 ?1004h and ?1004l', () => {
  const chunks = []
  const screen = new Screen({
    columns: 80,
    rows: 24,
    write(chunk) { chunks.push(String(chunk)) },
  })
  screen.enter()
  assert.ok(chunks.join('').includes('\x1b[?1004h'))
  chunks.length = 0
  screen.exit()
  assert.ok(chunks.join('').includes('\x1b[?1004l'))
})

test('createPane invokes onError for turn/error even when !wasRunning and for agent/error without double-firing onTurnEnd', async () => {
  const turnEnds = []
  const errors = []
  const pane = createPane({
    sessionId: 's1',
    follow: async function* () {},
    rpc: async () => ({}),
    onTurnEnd: (_p, ev) => turnEnds.push(ev),
    onError: (_p, ev) => errors.push(ev),
  })

  // Attach mid-turn (wasRunning === false) and receive turn/error
  pane.ingest({ type: 'event', event: { seq: 1, type: 'turn/error', data: { message: 'mid-turn failure' } } })
  assert.equal(errors.length, 1)
  assert.equal(errors[0].type, 'turn/error')
  assert.equal(turnEnds.length, 0, 'turn/error must not also fire onTurnEnd when onError is provided')

  // Receive agent/error while idle
  pane.ingest({ type: 'event', event: { seq: 2, type: 'agent/error', data: { message: 'agent crash' } } })
  assert.equal(errors.length, 2)
  assert.equal(errors[1].type, 'agent/error')

  // Normal running turn -> turn/end fires onTurnEnd only
  pane.ingest({ type: 'event', event: { seq: 3, type: 'turn/start', time: 1000 } })
  pane.ingest({ type: 'event', event: { seq: 4, type: 'turn/end', time: 12000 } })
  await flush()
  assert.equal(turnEnds.length, 1)
  assert.equal(turnEnds[0].type, 'turn/end')
  assert.equal(errors.length, 2)
  pane.stop()
})

test('createDesktopNotifier handles turnThresholdMs: null fallback (10s), bounded dedupe eviction, and dispose()', () => {
  const writes = []
  const notifier = createDesktopNotifier({
    isFocused: () => false,
    protocol: 'osc9',
    turnThresholdMs: null,
    write: seq => writes.push(seq),
  })

  // turnThresholdMs: null -> falls back to 10_000 ms
  assert.equal(notifier.notifyTurnEnd({ turnKey: 'short', sessionTitle: 'S', durationMs: 9_999 }), false)
  assert.equal(notifier.notifyTurnEnd({ turnKey: 'long', sessionTitle: 'S', durationMs: 10_000 }), true)
  assert.equal(writes.length, 1)

  // Fill bounded dedupe cache past 512 entries -> oldest entry evicted
  for (let i = 0; i < 512; i += 1) {
    assert.equal(notifier.notifyPending({ eventId: `k-${i}`, sessionTitle: 'S', isApproval: true }), true)
  }
  assert.equal(notifier.notifyPending({ eventId: 'k-511', sessionTitle: 'S', isApproval: true }), false, 'newest entry retained in dedupe')
  assert.equal(notifier.notifyPending({ eventId: 'long', sessionTitle: 'S', isApproval: true }), true)
  // 'k-0' was evicted after inserting 512+ keys (including 'turn:long')
  assert.equal(notifier.notifyPending({ eventId: 'k-0', sessionTitle: 'S', isApproval: true }), true)

  // dispose() permanently silences notifier
  const countBeforeDispose = writes.length
  notifier.dispose()
  assert.equal(notifier.notifyPending({ eventId: 'after-dispose', sessionTitle: 'S', isApproval: true }), false)
  assert.equal(notifier.notifyTurnEnd({ turnKey: 'after-dispose-turn', sessionTitle: 'S', isError: true }), false)
  assert.equal(writes.length, countBeforeDispose)
})
