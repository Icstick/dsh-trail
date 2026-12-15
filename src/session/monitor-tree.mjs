// Pure monitor tree builder and filter/flattener for parallel sessions and subagents.
// Stays strictly dsh-trail/core-safe: zero imports from src/ui/*, src/daemon/*, or smol-toml.
import {
  buildSessionIndex,
  cleanInline,
  SUBAGENT_ORIGIN,
} from './session-index.mjs'
import {
  THIN_RAIL,
  TREE_BRANCH,
  TREE_LAST,
} from '../render/symbols.mjs'

export const DEFAULT_RECENT_DONE_MS = 60_000

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

const toIdSet = value => {
  if (value instanceof Set) return value
  if (!value) return new Set()
  const out = new Set()
  try {
    for (const item of value) {
      const id = cleanInline(item)
      if (id) out.add(id)
    }
  } catch {
    return new Set()
  }
  return out
}

const lookupById = (collection, id) => {
  if (!collection || !id) return undefined
  if (collection instanceof Map) return collection.get(id)
  if (typeof collection === 'object') return Object.hasOwn(collection, id) ? collection[id] : undefined
  return undefined
}

const resolvePendingInfo = rawPending => {
  if (!rawPending) return { hasPending: false, pendingCount: 0, pendingTool: '' }
  if (typeof rawPending === 'number') {
    const count = Number.isFinite(rawPending) && rawPending > 0 ? Math.floor(rawPending) : 0
    return { hasPending: count > 0, pendingCount: count, pendingTool: '' }
  }
  if (Array.isArray(rawPending)) {
    const count = rawPending.length
    if (count === 0) return { hasPending: false, pendingCount: 0, pendingTool: '' }
    const first = rawPending[0]
    const rawTool = first?.request?.toolName
      ?? first?.toolName
      ?? first?.questions?.[0]?.question
      ?? first?.event
      ?? ''
    return {
      hasPending: true,
      pendingCount: count,
      pendingTool: cleanInline(rawTool),
    }
  }
  if (typeof rawPending === 'object') {
    const count = isFiniteNumber(rawPending.count)
      ? Math.max(0, Math.floor(rawPending.count))
      : (rawPending.hasPending ? 1 : 0)
    const rawTool = rawPending.toolName ?? rawPending.pendingTool ?? rawPending.tool ?? ''
    return {
      hasPending: count > 0 || Boolean(rawPending.hasPending),
      pendingCount: count > 0 ? count : (rawPending.hasPending ? 1 : 0),
      pendingTool: cleanInline(rawTool),
    }
  }
  return { hasPending: false, pendingCount: 0, pendingTool: '' }
}

const resolveStatus = ({ hasPending, running, summary, updatedAt, now, recentDoneMs }) => {
  if (hasPending) return 'pending'
  const lastError = cleanInline(summary?.lastError ?? '')
  const lastStatus = summary?.lastStatus ?? null
  if (lastStatus === 'error' || (lastError !== '' && !running)) return 'error'
  if (running) return 'running'
  if (lastStatus === 'done') {
    const doneAt = isFiniteNumber(summary?.completedAt)
      ? summary.completedAt
      : (isFiniteNumber(summary?.updatedAt) ? summary.updatedAt : updatedAt)
    if (!isFiniteNumber(doneAt) || doneAt <= 0 || now - doneAt <= recentDoneMs) {
      return 'done'
    }
  }
  return 'idle'
}

const compareNodes = (a, b) => {
  if (a.hasPending !== b.hasPending) return a.hasPending ? -1 : 1
  if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1
  if (a.running !== b.running) return a.running ? -1 : 1
  const dt = (b.updatedAt || 0) - (a.updatedAt || 0)
  if (dt !== 0) return dt
  return String(a.id).localeCompare(String(b.id))
}

const sortTreeRecursive = nodes => {
  nodes.sort(compareNodes)
  for (const node of nodes) {
    if (node.children.length > 0) sortTreeRecursive(node.children)
  }
}

/**
 * Build a sorted parent-child forest of active/historical sessions and subagents.
 */
export function buildMonitorTree(rawSessions, options = {}) {
  const {
    archivedIds = null,
    pendingBySession = null,
    summariesBySession = null,
    watchedIds = null,
    pinnedIds = null,
    now = Date.now(),
    recentDoneMs = DEFAULT_RECENT_DONE_MS,
  } = options && typeof options === 'object' ? options : {}

  const clockNow = isFiniteNumber(now) ? now : Date.now()
  const doneWindowMs = isFiniteNumber(recentDoneMs) && recentDoneMs >= 0 ? recentDoneMs : DEFAULT_RECENT_DONE_MS
  const watchedSet = toIdSet(watchedIds)
  const pinnedSet = toIdSet(pinnedIds)

  const { entries } = buildSessionIndex(rawSessions, {
    archived: archivedIds,
    includeSubagents: true,
  })

  const nodes = []
  const nodeById = new Map()

  for (const entry of entries) {
    if (!entry.id || nodeById.has(entry.id)) continue
    const summary = lookupById(summariesBySession, entry.id) ?? null
    const pendingInfo = resolvePendingInfo(lookupById(pendingBySession, entry.id))
    const running = Boolean(entry.running || summary?.running)
    const summaryUpdatedAt = isFiniteNumber(summary?.updatedAt) ? summary.updatedAt : 0
    const updatedAt = Math.max(entry.updatedAt || 0, summaryUpdatedAt)
    const lastError = cleanInline(summary?.lastError ?? '')
    const contextPercent = isFiniteNumber(summary?.contextPercent)
      ? Math.max(0, Math.round(summary.contextPercent))
      : null
    const status = resolveStatus({
      hasPending: pendingInfo.hasPending,
      running,
      summary,
      updatedAt,
      now: clockNow,
      recentDoneMs: doneWindowMs,
    })

    const node = {
      id: entry.id,
      title: entry.title,
      cwd: entry.cwd,
      updatedAt,
      running,
      origin: entry.origin,
      parentSessionId: entry.parentSessionId,
      isSubagent: entry.origin === SUBAGENT_ORIGIN || Boolean(entry.parentSessionId),
      isPinned: pinnedSet.has(entry.id),
      isWatched: watchedSet.has(entry.id),
      hasPending: pendingInfo.hasPending,
      pendingCount: pendingInfo.pendingCount,
      pendingTool: pendingInfo.pendingTool,
      currentTool: cleanInline(summary?.currentTool ?? ''),
      lastTool: cleanInline(summary?.lastTool ?? ''),
      status,
      contextPercent,
      lastError,
      resultPreview: status === 'done' ? cleanInline(summary?.resultPreview ?? '') : '',
      turnStartedAt: isFiniteNumber(summary?.turnStartedAt) ? summary.turnStartedAt : null,
      lastTurnDurationMs: isFiniteNumber(summary?.lastTurnDurationMs) ? summary.lastTurnDurationMs : null,
      children: [],
    }
    nodes.push(node)
    nodeById.set(node.id, node)
  }

  const roots = []
  const attachedParent = new Map()

  const wouldCreateCycle = (childId, parentId) => {
    const visited = new Set([childId])
    let cur = parentId
    while (cur) {
      if (visited.has(cur)) return true
      visited.add(cur)
      cur = attachedParent.get(cur) ?? null
    }
    return false
  }

  for (const node of nodes) {
    const parentId = node.parentSessionId
    if (
      node.isSubagent
      && parentId
      && parentId !== node.id
      && nodeById.has(parentId)
      && !wouldCreateCycle(node.id, parentId)
    ) {
      attachedParent.set(node.id, parentId)
      nodeById.get(parentId).children.push(node)
    } else {
      roots.push(node)
    }
  }

  sortTreeRecursive(roots)
  return roots
}

const foldPath = value => String(value ?? '').replace(/\\/gu, '/').toLowerCase()

const nodeMatchesQuery = (node, needle, foldedNeedle) => {
  if (!needle) return true
  if (String(node.title ?? '').toLowerCase().includes(needle)) return true
  if (String(node.id ?? '').toLowerCase().includes(needle)) return true
  if (foldPath(node.cwd).includes(foldedNeedle)) return true
  if (String(node.currentTool ?? '').toLowerCase().includes(needle)) return true
  if (String(node.pendingTool ?? '').toLowerCase().includes(needle)) return true
  if (String(node.lastError ?? '').toLowerCase().includes(needle)) return true
  return false
}

const buildFilterText = node => [
  node.title,
  node.id,
  node.cwd,
  node.currentTool,
  node.pendingTool,
  node.lastError,
].filter(Boolean).join(' ')

const filterBranch = (nodes, needle, foldedNeedle) => {
  if (!Array.isArray(nodes) || nodes.length === 0) return []
  const out = []
  for (const node of nodes) {
    if (!node) continue
    const keptChildren = filterBranch(node.children, needle, foldedNeedle)
    if (nodeMatchesQuery(node, needle, foldedNeedle) || keptChildren.length > 0) {
      out.push({ node, children: keptChildren })
    }
  }
  return out
}

const buildTreePrefix = (depth, isLastChild, ancestorLastFlags) => {
  if (depth <= 0) return ''
  let prefix = ''
  for (let i = 1; i < ancestorLastFlags.length; i += 1) {
    prefix += ancestorLastFlags[i] ? '  ' : THIN_RAIL + ' '
  }
  return prefix + (isLastChild ? TREE_LAST : TREE_BRANCH) + ' '
}

/**
 * Filter a monitor tree by query (retaining ancestors of matching descendants)
 * and flatten it into renderable rows with single-cell-safe tree prefixes.
 */
export function flattenMonitorTree(roots, { query = '' } = {}) {
  const needle = cleanInline(query).toLowerCase()
  const foldedNeedle = needle.replace(/\\/gu, '/')
  const filteredRoots = filterBranch(roots, needle, foldedNeedle)
  const rows = []

  const walk = (items, depth, ancestorLastFlags) => {
    for (let i = 0; i < items.length; i += 1) {
      const { node, children } = items[i]
      const isLastChild = i === items.length - 1
      const treePrefix = buildTreePrefix(depth, isLastChild, ancestorLastFlags)
      rows.push({
        node,
        depth,
        isLastChild,
        treePrefix,
        filterText: buildFilterText(node),
      })
      if (children.length > 0) {
        walk(children, depth + 1, [...ancestorLastFlags, isLastChild])
      }
    }
  }

  walk(filteredRoots, 0, [])
  return rows
}
