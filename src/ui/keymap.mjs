// Key bindings as a table: action -> key spec. The rest of the UI asks
// "what does this key do in this context?" instead of matching key strings.
//
// Specs are canonical text ('ctrl+b', 'shift+enter', 'pgup'); parsing turns them
// into the byte sequence the terminal actually sends.

const PLATFORM = process.platform
export const MODIFIER_LABELS = PLATFORM === 'darwin'
  ? { ctrl: '\u2303', shift: '\u21e7', alt: '\u2325', meta: '\u2318' }
  : { ctrl: 'ctrl', shift: 'shift', alt: 'alt', meta: 'super' }

const NAMED = {
  enter: '\r',
  tab: '\t',
  escape: '\u001b',
  backspace: '\u007f',
  space: ' ',
  up: '\u001b[A',
  down: '\u001b[B',
  right: '\u001b[C',
  home: '\u001b[H',
  end: '\u001b[F',
  pgup: '\u001b[5~',
  pgdn: '\u001b[6~',
  'shift+enter': '\u001b[13;2u',
}

const CTRL = Object.fromEntries(
  'abcdefghijklmnopqrstuvwxyz'.split('').map((letter, index) => ['ctrl+' + letter, String.fromCharCode(index + 1)]),
)

/** Turn a canonical spec into the byte sequence, or null when unknown. */
export function parseKey(spec) {
  if (NAMED[spec]) return NAMED[spec]
  if (CTRL[spec]) return CTRL[spec]
  if (spec.length === 1) return spec
  return null
}

/** Human label for a spec, used in hints and help. */
export function labelOf(spec) {
  const parts = spec.split('+')
  const head = parts[parts.length - 1]
  const modifiers = parts.slice(0, -1)
  const key = head.length === 1 ? head.toUpperCase() : head.charAt(0).toUpperCase() + head.slice(1)
  if (modifiers.length === 0) return key
  const mods = modifiers.map(part => MODIFIER_LABELS[part] ?? part)
  // macOS writes modifiers as one glyph cluster (⌃⇧B); everything else spells
  // them out and joins with '+'. A bare ^ prefix only works for a single
  // modifier, and shift+enter would collapse into "shiftEnter", so the符号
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
  'scroll:up': { keys: ['up', 'pgup'], context: 'view' },
  'scroll:down': { keys: ['down', 'pgdn'], context: 'view' },
  'scroll:top': { keys: ['home'], context: 'view' },
  'scroll:bottom': { keys: ['end'], context: 'view' },
}

/**
 * @param overrides action -> spec (or null to unbind), for config-driven changes
 */
export function createKeymap(overrides = {}) {
  const byKey = new Map()
  const specOf = new Map()
  const remember = (key, entry) => {
    if (!key) return
    byKey.set(key, entry)
  }
  const rebuild = () => {
    byKey.clear()
    for (const [action, binding] of Object.entries(DEFAULT_BINDINGS)) {
      const spec = Object.hasOwn(overrides, action) ? overrides[action] : binding.keys[0]
      if (!spec) { specOf.delete(action); continue }
      specOf.set(action, spec)
      for (const key of binding.keys) {
        // first binding for a key wins; later ones are the alternates we still want
        const parsed = parseKey(action === 'app:quit' ? spec : spec)
        remember(parsed, { action, context: binding.context })
      }
    }
    // alternate keys (pgup as a second for scroll:up) keep their default specs
    for (const [action, binding] of Object.entries(DEFAULT_BINDINGS)) {
      if (Object.hasOwn(overrides, action) && !overrides[action]) continue
      const primary = specOf.get(action)
      for (const key of binding.keys.slice(1)) {
        if (key === primary) continue
        if (!byKey.has(parseKey(key))) byKey.set(parseKey(key), { action, context: binding.context })
      }
    }
  }
  rebuild()

  return {
    /** @returns {action, context} | null */
    resolve(key, context = 'global') {
      const entry = byKey.get(key)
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
