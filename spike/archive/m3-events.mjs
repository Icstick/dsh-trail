// What does the $events stream carry? Subscribe and watch frame shapes.
import { openStream } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
const BASE = 'http://127.0.0.1:2830'
const cookie = signCookie(new URL(BASE).host)
const controller = new AbortController()
const kinds = new Map()
const samples = {}
setTimeout(() => controller.abort(), 8000)
try {
  for await (const frame of openStream({ base: BASE, cookie, endpoint: '$events', args: {}, signal: controller.signal })) {
    const kind = frame?.type ?? '?'
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
    if (!samples[kind]) samples[kind] = JSON.stringify(frame).slice(0, 400)
  }
} catch (error) {
  if (error?.name !== 'AbortError') console.log('ERR', String(error.message).slice(0, 200))
}
console.log('frames:', JSON.stringify([...kinds]))
for (const [kind, sample] of Object.entries(samples)) console.log('  ', kind, ':', sample)
