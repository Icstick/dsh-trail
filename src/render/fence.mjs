// Fenced-code-block detection, shared by the terminal renderer, the HTML
// exporter and the code-block copier.
//
// These three used to carry their own copy of the same two regular expressions.
// They agreed by luck: the copier decided a block had ended at the same line the
// renderer did, and a change to one would have made `/copy code` return a block
// the screen never showed. One parser, one answer.

const FENCE_OPEN_RE = /^\s*(\u0060{3,}|~{3,})(.*)$/

// A closing fence is the same character, at least as many of it, and nothing
// else on the line. Built once per (char, len) pair because the renderer asks
// this question for every line inside a block.
const closeCache = new Map()

function fenceCloseRe(char, len) {
  const key = char + String(len)
  let re = closeCache.get(key)
  if (!re) {
    re = new RegExp('^\\s*' + char + '{' + len + ',}\\s*$')
    closeCache.set(key, re)
  }
  return re
}

/**
 * Parse an opening fence line.
 *
 * Returns `{ char, len, lang }`, or null when the line does not open a fence.
 * `lang` is the first token of the info string (`js` in ```js title="x"`), or
 * an empty string when there is none. A backtick fence whose info string
 * contains a backtick is not a fence — CommonMark says so, and more to the point
 * the renderer and the copier have to agree on it.
 */
export function parseFenceOpen(line) {
  const m = String(line ?? '').match(FENCE_OPEN_RE)
  if (!m) return null
  if (m[1][0] === '\u0060' && m[2].includes('\u0060')) return null
  const langMatch = m[2].trim().match(/^([^\s\u0060~]+)/u)
  return { char: m[1][0], len: m[1].length, lang: langMatch ? langMatch[1] : '' }
}

/** True when `line` closes a fence opened with `char` repeated `len` times. */
export function isFenceClose(line, char, len) {
  if (!char || !len) return false
  return fenceCloseRe(char, len).test(String(line ?? ''))
}