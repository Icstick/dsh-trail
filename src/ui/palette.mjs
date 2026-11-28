// Colour roles. A theme only lights up the roles it names; anything else keeps
// the default, so an incomplete theme cannot render half the screen invisible.
import { PRESET_TOKENS, SEMANTIC_ROLES, normalizeCapability } from './theme.mjs'

export const DEFAULT_C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  user: '\x1b[36m', assistant: '\x1b[37m', tool: '\x1b[33m',
  job: '\x1b[35m', error: '\x1b[31m', reasoning: '\x1b[90m', status: '\x1b[7m',
}

const ansi = value => (value ? '\x1b[' + value + 'm' : '')

const DEFAULT_BASIC16_TOKENS = PRESET_TOKENS.default.basic16

const DEFAULT_PALETTE = Object.fromEntries(
  SEMANTIC_ROLES.map(role => [
    role,
    Object.hasOwn(DEFAULT_C, role) ? DEFAULT_C[role] : ansi(DEFAULT_BASIC16_TOKENS[role] ?? ''),
  ]),
)

const EMPTY_PALETTE = Object.fromEntries(SEMANTIC_ROLES.map(role => [role, '']))

export function paletteOf(theme, capability) {
  const cap = normalizeCapability(capability ?? theme?.capability) ?? 'basic16'
  if (cap === 'none') return { ...EMPTY_PALETTE }
  if (!theme?.values) return { ...DEFAULT_PALETTE }

  const hasTokens = Boolean(theme.tokens && typeof theme.tokens === 'object')
  const hasPreset = typeof theme.name === 'string' && Object.hasOwn(PRESET_TOKENS, theme.name)
  const baseTokens = (hasTokens ? theme.tokens[cap] : null)
    ?? (hasPreset ? PRESET_TOKENS[theme.name][cap] : null)
    ?? DEFAULT_BASIC16_TOKENS
  const overrides = theme.overrides && typeof theme.overrides === 'object' ? theme.overrides : null

  const out = {}
  for (const role of SEMANTIC_ROLES) {
    if (overrides && Object.hasOwn(overrides, role)) {
      out[role] = ansi(overrides[role])
      continue
    }
    if (!hasTokens && typeof theme.values[role] === 'string') {
      out[role] = theme.values[role] === '' ? '' : ansi(theme.values[role])
      continue
    }
    if (
      hasTokens &&
      Object.hasOwn(theme.values, role) &&
      typeof theme.values[role] === 'string' &&
      theme.capability === cap &&
      theme.values[role] !== baseTokens[role]
    ) {
      out[role] = theme.values[role] === '' ? '' : ansi(theme.values[role])
      continue
    }
    out[role] = Object.hasOwn(DEFAULT_C, role) && !hasTokens && !hasPreset
      ? DEFAULT_C[role]
      : ansi(baseTokens[role] ?? '')
  }
  return out
}
