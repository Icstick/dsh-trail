// Per-category verbosity across 9 orthogonal dimensions.
// Indices 0..5 are preserved for backward compatibility with existing panels;
// system, job, and approval are appended at indices 6..8.

export const CATEGORIES = [
  'reasoning',
  'toolCall',
  'toolResult',
  'error',
  'attachment',
  'subagent',
  'system',
  'job',
  'approval',
]

export const LEVELS = {
  reasoning: ['hidden', 'summary', 'full'],
  toolCall: ['hidden', 'line', 'full'],
  toolResult: ['collapsed', 'summary', 'full'],
  error: ['line', 'full'],
  attachment: ['line', 'full'],
  subagent: ['collapsed', 'inline'],
  system: ['hidden', 'collapsed', 'full'],
  job: ['hidden', 'line', 'full'],
  approval: ['hidden', 'line', 'full'],
}

export const DEFAULTS = {
  reasoning: 'summary',
  toolCall: 'line',
  toolResult: 'collapsed',
  error: 'line',
  attachment: 'line',
  subagent: 'collapsed',
  system: 'collapsed',
  job: 'line',
  approval: 'line',
}

export function createDetails(initial = {}) {
  const state = { ...DEFAULTS }
  if (initial && typeof initial === 'object') {
    for (const category of CATEGORIES) {
      const value = initial[category]
      if (LEVELS[category].includes(value)) state[category] = value
    }
  }
  return {
    get values() { return { ...state } },
    get: category => (Object.hasOwn(state, category) ? state[category] : undefined),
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
