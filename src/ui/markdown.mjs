// Minimal Markdown for assistant prose: fenced code, headings, list markers.
// Anything unrecognised is emitted verbatim — this is not a full parser.

const FENCE = /^\s*\u0060{3,}\s*([A-Za-z0-9_+-]*)\s*$/
const HEADING = /^(#{1,6})\s+(.*)$/
const BULLET = /^(\s*)([-*+])\s+(.*)$/
const ORDERED = /^(\s*)(\d+[.)])\s+(.*)$/

/**
 * @param text one assistant text block
 * @returns {line: string, kind: 'text'|'code'|'heading'|'list'}[] 
 */
export function markdownLines(text) {
  const out = []
  let fenced = false
  // Remember what the opening fence was labelled with so the closing marker
  // matches it instead of falling back to a generic "code".
  let fenceLabel = ''
  for (const raw of String(text ?? '').split('\n')) {
    const fence = raw.match(FENCE)
    if (fence) {
      if (!fenced) fenceLabel = fence[1] || 'code'
      out.push({ line: '\u2500\u2500 ' + fenceLabel + ' \u2500\u2500', kind: 'code' })
      fenced = !fenced
      continue
    }
    if (fenced) { out.push({ line: raw, kind: 'code' }); continue }
    const heading = raw.match(HEADING)
    if (heading) { out.push({ line: heading[2], kind: 'heading' }); continue }
    const bullet = raw.match(BULLET)
    if (bullet) { out.push({ line: bullet[1] + '\u2022 ' + bullet[3], kind: 'list' }); continue }
    const ordered = raw.match(ORDERED)
    if (ordered) { out.push({ line: ordered[1] + ordered[2] + ' ' + ordered[3], kind: 'list' }); continue }
    out.push({ line: raw, kind: 'text' })
  }
  return out
}