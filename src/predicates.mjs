// Three predicates that had been copied into every module that needed them.
// One home, so the fourth copy never gets written.

export const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

export const isPromiseLike = value =>
  value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function'
