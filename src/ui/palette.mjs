// Colour roles. A theme only lights up the roles it names; anything else keeps
// the default, so an incomplete theme cannot render half the screen invisible.

export const DEFAULT_C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  user: '\x1b[36m', assistant: '\x1b[37m', tool: '\x1b[33m',
  job: '\x1b[35m', error: '\x1b[31m', reasoning: '\x1b[90m', status: '\x1b[7m',
}

const ansi = value => (value ? '\x1b[' + value + 'm' : '')

export function paletteOf(theme) {
  if (!theme?.values) return DEFAULT_C
  // An empty string is a deliberate "off", not a missing value: `|| DEFAULT_C`
  // here used to turn the documented off-switch back into the default colour.
  const pick = key => {
    const value = theme.values[key]
    if (typeof value !== 'string') return DEFAULT_C[key]
    return value === '' ? '' : ansi(value)
  }
  return {
    reset: DEFAULT_C.reset,
    bold: DEFAULT_C.bold,
    status: DEFAULT_C.status,
    dim: pick('dim'),
    user: pick('user'),
    assistant: pick('assistant'),
    tool: pick('tool'),
    job: pick('job'),
    error: pick('error'),
    reasoning: pick('reasoning'),
  }
}
