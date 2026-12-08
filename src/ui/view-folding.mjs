// Unit folding, thinking block folding, and toggle-target helpers for view.mjs.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { DEFAULTS } from './detail.mjs'

// Folded-unit summary line.
const LABELS = Object.freeze({
  foldedUnit: count => '已折叠 ' + count + ' 行（/unfold 展开）',
})

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)
export const hasVisibleText = value =>
  typeof value === 'string' && stripTerminalControls(value, { preserveNewlines: true }).trim().length > 0

export const streamEntryScope = (attemptKey, entry) => {
  const id = String(entry?.attemptId ?? attemptKey ?? 'unknown')
  const turnPart = entry?.turn != null ? ':t' + entry.turn : ''
  const startPart = isFiniteNumber(entry?.startedAt) ? ':s' + entry.startedAt : ''
  return id + turnPart + startPart
}

const createFoldSetAccessor = () => {
  const overrides = new WeakMap()
  return (folded, create = false) => {
    if (!(folded instanceof Set)) return null
    let set = overrides.get(folded)
    if (!set && create) {
      set = new Set()
      overrides.set(folded, set)
    }
    return set ?? null
  }
}

export const getRunningFoldSet = createFoldSetAccessor()
export const getProcessExpandSet = createFoldSetAccessor()
export const getProcessFoldSet = createFoldSetAccessor()
export const getStreamThinkFoldSet = createFoldSetAccessor()
export const getStreamThinkExpandSet = createFoldSetAccessor()

/** Fetch and prune all per-Set fold override WeakMaps against the active folded Set. */
export function getFoldOverrideSets(folded) {
  const runningSet = getRunningFoldSet(folded, false)
  const processExpandSet = getProcessExpandSet(folded, false)
  const processFoldSet = getProcessFoldSet(folded, false)
  const streamThinkSet = getStreamThinkFoldSet(folded, false)
  const streamThinkExpandSet = getStreamThinkExpandSet(folded, false)
  for (const set of [runningSet, processExpandSet, processFoldSet, streamThinkSet, streamThinkExpandSet]) {
    if (!set) continue
    for (const key of set) {
      if (!folded.has(key)) set.delete(key)
    }
  }
  return { runningSet, processExpandSet, processFoldSet, streamThinkSet, streamThinkExpandSet }
}

/** Resolve collapsed state for a Style 2 process group, updating running-fold overrides when needed. */
export function resolveProcessCollapseState({
  groupId,
  memberIds,
  hasPending,
  defaultCollapsed,
  folded,
  expanded,
  runningSet,
  processExpandSet,
  processFoldSet,
}) {
  const toggledKeys = folded ? [groupId, ...memberIds].filter(k => folded.has(k)) : []
  const toggled = toggledKeys.length > 0
  const expandOverride = Boolean(
    expanded?.has(groupId)
    || (processExpandSet && toggledKeys.some(k => processExpandSet.has(k))),
  )
  const collapseOverride = Boolean(
    folded && (
      folded.has('collapse:' + groupId)
      || memberIds.some(m => folded.has('collapse:' + m))
      || (runningSet && toggledKeys.some(k => runningSet.has(k)))
      || (processFoldSet && toggledKeys.some(k => processFoldSet.has(k)))
    ),
  )
  if (hasPending && toggled && !expandOverride && !collapseOverride && !expanded?.has(groupId)) {
    const set = getRunningFoldSet(folded, true)
    for (const k of toggledKeys) set.add(k)
  }
  return expanded?.has(groupId)
    ? false
    : (collapseOverride
        ? true
        : (expandOverride ? false : (toggled ? !defaultCollapsed : defaultCollapsed)))
}

/** Resolve whether a committed assistant message's thinking block should render expanded. */
export function resolveCommittedThinkOpen({
  thinkKey,
  hasReasoning,
  defaultThinkOpen,
  folded,
  expanded,
  streamThinkSet,
  streamThinkExpandSet,
}) {
  const thinkCollapseOverride = Boolean(folded?.has(thinkKey) && streamThinkSet?.has(thinkKey))
  const thinkExpandOverride = Boolean(folded?.has(thinkKey) && streamThinkExpandSet?.has(thinkKey))
  return hasReasoning
    ? (expanded?.has(thinkKey)
        ? true
        : (thinkCollapseOverride
            ? false
            : (thinkExpandOverride ? true : (folded?.has(thinkKey) ? !defaultThinkOpen : defaultThinkOpen))))
    : false
}

/** Resolve whether a live streaming entry's thinking block should render expanded. */
export function resolveStreamThinkOpen({
  entryThinkKey,
  defaultStreamOpen,
  folded,
  expanded,
  streamThinkSet,
  streamThinkExpandSet,
}) {
  const matchedKeys = []
  if (folded?.has(entryThinkKey)) matchedKeys.push(entryThinkKey)
  if (folded?.has('think:stream')) matchedKeys.push('think:stream')
  const hasThinkToggle = matchedKeys.length > 0
  const thinkCollapseOverride = Boolean(
    streamThinkSet && (
      (folded?.has(entryThinkKey) && streamThinkSet.has(entryThinkKey))
      || (folded?.has('think:stream') && streamThinkSet.has('think:stream'))
    ),
  )
  const thinkExpandOverride = Boolean(
    streamThinkExpandSet && (
      (folded?.has(entryThinkKey) && streamThinkExpandSet.has(entryThinkKey))
      || (folded?.has('think:stream') && streamThinkExpandSet.has('think:stream'))
    ),
  )
  if (defaultStreamOpen && hasThinkToggle && !thinkExpandOverride && !expanded?.has(entryThinkKey) && !expanded?.has('think:stream')) {
    const set = getStreamThinkFoldSet(folded, true)
    for (const k of matchedKeys) set.add(k)
  }
  return (expanded?.has(entryThinkKey) || expanded?.has('think:stream'))
    ? true
    : (thinkCollapseOverride
        ? false
        : (thinkExpandOverride ? true : (hasThinkToggle ? !defaultStreamOpen : defaultStreamOpen)))
}

/** Apply post-cache unit folding to non-process units. */
export function applyUnitFolds(units, { folded, processExpandSet, processFoldSet, palette }) {
  if (!folded || folded.size === 0) return
  for (const unit of units) {
    if (unit.kind === 'process') continue
    if (processExpandSet?.has(unit.id) && !processFoldSet?.has(unit.id)) continue
    const isFolded = folded.has(unit.id)
      || (Array.isArray(unit.streamFoldKeys) && unit.streamFoldKeys.some(k => folded.has(k)))
    if (!isFolded || unit.lines.length === 0) continue
    unit.folded = true
    const body = unit.lines[0] === '' ? unit.lines.slice(1) : unit.lines
    unit.lines = [palette.dim + '  \u2934 ' + LABELS.foldedUnit(body.length) + palette.reset]
  }
}

/**
 * Id of the newest unit that actually drew something.
 */
export function lastVisibleUnitId(state, options = {}, buildUnitsFn = options?.buildUnits) {
  if (typeof buildUnitsFn !== 'function') {
    throw new TypeError('lastVisibleUnitId requires a buildUnits function')
  }
  const units = buildUnitsFn(state, {
    width: options.width ?? 120,
    details: options.details,
    theme: options.theme,
    capability: options.capability,
    processStyle: options.processStyle,
    folded: options.folded,
    syntaxHighlight: options.syntaxHighlight,
    codeBlockPrefix: options.codeBlockPrefix,
    osc8: options.osc8,
    cache: options.cache,
  })
  for (let index = units.length - 1; index >= 0; index -= 1) {
    if (units[index].lines.length > 0) return units[index].id
  }
  return null
}

/**
 * Find the best collapsible process group or thinking block target for Ctrl+O.
 */
export function findToggleTarget(state, { anchor = null, details = null, processStyle = 2, buildUnits = null } = {}, buildUnitsFn = buildUnits) {
  if (typeof buildUnitsFn !== 'function') {
    throw new TypeError('findToggleTarget requires a buildUnits function')
  }
  const style = normalizeProcessStyle(processStyle)
  const units = buildUnitsFn(state, {
    width: 120,
    details,
    theme: null,
    processStyle: style,
  })
  if (anchor) {
    const anchored = units.find(u => (u.id === anchor || u.memberIds?.includes(anchor)) && u.lines.length > 0)
    if (anchored) {
      if (anchored.kind === 'process') return { kind: 'process', id: anchored.id }
      if (anchored.hasReasoning) return { kind: 'thinking', id: anchored.id }
      return null
    }
  }
  for (let i = units.length - 1; i >= 0; i -= 1) {
    const u = units[i]
    if (u.lines.length === 0) continue
    if (u.kind === 'process') return { kind: 'process', id: u.id }
    if (u.hasReasoning) return { kind: 'thinking', id: u.id }
  }
  return null
}

/**
 * Toggle fold state for a unit ID or Style 2 member ID, normalizing to canonical unit.id
 * and clearing any member IDs on unfold so /fold and Ctrl+O stay consistent across styles.
 */
export function toggleUnitFold(folded, state, idOrAnchor, { details = null, processStyle = 2, buildUnits = null } = {}, buildUnitsFn = buildUnits) {
  if (typeof buildUnitsFn !== 'function') {
    throw new TypeError('toggleUnitFold requires a buildUnits function')
  }
  const style = normalizeProcessStyle(processStyle)
  const units = buildUnitsFn(state, {
    width: 120,
    details,
    theme: null,
    processStyle: style,
    folded,
  })
  const unit = units.find(u => u.id === idOrAnchor || u.memberIds?.includes(idOrAnchor))
  const canonicalId = unit?.id ?? idOrAnchor
  if (canonicalId === 'stream' && unit?.streamFoldKeys?.length) {
    if (!folded) return { id: 'stream', folded: false }
    const wasFolded = folded.has('stream') || unit.streamFoldKeys.some(k => folded.has(k))
    if (wasFolded) {
      folded.delete('stream')
      for (const k of unit.streamFoldKeys) folded.delete(k)
      return { id: 'stream', folded: false }
    }
    for (const k of unit.streamFoldKeys) folded.add(k)
    return { id: 'stream', folded: true }
  }
  const groupKeys = unit?.memberIds?.length
    ? Array.from(new Set([canonicalId, ...unit.memberIds]))
    : [canonicalId]
  const collapseKeys = groupKeys.map(k => 'collapse:' + k)
  if (!folded) return { id: canonicalId, folded: false }
  const runningSet = getRunningFoldSet(folded, false)
  const processExpandSet = getProcessExpandSet(folded, false)
  const processFoldSet = getProcessFoldSet(folded, false)
  const clearGroupOverrides = () => {
    if (runningSet) {
      for (const k of groupKeys) runningSet.delete(k)
    }
    if (processExpandSet) {
      for (const k of groupKeys) processExpandSet.delete(k)
    }
    if (processFoldSet) {
      for (const k of groupKeys) processFoldSet.delete(k)
    }
  }
  const wasFolded = groupKeys.some(k => folded.has(k))
  const hadCollapseOverride = (wasFolded && Boolean(runningSet && groupKeys.some(k => runningSet.has(k))))
    || (wasFolded && Boolean(processFoldSet && groupKeys.some(k => processFoldSet.has(k))))
    || collapseKeys.some(k => folded.has(k))
  const hadExpandOverride = wasFolded && Boolean(processExpandSet && groupKeys.some(k => processExpandSet.has(k)))

  if (unit?.kind === 'process') {
    const toolCallLevel = details?.toolCall ?? DEFAULTS.toolCall
    const toolResultLevel = details?.toolResult ?? DEFAULTS.toolResult
    const defaultCollapsed = !unit.hasPending && toolCallLevel === 'line' && toolResultLevel === 'collapsed'
    if (hadCollapseOverride) {
      clearGroupOverrides()
      for (const k of collapseKeys) folded.delete(k)
      for (const k of groupKeys) folded.delete(k)
      if (defaultCollapsed) {
        folded.add(canonicalId)
        getProcessExpandSet(folded, true).add(canonicalId)
      }
      return { id: canonicalId, folded: false }
    }
    if (hadExpandOverride) {
      clearGroupOverrides()
      for (const k of collapseKeys) folded.delete(k)
      for (const k of groupKeys) folded.delete(k)
      if (!defaultCollapsed) {
        folded.add(canonicalId)
        getProcessFoldSet(folded, true).add(canonicalId)
        if (unit.hasPending) getRunningFoldSet(folded, true).add(canonicalId)
        return { id: canonicalId, folded: true }
      }
      return { id: canonicalId, folded: false }
    }
    if (wasFolded) {
      clearGroupOverrides()
      for (const k of groupKeys) folded.delete(k)
      for (const k of collapseKeys) folded.delete(k)
      return { id: canonicalId, folded: false }
    }
    clearGroupOverrides()
    folded.add(canonicalId)
    if (defaultCollapsed) {
      getProcessExpandSet(folded, true).add(canonicalId)
    } else {
      getProcessFoldSet(folded, true).add(canonicalId)
      if (unit.hasPending) getRunningFoldSet(folded, true).add(canonicalId)
    }
    return { id: canonicalId, folded: true }
  }

  if (hadExpandOverride && !hadCollapseOverride) {
    clearGroupOverrides()
    for (const k of collapseKeys) folded.delete(k)
    folded.add(canonicalId)
    getProcessFoldSet(folded, true).add(canonicalId)
    return { id: canonicalId, folded: true }
  }
  if (wasFolded || collapseKeys.some(k => folded.has(k))) {
    clearGroupOverrides()
    for (const k of groupKeys) folded.delete(k)
    for (const k of collapseKeys) folded.delete(k)
    return { id: canonicalId, folded: false }
  }
  clearGroupOverrides()
  folded.add(canonicalId)
  getProcessFoldSet(folded, true).add(canonicalId)
  return { id: canonicalId, folded: true }
}

/**
 * Toggle thinking block fold state, scoping active streaming thinking by turn/attempt.
 */
export function toggleThinkingFold(folded, state, id, options = {}) {
  if (!(folded instanceof Set)) return false
  if (id === 'stream') {
    const style = normalizeProcessStyle(options?.processStyle)
    const reasoningMode = options?.details?.reasoning ?? DEFAULTS.reasoning
    const entries = []
    for (const [attemptKey, entry] of state?.streaming ?? []) {
      if (!entry || entry.done) continue
      if (hasVisibleText(entry.reasoning)) {
        const cleanText = typeof entry.text === 'string'
          ? stripTerminalControls(entry.text, { preserveNewlines: true }).trimEnd()
          : ''
        entries.push({
          key: 'think:stream:' + streamEntryScope(attemptKey, entry),
          activelyThinking: !cleanText,
        })
      }
    }
    let targetEntry = null
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i].activelyThinking) {
        targetEntry = entries[i]
        break
      }
    }
    if (!targetEntry && entries.length > 0) targetEntry = entries[entries.length - 1]
    const targetKey = targetEntry ? targetEntry.key : 'think:stream'
    const isActivelyThinking = Boolean(targetEntry?.activelyThinking)
    const defaultOpen = reasoningMode === 'full' || (style === 2 && isActivelyThinking)
    const streamThinkSet = getStreamThinkFoldSet(folded, false)
    const streamThinkExpandSet = getStreamThinkExpandSet(folded, false)
    const wasFolded = folded.has('think:stream') || folded.has(targetKey)
    const hadCollapseOverride = Boolean(
      streamThinkSet && (
        (folded.has('think:stream') && streamThinkSet.has('think:stream'))
        || (folded.has(targetKey) && streamThinkSet.has(targetKey))
      ),
    )
    const hadExpandOverride = Boolean(
      streamThinkExpandSet && (
        (folded.has('think:stream') && streamThinkExpandSet.has('think:stream'))
        || (folded.has(targetKey) && streamThinkExpandSet.has(targetKey))
      ),
    )
    const clearOverrides = () => {
      if (streamThinkSet) {
        streamThinkSet.delete('think:stream')
        streamThinkSet.delete(targetKey)
      }
      if (streamThinkExpandSet) {
        streamThinkExpandSet.delete('think:stream')
        streamThinkExpandSet.delete(targetKey)
      }
    }
    if (hadCollapseOverride) {
      clearOverrides()
      if (defaultOpen) {
        folded.delete('think:stream')
        folded.delete(targetKey)
      } else {
        folded.delete('think:stream')
        folded.add(targetKey)
        getStreamThinkExpandSet(folded, true).add(targetKey)
      }
      return false
    }
    if (hadExpandOverride) {
      clearOverrides()
      if (defaultOpen) {
        folded.delete('think:stream')
        folded.add(targetKey)
        getStreamThinkFoldSet(folded, true).add(targetKey)
        return true
      }
      folded.delete('think:stream')
      folded.delete(targetKey)
      return false
    }
    if (wasFolded) {
      folded.delete('think:stream')
      folded.delete(targetKey)
      clearOverrides()
      return false
    }
    clearOverrides()
    folded.add(targetKey)
    if (defaultOpen) {
      getStreamThinkFoldSet(folded, true).add(targetKey)
    } else {
      getStreamThinkExpandSet(folded, true).add(targetKey)
    }
    return true
  }
  const thinkKey = 'think:' + id
  const reasoningMode = options?.details?.reasoning ?? DEFAULTS.reasoning
  const defaultOpen = reasoningMode === 'full'
  const streamThinkSet = getStreamThinkFoldSet(folded, false)
  const streamThinkExpandSet = getStreamThinkExpandSet(folded, false)
  const wasFolded = folded.has(thinkKey)
  const hadCollapseOverride = Boolean(wasFolded && streamThinkSet?.has(thinkKey))
  const hadExpandOverride = Boolean(wasFolded && streamThinkExpandSet?.has(thinkKey))
  const clearCommittedOverrides = () => {
    streamThinkSet?.delete(thinkKey)
    streamThinkExpandSet?.delete(thinkKey)
  }
  if (hadCollapseOverride) {
    clearCommittedOverrides()
    if (defaultOpen) {
      folded.delete(thinkKey)
    } else {
      folded.add(thinkKey)
      getStreamThinkExpandSet(folded, true).add(thinkKey)
    }
    return false
  }
  if (hadExpandOverride) {
    clearCommittedOverrides()
    if (defaultOpen) {
      folded.add(thinkKey)
      getStreamThinkFoldSet(folded, true).add(thinkKey)
      return true
    }
    folded.delete(thinkKey)
    return false
  }
  if (wasFolded) {
    folded.delete(thinkKey)
    clearCommittedOverrides()
    return false
  }
  clearCommittedOverrides()
  folded.add(thinkKey)
  if (defaultOpen) {
    getStreamThinkFoldSet(folded, true).add(thinkKey)
  } else {
    getStreamThinkExpandSet(folded, true).add(thinkKey)
  }
  return true
}
