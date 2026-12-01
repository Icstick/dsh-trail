// Key bindings as a table: action -> key spec. The rest of the UI asks
// "what does this key do in this context?" instead of matching key strings.
//
// Specs are canonical text ('ctrl+b', 'shift+enter', 'pgup'); parsing turns them
// into the byte sequence the terminal actually sends.

const PLATFORM = process.platform
export const MODIFIER_LABELS = PLATFORM === 'darwin'
  ? { ctrl: '\u2303', shift: '\u21e7', alt: '\u2325', meta: '\u2318' }
  : { ctrl: 'ctrl', shift: 'shift', alt: 'alt', meta: 'super' }

const GRAPHEME_SEGMENTER = new Intl.Segmenter('und', { granularity: 'grapheme' })
const KEY_ESCAPE_RE = /\x1b\[200~|\x1b\[201~|\x1b\[<[0-9;]+[Mm]|\x1b\[[0-9:;<=>?]*[ -/]*[@-~]|\x1bO[A-Za-z]|\x1b[^\x1b]|\x1b/gu

const KEY_ALIASES = new Map([
  ['\u001bOA', '\u001b[A'],
  ['\u001bOB', '\u001b[B'],
  ['\u001bOC', '\u001b[C'],
  ['\u001bOD', '\u001b[D'],
  ['\u001bOH', '\u001b[H'],
  ['\u001b[1~', '\u001b[H'],
  ['\u001b[7~', '\u001b[H'],
  ['\u001bOF', '\u001b[F'],
  ['\u001b[4~', '\u001b[F'],
  ['\u001b[8~', '\u001b[F'],
])

const NAMED = {
  enter: '\r',
  tab: '\t',
  escape: '\u001b',
  backspace: '\u007f',
  space: ' ',
  up: '\u001b[A',
  down: '\u001b[B',
  right: '\u001b[C',
  left: '\u001b[D',
  delete: '\u001b[3~',
  home: '\u001b[H',
  end: '\u001b[F',
  pgup: '\u001b[5~',
  pgdn: '\u001b[6~',
  f3: '\u001bOR',
  'shift+f3': '\u001b[1;2R',
  'shift+enter': '\u001b[13;2u',
}

const CTRL = Object.fromEntries(
  'abcdefghijklmnopqrstuvwxyz'.split('').map((letter, index) => ['ctrl+' + letter, String.fromCharCode(index + 1)]),
)

/** Normalize SS3/VT terminal variants (e.g. \x1bOA, \x1b[1~) to standard CSI sequences. */
export function normalizeKey(key) {
  if (typeof key !== 'string') return ''
  return KEY_ALIASES.get(key) ?? key
}

/** Synchronously split a stdin chunk into escape sequences and grapheme tokens. */
export function tokenizeKeys(chunk) {
  if (chunk === null || chunk === undefined) return []
  const str = Buffer.isBuffer(chunk)
    ? chunk.toString('utf8')
    : (typeof chunk === 'string' ? chunk : String(chunk))
  if (str.length === 0) return []

  const tokens = []
  const pushPlain = run => {
    if (!run) return
    for (const { segment } of GRAPHEME_SEGMENTER.segment(run)) {
      tokens.push(segment === '\r\n' ? '\r' : segment)
    }
  }

  KEY_ESCAPE_RE.lastIndex = 0
  let last = 0
  let match
  while ((match = KEY_ESCAPE_RE.exec(str)) !== null) {
    if (match.index > last) pushPlain(str.slice(last, match.index))
    tokens.push(match[0])
    last = match.index + match[0].length
  }
  if (last < str.length) pushPlain(str.slice(last))
  return tokens
}

/** Turn a canonical spec into the byte sequence, or null when unknown. */
export function parseKey(spec) {
  if (typeof spec !== 'string' || spec.length === 0) return null
  if (Object.hasOwn(NAMED, spec)) return NAMED[spec]
  if (Object.hasOwn(CTRL, spec)) return CTRL[spec]
  if ([...spec].length === 1) return spec
  const lower = spec.toLowerCase()
  if (Object.hasOwn(NAMED, lower)) return NAMED[lower]
  if (Object.hasOwn(CTRL, lower)) return CTRL[lower]
  return null
}

/** Human label for a spec, used in hints and help. */
export function labelOf(spec) {
  if (typeof spec !== 'string' || spec.length === 0) return ''
  const parts = spec.split('+')
  const head = parts[parts.length - 1]
  const modifiers = parts.slice(0, -1)
  const key = head.length === 1 ? head.toUpperCase() : head.charAt(0).toUpperCase() + head.slice(1)
  if (modifiers.length === 0) return key
  const mods = modifiers.map(part => MODIFIER_LABELS[part.toLowerCase()] ?? part)
  // macOS writes modifiers as one glyph cluster (⌃⇧B); everything else spells
  // them out and joins with '+'. A bare ^ prefix only works for a single
  // modifier, and shift+enter would collapse into "shiftEnter", so the glyph
  // form is macOS-only.
  if (PLATFORM === 'darwin') return mods.join('') + key
  return mods.join('+') + '+' + key
}

/**
 * Default bindings. `context` decides when a binding is live:
 *   global   – always
 *   composer – input line focused and no layer claiming keys
 *   view     – transcript viewport focused
 */
export const DEFAULT_BINDINGS = {
  'app:quit': { keys: ['ctrl+d'], context: 'global' },
  'app:prefix': { keys: ['ctrl+b'], context: 'global' },
  'app:cancel': { keys: ['ctrl+c'], context: 'global' },
  'tools:cycle-level': { keys: ['ctrl+o'], context: 'global' },
  'input:submit': { keys: ['enter'], context: 'composer' },
  'input:newline': { keys: ['shift+enter'], context: 'composer' },
  'input:clear': { keys: ['ctrl+u'], context: 'composer' },
  'input:undo': { keys: ['ctrl+z'], context: 'composer' },
  'input:backspace': { keys: ['backspace'], context: 'composer' },
  'unit:prev': { keys: ['ctrl+p'], context: 'view' },
  'unit:next': { keys: ['ctrl+n'], context: 'view' },
  'search:next': { keys: ['f3'], context: 'view' },
  'search:prev': { keys: ['shift+f3'], context: 'view' },
  'scroll:up': { keys: ['up', 'pgup'], context: 'view' },
  'scroll:down': { keys: ['down', 'pgdn'], context: 'view' },
  'scroll:top': { keys: ['home'], context: 'view' },
  'scroll:bottom': { keys: ['end'], context: 'view' },
}

/**
 * @param overrides action -> spec (or null to unbind), for config-driven changes
 */
export function createKeymap(overrides = {}) {
  const safeOverrides = overrides && typeof overrides === 'object' ? overrides : {}
  const byKey = new Map()
  const specOf = new Map()
  const remember = (key, entry) => {
    if (!key || byKey.has(key)) return
    byKey.set(key, entry)
  }
  const rebuild = () => {
    byKey.clear()
    specOf.clear()
    // Explicit overrides take precedence over un-overridden defaults.
    for (const [action, binding] of Object.entries(DEFAULT_BINDINGS)) {
      if (!Object.hasOwn(safeOverrides, action)) continue
      const spec = safeOverrides[action]
      if (!spec) continue
      const parsed = parseKey(spec)
      if (!parsed) continue
      specOf.set(action, spec)
      remember(parsed, { action, context: binding.context })
    }
    for (const [action, binding] of Object.entries(DEFAULT_BINDINGS)) {
      if (Object.hasOwn(safeOverrides, action)) continue
      const spec = binding.keys[0]
      specOf.set(action, spec)
      remember(parseKey(spec), { action, context: binding.context })
    }
    // Alternate keys (pgup as a second for scroll:up) keep their default specs,
    // except when the action was unbound or failed to produce a valid primary spec.
    for (const [action, binding] of Object.entries(DEFAULT_BINDINGS)) {
      if (!specOf.has(action)) continue
      const primary = specOf.get(action)
      for (const key of binding.keys.slice(1)) {
        if (key === primary) continue
        remember(parseKey(key), { action, context: binding.context })
      }
    }
  }
  rebuild()

  return {
    /** @returns {action, context} | null */
    resolve(key, context = 'global') {
      const entry = byKey.get(key) ?? byKey.get(normalizeKey(key))
      if (!entry) return null
      if (entry.context !== 'global' && entry.context !== context) return null
      return entry
    },
    spec(action) { return specOf.get(action) ?? null },
    label(action) { const spec = specOf.get(action); return spec ? labelOf(spec) : '' },
    /** Every key a given context can see, for tests and help output. */
    describe(context) {
      const out = []
      for (const [key, entry] of byKey) {
        if (entry.context === context || entry.context === 'global') out.push({ key, ...entry })
      }
      return out
    },
  }
}
