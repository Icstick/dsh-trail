// spike/probe-throughseq.mjs — 取证探针：session/follow 的 throughSeq 在 Host 侧怎么被接受。
//
// 只读：订阅一个已有会话，统计帧类型；不建会话、不发消息、不改任何数据。
//
//   node spike/probe-throughseq.mjs survey [n]      列前 n 个会话的 journal 规模（默认 8）
//   node spike/probe-throughseq.mjs a <sessionId>   A：throughSeq = null / 1e9 / cursor+1e7
//   node spike/probe-throughseq.mjs b <sessionId>   B：拿普通 event 的 seq 当 throughSeq
//   node spike/probe-throughseq.mjs c <sessionId>   C：snapshot.cursor 与最后 event.seq 的关系
//   node spike/probe-throughseq.mjs all <sessionId> A + B + C（C 复用 A1 的读数）
//
// BASE 取 DSH_TRAIL_BASE（其次 DSH_TUI_BASE），默认本机 Web Host。
// cookie 用 src/connect/credentials.mjs 离线自签，和 src/main.mjs 同一条路。
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { createRpc } from '../src/connect/rpc.mjs'

const BASE = process.env.DSH_TRAIL_BASE ?? process.env.DSH_TUI_BASE ?? 'http://127.0.0.1:61047'
const AUTHORITY = new URL(BASE).host
const COOKIE = signCookie(AUTHORITY)
const rpc = createRpc({ base: BASE, cookie: COOKIE, authority: AUTHORITY })
const MAX_MESSAGES = 50
const say = text => console.log('[probe] ' + text)
const seqsOfSnapshot = frame => {
  const raw = frame.records ?? []
  const out = []
  for (const record of raw) {
    const event = record?.event ?? record
    if (typeof event?.seq === 'number') out.push(event.seq)
  }
  return out
}

// ---- 两个观察器：raw 走 WS 看原始帧（含 end），lib 走真 followSession 看它抛什么 ----
async function rawWatch({ sessionId, throughSeq, ms = 10_000 }) {
  const socket = new WebSocket(BASE.replace(/^http/, 'ws') + '/api/remote.mux', {
    headers: { cookie: COOKIE, origin: BASE, host: AUTHORITY },
  })
  const streamId = randomUUID()
  const kinds = []
  const eventSeqs = []
  let snapshot = null
  let errorFrame = null
  let endAt = null
  let closeInfo = null
  const t0 = Date.now()
  socket.on('open', () => {
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow', payload: { args: { request: {
      address: { kind: 'session', sessionId }, activate: true, assistantStream: true, throughSeq, maxMessages: MAX_MESSAGES,
    } } } }))
  })
  socket.on('message', data => {
    let frame
    try { frame = JSON.parse(String(data)) } catch { return }
    if (frame.streamId !== streamId) return
    const kind = frame.type === 'item' ? (frame.value?.type ?? 'item?') : frame.type
    kinds.push({ kind, at: Date.now() - t0 })
    if (frame.type === 'item') {
      const value = frame.value ?? {}
      if (value.type === 'snapshot') {
        const seqs = seqsOfSnapshot(value)
        snapshot = {
          cursor: value.cursor, hasMore: value.hasMore, records: (value.records ?? []).length,
          firstSeq: seqs[0] ?? null, lastSeq: seqs[seqs.length - 1] ?? null, headerVersion: value.header?.version,
        }
      } else if (value.type === 'event' && typeof value.event?.seq === 'number') eventSeqs.push(value.event.seq)
    } else if (frame.type === 'error') {
      errorFrame = { code: frame.error?.code, message: frame.error?.message }
    } else if (frame.type === 'end') {
      endAt = Date.now() - t0
    }
  })
  socket.on('close', (code, reason) => { closeInfo = { code, reason: String(reason ?? '').slice(0, 60) } })
  socket.on('error', error => { closeInfo = { error: String(error?.message ?? error).slice(0, 120) } })
  const deadline = t0 + ms
  while (Date.now() < deadline && !errorFrame && endAt === null) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const elapsed = Date.now() - t0
  try { socket.send(JSON.stringify({ type: 'cancel', streamId })) } catch {}
  try { socket.close() } catch {}
  const counts = {}
  for (const item of kinds) counts[item.kind] = (counts[item.kind] ?? 0) + 1
  return { counts, order: kinds.slice(0, 8).map(item => item.kind + '@' + item.at + 'ms'), eventSeqs, snapshot, errorFrame, endAt, closeInfo, elapsed }
}

async function libWatch({ sessionId, throughSeq, ms = 10_000, stopOnSnapshot = false }) {
  const counts = {}
  const eventSeqs = []
  const snapshot = [] 
  let thrown = null
  let endedAt = null
  const controller = new AbortController()
  const t0 = Date.now()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    for await (const frame of followSession({
      base: BASE, cookie: COOKIE, sessionId, maxMessages: MAX_MESSAGES,
      assistantStream: true, throughSeq, signal: controller.signal,
    })) {
      counts[frame.type] = (counts[frame.type] ?? 0) + 1
      if (frame.type === 'snapshot') {
        snapshot.push({
          cursor: frame.cursor, hasMore: frame.hasMore, records: (frame.records ?? []).length,
          seqs: seqsOfSnapshot(frame),
        })
        if (stopOnSnapshot) break
      } else if (frame.type === 'event' && typeof frame.event?.seq === 'number') {
        eventSeqs.push(frame.event.seq)
      }
    }
  } catch (error) {
    thrown = { name: error?.name, code: error?.code, message: String(error?.message ?? error) }
  } finally {
    clearTimeout(timer)
    endedAt = Date.now() - t0
    controller.abort()
  }
  return { counts, snapshot, eventSeqs, thrown, endedAt, ms }
}

// ---- 会话规模：snapshot 与 session/page 各给什么 ----
const pageOf = sessionId => rpc('session/page', { request: {
  address: { kind: 'session', sessionId }, maxMessages: 200,
} })

const summarizePage = page => {
  const records = (page?.records ?? []).map(record => record?.event ?? record)
  const seqs = records.map(event => event?.seq).filter(seq => typeof seq === 'number')
  return { keys: Object.keys(page ?? {}), records: records.length, hasMore: page?.hasMore, firstSeq: seqs[0] ?? null, lastSeq: seqs[seqs.length - 1] ?? null }
}

async function survey(limit) {
  const items = (await rpc('session/list', { _request: {} })).items ?? []
  say('session/list: ' + items.length + ' items on ' + BASE)
  for (const item of items.slice(0, limit)) {
    try {
      const page = await pageOf(item.sessionId)
      const info = summarizePage(page)
      say('  ' + item.sessionId + (item.running ? ' running' : '        ') + ' page=' + JSON.stringify(info))
    } catch (error) {
      say('  ' + item.sessionId + ' page failed: ' + String(error?.message ?? error).slice(0, 120))
    }
  }
}

// ---- A：三种 throughSeq ----
async function runA(sessionId) {
  const page = summarizePage(await pageOf(sessionId))
  say('A state  session=' + sessionId)
  say('A state  session/page: ' + JSON.stringify(page))
  try {
    const state = await rpc('session/state', { request: { sessionId } }) ?? {}
    say('A state  session/state: cursor=' + state.cursor + ' active=' + state.active + ' running=' + state.running + ' keys=' + JSON.stringify(Object.keys(state)))
  } catch (error) {
    say('A state  session/state failed: ' + String(error?.message ?? error).slice(0, 120))
  }

  // 1) null：现有路径，先跑它，后面两档的「已知 cursor」从这一档取。
  const raw1 = await rawWatch({ sessionId, throughSeq: null, ms: 10_000 })
  say('A1 raw  throughSeq=null        counts=' + JSON.stringify(raw1.counts) + ' order=' + JSON.stringify(raw1.order))
  say('A1 raw  snapshot=' + JSON.stringify(raw1.snapshot) + ' error=' + JSON.stringify(raw1.errorFrame) + ' endAt=' + raw1.endAt + ' elapsed=' + raw1.elapsed + 'ms')
  const lib1 = await libWatch({ sessionId, throughSeq: null, ms: 10_000 })
  say('A1 lib  counts=' + JSON.stringify(lib1.counts) + ' snapshots=' + JSON.stringify(lib1.snapshot.map(item => ({ cursor: item.cursor, hasMore: item.hasMore, records: item.records }))) + ' events=' + lib1.eventSeqs.length + ' thrown=' + JSON.stringify(lib1.thrown) + ' elapsed=' + lib1.endedAt + 'ms')

  const known = raw1.snapshot?.cursor ?? null
  const extremes = [1_000_000_000, typeof known === 'number' && known >= 0 ? known + 10_000_000 : 10_000_000]
  const labels = ['A2', 'A3']
  for (let index = 0; index < extremes.length; index += 1) {
    const throughSeq = extremes[index]
    const tag = labels[index]
    const raw = await rawWatch({ sessionId, throughSeq, ms: 10_000 })
    say(tag + ' raw  throughSeq=' + throughSeq + ' counts=' + JSON.stringify(raw.counts) + ' order=' + JSON.stringify(raw.order))
    say(tag + ' raw  snapshot=' + JSON.stringify(raw.snapshot) + ' error=' + JSON.stringify(raw.errorFrame) + ' endAt=' + raw.endAt + ' close=' + JSON.stringify(raw.closeInfo) + ' elapsed=' + raw.elapsed + 'ms')
    const lib = await libWatch({ sessionId, throughSeq, ms: 10_000 })
    say(tag + ' lib  counts=' + JSON.stringify(lib.counts) + ' snapshots=' + lib.snapshot.length + ' events=' + lib.eventSeqs.length + ' thrown=' + JSON.stringify(lib.thrown) + ' elapsed=' + lib.endedAt + 'ms')
  }
  return { page, raw1, lib1 }
}

// ---- B：普通 event 的 seq 当 throughSeq ----
async function runB(sessionId) {
  const first = await rawWatch({ sessionId, throughSeq: null, ms: 8000 })
  const seen = [...(first.snapshot ? [first.snapshot.firstSeq, first.snapshot.lastSeq].filter(value => typeof value === 'number') : []), ...first.eventSeqs]
  const all = new Set(seen)
  const last = seen.length > 0 ? Math.max(...all) : null
  say('B  base  plain follow: snapshot=' + JSON.stringify(first.snapshot) + ' liveEvents=' + first.eventSeqs.length + ' lastEventSeq=' + last)
  if (last === null) { say('B  base  no seq in this session — nothing to resume from'); return }

  const b1 = await rawWatch({ sessionId, throughSeq: last, ms: 6000 })
  const b1Overlap = b1.eventSeqs.filter(seq => all.has(seq))
  say('B1 throughSeq=last(' + last + ')  counts=' + JSON.stringify(b1.counts) + ' snapshot=' + JSON.stringify(b1.snapshot))
  say('B1 eventSeqs=' + JSON.stringify(b1.eventSeqs.slice(0, 12)) + ' (' + b1.eventSeqs.length + ' frames, min=' + (b1.eventSeqs[0] ?? null) + ') error=' + JSON.stringify(b1.errorFrame) + ' endAt=' + b1.endAt + ' elapsed=' + b1.elapsed + 'ms')
  say('B1 overlapsAlreadySeen=' + b1Overlap.length + ' — fromSnapshotRecords=' + (b1.snapshot ? 'yes(cursor ' + b1.snapshot.cursor + ', last ' + b1.snapshot.lastSeq + ')' : 'none'))

  const sorted = [...all].sort((a, b) => a - b)
  // 验「回放」得给一个窗口内部的 seq：有 live 事件时取倒数第 6 个，否则取窗口正中。
  const older = sorted.length > 6 ? sorted[sorted.length - 6] : Math.floor(((first.snapshot?.firstSeq ?? sorted[0]) + last) / 2)
  const b2 = await rawWatch({ sessionId, throughSeq: older, ms: 6000 })
  const expected = sorted.filter(seq => seq > older)
  const got = b2.eventSeqs
  say('B2 throughSeq=older(' + older + ')  counts=' + JSON.stringify(b2.counts) + ' snapshot=' + JSON.stringify(b2.snapshot))
  say('B2 eventSeqs=' + JSON.stringify(got.slice(0, 12)) + ' (' + got.length + ' frames, min=' + (got[0] ?? null) + ') error=' + JSON.stringify(b2.errorFrame) + ' endAt=' + b2.endAt + ' elapsed=' + b2.elapsed + 'ms')
  say('B2 expectedToReplay=' + JSON.stringify(expected) + ' got=' + JSON.stringify(got) + ' duplicates=' + JSON.stringify(got.filter(seq => got.indexOf(seq) !== got.lastIndexOf(seq))))
}

async function runC(sessionId, raw1) {
  const page = summarizePage(await pageOf(sessionId))
  const snap = raw1?.snapshot ?? null
  const live = raw1?.eventSeqs ?? []
  say('C  snapshot: cursor=' + (snap?.cursor ?? null) + ' records=' + (snap?.records ?? 0) + ' firstSeq=' + (snap?.firstSeq ?? null) + ' lastSeq=' + (snap?.lastSeq ?? null) + ' hasMore=' + (snap?.hasMore ?? null))
  say('C  live events after snapshot: ' + live.length + ' lastEventSeq=' + (live[live.length - 1] ?? null))
  say('C  session/page(latest 200): ' + JSON.stringify(page))
  say('C  gaps: cursor-lastSnapshotSeq=' + (typeof snap?.cursor === 'number' && typeof snap?.lastSeq === 'number' ? snap.cursor - snap.lastSeq : 'n/a') + ' pageLast-snapshotLast=' + (typeof page.lastSeq === 'number' && typeof snap?.lastSeq === 'number' ? page.lastSeq - snap.lastSeq : 'n/a'))
}

const argv = process.argv.slice(2)
const mode = argv[0] ?? 'survey'
const target = argv[1] ?? null
const startedAt = Date.now()
try {
  if (mode === 'survey') await survey(Number(argv[1] ?? 8))
  else if (mode === 'a') { if (!target) throw new Error('needs a sessionId'); await runA(target) }
  else if (mode === 'b') { if (!target) throw new Error('needs a sessionId'); await runB(target) }
  else if (mode === 'd') {
    if (!target) throw new Error('needs a sessionId')
    const value = argv[2] === undefined || argv[2] === 'null' ? null : Number(argv[2])
    const raw = await rawWatch({ sessionId: target, throughSeq: value, ms: Number(argv[3] ?? 4000) })
    say('D  throughSeq=' + value + ' counts=' + JSON.stringify(raw.counts) + ' snapshot=' + JSON.stringify(raw.snapshot) + ' error=' + JSON.stringify(raw.errorFrame) + ' endAt=' + raw.endAt + ' close=' + JSON.stringify(raw.closeInfo) + ' elapsed=' + raw.elapsed + 'ms')
  }
  else if (mode === 'c') { if (!target) throw new Error('needs a sessionId'); const raw = await rawWatch({ sessionId: target, throughSeq: null, ms: 4000 }); await runC(target, raw) }
  else if (mode === 'all') {
    if (!target) throw new Error('needs a sessionId')
    const a = await runA(target)
    await runC(target, a.raw1)
    await runB(target)
  } else throw new Error('unknown mode: ' + mode)
} catch (error) {
  say('FAILED ' + String(error?.message ?? error).slice(0, 200))
  process.exitCode = 1 
} finally {
  say('done in ' + (Date.now() - startedAt) + 'ms')
}
