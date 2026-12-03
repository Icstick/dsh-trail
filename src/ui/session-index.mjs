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

import { stripTerminalControls } from '../render/sanitize.mjs'
import { shortCwd } from '../render/text.mjs'
import { segmentGraphemes } from './width.mjs'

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

// Grapheme clusters with the code-unit span each one occupies.
const graphemeCellsOf = text => {
  const cells = []
  let at = 0
  for (const seg of segmentGraphemes(text)) {
    cells.push({ start: at, end: at + seg.length, seg })
    at += seg.length
  }
  return cells
}

// Widen [start, end) until neither edge cuts a grapheme cluster. Half a cluster
// still draws as one cell, so slicing one would move the colour boundary without
// moving the text -- a base plus its combining mark is the common case.
const snapToClusters = (text, at, end) => {
  const cells = graphemeCellsOf(text)
  let first = -1
  let last = -1
  for (let i = 0; i < cells.length; i += 1) {
    if (cells[i].start <= at && at < cells[i].end) first = i
    if (cells[i].start < end && end <= cells[i].end) last = i
  }
  if (first === -1 || last < first) return null
  return [cells[first].start, cells[last].end]
}

// Fallback for case folding that changes length ('İ' folds into two code units):
// the index found in the folded string no longer indexes the original, so fold
// cluster by cluster and map the hit back through the cluster table.
const spanByClusters = (cells, lowerNeedle) => {
  const folded = []
  const foldedAt = []
  let low = 0
  for (const cell of cells) {
    const lowered = cell.seg.toLowerCase()
    foldedAt.push(low)
    folded.push(lowered)
    low += lowered.length
  }
  const at = folded.join('').indexOf(lowerNeedle)
  if (at === -1) return null
  const end = at + lowerNeedle.length
  let first = 0
  let last = 0
  for (let i = 0; i < foldedAt.length; i += 1) {
    if (foldedAt[i] <= at) first = i
    if (foldedAt[i] < end) last = i
  }
  return [cells[first].start, cells[last].end]
}

const matchSpan = (text, needle) => {
  const lowerText = text.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  // The usual case: folding kept every code unit, so an index into the folded
  // string is an index into the original too.
  if (lowerText.length === text.length && lowerNeedle.length === needle.length) {
    const at = lowerText.indexOf(lowerNeedle)
    return at === -1 ? null : snapToClusters(text, at, at + lowerNeedle.length)
  }
  const cells = graphemeCellsOf(text)
  return cells.length > 0 ? spanByClusters(cells, lowerNeedle) : null
}

/**
 * Split `text` around the first case-insensitive occurrence of `needle`.
 *
 * `[before, match, after]` -- the three pieces concatenated give `text` back,
 * character for character. Case-insensitive the same way `filterSessions`
 * matches titles (callers pass the trimmed query, as that filter trims), and the
 * match keeps the text's own casing. A blank needle or no hit gives
 * `[text, '', '']`.
 *
 * The span is widened to whole grapheme clusters, so it can never split a
 * surrogate pair or leave a combining mark on the wrong side of the boundary.
 * That is what lets a caller wrap `match` in SGR without changing the width.
 */
export function splitMatch(text, needle) {
  const source = String(text ?? '')
  const raw = String(needle ?? '')
  if (source === '' || raw === '') return [source, '', '']
  const span = matchSpan(source, raw)
  if (!span) return [source, '', '']
  return [source.slice(0, span[0]), source.slice(span[0], span[1]), source.slice(span[1])]
}

/**
 * `text` with its first match of `needle` wrapped in `sgr`.
 *
 * `restore` is what goes after the match: a plain reset for an ordinary row,
 * or the row's own style when it is drawn on a selected background (a bare reset
 * there would drop that background for the rest of the row). SGR carries no
 * cells, so `visibleWidth` is unchanged and `stripAnsi` gives the input back.
 * No match, or no `sgr`, returns `text` untouched.
 */
export function paintMatch(text, needle, sgr, restore = '\x1b[0m') {
  const source = String(text ?? '')
  if (!sgr) return source
  const [before, match, after] = splitMatch(source, needle)
  if (match === '') return source
  return before + sgr + match + restore + after
}

/**
 * Order a list of normalized rows.
 * - 'recent' (default): updatedAt descending.
 * - 'cwd': workspace path first, then updatedAt descending -- rows that share a
 *   directory stay together, which is how two Sessions with the same title get
 *   told apart.
 * Both are stable: equal keys keep the order they came in.
 */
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
