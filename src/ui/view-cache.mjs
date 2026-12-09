// Unit cache management and signature/hit helpers for view.mjs.
import { CATEGORIES } from './detail.mjs'
import { isFiniteNumber, resolveContextPressure, resolveTimingStats } from './session-metrics.mjs'
import { getLocale } from '../i18n.mjs'

export { resolveContextPressure, resolveTimingStats }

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
    + '|lang=' + getLocale()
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
    && (!isResult || cached.startedAt === startedAt)
    && (!isDecided || cached.matchedTool === matchedTool)
    && cached.lastKindIn === lastKindIn,
  )
}
