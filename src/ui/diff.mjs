// Diff blocks: a fenced `diff` should read like a diff, not like code.
//
// Two levels of signal. The line marker (+/-/@@) decides the colour, and when a
// removed line is followed by an added one the changed middle of both is
// emphasised — that is what makes a one-token edit visible at a glance instead of
// making the reader compare two nearly identical lines.
//
// Like syntax.mjs this is strictly zero-mutation: stripAnsi(line) === the input.

export const DIFF_LANGUAGES = Object.freeze(['diff', 'patch', 'udiff'])

export const isDiffLanguage = lang =>
  DIFF_LANGUAGES.includes(String(lang ?? '').trim().toLowerCase())

const kindOf = line => {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('\\')) return 'meta'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

const isLowSurrogate = code => code >= 0xdc00 && code <= 0xdfff

/**
 * Where two strings start and stop agreeing. `start` counts characters shared at
 * the front; `endA`/`endB` are the exclusive ends of the differing run.
 */
export function changedSpan(a, b) {
  const left = String(a ?? '')
  const right = String(b ?? '')
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1
  if (start > 0 && (isLowSurrogate(left.charCodeAt(start)) || isLowSurrogate(right.charCodeAt(start)))) {
    start -= 1
  }
  let endA = left.length
  let endB = right.length
  while (endA > start && endB > start && left[endA - 1] === right[endB - 1]) {
    endA -= 1
    endB -= 1
  }
  if (
    (endA < left.length && isLowSurrogate(left.charCodeAt(endA)))
    || (endB < right.length && isLowSurrogate(right.charCodeAt(endB)))
  ) {
    endA = Math.min(left.length, endA + 1)
    endB = Math.min(right.length, endB + 1)
  }
  return { startA: start, endA, startB: start, endB }
}

const renderOne = (raw, kind, palette, { emphasis = null, codeBlockPrefix = true } = {}) => {
  const pal = palette || {}
  const reset = pal.reset || ''
  const codeCol = reset ? (pal.codeText || '') : ''
  const color = kind === 'add' ? (pal.success || codeCol)
    : kind === 'del' ? (pal.error || codeCol)
      : kind === 'meta' ? (pal.codeHeader || pal.systemMuted || codeCol)
        : kind === 'hunk' ? (pal.systemMuted || pal.accent || codeCol)
          : codeCol
  if (!reset) return (codeBlockPrefix !== false ? '\u258e ' : '') + raw

  const surface = pal.codeSurface || ''
  const gutter = pal.codeGutter || ''
  const bold = pal.bold || ''
  let body = raw
  if (emphasis && (kind === 'add' || kind === 'del')) {
    const [start, end] = emphasis
    if (end > start) {
      body = raw.slice(0, start)
        + (bold ? bold + color + raw.slice(start, end) + reset + surface + color : raw.slice(start, end))
        + raw.slice(end)
    }
  }
  const prefix = codeBlockPrefix !== false
    ? (gutter ? gutter + '\u258e' + reset + surface + color + ' ' : color + '\u258e ')
    : ''
  return surface + prefix + body + reset
}

/**
 * Render a whole fenced diff.
 * @returns {{line: string, kind: 'code', meta: object}[]}
 */
export function renderDiffBlock(lines, options = {}) {
  const palette = options.palette ?? null
  const rows = (Array.isArray(lines) ? lines : []).map(raw => ({
    raw: String(raw ?? ''),
    kind: kindOf(String(raw ?? '')),
    emphasis: null,
  }))

  // Pair each run of removals with the run of additions that follows it.
  let index = 0
  while (index < rows.length) {
    if (rows[index].kind !== 'del') { index += 1; continue }
    let delEnd = index
    while (delEnd < rows.length && rows[delEnd].kind === 'del') delEnd += 1
    let addEnd = delEnd
    while (addEnd < rows.length && rows[addEnd].kind === 'add') addEnd += 1
    const pairs = Math.min(delEnd - index, addEnd - delEnd)
    for (let k = 0; k < pairs; k += 1) {
      const removed = rows[index + k]
      const added = rows[delEnd + k]
      const span = changedSpan(removed.raw.slice(1), added.raw.slice(1))
      removed.emphasis = [span.startA + 1, span.endA + 1]
      added.emphasis = [span.startB + 1, span.endB + 1]
    }
    index = Math.max(addEnd, delEnd)
  }

  return rows.map(row => ({
    line: renderOne(row.raw, row.kind, palette, {
      emphasis: row.emphasis,
      codeBlockPrefix: options.codeBlockPrefix,
    }),
    kind: 'code',
    meta: { lang: 'diff', blockIndex: options.blockIndex },
  }))
}
