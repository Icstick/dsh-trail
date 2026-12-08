// One shape for a Session row, whoever is drawing it.
//
// Three surfaces used to answer "which Sessions are there, in what order" on
// their own: the resume picker, the /sessions panel, and the Home split-screen
// chooser. They disagreed about which fields a query matches, about the sort,
// and about how many rows are worth showing. The rules live here instead:
// normalize once, drop the archived and the subagent Sessions once, then filter,
// sort and group the same way everywhere.
//
// Pure functions only -- no RPC, no filesystem, no terminal state. Callers keep
// their own layout; this module stops at the list.
//
// The match-highlighting half (splitMatch / paintMatch) needs grapheme widths and
// stays in ui/session-index.mjs, which re-exports everything below.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { shortCwd } from '../render/text.mjs'
/** Strip terminal control sequences and fold every whitespace run into one space. */
export const cleanInline = (value, fallback = '') =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ').trim() || fallback

const TITLE_FALLBACK = '(untitled)'

// A title arrives either as a plain string (already normalized) or under the
// Host's projections blob; both shapes can nest a {title} / {text} object.
const titleText = raw => {
  const candidates = [raw?.title, raw?.projections?.values?.title, raw?.projections?.title]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate
    if (candidate && typeof candidate === 'object') {
      const inner = candidate.title ?? candidate.text
      if (typeof inner === 'string' && inner.trim() !== '') return inner
    }
  }
  return ''
}

const idText = raw => {
  const sessionId = raw?.sessionId
  if (typeof sessionId === 'string' && sessionId.trim() !== '') return sessionId
  return raw?.id
}

// Epoch milliseconds, or 0. A missing / non-numeric stamp must not throw and
// must not win a "most recent" sort by being NaN.
const toUpdatedAt = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

/**
 * Coerce one session row into `{ id, title, cwd, updatedAt, running, origin?,
 * parentSessionId? }`.
 * Accepts the Host's raw row (sessionId / projections.values.title) and the
 * shape attach.mjs already normalized. Text fields are terminal-safe.
 *
 * `origin` and `parentSessionId` are only carried when the row has them, and
 * default to undefined -- the Host stamps `origin: 'subagent'` on the Sessions
 * it spawned itself, which is what the default view filters out.
 */
export function normalizeSession(raw) {
  const item = raw && typeof raw === 'object' ? raw : {}
  const entry = {
    id: cleanInline(idText(item)),
    title: cleanInline(titleText(item), TITLE_FALLBACK),
    cwd: cleanInline(item.cwd ?? ''),
    updatedAt: toUpdatedAt(item.updatedAt),
    running: Boolean(item.running),
  }
  const origin = cleanInline(item.origin ?? '')
  if (origin !== '') entry.origin = origin
  const parentSessionId = cleanInline(item.parentSessionId ?? '')
  if (parentSessionId !== '') entry.parentSessionId = parentSessionId
  return entry
}

const archivedIdsOf = archived => {
  if (archived instanceof Set) return archived
  if (!archived) return new Set()
  try {
    return new Set(archived)
  } catch {
    return new Set()
  }
}

/** The Host's own marker for "this Session was spawned by a subagent". */
export const SUBAGENT_ORIGIN = 'subagent'

const isSubagent = entry => entry?.origin === SUBAGENT_ORIGIN

/**
 * Normalize a Host session list and drop the archived Sessions -- and, unless
 * `includeSubagents` is set, the subagent Sessions the Host lists next to the
 * real ones (61% of the rows on a busy Host).
 *
 * `total` counts what came in (unchanged by either filter); `hidden` is what
 * the archive filter took away; `hiddenSubagents` is what the subagent filter
 * took away. Every input row lands in exactly one bucket, so
 * `entries.length + hidden + hiddenSubagents === total`.
 * `entries` keeps the input order (sort separately).
 */
export function buildSessionIndex(rawItems, options) {
  const { archived = null, includeSubagents = false } = options && typeof options === 'object' ? options : {}
  const list = Array.isArray(rawItems) ? rawItems : []
  const archivedIds = archivedIdsOf(archived)
  const entries = []
  let hidden = 0
  let hiddenSubagents = 0
  for (const raw of list) {
    const entry = normalizeSession(raw)
    // The archived set is keyed by the Host's own id; match the cleaned one too
    // so an id carrying control characters still filters.
    if (archivedIds.has(raw?.sessionId) || (entry.id !== '' && archivedIds.has(entry.id))) {
      hidden += 1
      continue
    }
    // Archive first, so a row hidden by both is counted once.
    if (!includeSubagents && isSubagent(entry)) {
      hiddenSubagents += 1
      continue
    }
    entries.push(entry)
  }
  return { entries, total: list.length, hidden, hiddenSubagents }
}

const FIELD_RANK = { title: 0, cwd: 1, id: 2 }

// The panels print shortCwd (the last two segments) but match the whole path:
// "projects/dsh-trail/src" displays as "dsh-trail/src", and typing "projects"
// still finds it. Separators are folded so the displayed form ("a/b") also hits
// a Windows path ("D:\a\b") -- same key, both spellings.
const foldPath = value => String(value ?? '').replace(/\\/gu, '/').toLowerCase()

const fieldOf = (entry, needle, foldedNeedle) => {
  if (String(entry?.title ?? '').toLowerCase().includes(needle)) return 'title'
  if (foldPath(entry?.cwd).includes(foldedNeedle)) return 'cwd'
  if (String(entry?.id ?? '').toLowerCase().includes(needle)) return 'id'
  return null
}

/**
 * Filter by one query. An empty query matches everything.
 *
 * A query that hits the title outranks one that only hits the workspace path,
 * which outranks one that only hits the id -- so searching "trail" lists the
 * Session called "trail" above the Sessions that merely live in .../dsh-trail.
 * Inside one rank, most recently updated first.
 *
 * `hits` is id -> 'title' | 'cwd' | 'id': the field the row matched on. A title
 * hit also says the title can be lit up -- see `splitMatch` / `paintMatch`
 * below; a cwd or id hit only decides the order.
 */
export function filterSessions(entries, query) {
  const list = Array.isArray(entries) ? entries : []
  // Titles are folded to single spaces by cleanInline, so the query has to be
  // folded the same way. Without this a doubled space typed (or pasted) into the
  // picker can never match a title that reads with one -- the same words give
  // '0/0 items' in the picker and a hit in /sessions.
  const needle = String(query ?? '').trim().toLowerCase().replace(/\s+/gu, ' ')
  const byRecent = (left, right) => toUpdatedAt(right?.updatedAt) - toUpdatedAt(left?.updatedAt)
  // An empty query is one rank that holds everything, so it still runs through
  // the same 'most recent first' rule. Returning the Host's order instead made
  // the default view depend on however session/list happened to be ordered.
  if (needle === '') return { matched: list.slice().sort(byRecent), hits: new Map() }
  const foldedNeedle = needle.replace(/\\/gu, '/')
  const buckets = [[], [], []]
  const hits = new Map()
  for (const entry of list) {
    const field = fieldOf(entry, needle, foldedNeedle)
    if (!field) continue
    hits.set(entry?.id ?? '', field)
    buckets[FIELD_RANK[field]].push(entry)
  }
  const matched = []
  for (const bucket of buckets) {
    bucket.sort(byRecent)
    for (const entry of bucket) matched.push(entry)
  }
  return { matched, hits }
}
export function sortSessions(entries, mode = 'recent') {
  const list = Array.isArray(entries) ? entries.slice() : []
  const byRecent = (left, right) => toUpdatedAt(right?.updatedAt) - toUpdatedAt(left?.updatedAt)
  if (mode === 'cwd') {
    return list.sort((left, right) =>
      String(left?.cwd ?? '').localeCompare(String(right?.cwd ?? '')) || byRecent(left, right))
  }
  return list.sort(byRecent)
}

/** Rows the Host has no workspace path for still need a group to land in. */
export const UNKNOWN_WORKSPACE = '(未知工作区)'

/**
 * Split normalized rows into workspace groups.
 *
 * Returns `[{ cwd, label, entries }]`:
 * - `cwd` is the full path ('' rows share one `(未知工作区)` group),
 * - `label` is what a heading prints (`shortCwd`, or the unknown marker),
 * - `entries` keeps the order it was given.
 *
 * The caller ranks the rows before calling (title hits first, then cwd, then
 * id, recency inside each rank). Grouping must not re-sort them: a group sits
 * where its best-ranked row sits. Re-sorting here used to drop a title hit
 * below a cwd hit from a newer workspace -- the opposite of what the filter
 * promises.
 */
export function groupByWorkspace(entries) {
  const list = Array.isArray(entries) ? entries : []
  const groups = new Map()
  for (const entry of list) {
    const cwd = String(entry?.cwd ?? '').trim()
    const key = cwd === '' ? UNKNOWN_WORKSPACE : cwd
    let group = groups.get(key)
    if (!group) {
      group = { cwd: key, label: key === UNKNOWN_WORKSPACE ? UNKNOWN_WORKSPACE : shortCwd(key), entries: [] }
      groups.set(key, group)
    }
    group.entries.push(entry)
  }
  return [...groups.values()]
}
