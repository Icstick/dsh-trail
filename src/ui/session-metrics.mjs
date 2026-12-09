// Memoized session telemetry selectors and stale-while-revalidate Git branch lookup.
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { cleanInline } from '../render/text-utils.mjs'

const EPOCH_MS_THRESHOLD = 1_000_000_000_000
const STREAM_STALE_MS = 1500
const MAX_BRANCH_CACHE = 200

export const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

export const isEpochSkewed = (startedAt, endedAt) => (
  isFiniteNumber(startedAt) && isFiniteNumber(endedAt)
  && endedAt >= EPOCH_MS_THRESHOLD && startedAt < EPOCH_MS_THRESHOLD
)

/** Compute non-negative elapsed milliseconds while guarding epoch-1970 vs wall-clock skew. */
export const safeElapsedMs = (startedAt, endedAt, now = null) => {
  const end = isFiniteNumber(endedAt) ? endedAt : now
  if (!isFiniteNumber(startedAt) || !isFiniteNumber(end)) return null
  if (isEpochSkewed(startedAt, end)) return null
  return Math.max(0, end - startedAt)
}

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
    const elapsedMs = safeElapsedMs(turnStart, null, clockNow)
    const streamChars = isFiniteNumber(extra?.streamChars) && extra.streamChars > 0 ? extra.streamChars : activeChars
    const streamStart = isFiniteNumber(extra?.streamStartedAt) ? extra.streamStartedAt : minActiveStart
    const streamElapsedMs = safeElapsedMs(streamStart, null, clockNow)
    const extraUpdatedAt = isFiniteNumber(extra?.streamUpdatedAt) ? extra.streamUpdatedAt : null
    let lastDeltaAt = null
    if (extraUpdatedAt !== null && activeUpdatedAt !== null) lastDeltaAt = Math.max(extraUpdatedAt, activeUpdatedAt)
    else if (extraUpdatedAt !== null) lastDeltaAt = extraUpdatedAt
    else if (activeUpdatedAt !== null) lastDeltaAt = activeUpdatedAt
    const deltaAgeMs = safeElapsedMs(lastDeltaAt, null, clockNow)
    const deltaFresh = deltaAgeMs !== null && (clockNow - lastDeltaAt <= STREAM_STALE_MS)
    const activelyStreaming = Boolean(
      (hasOpenStreamEntry && (lastDeltaAt === null || deltaFresh))
      || (streamChars > 0 && deltaFresh),
    )
    const latestUpdate = Math.max(
      clockNow,
      extraUpdatedAt ?? clockNow,
      activeUpdatedAt ?? clockNow,
    )
    const rateCps = activelyStreaming && streamChars > 0 && streamElapsedMs !== null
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

const activityCache = new WeakMap()

const createEmptyActivity = () => ({
  length: 0,
  first: undefined,
  anchorLast: undefined,
  activeJobs: new Set(),
  activeAgents: new Set(),
  pendingTools: new Set(),
  unkeyedJobs: 0,
  unkeyedAgents: 0,
  unkeyedTools: 0,
})

function applyEventToActivity(acc, ev) {
  const data = ev?.data ?? {}
  const type = ev?.type
  if (type === 'job/registered') {
    const id = data.jobId ?? data.id
    if (id !== undefined && id !== null && String(id) !== '') acc.activeJobs.add(String(id))
    else acc.unkeyedJobs += 1
  } else if (type === 'job/settled') {
    const id = data.jobId ?? data.id
    if (id !== undefined && id !== null && String(id) !== '') acc.activeJobs.delete(String(id))
    else acc.unkeyedJobs = Math.max(0, acc.unkeyedJobs - 1)
  } else if (type === 'subagent/start') {
    const id = data.subagentId ?? data.id ?? data.agentId
    if (id !== undefined && id !== null && String(id) !== '') acc.activeAgents.add(String(id))
    else acc.unkeyedAgents += 1
  } else if (type === 'subagent/end') {
    const id = data.subagentId ?? data.id ?? data.agentId
    if (id !== undefined && id !== null && String(id) !== '') acc.activeAgents.delete(String(id))
    else acc.unkeyedAgents = Math.max(0, acc.unkeyedAgents - 1)
  } else if (type === 'tool/call') {
    const cid = data.callId ?? data.id
    if (cid !== undefined && cid !== null && String(cid) !== '') acc.pendingTools.add(String(cid))
    else acc.unkeyedTools += 1
  } else if (type === 'tool/result') {
    const cid = data.message?.toolCallId ?? data.toolCallId ?? data.callId ?? data.id
    if (cid !== undefined && cid !== null && String(cid) !== '') acc.pendingTools.delete(String(cid))
    else acc.unkeyedTools = Math.max(0, acc.unkeyedTools - 1)
  }
}

/**
 * Single-pass watermark-memoized scan of `state.events` returning active background
 * counts and active tool-call presence. Incremental for append-only arrays; safely
 * resets on slice/prepend/in-place truncation.
 */
export function selectEventActivity(state) {
  const events = Array.isArray(state?.events) ? state.events : null
  if (!events || events.length === 0) {
    return { jobs: 0, agents: 0, hasActiveTool: false }
  }
  let acc = activityCache.get(events)
  let startIdx = 0
  if (
    acc
    && events.length >= acc.length
    && events[0] === acc.first
    && (acc.length === 0 || events[acc.length - 1] === acc.anchorLast)
  ) {
    startIdx = acc.length
  } else {
    acc = createEmptyActivity()
    activityCache.set(events, acc)
  }
  if (startIdx < events.length) {
    for (let i = startIdx; i < events.length; i += 1) {
      applyEventToActivity(acc, events[i])
    }
    acc.length = events.length
    acc.first = events[0]
    acc.anchorLast = events[events.length - 1]
  }
  return {
    jobs: acc.activeJobs.size + acc.unkeyedJobs,
    agents: acc.activeAgents.size + acc.unkeyedAgents,
    hasActiveTool: acc.pendingTools.size > 0 || acc.unkeyedTools > 0,
  }
}

export function countActiveBackground(state) {
  const { jobs, agents } = selectEventActivity(state)
  return { jobs, agents }
}

export function hasActiveToolCall(state) {
  return selectEventActivity(state).hasActiveTool
}

/**
 * Unified memoized selector for status bar and sidepanel telemetry.
 * `toolsRunning` unifies Layout B & C semantics: active tool call or background
 * job/subagent while text tokens are not actively streaming.
 */
export function selectSessionMetrics(state, extra = {}, now = Date.now()) {
  const contextPressure = resolveContextPressure(state)
  const timing = resolveTimingStats(state, extra, now)
  const activity = selectEventActivity(state)
  const bgCounts = { jobs: activity.jobs, agents: activity.agents }
  const hasActiveTool = activity.hasActiveTool
  const toolsRunning = Boolean(
    extra?.running
    && (hasActiveTool || bgCounts.jobs > 0 || bgCounts.agents > 0)
    && !timing.activelyStreaming,
  )
  return { contextPressure, timing, bgCounts, hasActiveTool, toolsRunning }
}

const gitBranchCache = new Map()
const inFlightGitRefresh = new Map()
let cacheEpoch = 0

export function clearGitBranchCache() {
  cacheEpoch += 1
  gitBranchCache.clear()
  inFlightGitRefresh.clear()
}

export const parseGitHead = content => {
  const head = String(content ?? '').trim()
  if (!head) return null
  if (head.startsWith('ref:')) {
    const ref = head.slice(4).trim()
    if (!ref) return null
    const branch = ref.startsWith('refs/heads/')
      ? ref.slice('refs/heads/'.length)
      : (ref.split('/').pop() || ref)
    return cleanInline(branch) || null
  }
  if (/^[0-9a-f]{7,64}$/i.test(head)) {
    return head.slice(0, 7)
  }
  return null
}

async function lookupLocalGitBranchAsync(resolvedCwd) {
  try {
    const rootStat = await stat(resolvedCwd)
    if (!rootStat.isDirectory()) return null
  } catch {
    return null
  }

  let dir = resolvedCwd
  while (true) {
    const gitPath = join(dir, '.git')
    let st = null
    try {
      st = await stat(gitPath)
    } catch {
      st = null
    }
    if (st) {
      try {
        let headPath = null
        if (st.isDirectory()) {
          headPath = join(gitPath, 'HEAD')
        } else if (st.isFile()) {
          const ptr = await readFile(gitPath, 'utf8')
          const m = /^gitdir:\s*(.+)$/im.exec(ptr)
          if (m) {
            const rawDir = m[1].trim()
            const gitDir = isAbsolute(rawDir) ? rawDir : resolve(dir, rawDir)
            headPath = join(gitDir, 'HEAD')
          }
        }
        if (headPath) {
          const headText = await readFile(headPath, 'utf8')
          return parseGitHead(headText)
        }
      } catch {
        return null
      }
      return null
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Asynchronously read `.git/HEAD` (or worktree `gitdir`) and update the branch cache.
 * Concurrent calls for the same directory coalesce onto a single in-flight promise.
 */
export function refreshGitBranch(cwd, { isLocal = true, now = Date.now(), lookup = null, onUpdate = null } = {}) {
  if (!isLocal || typeof cwd !== 'string') return Promise.resolve(null)
  const trimmed = cwd.trim()
  if (!trimmed) return Promise.resolve(null)
  const resolvedCwd = resolve(trimmed)
  const existing = inFlightGitRefresh.get(resolvedCwd)
  if (existing) return existing

  const epochAtStart = cacheEpoch
  const clockNow = isFiniteNumber(now) ? now : Date.now()
  const task = (async () => {
    try {
      const branch = typeof lookup === 'function'
        ? await lookup(resolvedCwd)
        : await lookupLocalGitBranchAsync(resolvedCwd)
      if (epochAtStart !== cacheEpoch) return null
      const normalized = branch ?? null
      const prev = gitBranchCache.get(resolvedCwd)
      if (gitBranchCache.size >= MAX_BRANCH_CACHE) gitBranchCache.clear()
      gitBranchCache.set(resolvedCwd, { branch: normalized, at: clockNow })
      if (typeof onUpdate === 'function' && prev?.branch !== normalized) {
        onUpdate(normalized, resolvedCwd)
      }
      return normalized
    } catch {
      return null
    } finally {
      if (inFlightGitRefresh.get(resolvedCwd) === task) {
        inFlightGitRefresh.delete(resolvedCwd)
      }
    }
  })()

  inFlightGitRefresh.set(resolvedCwd, task)
  return task
}

/**
 * Stale-while-revalidate synchronous selector for the render hot path (zero sync disk I/O).
 * Returns cached branch if fresh, or stale branch while scheduling an async background refresh.
 * Accepts an optional synchronous `lookup(resolvedCwd)` injection for deterministic tests.
 */
export function resolveGitBranch(cwd, {
  isLocal = true,
  now = Date.now(),
  cacheTtlMs = 3000,
  lookup = null,
  onUpdate = null,
} = {}) {
  if (!isLocal || typeof cwd !== 'string') return null
  const trimmed = cwd.trim()
  if (!trimmed) return null
  const resolvedCwd = resolve(trimmed)
  const hit = gitBranchCache.get(resolvedCwd)
  const clockNow = isFiniteNumber(now) ? now : Date.now()
  const fresh = Boolean(hit && clockNow >= hit.at && clockNow - hit.at < cacheTtlMs)
  if (fresh) return hit.branch

  if (typeof lookup === 'function') {
    const result = lookup(resolvedCwd)
    if (result && typeof result.then === 'function') {
      void refreshGitBranch(resolvedCwd, { isLocal: true, now: clockNow, lookup: () => result, onUpdate })
      return hit && clockNow >= hit.at ? hit.branch : null
    }
    const normalized = result ?? null
    if (gitBranchCache.size >= MAX_BRANCH_CACHE) gitBranchCache.clear()
    gitBranchCache.set(resolvedCwd, { branch: normalized, at: clockNow })
    return normalized
  }

  void refreshGitBranch(resolvedCwd, { isLocal: true, now: clockNow, onUpdate })
  return hit && clockNow >= hit.at ? hit.branch : null
}
