// Memoized session telemetry selectors and stale-while-revalidate Git branch & status lookup.
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { cleanInline } from '../render/text-utils.mjs'
import { isEditToolName, extractEditDiffSummary } from './diff.mjs'
import { clipFlat } from './width.mjs'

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

// ---------------------------------------------------------------------------
// Incremental recent activity selector (zero extra RPC)
// ---------------------------------------------------------------------------

const MAX_RECENT_FILES_BUF = 20
const MAX_RECENT_TOOLS_BUF = 20
const recentActivityCache = new WeakMap()

const TOOL_VERB_ALIASES = new Map([
  ['read', 'read'],
  ['read_file', 'read'],
  ['view_file', 'read'],
  ['cat', 'read'],
  ['read_resource', 'read'],
  ['edit', 'edit'],
  ['edit_file', 'edit'],
  ['replace_file_content', 'edit'],
  ['multi_replace_file_content', 'edit'],
  ['str_replace', 'edit'],
  ['str_replace_editor', 'edit'],
  ['write', 'edit'],
  ['write_file', 'edit'],
  ['write_to_file', 'edit'],
  ['create_file', 'edit'],
  ['patch', 'edit'],
  ['apply_patch', 'edit'],
  ['bash', 'bash'],
  ['sh', 'bash'],
  ['pwsh', 'bash'],
  ['powershell', 'bash'],
  ['run_command', 'bash'],
  ['exec', 'bash'],
  ['shell', 'bash'],
  ['terminal', 'bash'],
  ['run_code', 'ptc'],
  ['ptc', 'ptc'],
  ['ptc_dispatch', 'ptc'],
  ['grep', 'grep'],
  ['grep_search', 'grep'],
  ['ripgrep', 'grep'],
  ['rg', 'grep'],
  ['glob', 'glob'],
  ['find_by_name', 'glob'],
  ['find_files', 'glob'],
  ['list_dir', 'glob'],
  ['search_web', 'web'],
  ['web_search', 'web'],
  ['fetch', 'web'],
  ['read_url_content', 'web'],
])

const conciseToolVerb = name => {
  const clean = cleanInline(name, 'tool')
  const lower = clean.toLowerCase()
  if (TOOL_VERB_ALIASES.has(lower)) return TOOL_VERB_ALIASES.get(lower)
  const parts = lower.split(/(?:__|::|\.|\/)/u)
  const base = parts[parts.length - 1] || lower
  if (TOOL_VERB_ALIASES.has(base)) return TOOL_VERB_ALIASES.get(base)
  return clipFlat(base || clean, 14) || 'tool'
}

const parseArgsObject = raw => {
  if (!raw) return null
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
    try {
      const parsed = JSON.parse(trimmed)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }
  return null
}

const extractEditFilePath = data => {
  const args = parseArgsObject(data?.arguments ?? data?.input)
  const raw = args
    ? (args.file_path ?? args.path ?? args.TargetFile ?? args.AbsolutePath)
    : (data?.file_path ?? data?.path ?? data?.TargetFile ?? data?.AbsolutePath)
  if (raw === null || raw === undefined) return ''
  return cleanInline(String(raw))
}

const extractToolTargetLocal = data => {
  const raw = data?.arguments ?? data?.input
  const args = parseArgsObject(raw)
  if (args) {
    const candidates = [
      args.file_path,
      args.path,
      args.TargetFile,
      args.AbsolutePath,
      args.command,
      args.cmd,
      args.CommandLine,
      args.pattern,
      args.query,
      args.description,
      args.url,
    ]
    for (const c of candidates) {
      if (c === null || c === undefined) continue
      const clipped = clipFlat(String(c), 80)
      if (clipped) return clipped
    }
    return ''
  }
  if (typeof raw === 'string') return clipFlat(raw, 60)
  return ''
}

const normalizeFileKey = filePath => {
  const posix = String(filePath ?? '').replace(/\\/gu, '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? posix.toLowerCase() : posix
}

const createEmptyRecentActivity = () => ({
  length: 0,
  first: undefined,
  anchorLast: undefined,
  pendingCalls: new Map(),
  recentFiles: [],
  recentTools: [],
})

function upsertRecentFile(acc, { path, name, seq, additions = 0, deletions = 0 }) {
  if (!path) return
  const key = normalizeFileKey(path)
  if (!key) return
  const idx = acc.recentFiles.findIndex(item => item.key === key)
  if (idx !== -1) {
    const existing = acc.recentFiles.splice(idx, 1)[0]
    existing.path = path
    existing.name = name
    existing.seq = seq
    existing.additions += additions
    existing.deletions += deletions
    acc.recentFiles.unshift(existing)
  } else {
    acc.recentFiles.unshift({
      key,
      path,
      name,
      seq,
      additions,
      deletions,
    })
    if (acc.recentFiles.length > MAX_RECENT_FILES_BUF) {
      acc.recentFiles.length = MAX_RECENT_FILES_BUF
    }
  }
}

function adjustRecentFileDiff(acc, filePath, deltaAdd, deltaDel) {
  if (!filePath || (deltaAdd === 0 && deltaDel === 0)) return
  const key = normalizeFileKey(filePath)
  const item = acc.recentFiles.find(entry => entry.key === key)
  if (!item) return
  item.additions = Math.max(0, item.additions + deltaAdd)
  item.deletions = Math.max(0, item.deletions + deltaDel)
}

function pushRecentTool(acc, entry) {
  acc.recentTools.unshift(entry)
  if (acc.recentTools.length > MAX_RECENT_TOOLS_BUF) {
    acc.recentTools.length = MAX_RECENT_TOOLS_BUF
  }
}

function applyEventToRecentActivity(acc, ev, index) {
  const type = ev?.type
  const data = ev?.data ?? {}
  const seq = isFiniteNumber(ev?.seq) ? ev.seq : index

  if (type === 'tool/call') {
    const name = cleanInline(data.name ?? data.toolName, 'tool')
    const verb = conciseToolVerb(name)
    const isEdit = isEditToolName(name)
    const filePath = isEdit ? extractEditFilePath(data) : ''
    const target = extractToolTargetLocal(data)
    const diff = isEdit ? extractEditDiffSummary(data, null) : null
    const add = diff?.additions ?? 0
    const del = diff?.deletions ?? 0

    if (isEdit && filePath) {
      upsertRecentFile(acc, { path: filePath, name, seq, additions: add, deletions: del })
    }

    const cid = data.callId ?? data.id
    if (cid !== undefined && cid !== null && String(cid) !== '') {
      acc.pendingCalls.set(String(cid), {
        name,
        verb,
        target,
        filePath,
        isEdit,
        seq,
        callData: data,
        recordedAdd: add,
        recordedDel: del,
      })
    }
  } else if (type === 'tool/result') {
    const cid = data.message?.toolCallId ?? data.toolCallId ?? data.callId ?? data.id
    const key = cid !== undefined && cid !== null && String(cid) !== '' ? String(cid) : null
    const pending = key ? acc.pendingCalls.get(key) : null
    if (!pending) return
    acc.pendingCalls.delete(key)

    const isError = Boolean(data.message?.isError ?? data.isError)
    if (pending.isEdit && pending.filePath) {
      const diff = extractEditDiffSummary(pending.callData, data)
      if (diff) {
        adjustRecentFileDiff(
          acc,
          pending.filePath,
          diff.additions - pending.recordedAdd,
          diff.deletions - pending.recordedDel,
        )
      }
    }
    pushRecentTool(acc, {
      name: pending.name,
      verb: pending.verb,
      target: pending.target,
      ok: !isError,
      seq,
    })
  } else if (type === 'tool/ptc-dispatch') {
    const name = cleanInline(data.name ?? data.toolName, 'tool')
    const verb = conciseToolVerb(name)
    const isEdit = isEditToolName(name)
    const filePath = isEdit ? extractEditFilePath(data) : ''
    const target = extractToolTargetLocal(data)
    const isError = Boolean(data.isError ?? data.message?.isError)

    if (isEdit && filePath) {
      const diff = extractEditDiffSummary(data, data)
      upsertRecentFile(acc, {
        path: filePath,
        name,
        seq,
        additions: diff?.additions ?? 0,
        deletions: diff?.deletions ?? 0,
      })
    }
    pushRecentTool(acc, {
      name,
      verb,
      target,
      ok: !isError,
      seq,
    })
  }
}

/**
 * Incrementally extract recent agent-edited files (MRU) and terminal tool
 * outcomes from `state.events` with zero extra RPC using a WeakMap watermark.
 */
export function selectRecentActivity(state, { maxFiles = 5, maxTools = 4 } = {}) {
  const events = Array.isArray(state?.events) ? state.events : null
  if (!events || events.length === 0) {
    return { recentFiles: [], recentTools: [] }
  }
  let acc = recentActivityCache.get(events)
  let startIdx = 0
  if (
    acc
    && events.length >= acc.length
    && events[0] === acc.first
    && (acc.length === 0 || events[acc.length - 1] === acc.anchorLast)
  ) {
    startIdx = acc.length
  } else {
    acc = createEmptyRecentActivity()
    recentActivityCache.set(events, acc)
  }
  if (startIdx < events.length) {
    for (let i = startIdx; i < events.length; i += 1) {
      applyEventToRecentActivity(acc, events[i], i)
    }
    acc.length = events.length
    acc.first = events[0]
    acc.anchorLast = events[events.length - 1]
  }
  const fileCap = Math.max(0, Math.min(MAX_RECENT_FILES_BUF, Math.trunc(Number(maxFiles) || 0)))
  const toolCap = Math.max(0, Math.min(MAX_RECENT_TOOLS_BUF, Math.trunc(Number(maxTools) || 0)))
  return {
    recentFiles: fileCap > 0
      ? acc.recentFiles.slice(0, fileCap).map(({ path, name, seq, additions, deletions }) => ({
        path,
        name,
        seq,
        additions,
        deletions,
      }))
      : [],
    recentTools: toolCap > 0
      ? acc.recentTools.slice(0, toolCap).map(({ name, verb, target, ok, seq }) => ({
        name,
        verb,
        target,
        ok,
        seq,
      }))
      : [],
  }
}

// ---------------------------------------------------------------------------
// Stale-while-revalidate Git branch + dirty status summary
// ---------------------------------------------------------------------------

const gitStatusCache = new Map()
const inFlightGitStatusRefresh = new Map()
const activeGitStatusControllers = new Map()
let statusCacheEpoch = 0

export function cancelGitStatusProbes(cwd = null) {
  if (typeof cwd === 'string' && cwd.trim()) {
    const resolvedCwd = resolve(cwd.trim())
    const controllers = activeGitStatusControllers.get(resolvedCwd)
    if (controllers) {
      for (const controller of controllers) {
        try { controller.abort() } catch {}
      }
      activeGitStatusControllers.delete(resolvedCwd)
    }
    inFlightGitStatusRefresh.delete(resolvedCwd)
    return
  }
  for (const controllers of activeGitStatusControllers.values()) {
    for (const controller of controllers) {
      try { controller.abort() } catch {}
    }
  }
  activeGitStatusControllers.clear()
  inFlightGitStatusRefresh.clear()
}

export function clearGitStatusCache() {
  statusCacheEpoch += 1
  gitStatusCache.clear()
  cancelGitStatusProbes()
}

export function formatGitStatusText(branch, modified = 0, untracked = 0) {
  const cleanBranch = cleanInline(branch)
  if (!cleanBranch) return null
  const m = Math.max(0, Math.trunc(Number(modified) || 0))
  const u = Math.max(0, Math.trunc(Number(untracked) || 0))
  if (m === 0 && u === 0) return cleanBranch
  const parts = []
  if (m > 0) parts.push('M' + m)
  if (u > 0) parts.push('?' + u)
  return `${cleanBranch} (${parts.join(' ')})`
}

export function parseGitStatusPorcelainV2(output) {
  if (typeof output !== 'string' || !output.trim()) return null
  let head = null
  let oid = null
  let modified = 0
  let untracked = 0
  for (const rawLine of output.split(/\r?\n/u)) {
    if (!rawLine) continue
    if (rawLine.startsWith('# branch.head ')) {
      head = rawLine.slice('# branch.head '.length).trim()
    } else if (rawLine.startsWith('# branch.oid ')) {
      oid = rawLine.slice('# branch.oid '.length).trim()
    } else if (rawLine.startsWith('1 ') || rawLine.startsWith('2 ') || rawLine.startsWith('u ')) {
      modified += 1
    } else if (rawLine.startsWith('? ')) {
      untracked += 1
    }
  }
  let branch = null
  if (head && head !== '(detached)' && head !== '(initial)') {
    branch = cleanInline(head)
  } else if (oid && /^[0-9a-f]{7,64}$/i.test(oid)) {
    branch = oid.slice(0, 7)
  } else if (head === '(initial)') {
    branch = 'HEAD'
  }
  if (!branch) return null
  const dirtyText = formatGitStatusText(branch, modified, untracked)
  return {
    branch,
    modified,
    untracked,
    dirty: modified > 0 || untracked > 0,
    dirtyText,
  }
}

function normalizeGitStatusSummary(raw) {
  if (!raw) return null
  if (typeof raw === 'string') return parseGitStatusPorcelainV2(raw)
  if (typeof raw === 'object') {
    const branch = cleanInline(raw.branch ?? '')
    if (!branch) return null
    const modified = Math.max(0, Math.trunc(Number(raw.modified) || 0))
    const untracked = Math.max(0, Math.trunc(Number(raw.untracked) || 0))
    const dirtyText = (typeof raw.dirtyText === 'string' && cleanInline(raw.dirtyText))
      || formatGitStatusText(branch, modified, untracked)
    return {
      branch,
      modified,
      untracked,
      dirty: modified > 0 || untracked > 0,
      dirtyText,
    }
  }
  return null
}

async function lookupLocalGitStatusAsync(resolvedCwd, signal = null) {
  if (signal?.aborted) return null
  try {
    const rootStat = await stat(resolvedCwd)
    if (!rootStat.isDirectory()) return null
  } catch {
    return null
  }
  if (signal?.aborted) return null
  return await new Promise(resolvePromise => {
    execFile(
      'git',
      ['status', '--porcelain=v2', '--branch'],
      {
        cwd: resolvedCwd,
        timeout: 1500,
        windowsHide: true,
        maxBuffer: 512 * 1024,
        ...(signal ? { signal } : {}),
      },
      (err, stdout) => {
        if (err || typeof stdout !== 'string') {
          resolvePromise(null)
          return
        }
        resolvePromise(parseGitStatusPorcelainV2(stdout))
      },
    )
  })
}

const gitStatusChanged = (prevSummary, nextSummary) => {
  if (!prevSummary && !nextSummary) return false
  if (!prevSummary || !nextSummary) return true
  return (
    prevSummary.branch !== nextSummary.branch
    || prevSummary.modified !== nextSummary.modified
    || prevSummary.untracked !== nextSummary.untracked
    || prevSummary.dirtyText !== nextSummary.dirtyText
  )
}

/**
 * Asynchronously probe read-only `git status --porcelain=v2 --branch` and update cache.
 * Concurrent calls for the same directory coalesce onto a single in-flight promise.
 */
export function refreshGitStatusSummary(cwd, { isLocal = true, now = Date.now(), lookup = null, onUpdate = null } = {}) {
  if (!isLocal || typeof cwd !== 'string') return Promise.resolve(null)
  const trimmed = cwd.trim()
  if (!trimmed) return Promise.resolve(null)
  const resolvedCwd = resolve(trimmed)
  const existing = inFlightGitStatusRefresh.get(resolvedCwd)
  if (existing) return existing

  const epochAtStart = statusCacheEpoch
  const clockNow = isFiniteNumber(now) ? now : Date.now()
  const controller = new AbortController()
  let controllers = activeGitStatusControllers.get(resolvedCwd)
  if (!controllers) {
    controllers = new Set()
    activeGitStatusControllers.set(resolvedCwd, controllers)
  }
  controllers.add(controller)

  const task = (async () => {
    try {
      const raw = typeof lookup === 'function'
        ? await lookup(resolvedCwd)
        : await lookupLocalGitStatusAsync(resolvedCwd, controller.signal)
      if (controller.signal.aborted || epochAtStart !== statusCacheEpoch) return null
      const normalized = normalizeGitStatusSummary(raw)
      const prev = gitStatusCache.get(resolvedCwd)
      if (gitStatusCache.size >= MAX_BRANCH_CACHE) gitStatusCache.clear()
      gitStatusCache.set(resolvedCwd, { summary: normalized, at: clockNow })
      if (typeof onUpdate === 'function' && gitStatusChanged(prev?.summary ?? null, normalized)) {
        onUpdate(normalized, resolvedCwd)
      }
      return normalized
    } catch {
      return null
    } finally {
      const setForCwd = activeGitStatusControllers.get(resolvedCwd)
      if (setForCwd) {
        setForCwd.delete(controller)
        if (setForCwd.size === 0) activeGitStatusControllers.delete(resolvedCwd)
      }
      if (inFlightGitStatusRefresh.get(resolvedCwd) === task) {
        inFlightGitStatusRefresh.delete(resolvedCwd)
      }
    }
  })()

  inFlightGitStatusRefresh.set(resolvedCwd, task)
  return task
}

/**
 * Stale-while-revalidate synchronous Git status summary selector for render paths.
 * Returns `{ branch, modified, untracked, dirty, dirtyText } | null`.
 */
export function resolveGitStatusSummary(cwd, {
  isLocal = true,
  now = Date.now(),
  cacheTtlMs = 5000,
  lookup = null,
  onUpdate = null,
} = {}) {
  if (!isLocal || typeof cwd !== 'string') return null
  const trimmed = cwd.trim()
  if (!trimmed) return null
  const resolvedCwd = resolve(trimmed)
  const hit = gitStatusCache.get(resolvedCwd)
  const clockNow = isFiniteNumber(now) ? now : Date.now()
  const fresh = Boolean(hit && clockNow >= hit.at && clockNow - hit.at < cacheTtlMs)
  if (fresh) return hit.summary

  if (typeof lookup === 'function') {
    const result = lookup(resolvedCwd)
    if (result && typeof result.then === 'function') {
      void refreshGitStatusSummary(resolvedCwd, { isLocal: true, now: clockNow, lookup: () => result, onUpdate })
      return hit && clockNow >= hit.at ? hit.summary : null
    }
    const normalized = normalizeGitStatusSummary(result)
    if (gitStatusCache.size >= MAX_BRANCH_CACHE) gitStatusCache.clear()
    gitStatusCache.set(resolvedCwd, { summary: normalized, at: clockNow })
    return normalized
  }

  void refreshGitStatusSummary(resolvedCwd, { isLocal: true, now: clockNow, onUpdate })
  return hit && clockNow >= hit.at ? hit.summary : null
}
