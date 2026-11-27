// Answer a live pending question through $events/result and watch it settle.
import { openStream } from '../src/connect/stream.mjs'
import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'

const BASE = 'http://127.0.0.1:2830'
const cookie = signCookie(new URL(BASE).host)
const rpc = createRpc({ base: BASE, cookie })
const controller = new AbortController()
setTimeout(() => controller.abort(), 12000)

let clientId = null
let answered = false
for await (const frame of openStream({ base: BASE, cookie, endpoint: '$events', args: {}, signal: controller.signal })) {
  if (frame.type === 'ready') { clientId = frame.clientId; console.log('ready, clientId ok') ; continue }
  if (frame.type === 'waterfall') {
    console.log('waterfall:', frame.event, '| agent:', String(frame.agentId).slice(0, 18))
    const questions = frame.request?.questions ?? []
    console.log('questions:', JSON.stringify(questions).slice(0, 220))
    if (answered) continue
    answered = true
    const answer = { answers: questions.map(q => ({ id: q.id, selected: [q.options?.[0]?.label ?? '继续'] })) }
    const body = { clientId, eventId: frame.eventId, outcome: { kind: 'result', value: answer } }
    const candidates = [
      ['flat', body],
      ['request', { request: body }],
      ['args', { args: body }],
    ]
    for (const [label, args] of candidates) {
      try {
        const receipt = await rpc('$events/result', args)
        console.log('RESULT ACCEPTED (' + label + '):', JSON.stringify(receipt).slice(0, 140))
        break
      } catch (error) {
        console.log('RESULT ERR (' + label + '):', String(error?.message ?? error).slice(0, 220))
      }
    }
  }
  if (frame.type === 'cancel') console.log('cancel frame for', String(frame.eventId).slice(0, 12), '— request withdrawn')
}
console.log('done. answered =', answered)