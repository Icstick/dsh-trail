// The lighting-up half of the session index: splitting a text around a match and
// wrapping it in SGR. The list itself (normalize / filter / sort / group) lives
// in session/session-index.mjs, where the core library can reach it without
// dragging the renderer in.
import { segmentGraphemes } from './width.mjs'

export {
  cleanInline,
  normalizeSession,
  SUBAGENT_ORIGIN,
  buildSessionIndex,
  filterSessions,
  sortSessions,
  UNKNOWN_WORKSPACE,
  groupByWorkspace,
} from '../session/session-index.mjs'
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