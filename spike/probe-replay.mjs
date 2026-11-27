// Probe: does the cache replay land in the same store shape the live stream
// produces, without duplicated events? Reads one cache file, feeds it to the real
// createSessionState, then follows from its cursor and counts what overlaps.
//
// Usage: node spike/probe-replay.mjs <cache-file> [seconds]
//   DSH_TRAIL_BASE  names the Host (the cookie is self-signed, like every CLI path).
import fs from 'node:fs'
import { createSessionState } from '../src/session/store.mjs'
import { readReplayFrames } from '../src/daemon/replay.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'

const file = process.argv[2]
const seconds = Number(process.argv[3] ?? 5)
const base = process.env.DSH_TRAIL_BASE ?? 'http://127.0.0.1:61047'
if (!file) { console.error('usage: node spike/probe-replay.mjs <cache-file> [seconds]'); process.exit(1) }

const replay = readReplayFrames(file)
const header = replay.frames.find(entry => entry.type === 'snapshot')?.frame?.header ?? {}
const sessionId = header.id
console.log('cache bytes  ', fs.statSync(file).size)
console.log('frames       ', replay.frames.length, '(bad lines: ' + replay.bad + ')')
console.log('cursor       ', replay.cursor)
console.log('sessionId    ', sessionId)
if (!sessionId) { console.error('no snapshot in this cache: cannot name the session'); process.exit(1) }

const state = createSessionState()
const kinds = {}
for (const entry of replay.frames) {
  const result = state.ingest(entry.frame)
  const kind = result?.kind ?? 'unknown'
  kinds[kind] = (kinds[kind] ?? 0) + 1
}
console.log('replay kinds ', JSON.stringify(kinds))
console.log('events after replay', state.events.length, 'seq', state.events[0]?.seq, '..', state.events[state.events.length - 1]?.seq)

const cookie = signCookie(new URL(base).host)
const controller = new AbortController()
setTimeout(() => controller.abort(), seconds * 1000)
let live = 0
let duplicates = 0
const liveKinds = {}
try {
  for await (const frame of followSession({ base, cookie, sessionId, maxMessages: 50, throughSeq: state.cursor >= 0 ? state.cursor : null, signal: controller.signal })) {
    live += 1
    const result = state.ingest(frame)
    const kind = result?.kind ?? 'unknown'
    liveKinds[kind] = (liveKinds[kind] ?? 0) + 1
    if (kind === 'duplicate') duplicates += 1
  }
} catch (error) {
  if (!controller.signal.aborted) console.log('live error  ', String(error?.message ?? error).slice(0, 120))
}
const seqs = state.events.map(event => event.seq)
const unique = new Set(seqs)
console.log('live frames  ', live, JSON.stringify(liveKinds))
console.log('duplicate    ', duplicates)
console.log('events total ', seqs.length, 'unique', unique.size, 'strictly increasing:', seqs.every((seq, i) => i === 0 || seq > seqs[i - 1]))
