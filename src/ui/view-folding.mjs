// Explicit FoldState value object, unit/thinking fold resolvers, and toggle helpers.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { DEFAULTS } from './detail.mjs'
import { isFiniteNumber } from './session-metrics.mjs'
import { defineLabels } from '../i18n.mjs'

// Folded-unit summary line.
const LABELS = defineLabels('viewFolding', {
  foldedUnit: count => '已折叠 ' + count + ' 行（/unfold 展开）',
})

const FOLD_STATE_BRAND = Symbol.for('dsh-trail.FoldState')
const VALID_FOLD_MODES = new Set(['collapse', 'expand', 'toggle'])

export const hasVisibleText = value =>
  typeof value === 'string' && stripTerminalControls(value, { preserveNewlines: true }).trim().length > 0

export const streamEntryScope = (attemptKey, entry) => {
  const id = String(entry?.attemptId ?? attemptKey ?? 'unknown')
  const turnPart = entry?.turn != null ? ':t' + entry.turn : ''
  const startPart = isFiniteNumber(entry?.startedAt) ? ':s' + entry.startedAt : ''
  return id + turnPart + startPart
}

/** True when `value` is an explicit FoldState value object created by `createFoldState`. */
export function isFoldState(value) {
  return Boolean(value && typeof value === 'object' && value[FOLD_STATE_BRAND] === true)
}

const normalizeFoldMode = mode => (VALID_FOLD_MODES.has(mode) ? mode : 'collapse')

/**
 * Create an explicit FoldState value object backed by a single `Map<string, 'collapse'|'expand'|'toggle'>`.
 * Replaces implicit WeakMaps so rendering never mutates fold state.
 */
export function createFoldState(initial = null) {
  const entries = new Map()

  const addLegacyKey = rawKey => {
    const key = String(rawKey ?? '')
    if (!key) return
    if (key.startsWith('collapse:')) {
      entries.set(key.slice('collapse:'.length), 'collapse')
    } else {
      entries.set(key, 'toggle')
    }
  }

  if (isFoldState(initial)) {
    for (const [k, v] of initial.entries()) entries.set(k, v)
  } else if (initial instanceof Map) {
    for (const [k, v] of initial.entries()) entries.set(String(k), normalizeFoldMode(v))
  } else if (initial instanceof Set || Array.isArray(initial)) {
    for (const item of initial) {
      if (Array.isArray(item) && item.length >= 2) {
        entries.set(String(item[0]), normalizeFoldMode(item[1]))
      } else {
        addLegacyKey(item)
      }
    }
  } else if (initial && typeof initial === 'object') {
    for (const [k, v] of Object.entries(initial)) {
      if (v) entries.set(k, normalizeFoldMode(v))
    }
  }

  return {
    [FOLD_STATE_BRAND]: true,
    get size() { return entries.size },
    has(key) { return entries.has(key) },
    get(key) { return entries.get(key) ?? null },
    set(key, mode = 'collapse') {
      entries.set(key, normalizeFoldMode(mode))
      return this
    },
    collapse(key) {
      entries.set(key, 'collapse')
      return this
    },
    expand(key) {
      entries.set(key, 'expand')
      return this
    },
    delete(key) { return entries.delete(key) },
    clear() { entries.clear() },
    keys() { return entries.keys() },
    values() { return entries.values() },
    entries() { return entries.entries() },
    [Symbol.iterator]() { return entries[Symbol.iterator]() },
  }
}

/** Read-only lookup supporting both `FoldState` and legacy `Set` without mutating. */
export function getFoldMode(folded, key) {
  if (!folded || !key) return null
  if (isFoldState(folded)) return folded.get(key)
  if (folded instanceof Set) {
    if (folded.has('collapse:' + key)) return 'collapse'
    if (folded.has(key)) return 'toggle'
  }
  return null
}

const firstFoldMode = (folded, keys) => {
  for (const key of keys) {
    const mode = getFoldMode(folded, key)
    if (mode !== null) return mode
  }
  return null
}

/** Resolve collapsed state for a Style 2 process group without mutating `folded`. */
export function resolveProcessCollapseState({
  groupId,
  memberIds = [],
  defaultCollapsed,
  folded,
  expanded,
}) {
  if (expanded?.has(groupId)) return false
  const mode = getFoldMode(folded, groupId) ?? firstFoldMode(folded, memberIds)
  if (mode === 'collapse') return true
  if (mode === 'expand') return false
  if (mode === 'toggle') return !defaultCollapsed
  return defaultCollapsed
}

/** Resolve whether a committed assistant message's thinking block should render expanded. */
export function resolveCommittedThinkOpen({
  thinkKey,
  hasReasoning,
  defaultThinkOpen,
  folded,
  expanded,
}) {
  if (!hasReasoning) return false
  if (expanded?.has(thinkKey)) return true
  const mode = getFoldMode(folded, thinkKey)
  if (mode === 'collapse') return false
  if (mode === 'expand') return true
  if (mode === 'toggle') return !defaultThinkOpen
  return defaultThinkOpen
}

/** Resolve whether a live streaming entry's thinking block should render expanded without mutating `folded`. */
export function resolveStreamThinkOpen({
  entryThinkKey,
  defaultStreamOpen,
  folded,
  expanded,
}) {
  if (expanded?.has(entryThinkKey) || expanded?.has('think:stream')) return true
  const mode = getFoldMode(folded, entryThinkKey) ?? getFoldMode(folded, 'think:stream')
  if (mode === 'collapse') return false
  if (mode === 'expand') return true
  if (mode === 'toggle') return !defaultStreamOpen
  return defaultStreamOpen
}

/** Apply post-cache unit folding to non-process units. */
export function applyUnitFolds(units, { folded, palette }) {
  if (!folded || folded.size === 0) return
  for (const unit of units) {
    if (unit.kind === 'process' || unit.lines.length === 0) continue
    const mode = getFoldMode(folded, unit.id)
      ?? (Array.isArray(unit.streamFoldKeys) ? firstFoldMode(folded, unit.streamFoldKeys) : null)
    if (mode !== 'collapse' && mode !== 'toggle') continue
    unit.folded = true
    const body = unit.lines[0] === '' ? unit.lines.slice(1) : unit.lines
    unit.lines = [palette.dim + '  \u2934 ' + LABELS.foldedUnit(body.length) + palette.reset]
  }
}

/** Id of the newest unit in `units` that actually drew something. */
export function pickLastVisibleUnitId(units) {
  for (let index = units.length - 1; index >= 0; index -= 1) {
    if (units[index].lines.length > 0) return units[index].id
  }
  return null
}

/** Find the best collapsible process group or thinking block target for Ctrl+O. */
export function pickToggleTarget(units, anchor = null) {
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

function setToggleOverride(folded, key, wasCollapsed, defaultCollapsed, keysToClear = [key]) {
  for (const k of keysToClear) folded.delete(k)
  const nextCollapsed = !wasCollapsed
  if (nextCollapsed !== defaultCollapsed) {
    folded.set(key, nextCollapsed ? 'collapse' : 'expand')
  }
  return nextCollapsed
}

/**
 * Toggle fold state for a unit ID or Style 2 member ID, normalizing to canonical unit.id
 * and clearing any member IDs on unfold so /fold and Ctrl+O stay consistent across styles.
 */
export function applyUnitFoldToggle(folded, units, idOrAnchor, { details = null } = {}) {
  const unit = units.find(u => u.id === idOrAnchor || u.memberIds?.includes(idOrAnchor))
  const canonicalId = unit?.id ?? idOrAnchor
  if (!isFoldState(folded)) return { id: canonicalId, folded: false }

  if (canonicalId === 'stream' && unit?.streamFoldKeys?.length) {
    const keys = ['stream', ...unit.streamFoldKeys]
    const mode = firstFoldMode(folded, keys)
    const wasFolded = mode === 'collapse' || mode === 'toggle'
    for (const k of keys) folded.delete(k)
    if (wasFolded) return { id: 'stream', folded: false }
    for (const k of unit.streamFoldKeys) folded.collapse(k)
    return { id: 'stream', folded: true }
  }

  const groupKeys = unit?.memberIds?.length
    ? Array.from(new Set([canonicalId, ...unit.memberIds]))
    : [canonicalId]

  if (unit?.kind === 'process') {
    const toolCallLevel = details?.toolCall ?? DEFAULTS.toolCall
    const toolResultLevel = details?.toolResult ?? DEFAULTS.toolResult
    const defaultCollapsed = !unit.hasPending && toolCallLevel === 'line' && toolResultLevel === 'collapsed'
    const wasCollapsed = resolveProcessCollapseState({
      groupId: canonicalId,
      memberIds: unit.memberIds ?? [],
      defaultCollapsed,
      folded,
    })
    const nextCollapsed = setToggleOverride(folded, canonicalId, wasCollapsed, defaultCollapsed, groupKeys)
    return { id: canonicalId, folded: nextCollapsed }
  }

  const mode = firstFoldMode(folded, groupKeys)
  const wasFolded = mode === 'collapse' || mode === 'toggle'
  const nextFolded = setToggleOverride(folded, canonicalId, wasFolded, false, groupKeys)
  return { id: canonicalId, folded: nextFolded }
}

/**
 * Toggle thinking block fold state, scoping active streaming thinking by turn/attempt.
 */
export function toggleThinkingFold(folded, state, id, options = {}) {
  if (!isFoldState(folded)) return false
  const reasoningMode = options?.details?.reasoning ?? DEFAULTS.reasoning

  if (id === 'stream') {
    const style = normalizeProcessStyle(options?.processStyle)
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
    const defaultOpen = reasoningMode === 'full' || (style === 2 && Boolean(targetEntry?.activelyThinking))
    const wasOpen = resolveStreamThinkOpen({ entryThinkKey: targetKey, defaultStreamOpen: defaultOpen, folded })
    return setToggleOverride(folded, targetKey, !wasOpen, !defaultOpen, ['think:stream', targetKey])
  }

  const thinkKey = 'think:' + id
  const defaultOpen = reasoningMode === 'full'
  const wasOpen = resolveCommittedThinkOpen({ thinkKey, hasReasoning: true, defaultThinkOpen: defaultOpen, folded })
  return setToggleOverride(folded, thinkKey, !wasOpen, !defaultOpen, [thinkKey])
}
