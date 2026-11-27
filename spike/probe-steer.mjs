// Probe: what does session/updateQueue's steer actually do to a queued item?
// Usage: node spike/probe-steer.mjs <sessionId>  (needs DSH_TRAIL_BASE)
import { randomUUID } from 'node:crypto'
import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'

const BASE = process.env.DSH_TRAIL_BASE
const sessionId = process.argv[2]
if (!BASE || !sessionId) { console.error('usage: DSH_TRAIL_BASE=… node spike/probe-steer.mjs <sessionId>'); process.exit(2) }
const rpc = createRpc({ base: BASE, cookie: signCookie(new URL(BASE).host) })

const queue = async () => (await rpc('session/state', { request: { sessionId } }))?.queue ?? []
const brief = item => ({ id: String(item.id).slice(0, 8), placement: item.placement, order: item.order, text: (item.content ?? []).map(block => block.text).join(' ').slice(0, 24) })
const show = (label, items) => {
  console.log('--- ' + label + ' (' + items.length + ') ---')
  for (const item of items) console.log('   ', JSON.stringify(brief(item)))
}

const before = await queue()
show('before', before)
if (before.length > 0) { console.log('queue not empty; not touching it'); process.exit(0) }

const post = text => rpc('session/prompt', { request: { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] } })
const first = await post('STQ-PROBE-A 队列行为探针，请忽略')
const second = await post('STQ-PROBE-B 队列行为探针，请忽略')
console.log('prompt A ->', JSON.stringify(first).slice(0, 160))
console.log('prompt B ->', JSON.stringify(second).slice(0, 160))
const two = await queue()
show('after two queue prompts', two)

const target = two[0]
if (!target) { console.log('nothing queued; stopping'); process.exit(0) }
const steered = await rpc('session/updateQueue', { request: { sessionId, itemId: target.id, action: { kind: 'steer' } } }).catch(error => ({ error: error.message }))
console.log('steer ->', JSON.stringify(steered).slice(0, 200))
show('after steer of the first item', await queue())

// Leave nothing behind: the probe's job is to watch, not to send me a message.
for (const item of await queue()) {
  await rpc('session/updateQueue', { request: { sessionId, itemId: item.id, action: { kind: 'remove' } } }).catch(() => {})
}
show('after cleanup', await queue())
