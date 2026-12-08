// Moved to src/cache.mjs: the frame cache is a file format, not a daemon concern,
// and the core entry reaches it through the replay reader. Kept as a re-export so
// existing './cache.mjs' callers inside daemon/ keep working.
export * from '../cache.mjs'
