import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { cachePath, scanCacheAsync } from '../cache.mjs'
import { eventText } from '../render/text.mjs'
import { cleanInline } from '../render/text-utils.mjs'

const LIMIT = 100

function isMessage(event) {
  return Number.isSafeInteger(event?.seq)
    && (event.type === 'user/message' || event.type === 'assistant/message')
}

export function messageHit(event, needle) {
  if (!isMessage(event)) return null
  const text = cleanInline(eventText(event, { tier: 'archive' }))
  const at = text.toLowerCase().indexOf(needle)
  if (at < 0) return null
  const start = Math.max(0, at - 12)
  const snippet = (start ? '…' : '') + text.slice(start, start + 100)
  return { seq: event.seq, unitId: 'e' + event.seq, snippet, user: event.type === 'user/message' }
}

// Only look up sessions the selected Host lists or the user already opened.
// Match replay's last-snapshot boundary without keeping whole journals in RAM.
export async function searchHistory({ cacheRoot, entries, panes, query, signal }) {
  signal?.throwIfAborted()
  const needle = cleanInline(query).toLowerCase()
  const hits = []
  let scanned = 0
  let partial = false
  let limited = false
  const files = new Set()
  if (cacheRoot) {
    try {
      for (const entry of await readdir(cacheRoot, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.ndjson')) files.add(entry.name)
      }
    } catch (error) {
      if (error.code !== 'ENOENT') partial = true
    }
  }
  const sources = new Map()
  for (const pane of panes) {
    if (pane.sessionId && pane.state) sources.set(pane.sessionId, { title: pane.title, events: pane.state.events })
  }
  for (const { id, title } of entries) {
    if (id && !sources.has(id)) sources.set(id, { title })
  }
  for (const [id, source] of sources) {
    signal?.throwIfAborted()
    const matches = new Map()
    let available = false
    let overflow = false
    const collect = event => {
      if (!isMessage(event)) return
      available = true
      const hit = messageHit(event, needle)
      if (!hit) return
      matches.set(hit.seq, hit)
      if (matches.size > LIMIT) {
        overflow = true
        matches.delete(matches.keys().next().value)
      }
    }
    const file = cacheRoot && cachePath(cacheRoot, id)
    if (file && files.has(path.basename(file))) {
      let valid = /^[A-Za-z0-9._-]+$/u.test(id)
      try {
        const { bad } = await scanCacheAsync(file, ({ frame }) => {
          if (frame.type === 'snapshot') {
            matches.clear()
            available = overflow = false
            valid = frame.header?.id != null ? frame.header.id === id : valid
            if (!valid || !Array.isArray(frame.records)) { partial = true; return }
            for (const record of frame.records) collect(record?.event ?? record)
          } else if (valid && frame.type === 'event') collect(frame.event)
        }, signal)
        if (bad) partial = true
      } catch {
        signal?.throwIfAborted()
        partial = true
      }
    }
    for (const event of source.events ?? []) {
      matches.delete(event?.seq)
      collect(event)
    }
    if (available) scanned++
    if (overflow || hits.length + matches.size > LIMIT) limited = true
    for (const hit of [...matches.values()].sort((a, b) => b.seq - a.seq)) {
      if (hits.length >= LIMIT) break
      hits.push({ ...hit, id, title: source.title || id })
    }
  }
  return { hits, scanned, total: sources.size, partial, limited }
}
