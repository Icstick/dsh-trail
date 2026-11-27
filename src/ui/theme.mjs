// ANSI colour roles. Values are SGR parameters (without the ESC [ ... m wrapper)
// so a config can override them with plain "36", "1;33", "38;5;208" strings.
//
// A theme can be named ("dark") or spelled out ({ user: "36" }); a name picks a
// preset, an object overrides one role at a time.

export const DEFAULT_THEME = {
  user: '36',
  assistant: '37',
  tool: '33',
  job: '35',
  error: '31',
  reasoning: '90',
  dim: '2',
  accent: '96',
}

export const PRESETS = {
  default: DEFAULT_THEME,

  // Brighter text overall, dim reasoning pushed further back: comfortable on a
  // dark terminal during a long session.
  dark: {
    user: '1;36',
    assistant: '1;37',
    tool: '33',
    job: '35',
    error: '1;31',
    reasoning: '2;37',
    dim: '2',
    accent: '1;96',
  },

  // For light terminals: dark ink on a pale background. The default palette is
  // unreadable there because 37 is near-white.
  light: {
    user: '34',
    assistant: '30',
    tool: '33',
    job: '35',
    error: '31',
    reasoning: '2;30',
    dim: '2',
    accent: '36',
  },

  // No hue at all, for monochrome terminals and for people who do not want
  // colour carrying meaning. Hierarchy still reads through weight and dimming.
  mono: {
    user: '1',
    assistant: '0',
    tool: '2',
    job: '2',
    error: '1;4',
    reasoning: '2',
    dim: '2',
    accent: '4',
  },
}

export const PRESET_NAMES = Object.keys(PRESETS)

const resolveBase = value => {
  if (typeof value === 'string' && Object.hasOwn(PRESETS, value)) return PRESETS[value]
  return DEFAULT_THEME
}

export function createTheme(overrides = {}) {
  const values = { ...resolveBase(overrides) }
  for (const [key, raw] of Object.entries(overrides ?? {})) {
    if (!Object.hasOwn(values, key)) continue
    if (typeof raw !== 'string') continue
    // An empty string is meaningful: it turns that role off entirely, which is
    // how a config says "do not colour user text at all".
    if (!/^[0-9;]*$/u.test(raw)) continue
    values[key] = raw
  }
  return {
    values,
    paint(key, text) {
      const code = values[key]
      return code ? '\x1b[' + code + 'm' + text + '\x1b[0m' : text
    },
  }
}
