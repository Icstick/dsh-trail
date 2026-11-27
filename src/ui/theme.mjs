// ANSI colour roles. Values are SGR parameters (without the ESC [ ... m wrapper)
// so a config can override them with plain "36", "1;33", "38;5;208" strings.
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

export function createTheme(overrides = {}) {
  const values = { ...DEFAULT_THEME }
  for (const [key, raw] of Object.entries(overrides ?? {})) {
    if (!Object.hasOwn(values, key)) continue
    if (typeof raw !== 'string') continue
    if (!/^[0-9;]+$/u.test(raw)) continue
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
