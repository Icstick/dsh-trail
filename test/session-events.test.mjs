// The Host-wide stream carries every waterfall on the Host. Only the two kinds
// the view can answer may become cards; anything else used to render as an empty
// prompt with no options and no way to dismiss it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { startEvents } from '../src/ui/session-events.mjs'
import { createPending } from '../src/session/pending.mjs'

const tick = () => new Promise(resolve => setTimeout(resolve, 25))

const harness = async frames => {
  const pending = createPending()
  const ui = { clientId: null }
  const cards = []
  async function* openStream() { for (const frame of frames) yield frame }
  startEvents({
    openStream, BASE: 'http://example', cookie: 'c=1', ui, panes: [{ sessionId: 'session-1' }], pending,
    onCard: note => cards.push(note), onNote: () => {}, onReady: () => {},
  })
  await tick()
  return { pending, ui, cards }
}

test('the ready frame hands over the client id used to answer', async () => {
  const { ui } = await harness([{ type: 'ready', clientId: 'client-1' }])
  assert.equal(ui.clientId, 'client-1')
})

test('only questions and approvals become cards', async () => {
  const { pending, cards } = await harness([
    { type: 'ready', clientId: 'client-1' },
    { type: 'waterfall', eventId: 'e1', agentId: 'session-1', event: 'plan/review', request: {} },
    { type: 'waterfall', eventId: 'e2', agentId: 'session-1', event: 'user-questions/request', request: { questions: [{ id: 'q', question: 'go?', options: [] }] } },
    { type: 'waterfall', eventId: 'e3', agentId: 'session-1', event: 'approval/request', request: { toolName: 'run_code' } },
  ])
  assert.deepEqual(pending.items.map(item => item.eventId), ['e2', 'e3'])
  assert.equal(cards.length, 2)
})

test('a waterfall for another session is ignored', async () => {
  const { pending } = await harness([
    { type: 'waterfall', eventId: 'e9', agentId: 'session-other', event: 'approval/request', request: {} },
  ])
  assert.equal(pending.items.length, 0)
})
