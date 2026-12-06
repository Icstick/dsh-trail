// Unit cache management, signature/hit helpers, and context/timing stats for view.mjs.
import { CATEGORIES } from './detail.mjs'

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

/** Resolve projected context window usage and watermark level from session state. */
export function resolveContextPressure(state) {
  const pressure = state?.projections?.contextPressure
  if (!pressure || typeof pressure !== 'object') return null
  const contextWindow = pressure.contextWindow
  const projectedTokens = pressure.projectedTokens
  if (
    !isFiniteNumber(contextWindow) || contextWindow <= 0
    || !isFiniteNumber(projectedTokens) || projectedTokens < 0
  ) {
    return null
  }
  const percent = Math.max(0, Math.round((projectedTokens / contextWindow) * 100))
  const highWatermark = percent >= 90 ? 'critical' : percent >= 85 ? 'warn' : 'normal'
  return { projectedTokens, contextWindow, percent, highWatermark }
}

/** Resolve active/completed turn timing and streaming character rate statistics. */
export function resolveTimingStats(state, extra = {}, now = Date.now()) {
  const clockNow = isFiniteNumber(now) ? now : Date.now()
  if (extra?.running) {
    let minActiveStart = null
    let activeChars = 0
    let activeUpdatedAt = null
    let hasOpenStreamEntry = false
    for (const [, entry] of state?.streaming ?? []) {
      if (!entry || entry.done) continue
      hasOpenStreamEntry = true
      if (isFiniteNumber(entry.startedAt)) {
        minActiveStart = minActiveStart === null ? entry.startedAt : Math.min(minActiveStart, entry.startedAt)
      }
      if (isFiniteNumber(entry.updatedAt)) {
        activeUpdatedAt = activeUpdatedAt === null ? entry.updatedAt : Math.max(activeUpdatedAt, entry.updatedAt)
      }
      if (isFiniteNumber(entry.streamChars) && entry.streamChars > 0) {
        activeChars += entry.streamChars
      } else {
        const txtLen = typeof entry.text === 'string' ? entry.text.length : 0
        const rLen = typeof entry.reasoning === 'string' ? entry.reasoning.length : 0
        activeChars += txtLen + rLen
      }
    }
    const turnStart = isFiniteNumber(extra?.turnStartedAt) ? extra.turnStartedAt : minActiveStart
    const turnEpochSkew = turnStart !== null && clockNow >= 1_000_000_000_000 && turnStart < 1_000_000_000_000
    const elapsedMs = turnStart !== null && !turnEpochSkew ? Math.max(0, clockNow - turnStart) : null
    const streamChars = isFiniteNumber(extra?.streamChars) && extra.streamChars > 0 ? extra.streamChars : activeChars
    const streamStart = isFiniteNumber(extra?.streamStartedAt) ? extra.streamStartedAt : minActiveStart
    const streamEpochSkew = streamStart !== null && clockNow >= 1_000_000_000_000 && streamStart < 1_000_000_000_000
    const extraUpdatedAt = isFiniteNumber(extra?.streamUpdatedAt) ? extra.streamUpdatedAt : null
    let lastDeltaAt = null
    if (extraUpdatedAt !== null && activeUpdatedAt !== null) lastDeltaAt = Math.max(extraUpdatedAt, activeUpdatedAt)
    else if (extraUpdatedAt !== null) lastDeltaAt = extraUpdatedAt
    else if (activeUpdatedAt !== null) lastDeltaAt = activeUpdatedAt
    const deltaEpochSkew = lastDeltaAt !== null && clockNow >= 1_000_000_000_000 && lastDeltaAt < 1_000_000_000_000
    const deltaFresh = lastDeltaAt !== null && !deltaEpochSkew && (clockNow - lastDeltaAt <= 1500)
    const activelyStreaming = Boolean(
      (hasOpenStreamEntry && (lastDeltaAt === null || deltaFresh))
      || (streamChars > 0 && deltaFresh),
    )
    const latestUpdate = Math.max(
      clockNow,
      extraUpdatedAt ?? clockNow,
      activeUpdatedAt ?? clockNow,
    )
    const rateCps = activelyStreaming && streamChars > 0 && streamStart !== null && !streamEpochSkew
      ? Math.round((streamChars * 1000) / Math.max(250, latestUpdate - streamStart))
      : null
    return { running: true, elapsedMs, rateCps, activelyStreaming, lastTurnDurationMs: null }
  }
  return {
    running: false,
    elapsedMs: null,
    rateCps: isFiniteNumber(extra?.lastStreamRateCps) ? extra.lastStreamRateCps : null,
    activelyStreaming: false,
    lastTurnDurationMs: isFiniteNumber(extra?.lastTurnDurationMs) ? extra.lastTurnDurationMs : null,
  }
}

/** Create a bounded LRU-by-insertion incremental unit cache. */
export function createUnitCache({ maxEntries = 4000 } = {}) {
  const cap = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 4000
  const entries = new Map()
  return {
    entries,
    maxEntries: cap,
    get size() { return entries.size },
    clear() { entries.clear() },
  }
}

/** Evict cached unit entries whose upper sequence number is strictly less than minSeq. */
export function evictUnitCacheBefore(cache, minSeq) {
  if (!cache?.entries || typeof minSeq !== 'number' || !Number.isFinite(minSeq)) return 0
  let removed = 0
  for (const [key, entry] of cache.entries) {
    const upperSeq = entry?.lastSeq ?? entry?.seq
    if (typeof upperSeq === 'number' && upperSeq < minSeq) {
      cache.entries.delete(key)
      removed += 1
    }
  }
  return removed
}

/** Evict standalone and multi-event cached entries matching any seq in seqs. */
export function evictUnitCacheSeqs(cache, seqs) {
  if (!cache?.entries || !seqs || typeof seqs[Symbol.iterator] !== 'function') return 0
  let removed = 0
  for (const seq of seqs) {
    if (typeof seq !== 'number' || !Number.isFinite(seq)) continue
    if (cache.entries.delete('e' + seq)) {
      removed += 1
    }
    for (const [key, entry] of cache.entries) {
      if (entry?.seqs?.has(seq)) {
        cache.entries.delete(key)
        removed += 1
      }
    }
  }
  return removed
}

/** Store a unit entry in cache, evicting the oldest entry if at capacity. */
export function storeInCache(cache, cacheKey, entry) {
  if (!cache?.entries || !cacheKey) return
  if (!cache.entries.has(cacheKey) && cache.entries.size >= (cache.maxEntries ?? 4000)) {
    const oldestKey = cache.entries.keys().next().value
    if (oldestKey !== undefined) cache.entries.delete(oldestKey)
  }
  cache.entries.set(cacheKey, entry)
}

/** Build a stable cache key signature for detail levels and rendering flags. */
export function buildDetailsSig({ level, syntaxHighlight, codeBlockPrefix, codeBlockNumbers, osc8 }) {
  return CATEGORIES.map(cat => cat + '=' + level(cat)).join('|')
    + '|sh=' + (syntaxHighlight !== false)
    + '|cbp=' + (codeBlockPrefix !== false)
    + '|cbn=' + Boolean(codeBlockNumbers)
    + '|osc8=' + (osc8 !== false)
}

/** Build a stable cache key signature for the active palette. */
export function buildThemeSig(palette) {
  // `artPack` is attached non-enumerably (see palette.mjs), so it is read directly:
  // two palettes with identical token values must still differ once the pack changes.
  return Object.values(palette).join('\u0001') + '\u0001artPack=' + (palette?.artPack ?? '')
}

function matchesRenderSig(cached, renderSig) {
  return Boolean(
    cached
    && cached.processStyle === renderSig.processStyle
    && cached.cap === renderSig.cap
    && cached.width === renderSig.width
    && cached.detailsSig === renderSig.detailsSig
    && cached.themeSig === renderSig.themeSig,
  )
}

/** Check whether a cached Style 2 process group entry matches current render inputs. */
export function isProcessCacheHit(cached, renderSig, {
  groupSig,
  isCollapsed,
  toolStartSig,
  approvalSig,
  crossPairSig,
  lastKindIn,
}) {
  return Boolean(
    matchesRenderSig(cached, renderSig)
    && cached.kind === 'process'
    && cached.groupSig === groupSig
    && cached.collapsed === isCollapsed
    && cached.toolStartSig === toolStartSig
    && cached.approvalSig === approvalSig
    && cached.crossPairSig === crossPairSig
    && cached.lastKindIn === lastKindIn,
  )
}

/** Check whether a cached single-event unit entry matches current render inputs. */
export function isEventCacheHit(cached, renderSig, {
  event,
  isAssistant,
  thinkOpen,
  isAbsorbed,
  pairedSeq,
  pairedTime,
  pairedStartSeq,
  pairedStartTime,
  isResult,
  collapsedHintIn,
  startedAt,
  isDecided,
  matchedTool,
  lastKindIn,
}) {
  return Boolean(
    matchesRenderSig(cached, renderSig)
    && cached.event === event
    && (!isAssistant || cached.thinkingOpen === thinkOpen)
    && (cached.isAbsorbed === isAbsorbed)
    && (cached.pairedSeq === pairedSeq && cached.pairedTime === pairedTime)
    && (cached.pairedStartSeq === pairedStartSeq && cached.pairedStartTime === pairedStartTime)
    && (!isResult || (cached.collapsedHintIn === collapsedHintIn && cached.startedAt === startedAt))
    && (!isDecided || cached.matchedTool === matchedTool)
    && cached.lastKindIn === lastKindIn,
  )
}
