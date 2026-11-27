// Trigger a real ask_user_question and inspect the pending projection.
import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { randomUUID } from 'node:crypto'
const BASE = 'http://127.0.0.1:2830'
const rpc = createRpc({ base: BASE, cookie: signCookie(new URL(BASE).host) })
const sessionId = process.argv[2]
const send = process.argv[3] === 'send'

if (send) {
  const sent = await rpc('session/prompt', { request: {
    sessionId, requestId: randomUUID(), mode: 'queue',
    content: [{ type: 'text', text: 'Call the ask_user_question tool now. Ask exactly: "继续吗？" with two options: 继续 and 停下. Do nothing else.' }],
  } })
  console.log('prompt:', JSON.stringify(sent).slice(0, 80))
}

for (let attempt = 0; attempt < 30; attempt += 1) {
  await new Promise(r => setTimeout(r, 1000))
  let state
  try { state = await rpc('session/state', { request: { sessionId } }) } catch (error) {
    console.log('state error:', String(error.message).slice(0, 120)); break
  }
  const values = state?.projections?.values ?? state?.values ?? state
  const questions = values?.userQuestions
  if (questions?.active?.length) {
    console.log('ACTIVE QUESTIONS:', JSON.stringify(questions.active).slice(0, 700))
    console.log('settled:', JSON.stringify(questions.settled ?? []).slice(0, 200))
    console.log('other projection keys:', Object.keys(values ?? {}).join(','))
    break
  }
  if (attempt % 5 === 4) console.log('waiting… active:', questions?.active?.length ?? 'none')
}
