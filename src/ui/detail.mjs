// Per-category verbosity. Each category has three levels; the defaults below
// match the plan's §6 table.

export const CATEGORIES = ['reasoning', 'toolCall', 'toolResult', 'error', 'attachment', 'subagent']

export const LEVELS = {
  reasoning: ['hidden', 'summary', 'full'],
  toolCall: ['hidden', 'line', 'full'],
  toolResult: ['collapsed', 'summary', 'full'],
  error: ['line', 'full'],
  attachment: ['line', 'full'],
  subagent: ['collapsed', 'inline'],
}

export const DEFAULTS = {
  reasoning: 'summary',
  toolCall: 'line',
  toolResult: 'collapsed',
  error: 'line',
  attachment: 'line',
  subagent: 'collapsed',
}

export function createDetails(initial = {}) {
  const state = { ...DEFAULTS, ...initial }
  return {
    get values() { return { ...state } },
    get: category => state[category],
    set(category, level) {
      if (!CATEGORIES.includes(category)) return 'unknown category: ' + category
      if (!LEVELS[category].includes(level)) return category + ' expects: ' + LEVELS[category].join(' | ')
      state[category] = level
      return null
    },
    describe() {
      return CATEGORIES.map(category => category + '=' + state[category]).join('  ')
    },
  }
}
