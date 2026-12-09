// Lightweight optional syntax highlighter for fenced code blocks.
// Strictly zero character mutation: stripAnsi(result.line) === String(line ?? '').
import { hasChromaticSgr } from './ansi.mjs'

const LANG_MAP = {
  js: 'js', javascript: 'js', mjs: 'js', cjs: 'js',
  ts: 'ts', typescript: 'ts',
  py: 'py', python: 'py',
  sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh',
  json: 'json',
  toml: 'toml',
  sql: 'sql',
  rust: 'rust', rs: 'rust',
  go: 'go', golang: 'go',
  c: 'c', h: 'c',
  cpp: 'cpp', cxx: 'cpp', cc: 'cpp', hpp: 'cpp',
  zig: 'zig',
  yaml: 'yaml', yml: 'yaml',
  css: 'css',
  html: 'html', htm: 'html',
  md: 'md', markdown: 'md',
}

export const SUPPORTED_LANGUAGES = new Set(Object.keys(LANG_MAP))

const KEYWORDS = {
  js: new Set('async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield'.split(' ')),
  ts: new Set('abstract as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function if implements import in instanceof interface keyof let namespace never new null of private protected public readonly return satisfies static super switch this throw true try type typeof undefined unknown var void while with yield'.split(' ')),
  py: new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' ')),
  sh: new Set('case do done elif else esac fi for function if in local return select then time until while true false'.split(' ')),
  json: new Set(['true', 'false', 'null']),
  toml: new Set(['true', 'false']),
  sql: new Set('ALL AND AS ASC BETWEEN BY CASE CREATE DELETE DESC DISTINCT DROP ELSE END EXISTS FROM FULL GROUP HAVING IN INNER INSERT INTO IS JOIN LEFT LIKE LIMIT NOT NULL ON OR ORDER OUTER RIGHT SELECT SET TABLE THEN UNION UPDATE VALUES WHEN WHERE'.split(' ')),
  rust: new Set('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'.split(' ')),
  go: new Set('break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var'.split(' ')),
  c: new Set('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while'.split(' ')),
  cpp: new Set('alignas auto bool break case catch char class const constexpr continue default delete do double else enum explicit export extern false float for friend goto if inline int long namespace new noexcept nullptr operator private protected public register return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while'.split(' ')),
  zig: new Set('align allowzero and anyframe anytype asm async await break catch comptime const continue defer else enum error export extern false fn for if inline noalias nosuspend null opaque or orelse packed pub return struct suspend switch test threadlocal true try undefined union unreachable usingnamespace var volatile while'.split(' ')),
  yaml: new Set('true false null yes no on off'.split(' ')),
  css: new Set([]),
  html: new Set([]),
  md: new Set([]),
}

const NUMBER_RE = /(?:0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)/y
const IDENT_RE = /[A-Za-z_][A-Za-z0-9_]*/y
const RUST_CHAR_RE = /'(?:\\.|[^'\\])'/y
const BOUNDARY_CHAR_RE = /[A-Za-z0-9_$]/
const NUM_TRAIL_RE = /[A-Za-z_$]/
const C_COMMENT_LANGS = new Set(['js', 'ts', 'sql', 'rust', 'go', 'c', 'cpp', 'zig', 'css'])
const HASH_COMMENT_LANGS = new Set(['py', 'sh', 'toml', 'yaml'])
const TRIPLE_STR_LANGS = new Set(['py', 'toml'])
const BACKTICK_STR_LANGS = new Set(['js', 'ts', 'go'])

const matchSticky = (re, str, pos) => {
  re.lastIndex = pos
  return re.exec(str)
}

const normalizeState = state => (state && typeof state === 'object'
  ? { inBlockComment: state.inBlockComment ?? null, stringQuote: state.stringQuote ?? null }
  : { inBlockComment: null, stringQuote: null })

const scanString = (raw, start, quote, noEscape) => {
  let j = start
  while (j < raw.length) {
    if (!noEscape && raw[j] === '\\') { j += 2; continue }
    if (raw.startsWith(quote, j)) return { end: j + quote.length, closed: true }
    j += 1
  }
  return { end: raw.length, closed: false }
}

export function highlightCodeLine(line, lang, palette, { enabled = true, state = null } = {}) {
  const raw = String(line ?? '')
  const nextState = normalizeState(state)
  const key = LANG_MAP[String(lang ?? '').trim().toLowerCase()]
  const reset = palette?.reset || ''
  if (!enabled || !palette || !reset || !key) return { line: raw, state: nextState }

  const comment = palette.systemMuted || palette.reasoning || palette.dim || ''
  const strCol = palette.success || palette.inlineCode || palette.tool || ''
  const numCol = palette.warning || palette.job || palette.inlineCode || ''
  const kwCol = palette.accent || palette.codeHeader || palette.bold || ''
  const base = (palette.codeSurface || '') + (palette.codeText || '')
  if (!hasChromaticSgr(comment, { fgOnly: true })
    && !hasChromaticSgr(strCol, { fgOnly: true })
    && !hasChromaticSgr(numCol, { fgOnly: true })
    && !hasChromaticSgr(kwCol, { fgOnly: true })) {
    return { line: raw, state: nextState }
  }

  const wrap = (tok, col) => (col ? col + tok + reset + base : tok)
  const kws = KEYWORDS[key]
  let out = ''
  let i = 0

  while (i < raw.length) {
    if (nextState.inBlockComment) {
      const end = raw.indexOf('*/', i)
      const slice = end === -1 ? raw.slice(i) : raw.slice(i, end + 2)
      out += wrap(slice, comment)
      if (end !== -1) nextState.inBlockComment = null
      i = end === -1 ? raw.length : end + 2
      continue
    }

    if (nextState.stringQuote) {
      const q = nextState.stringQuote
      const { end, closed } = scanString(raw, i, q, key === 'go' && q === '`')
      out += wrap(raw.slice(i, end), strCol)
      if (closed) nextState.stringQuote = null
      i = end
      continue
    }

    if (C_COMMENT_LANGS.has(key) && raw.startsWith('/*', i)) {
      const end = raw.indexOf('*/', i + 2)
      const slice = end === -1 ? raw.slice(i) : raw.slice(i, end + 2)
      out += wrap(slice, comment)
      if (end === -1) nextState.inBlockComment = '/*'
      i = end === -1 ? raw.length : end + 2
      continue
    }

    const lineComment = ((key === 'js' || key === 'ts' || key === 'rust' || key === 'go' || key === 'c' || key === 'cpp' || key === 'zig') && raw.startsWith('//', i))
      || (key === 'sql' && raw.startsWith('--', i))
      || (HASH_COMMENT_LANGS.has(key) && raw[i] === '#')
    if (lineComment) {
      out += wrap(raw.slice(i), comment)
      break
    }

    if (TRIPLE_STR_LANGS.has(key) && (raw.startsWith('"""', i) || raw.startsWith("'''", i))) {
      const q = raw.slice(i, i + 3)
      const { end, closed } = scanString(raw, i + 3, q, false)
      out += wrap(raw.slice(i, end), strCol)
      if (!closed) nextState.stringQuote = q
      i = end
      continue
    }

    const ch = raw[i]
    const isQuote = ch === '"'
      || (ch === "'" && key !== 'json' && (key !== 'rust' || Boolean(matchSticky(RUST_CHAR_RE, raw, i))))
      || (ch === '`' && BACKTICK_STR_LANGS.has(key))

    if (isQuote) {
      const { end, closed } = scanString(raw, i + 1, ch, key === 'go' && ch === '`')
      out += wrap(raw.slice(i, end), strCol)
      if (!closed && ch === '`') nextState.stringQuote = '`'
      i = end
      continue
    }

    const atBoundary = i === 0 || !BOUNDARY_CHAR_RE.test(raw[i - 1])
    if (atBoundary) {
      const code = ch.charCodeAt(0)
      if (code >= 0x30 && code <= 0x39) {
        const numMatch = matchSticky(NUMBER_RE, raw, i)
        if (numMatch && !NUM_TRAIL_RE.test(raw[i + numMatch[0].length] ?? '')) {
          out += wrap(numMatch[0], numCol)
          i += numMatch[0].length
          continue
        }
      } else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f) {
        const idMatch = matchSticky(IDENT_RE, raw, i)
        if (idMatch) {
          const word = idMatch[0]
          const lookup = key === 'sql' ? word.toUpperCase() : word
          out += kws.has(lookup) ? wrap(word, kwCol) : word
          i += word.length
          continue
        }
      }
    }

    out += ch
    i += 1
  }

  return { line: out, state: nextState }
}
