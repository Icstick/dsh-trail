// Turn session state into logical lines. One renderer, reused by the plain-text
// tail and the full-screen view so both show the same thing.
import { renderUserText } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { paletteOf } from './palette.mjs'
import { normalizeCapability } from './theme.mjs'
import { artPackOf } from './art-pack.mjs'
import { CATEGORIES, DEFAULTS } from './detail.mjs'
import {
  renderEvent,
  renderAssistantMarkdownLines,
  renderThinkingBlock,
  renderProcessGroup,
  capabilityOf,
  conciseToolAction,
  extractToolTarget,
  extractToolResultText,
} from './render-events.mjs'
import { extractEditDiffSummary } from './diff.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent, rawTextOf } from './background.mjs'
import { visibleWidth, clipTo, clipFlat, padTo, highlightAnsi, stripAnsi, tokenizeAnsi } from './width.mjs'
import { renderBreathCursor } from './spin.mjs'

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)
const hasVisibleText = value =>
  typeof value === 'string' && stripTerminalControls(value, { preserveNewlines: true }).trim().length > 0

const streamEntryScope = (attemptKey, entry) => {
  const id = String(entry?.attemptId ?? attemptKey ?? 'unknown')
  const turnPart = entry?.turn != null ? ':t' + entry.turn : ''
  const startPart = isFiniteNumber(entry?.startedAt) ? ':s' + entry.startedAt : ''
  return id + turnPart + startPart
}

const runningFoldOverrides = new WeakMap()
const getRunningFoldSet = (folded, create = false) => {
  if (!(folded instanceof Set)) return null
  let set = runningFoldOverrides.get(folded)
  if (!set && create) {
    set = new Set()
    runningFoldOverrides.set(folded, set)
  }
  return set ?? null
}

const processExpandOverrides = new WeakMap()
const getProcessExpandSet = (folded, create = false) => {
  if (!(folded instanceof Set)) return null
  let set = processExpandOverrides.get(folded)
  if (!set && create) {
    set = new Set()
    processExpandOverrides.set(folded, set)
  }
  return set ?? null
}

const processFoldOverrides = new WeakMap()
const getProcessFoldSet = (folded, create = false) => {
  if (!(folded instanceof Set)) return null
  let set = processFoldOverrides.get(folded)
  if (!set && create) {
    set = new Set()
    processFoldOverrides.set(folded, set)
  }
  return set ?? null
}

const streamThinkFoldOverrides = new WeakMap()
const getStreamThinkFoldSet = (folded, create = false) => {
  if (!(folded instanceof Set)) return null
  let set = streamThinkFoldOverrides.get(folded)
  if (!set && create) {
    set = new Set()
    streamThinkFoldOverrides.set(folded, set)
  }
  return set ?? null
}

const streamThinkExpandOverrides = new WeakMap()
const getStreamThinkExpandSet = (folded, create = false) => {
  if (!(folded instanceof Set)) return null
  let set = streamThinkExpandOverrides.get(folded)
  if (!set && create) {
    set = new Set()
    streamThinkExpandOverrides.set(folded, set)
  }
  return set ?? null
}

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

/** Kinds that deserve a blank line when the neighbour is a different kind. */
const SPACED_KINDS = new Set(['assistant', 'process', 'tool', 'result', 'job', 'subagent', 'error', 'other'])

// A tool result belongs to the call above it, so the two stay glued together.
const spacingGroup = kind => (kind === 'result' ? 'tool' : kind)

const needsGap = (previous, current) => {
  const before = spacingGroup(previous)
  const after = spacingGroup(current)
  if (!before || !after || before === after) return false
  // User turns already carry a blank line on both sides.
  if (before === 'user' || after === 'user') return false
  return SPACED_KINDS.has(before) || SPACED_KINDS.has(after)
}

/** What kind of thing a unit is, from the event type that produced it. */
const KIND_OF = type => {
  if (type === 'user/message') return 'user'
  if (type === 'assistant/message') return 'assistant'
  if (type === 'tool/call' || type === 'tool/ptc-dispatch' || type === 'tool/ptc-dispatch-start') return 'tool'
  if (type === 'tool/result') return 'result'
  if (String(type ?? '').startsWith('job/')) return 'job'
  if (String(type ?? '').startsWith('approval/')) return 'approval'
  if (type === 'turn/error' || type === 'agent/error') return 'error'
  if (String(type ?? '').startsWith('subagent/')) return 'subagent'
  return 'other'
}

const PROCESS_TYPES = new Set([
  'tool/call',
  'tool/result',
  'tool/ptc-dispatch',
  'tool/ptc-dispatch-start',
  'job/registered',
  'job/settled',
  'subagent/start',
  'subagent/end',
  'approval/asked',
  'approval/decided',
])

const STYLE2_BRIDGE_TYPES = new Set([
  'session-log-deepseek/delivery-accepted',
  'workspace/changes',
  'request/header',
  'request/context',
  'session/title',
  'session/title-llm-request',
  'assistant/attempt',
  'permission/preset',
  'sandbox/mode',
])

const isStyle2BridgeEvent = ev => {
  if (!ev) return false
  if (STYLE2_BRIDGE_TYPES.has(ev.type)) return true
  if (ev.type === 'agent/inbox/spliced') {
    const inserted = ev.data?.inserted
    return !Array.isArray(inserted) || inserted.length === 0
  }
  return false
}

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

const outcomeLabelOf = outcome => {
  const clean = cleanInline(outcome)
  if (clean === 'allowed-once') return '已允许（本次）'
  if (clean === 'rejected') return '已拒绝'
  if (clean) return '已' + clean
  return '已处理'
}

/**
 * Pre-correlate open/settled process pairs across the event list for Styles 1 & 3.
 */
function buildCorrelationMap(events) {
  const pairedByIndex = new Map()
  const pairedStartByIndex = new Map()
  const absorbedIndices = new Set()
  const openCalls = new Map()
  const openJobs = []
  const openSubagents = []
  const openApprovals = new Map()
  const openRetryStarts = new Map()
  const openRetries = new Map()
  const openCompactions = new Map()
  const compactionSummaries = new Map()
  const openCommandRuns = new Map()
  const commandDones = new Map()

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]
    const type = ev?.type
    const data = ev?.data ?? {}
    if (type === 'tool/call') {
      const callId = data.callId
      if (callId) openCalls.set(callId, { index: i, event: ev })
    } else if (type === 'tool/result') {
      const callId = data.message?.toolCallId
      if (callId && openCalls.has(callId)) {
        const start = openCalls.get(callId)
        pairedByIndex.set(start.index, ev)
        pairedStartByIndex.set(i, start.event)
        absorbedIndices.add(i)
      }
    } else if (type === 'job/registered') {
      openJobs.push({ index: i, event: ev, id: data.jobId ?? data.id ?? null, kind: cleanInline(data.kind, 'job'), label: cleanInline(data.label) })
    } else if (type === 'job/settled') {
      const jid = data.jobId ?? data.id ?? null
      const kind = cleanInline(data.kind, 'job')
      const label = cleanInline(data.label)
      let matchIdx = -1
      for (let k = openJobs.length - 1; k >= 0; k -= 1) {
        const j = openJobs[k]
        if ((jid && j.id === jid) || (!jid && j.kind === kind && (!label || j.label === label))) {
          matchIdx = k
          break
        }
      }
      if (matchIdx !== -1) {
        const start = openJobs.splice(matchIdx, 1)[0]
        pairedByIndex.set(start.index, ev)
        pairedStartByIndex.set(i, start.event)
        absorbedIndices.add(i)
      }
    } else if (type === 'subagent/start') {
      openSubagents.push({
        index: i,
        event: ev,
        id: data.subagentId ?? data.id ?? null,
        name: cleanInline(data.name ?? data.descriptor?.name, 'subagent'),
      })
    } else if (type === 'subagent/end') {
      const sid = data.subagentId ?? data.id ?? null
      const name = cleanInline(data.name ?? data.descriptor?.name, '')
      let matchIdx = -1
      for (let k = openSubagents.length - 1; k >= 0; k -= 1) {
        const s = openSubagents[k]
        if ((sid && s.id === sid) || (!sid && (!name || s.name === name))) {
          matchIdx = k
          break
        }
      }
      if (matchIdx !== -1) {
        const start = openSubagents.splice(matchIdx, 1)[0]
        pairedByIndex.set(start.index, ev)
        pairedStartByIndex.set(i, start.event)
        absorbedIndices.add(i)
      }
    } else if (type === 'approval/asked') {
      if (data.id) openApprovals.set(data.id, { index: i, event: ev })
    } else if (type === 'approval/decided') {
      if (data.id && openApprovals.has(data.id)) {
        const start = openApprovals.get(data.id)
        openApprovals.delete(data.id)
        pairedByIndex.set(start.index, ev)
        pairedStartByIndex.set(i, start.event)
        absorbedIndices.add(i)
      }
    } else if (type === 'llm/retry-started') {
      const rid = data.retryId ?? null
      if (rid) {
        if (openRetries.has(rid)) {
          const retryEntry = openRetries.get(rid)
          openRetries.delete(rid)
          pairedByIndex.set(retryEntry.index, ev)
          absorbedIndices.add(i)
        } else {
          openRetryStarts.set(rid, { index: i, event: ev })
        }
      }
    } else if (type === 'llm/retry') {
      const rid = data.retryId ?? null
      if (rid) {
        if (openRetryStarts.has(rid)) {
          const start = openRetryStarts.get(rid)
          openRetryStarts.delete(rid)
          pairedStartByIndex.set(i, start.event)
          absorbedIndices.add(start.index)
        } else {
          openRetries.set(rid, { index: i, event: ev })
        }
      }
    } else if (type === 'compaction/start') {
      const cid = data.compactionId ?? data.id ?? null
      if (cid) {
        if (compactionSummaries.has(cid)) {
          const sumEntry = compactionSummaries.get(cid)
          pairedStartByIndex.set(sumEntry.index, ev)
          absorbedIndices.add(i)
        } else {
          const rec = openCompactions.get(cid) ?? { starts: [], ends: [] }
          rec.starts.push({ index: i, event: ev })
          openCompactions.set(cid, rec)
        }
      }
    } else if (type === 'compaction/end') {
      const cid = data.compactionId ?? data.id ?? null
      if (cid) {
        if (compactionSummaries.has(cid)) {
          const sumEntry = compactionSummaries.get(cid)
          pairedByIndex.set(sumEntry.index, ev)
          absorbedIndices.add(i)
        } else {
          const rec = openCompactions.get(cid) ?? { starts: [], ends: [] }
          rec.ends.push({ index: i, event: ev })
          openCompactions.set(cid, rec)
        }
      }
    } else if (type === 'compaction/summary') {
      const cid = data.compactionId ?? data.id ?? null
      if (cid) {
        compactionSummaries.set(cid, { index: i, event: ev })
        const rec = openCompactions.get(cid)
        if (rec) {
          for (const st of rec.starts) {
            pairedStartByIndex.set(i, st.event)
            absorbedIndices.add(st.index)
          }
          for (const en of rec.ends) {
            pairedByIndex.set(i, en.event)
            absorbedIndices.add(en.index)
          }
          openCompactions.delete(cid)
        }
      }
    } else if (type === 'command/run') {
      const cmdId = data.commandId ?? data.id ?? null
      if (cmdId) {
        if (commandDones.has(cmdId)) {
          const doneEntry = commandDones.get(cmdId)
          pairedStartByIndex.set(doneEntry.index, ev)
          absorbedIndices.add(i)
        } else {
          openCommandRuns.set(cmdId, { index: i, event: ev })
        }
      }
    } else if (type === 'command/done') {
      const cmdId = data.commandId ?? data.id ?? null
      if (cmdId) {
        commandDones.set(cmdId, { index: i, event: ev })
        if (openCommandRuns.has(cmdId)) {
          const start = openCommandRuns.get(cmdId)
          openCommandRuns.delete(cmdId)
          pairedStartByIndex.set(i, start.event)
          absorbedIndices.add(start.index)
        }
      }
    }
  }
  return { pairedByIndex, pairedStartByIndex, absorbedIndices }
}

/**
 * Correlate a contiguous run of Style 2 process events into structured steps.
 */
function buildProcessSteps(groupEvents, ctx, { baseIndex = 0, pairedByIndex = null, pairedStartByIndex = null, absorbedIndices = null } = {}) {
  const steps = []
  const stepByCallId = new Map()
  const ptcStartTimes = new Map()
  const ptcBySubCallId = new Map()
  const openJobs = []
  const openSubagents = []
  const openApprovals = new Map()
  const startEntries = []
  const toolStartsOut = []
  const approvalToolsOut = []
  let lastToolStep = null

  for (let offset = 0; offset < groupEvents.length; offset += 1) {
    const ev = groupEvents[offset]
    const globalIndex = baseIndex + offset
    const type = ev?.type
    const data = ev?.data ?? {}
    if (type === 'tool/call') {
      const callId = data.callId
      const name = cleanInline(data.name ?? data.toolName, 'tool')
      if (callId && isFiniteNumber(ev.time)) {
        ctx.state.toolStarted.set(callId, ev.time)
        toolStartsOut.push({ callId, time: ev.time })
      }
      const step = {
        kind: 'tool',
        seq: ev.seq,
        callId,
        name,
        verb: conciseToolAction(name),
        target: extractToolTarget(data),
        data,
        startedAt: isFiniteNumber(ev.time) ? ev.time : null,
        endedAt: null,
        durationMs: null,
        status: 'running',
        isError: false,
        resultText: '',
        resultLines: 0,
        diffSummary: extractEditDiffSummary(data, null),
        ptcChildren: [],
      }
      steps.push(step)
      startEntries.push({ step, globalIndex, type })
      if (callId) stepByCallId.set(callId, step)
      lastToolStep = step
    } else if (type === 'tool/result') {
      const msg = data.message ?? {}
      const callId = msg.toolCallId
      const text = extractToolResultText(msg)
      const isErr = Boolean(msg.isError)
      const lineCount = text.trim() ? text.trimEnd().split('\n').length : 0
      const targetStep = callId ? stepByCallId.get(callId) : null
      if (targetStep) {
        targetStep.endedAt = isFiniteNumber(ev.time) ? ev.time : targetStep.endedAt
        targetStep.isError = targetStep.isError || isErr
        targetStep.status = targetStep.isError ? 'error' : 'done'
        if (text.trim()) {
          targetStep.resultText = targetStep.resultText ? (targetStep.resultText + '\n' + text) : text
          targetStep.resultLines = targetStep.resultText.trimEnd().split('\n').length
        }
        if (!targetStep.diffSummary) {
          targetStep.diffSummary = extractEditDiffSummary(targetStep.data, data)
        }
        if (isFiniteNumber(targetStep.startedAt) && isFiniteNumber(targetStep.endedAt)) {
          targetStep.durationMs = Math.max(0, targetStep.endedAt - targetStep.startedAt)
        }
      } else if (!absorbedIndices?.has(globalIndex) && !pairedStartByIndex?.has(globalIndex)) {
        const startedAt = callId ? ctx.state.toolStarted.get(callId) : undefined
        const dur = isFiniteNumber(startedAt) && isFiniteNumber(ev.time)
          ? Math.max(0, ev.time - startedAt)
          : null
        if (!text.trim() && !isErr) continue
        steps.push({
          kind: 'tool',
          seq: ev.seq,
          callId,
          name: 'result',
          verb: 'result',
          target: text.trim() ? cleanInline(text.split('\n')[0], 'result') : 'error',
          data: {},
          startedAt: isFiniteNumber(startedAt) ? startedAt : null,
          endedAt: isFiniteNumber(ev.time) ? ev.time : null,
          durationMs: dur,
          status: isErr ? 'error' : 'done',
          isError: isErr,
          resultText: text,
          resultLines: lineCount,
          diffSummary: null,
          ptcChildren: [],
        })
      }
    } else if (type === 'tool/ptc-dispatch-start') {
      const subCallId = data.subCallId ?? null
      if (subCallId && isFiniteNumber(ev.time)) {
        ptcStartTimes.set(subCallId, ev.time)
      }
    } else if (type === 'tool/ptc-dispatch') {
      const name = cleanInline(data.name ?? data.toolName, 'tool')
      const target = extractToolTarget(data)
      const isErr = Boolean(data.isError)
      const subCallId = data.subCallId ?? null
      const parentCallId = data.rootCallId ?? data.parentCallId ?? null
      const startedAt = subCallId && ptcStartTimes.has(subCallId) ? ptcStartTimes.get(subCallId) : null
      const endedAt = isFiniteNumber(ev.time) ? ev.time : null
      const durationMs = isFiniteNumber(startedAt) && isFiniteNumber(endedAt) ? Math.max(0, endedAt - startedAt) : null
      const child = {
        name,
        subCallId,
        target: target || (typeof data.content === 'string' ? cleanInline(data.content.split('\n')[0]) : ''),
        isError: isErr,
        startedAt,
        endedAt,
        durationMs,
        detached: false,
        data,
      }
      const parentStep = (parentCallId && stepByCallId.get(parentCallId))
        || (lastToolStep && (lastToolStep.verb === 'ptc' || lastToolStep.name === 'run_code') ? lastToolStep : null)
      if (parentStep) {
        parentStep.ptcChildren.push(child)
        if (subCallId) ptcBySubCallId.set(subCallId, { kind: 'child', ref: child })
      } else {
        const ptcStep = {
          kind: 'ptc',
          seq: ev.seq,
          subCallId,
          name,
          target: child.target,
          status: isErr ? 'error' : 'done',
          isError: isErr,
          startedAt: startedAt ?? endedAt,
          endedAt,
          durationMs,
        }
        steps.push(ptcStep)
        if (subCallId) ptcBySubCallId.set(subCallId, { kind: 'step', ref: ptcStep })
      }
    } else if (type === 'job/registered') {
      const step = {
        kind: 'job',
        seq: ev.seq,
        jobId: data.jobId ?? data.id ?? null,
        kindName: cleanInline(data.kind, 'job'),
        label: cleanInline(data.label),
        toolCall: data.toolCall ?? null,
        status: 'running',
        startedAt: isFiniteNumber(ev.time) ? ev.time : null,
        endedAt: null,
        durationMs: null,
      }
      steps.push(step)
      openJobs.push(step)
      startEntries.push({ step, globalIndex, type })
    } else if (type === 'job/settled') {
      const jid = data.jobId ?? data.id ?? null
      const kindName = cleanInline(data.kind, 'job')
      const label = cleanInline(data.label)
      const isErr = Boolean(data.isError || data.failed)
      let match = null
      for (let k = openJobs.length - 1; k >= 0; k -= 1) {
        const j = openJobs[k]
        if ((jid && j.jobId === jid) || (!jid && j.kindName === kindName && (!label || j.label === label))) {
          match = openJobs.splice(k, 1)[0]
          break
        }
      }
      if (match) {
        match.status = isErr ? 'error' : 'done'
        match.endedAt = isFiniteNumber(ev.time) ? ev.time : null
        if (isFiniteNumber(match.startedAt) && isFiniteNumber(match.endedAt)) {
          match.durationMs = Math.max(0, match.endedAt - match.startedAt)
        }
      } else if (!absorbedIndices?.has(globalIndex) && !pairedStartByIndex?.has(globalIndex)) {
        steps.push({
          kind: 'job',
          seq: ev.seq,
          jobId: jid,
          kindName,
          label,
          status: isErr ? 'error' : 'done',
          startedAt: null,
          endedAt: isFiniteNumber(ev.time) ? ev.time : null,
          durationMs: null,
        })
      }
    } else if (type === 'subagent/start') {
      const step = {
        kind: 'subagent',
        seq: ev.seq,
        subagentId: data.subagentId ?? data.id ?? null,
        name: cleanInline(data.name ?? data.descriptor?.name, 'subagent'),
        task: cleanInline(data.task ?? data.description ?? ''),
        status: 'running',
        startedAt: isFiniteNumber(ev.time) ? ev.time : null,
        endedAt: null,
        durationMs: null,
      }
      steps.push(step)
      openSubagents.push(step)
      startEntries.push({ step, globalIndex, type })
    } else if (type === 'subagent/end') {
      const sid = data.subagentId ?? data.id ?? null
      const name = cleanInline(data.name ?? data.descriptor?.name, '')
      const isErr = Boolean(data.isError)
      let match = null
      for (let k = openSubagents.length - 1; k >= 0; k -= 1) {
        const s = openSubagents[k]
        if ((sid && s.subagentId === sid) || (!sid && (!name || s.name === name))) {
          match = openSubagents.splice(k, 1)[0]
          break
        }
      }
      if (match) {
        match.status = isErr ? 'error' : 'done'
        match.endedAt = isFiniteNumber(ev.time) ? ev.time : null
        if (isFiniteNumber(match.startedAt) && isFiniteNumber(match.endedAt)) {
          match.durationMs = Math.max(0, match.endedAt - match.startedAt)
        }
      } else if (!absorbedIndices?.has(globalIndex) && !pairedStartByIndex?.has(globalIndex)) {
        steps.push({
          kind: 'subagent',
          seq: ev.seq,
          subagentId: sid,
          name: name || 'subagent',
          task: '',
          status: isErr ? 'error' : 'done',
          startedAt: null,
          endedAt: isFiniteNumber(ev.time) ? ev.time : null,
          durationMs: null,
        })
      }
    } else if (type === 'approval/asked') {
      const toolName = cleanInline(data.toolName ?? data.tool, '工具')
      if (data.id) {
        ctx.approvalTools.set(data.id, toolName)
        approvalToolsOut.push({ id: data.id, tool: toolName })
      }
      const step = {
        kind: 'approval',
        seq: ev.seq,
        approvalId: data.id ?? null,
        toolName,
        reason: data.reason ?? '',
        status: 'approval',
        outcomeLabel: '',
        startedAt: isFiniteNumber(ev.time) ? ev.time : null,
        endedAt: null,
        durationMs: null,
      }
      steps.push(step)
      if (data.id) openApprovals.set(data.id, step)
      startEntries.push({ step, globalIndex, type })
    } else if (type === 'approval/decided') {
      const aid = data.id ?? null
      const outcome = cleanInline(data.outcome)
      const isRejected = outcome === 'rejected'
      const match = aid ? openApprovals.get(aid) : null
      if (match) {
        openApprovals.delete(aid)
        match.status = isRejected ? 'error' : 'done'
        match.outcomeLabel = outcomeLabelOf(outcome)
        match.endedAt = isFiniteNumber(ev.time) ? ev.time : null
        if (isFiniteNumber(match.startedAt) && isFiniteNumber(match.endedAt)) {
          match.durationMs = Math.max(0, match.endedAt - match.startedAt)
        }
      } else if (!absorbedIndices?.has(globalIndex) && !pairedStartByIndex?.has(globalIndex)) {
        const knownTool = aid ? (ctx.approvalTools.get(aid) ?? '') : ''
        steps.push({
          kind: 'approval',
          seq: ev.seq,
          approvalId: aid,
          toolName: knownTool,
          reason: '',
          status: isRejected ? 'error' : 'done',
          outcomeLabel: outcomeLabelOf(outcome),
          startedAt: null,
          endedAt: isFiniteNumber(ev.time) ? ev.time : null,
          durationMs: null,
        })
      }
    }
  }

  if (pairedByIndex) {
    for (const { step, globalIndex, type } of startEntries) {
      if (step.status !== 'running' && step.status !== 'approval') continue
      const pairedEnd = pairedByIndex.get(globalIndex)
      if (!pairedEnd) continue
      if (type === 'tool/call') {
        const msg = pairedEnd.data?.message ?? {}
        const text = extractToolResultText(msg)
        const isErr = Boolean(msg.isError)
        step.endedAt = isFiniteNumber(pairedEnd.time) ? pairedEnd.time : step.endedAt
        step.isError = step.isError || isErr
        step.status = step.isError ? 'error' : 'done'
        if (text.trim()) {
          step.resultText = step.resultText ? (step.resultText + '\n' + text) : text
          step.resultLines = step.resultText.trimEnd().split('\n').length
        }
        if (!step.diffSummary) {
          step.diffSummary = extractEditDiffSummary(step.data, pairedEnd.data)
        }
        if (isFiniteNumber(step.startedAt) && isFiniteNumber(step.endedAt)) {
          step.durationMs = Math.max(0, step.endedAt - step.startedAt)
        }
      } else if (type === 'job/registered') {
        const isErr = Boolean(pairedEnd.data?.isError || pairedEnd.data?.failed)
        step.status = isErr ? 'error' : 'done'
        step.endedAt = isFiniteNumber(pairedEnd.time) ? pairedEnd.time : null
        if (isFiniteNumber(step.startedAt) && isFiniteNumber(step.endedAt)) {
          step.durationMs = Math.max(0, step.endedAt - step.startedAt)
        }
      } else if (type === 'subagent/start') {
        const isErr = Boolean(pairedEnd.data?.isError)
        step.status = isErr ? 'error' : 'done'
        step.endedAt = isFiniteNumber(pairedEnd.time) ? pairedEnd.time : null
        if (isFiniteNumber(step.startedAt) && isFiniteNumber(step.endedAt)) {
          step.durationMs = Math.max(0, step.endedAt - step.startedAt)
        }
      } else if (type === 'approval/asked') {
        const outcome = cleanInline(pairedEnd.data?.outcome)
        const isRejected = outcome === 'rejected'
        step.status = isRejected ? 'error' : 'done'
        step.outcomeLabel = outcomeLabelOf(outcome)
        step.endedAt = isFiniteNumber(pairedEnd.time) ? pairedEnd.time : null
        if (isFiniteNumber(step.startedAt) && isFiniteNumber(step.endedAt)) {
          step.durationMs = Math.max(0, step.endedAt - step.startedAt)
        }
      }
    }
  }

  // Mark timed-out/backgrounded jobs as detached when their parent tool/call already settled.
  for (const step of steps) {
    if (step.kind !== 'job' || step.status !== 'running') continue
    const parentCid = step.toolCall?.rootCallId ?? step.toolCall?.callId ?? null
    if (!parentCid) continue
    const parentTool = stepByCallId.get(parentCid)
    if (parentTool && (parentTool.status === 'done' || parentTool.status === 'error')) {
      step.status = 'detached'
    }
  }

  // Deduplicate settled/detached jobs that belong to a settled PTC dispatch with matching subCallId.
  const absorbedJobs = new Set()
  for (const step of steps) {
    if (step.kind !== 'job' || step.status === 'running') continue
    const jobSubCallId = step.toolCall?.callId ?? null
    if (!jobSubCallId) continue
    const ptcMatch = ptcBySubCallId.get(jobSubCallId)
    if (!ptcMatch) continue
    if (ptcMatch.kind === 'child') {
      if (step.status === 'detached') ptcMatch.ref.detached = true
      else if (step.status === 'error') ptcMatch.ref.isError = true
      if (ptcMatch.ref.durationMs == null && isFiniteNumber(step.durationMs)) {
        ptcMatch.ref.durationMs = step.durationMs
      }
    } else if (ptcMatch.kind === 'step') {
      if (step.status === 'detached') ptcMatch.ref.status = 'detached'
      else if (step.status === 'error') {
        ptcMatch.ref.status = 'error'
        ptcMatch.ref.isError = true
      }
      if (ptcMatch.ref.durationMs == null && isFiniteNumber(step.durationMs)) {
        ptcMatch.ref.durationMs = step.durationMs
      }
    }
    absorbedJobs.add(step)
  }
  const finalSteps = absorbedJobs.size > 0 ? steps.filter(s => !absorbedJobs.has(s)) : steps

  return { steps: finalSteps, toolStartsOut, approvalToolsOut }
}

const prependAnchorMarker = (rawLine, marker, safeWidth) => {
  const line = String(rawLine ?? '')
  const w = Number.isFinite(safeWidth) && safeWidth > 0 ? safeWidth : 80
  if (w < 3) return clipTo(marker + line, w)
  const mw = visibleWidth(marker)
  const targetWidth = Math.max(1, w - mw)
  if (visibleWidth(line) <= targetWidth) return marker + line

  const tokens = tokenizeAnsi(line)
  const hasNonSpace = new Array(tokens.length)
  for (let i = 0; i < tokens.length; i += 1) {
    hasNonSpace[i] = tokens[i].type === 'text' && /\S/.test(tokens[i].raw)
  }
  const hasNonSpaceAfter = new Array(tokens.length).fill(false)
  for (let i = tokens.length - 2; i >= 0; i -= 1) {
    hasNonSpaceAfter[i] = hasNonSpaceAfter[i + 1] || hasNonSpace[i + 1]
  }

  let candidate = null
  let seenNonSpaceBefore = false
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (t.type !== 'text') continue
    const re = / {3,}/g
    let m
    while ((m = re.exec(t.raw)) !== null) {
      const beforeInToken = /\S/.test(t.raw.slice(0, m.index))
      const afterInToken = /\S/.test(t.raw.slice(m.index + m[0].length))
      if ((seenNonSpaceBefore || beforeInToken) && (afterInToken || hasNonSpaceAfter[i])) {
        candidate = { tokenIdx: i, start: m.index, len: m[0].length }
      }
    }
    if (hasNonSpace[i]) seenNonSpaceBefore = true
  }

  let fitted = line
  const excess = visibleWidth(line) - targetWidth
  if (candidate && candidate.len >= 3) {
    const drop = Math.min(excess, candidate.len - 1)
    const tok = tokens[candidate.tokenIdx]
    const nextRaw = tok.raw.slice(0, candidate.start) + ' '.repeat(candidate.len - drop) + tok.raw.slice(candidate.start + candidate.len)
    fitted = tokens.map((t, idx) => (idx === candidate.tokenIdx ? nextRaw : t.raw)).join('')
  }
  if (visibleWidth(fitted) > targetWidth) {
    fitted = clipTo(fitted, targetWidth, { ellipsis: targetWidth >= 4 ? '\u2026' : '' })
  }
  return marker + fitted
}

/**
 * The transcript as units: committed events (with Style 2 process grouping),
 * live streaming unit, post-cache folding, search highlight, code block selection, and anchor.
 */
export function buildUnits(state, {
  width = 80,
  details,
  theme,
  capability,
  palette = null,
  folded = null,
  expanded = null,
  anchor = null,
  processStyle = 2,
  spin = null,
  now = null,
  syntaxHighlight = true,
  codeBlockPrefix = true,
  codeBlockNumbers = false,
  selectedCodeBlock = null,
  searchQuery = '',
  osc8 = true,
  cache = null,
} = {}) {
  // A caller may hand in a ready palette (the modal dimming path does), so the
  // colours painted here and the chrome painted by screen.mjs stay one system.
  const C = palette ?? paletteOf(theme, capability)
  const style = normalizeProcessStyle(processStyle)
  const cap = capabilityOf(C, normalizeCapability(capability ?? theme?.capability))
  const level = category => details?.[category] ?? DEFAULTS[category] ?? 'summary'
  const detailsSig = CATEGORIES.map(cat => cat + '=' + level(cat)).join('|')
    + '|sh=' + (syntaxHighlight !== false)
    + '|cbp=' + (codeBlockPrefix !== false)
    + '|cbn=' + Boolean(codeBlockNumbers)
    + '|osc8=' + (osc8 !== false)
  const themeSig = Object.values(C).join('\u0001')

  const units = []
  let activeLines = []
  const push = (text, color) => activeLines.push(color ? color + text + C.reset : text)
  const ctx = {
    push,
    C,
    palette: C,
    level,
    width,
    processStyle: style,
    capability: cap,
    spin,
    now,
    state: { collapsedHintShown: false, toolStarted: new Map(), toolCalls: new Map() },
    approvalTools: new Map(),
    lastKind: null,
    syntaxHighlight,
    codeBlockPrefix,
    codeBlockNumbers: Boolean(codeBlockNumbers),
    osc8,
  }

  const events = state?.events ?? []
  const normalizeForDedup = text => String(text ?? '').replace(/\s+/gu, ' ').trim().slice(0, 400)
  const turnKeysOf = (source, text) => {
    const keys = []
    const rpcId = source && typeof source === 'object' && source.rpcId ? String(source.rpcId) : ''
    if (rpcId) keys.push('rpc:' + rpcId)
    const norm = normalizeForDedup(text)
    if (norm) keys.push('txt:' + norm)
    return keys
  }
  const entryTextOf = entry => {
    if (typeof entry?.text === 'string' && entry.text.trim()) return entry.text
    const blocks = Array.isArray(entry?.content) ? entry.content : []
    return blocks.filter(block => block?.type === 'text' && block.text != null).map(block => String(block.text)).join('\n')
  }
  const humanEchoKeysOf = event => {
    const entries = Array.isArray(event?.data?.inserted) ? event.data.inserted : []
    const keys = []
    for (const entry of entries) keys.push(...turnKeysOf(entry?.source, entryTextOf(entry)))
    return keys
  }
  let humanTurnKeys = null
  const humanTurnKeysNow = () => {
    if (humanTurnKeys) return humanTurnKeys
    humanTurnKeys = new Set()
    for (const event of events) {
      if (event?.type !== 'user/message') continue
      for (const key of turnKeysOf(event?.data?.source, rawTextOf(event))) humanTurnKeys.add(key)
    }
    return humanTurnKeys
  }

  const correlation = buildCorrelationMap(events)
  const runningSet = getRunningFoldSet(folded, false)
  if (runningSet) {
    for (const key of runningSet) {
      if (!folded.has(key)) runningSet.delete(key)
    }
  }
  const processExpandSet = getProcessExpandSet(folded, false)
  if (processExpandSet) {
    for (const key of processExpandSet) {
      if (!folded.has(key)) processExpandSet.delete(key)
    }
  }
  const processFoldSet = getProcessFoldSet(folded, false)
  if (processFoldSet) {
    for (const key of processFoldSet) {
      if (!folded.has(key)) processFoldSet.delete(key)
    }
  }
  const streamThinkSet = getStreamThinkFoldSet(folded, false)
  if (streamThinkSet) {
    for (const key of streamThinkSet) {
      if (!folded.has(key)) streamThinkSet.delete(key)
    }
  }
  const streamThinkExpandSet = getStreamThinkExpandSet(folded, false)
  if (streamThinkExpandSet) {
    for (const key of streamThinkExpandSet) {
      if (!folded.has(key)) streamThinkExpandSet.delete(key)
    }
  }

  const storeInCache = (cacheKey, entry) => {
    if (!cache?.entries || !cacheKey) return
    if (!cache.entries.has(cacheKey) && cache.entries.size >= (cache.maxEntries ?? 4000)) {
      const oldestKey = cache.entries.keys().next().value
      if (oldestKey !== undefined) cache.entries.delete(oldestKey)
    }
    cache.entries.set(cacheKey, entry)
  }

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]

    if (event?.type === 'agent/inbox/spliced') {
      const echoKeys = humanEchoKeysOf(event)
      if (echoKeys.length > 0) {
        const known = humanTurnKeysNow()
        if (echoKeys.some(key => known.has(key))) continue
      }
    }

    // Style 2: group contiguous process events (bridging zero-output housekeeping) into a collapsible tree unit.
    if (style === 2 && PROCESS_TYPES.has(event?.type)) {
      let endIndex = index
      while (endIndex + 1 < events.length) {
        const nextEv = events[endIndex + 1]
        if (PROCESS_TYPES.has(nextEv?.type)) {
          endIndex += 1
          continue
        }
        if (isStyle2BridgeEvent(nextEv)) {
          let probe = endIndex + 1
          while (probe < events.length && isStyle2BridgeEvent(events[probe])) {
            probe += 1
          }
          if (probe < events.length && PROCESS_TYPES.has(events[probe]?.type)) {
            endIndex = probe
            continue
          }
        }
        break
      }
      const groupEvents = events.slice(index, endIndex + 1)
      const firstEv = groupEvents[0]
      const lastEv = groupEvents[groupEvents.length - 1]
      const firstSeq = firstEv?.seq
      const lastSeq = lastEv?.seq
      const groupId = 'e' + (firstSeq ?? index)
      const memberIds = groupEvents.map((ev, offset) => 'e' + (ev?.seq ?? (index + offset)))
      const seqs = new Set(groupEvents.map(ev => ev?.seq).filter(isFiniteNumber))
      const allNumericSeqs = groupEvents.every(ev => isFiniteNumber(ev?.seq))
      const cacheKey = cache?.entries && allNumericSeqs ? groupId : null

      const groupSig = groupEvents.map((ev, offset) => (ev?.seq ?? offset) + ':' + ev?.type + ':' + (ev?.time ?? '')).join('|')
      const toolStartKeys = []
      const approvalKeys = []
      for (const ev of groupEvents) {
        if (ev?.type === 'tool/result' && ev?.data?.message?.toolCallId) {
          const cid = ev.data.message.toolCallId
          toolStartKeys.push(cid + '=' + (ctx.state.toolStarted.get(cid) ?? ''))
        } else if (ev?.type === 'approval/decided' && ev?.data?.id) {
          const aid = ev.data.id
          approvalKeys.push(aid + '=' + (ctx.approvalTools.get(aid) ?? ''))
        }
      }
      const toolStartSig = toolStartKeys.join(',')
      const approvalSig = approvalKeys.join(',')
      const crossPairParts = []
      for (let offset = 0; offset < groupEvents.length; offset += 1) {
        const globalIdx = index + offset
        const pEnd = correlation.pairedByIndex.get(globalIdx)
        if (pEnd) {
          crossPairParts.push(
            offset + '>' + (pEnd.seq ?? '') + ':' + (pEnd.type ?? '') + ':' + (pEnd.time ?? '')
            + ':' + cleanInline(pEnd.data?.outcome)
            + ':' + Boolean(pEnd.data?.isError || pEnd.data?.failed || pEnd.data?.message?.isError),
          )
        }
        const pStart = correlation.pairedStartByIndex.get(globalIdx)
        if (pStart) {
          crossPairParts.push(offset + '<' + (pStart.seq ?? '') + ':' + (pStart.type ?? '') + ':' + (pStart.time ?? ''))
        }
      }
      const crossPairSig = crossPairParts.join('|')

      // Snapshot prior cross-event state in case we hit cache or need to inspect pending status.
      const prevCollapsedHint = ctx.state.collapsedHintShown
      const { steps, toolStartsOut, approvalToolsOut } = buildProcessSteps(groupEvents, ctx, {
        baseIndex: index,
        pairedByIndex: correlation.pairedByIndex,
        pairedStartByIndex: correlation.pairedStartByIndex,
        absorbedIndices: correlation.absorbedIndices,
      })
      const hasPending = steps.some(s => s.status === 'running' || s.status === 'approval')
      const defaultCollapsed = !hasPending && level('toolCall') === 'line' && level('toolResult') === 'collapsed'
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
      const isCollapsed = expanded?.has(groupId)
        ? false
        : (collapseOverride
            ? true
            : (expandOverride ? false : (toggled ? !defaultCollapsed : defaultCollapsed)))

      const cached = (!hasPending && cacheKey) ? cache.entries.get(cacheKey) : null
      const hit = Boolean(
        cached
        && cached.kind === 'process'
        && cached.processStyle === style
        && cached.cap === cap
        && cached.width === width
        && cached.detailsSig === detailsSig
        && cached.themeSig === themeSig
        && cached.groupSig === groupSig
        && cached.collapsed === isCollapsed
        && cached.toolStartSig === toolStartSig
        && cached.approvalSig === approvalSig
        && cached.crossPairSig === crossPairSig
        && cached.lastKindIn === (ctx.lastKind ?? null),
      )

      if (hit) {
        ctx.state.collapsedHintShown = prevCollapsedHint
        for (const ts of cached.toolStartsOut ?? []) ctx.state.toolStarted.set(ts.callId, ts.time)
        for (const at of cached.approvalToolsOut ?? []) ctx.approvalTools.set(at.id, at.tool)
        if (cached.baseLines.length > 0) ctx.lastKind = 'process'
        units.push({
          id: groupId,
          kind: 'process',
          event: lastEv,
          memberIds,
          seqs,
          hasPending: false,
          collapsed: isCollapsed,
          autoCollapsed: defaultCollapsed && isCollapsed,
          lines: cached.baseLines.slice(),
        })
        index = endIndex
        continue
      }

      const groupLines = renderProcessGroup(
        { steps, firstSeq, lastSeq, hasPending, collapsed: isCollapsed },
        {
          palette: C,
          C,
          capability: cap,
          level,
          width,
          spin,
          now,
          collapsed: isCollapsed,
        },
      )
      const lastKindIn = ctx.lastKind ?? null
      if (groupLines.length > 0 && needsGap(lastKindIn, 'process')) {
        groupLines.unshift('')
      }
      if (groupLines.length > 0) ctx.lastKind = 'process'

      if (!hasPending && cacheKey) {
        storeInCache(cacheKey, {
          seq: firstSeq,
          lastSeq,
          seqs,
          kind: 'process',
          event: lastEv,
          memberIds,
          processStyle: style,
          cap,
          width,
          detailsSig,
          themeSig,
          groupSig,
          collapsed: isCollapsed,
          toolStartSig,
          approvalSig,
          crossPairSig,
          lastKindIn,
          toolStartsOut,
          approvalToolsOut,
          baseLines: groupLines.slice(),
        })
      }

      units.push({
        id: groupId,
        kind: 'process',
        event: lastEv,
        memberIds,
        seqs,
        hasPending,
        collapsed: isCollapsed,
        autoCollapsed: defaultCollapsed && isCollapsed,
        ...(hasPending ? { transient: true, cacheable: false } : {}),
        lines: groupLines,
      })
      index = endIndex
      continue
    }

    const seq = event?.seq
    const id = 'e' + (seq ?? index)
    const cacheKey = cache?.entries && isFiniteNumber(seq) ? id : null

    // Style 1 & Style 3 correlation metadata (plus retry/compaction/command pairing)
    const pairedEvent = correlation ? (correlation.pairedByIndex.get(index) ?? null) : null
    const pairedStart = correlation ? (correlation.pairedStartByIndex.get(index) ?? null) : null
    const isAbsorbed = correlation ? correlation.absorbedIndices.has(index) : false
    const pairedResult = event?.type === 'tool/call' ? pairedEvent : null
    const pairedEnd = (event?.type === 'job/registered' || event?.type === 'subagent/start' || event?.type === 'compaction/summary') ? pairedEvent : null
    const pairedDecided = event?.type === 'approval/asked' ? pairedEvent : null
    const isPendingEvent = Boolean(
      (event?.type === 'tool/call' || event?.type === 'job/registered' || event?.type === 'subagent/start' || event?.type === 'approval/asked')
      && !pairedEvent
      && style !== 2,
    )
    const pairedSeq = pairedEvent?.seq ?? null
    const pairedTime = pairedEvent?.time ?? null
    const pairedStartSeq = pairedStart?.seq ?? null
    const pairedStartTime = pairedStart?.time ?? null

    const isAssistant = event?.type === 'assistant/message'
    const contentBlocks = isAssistant && Array.isArray(event?.data?.message?.content)
      ? event.data.message.content
      : null
    const hasReasoning = contentBlocks && level('reasoning') !== 'hidden'
      ? contentBlocks.some(b => b?.type === 'reasoning' && hasVisibleText(b.text))
      : false
    const thinkKey = 'think:' + id
    const defaultThinkOpen = level('reasoning') === 'full'
    const thinkCollapseOverride = Boolean(folded?.has(thinkKey) && streamThinkSet?.has(thinkKey))
    const thinkExpandOverride = Boolean(folded?.has(thinkKey) && streamThinkExpandSet?.has(thinkKey))
    const thinkOpen = hasReasoning
      ? (expanded?.has(thinkKey)
          ? true
          : (thinkCollapseOverride
              ? false
              : (thinkExpandOverride ? true : (folded?.has(thinkKey) ? !defaultThinkOpen : defaultThinkOpen))))
      : false

    const isResult = event?.type === 'tool/result'
    const isDecided = event?.type === 'approval/decided'
    const resultToolId = isResult ? event?.data?.message?.toolCallId : undefined
    const startedAt = isResult && resultToolId ? ctx.state.toolStarted.get(resultToolId) : undefined
    const collapsedHintIn = isResult ? ctx.state.collapsedHintShown : undefined
    const matchedTool = isDecided && event?.data?.id ? (ctx.approvalTools.get(event.data.id) ?? null) : undefined

    const lastKindIn = ctx.lastKind ?? null
    const cached = (!isPendingEvent && cacheKey) ? cache.entries.get(cacheKey) : null
    const hit = Boolean(
      cached
      && cached.event === event
      && cached.processStyle === style
      && cached.cap === cap
      && cached.width === width
      && cached.detailsSig === detailsSig
      && cached.themeSig === themeSig
      && (!isAssistant || cached.thinkingOpen === thinkOpen)
      && (cached.isAbsorbed === isAbsorbed)
      && (cached.pairedSeq === pairedSeq && cached.pairedTime === pairedTime)
      && (cached.pairedStartSeq === pairedStartSeq && cached.pairedStartTime === pairedStartTime)
      && (!isResult || (cached.collapsedHintIn === collapsedHintIn && cached.startedAt === startedAt))
      && (!isDecided || cached.matchedTool === matchedTool)
      && cached.lastKindIn === lastKindIn,
    )

    if (hit) {
      if (cached.toolStart) ctx.state.toolStarted.set(cached.toolStart.callId, cached.toolStart.time)
      if (cached.approvalTool) ctx.approvalTools.set(cached.approvalTool.id, cached.approvalTool.tool)
      if (typeof cached.collapsedHintOut === 'boolean') ctx.state.collapsedHintShown = cached.collapsedHintOut
      if (cached.baseLines.length > 0 || !cached.isAbsorbed) ctx.lastKind = cached.kind
      units.push({
        id,
        kind: cached.kind,
        event,
        ...(hasReasoning ? { hasReasoning: true } : {}),
        lines: cached.baseLines.slice(),
      })
      continue
    }

    activeLines = []
    let kind = KIND_OF(event?.type)
    const userText = renderUserText(event)
    const isInboxOrUser = event?.type === 'agent/inbox/spliced' || event?.type === 'user/message'
    const msgKind = (isInboxOrUser || userText) ? classifyInboxOrUserEvent(event) : 'user'
    if (msgKind !== 'user') {
      kind = 'system'
      const sysMode = level('system')
      if (sysMode !== 'hidden') {
        const mode = sysMode === 'full' ? 'full' : 'collapsed'
        for (const bgLine of renderBackgroundEvent(event, { mode, width, palette: C })) {
          activeLines.push(bgLine)
        }
      }
    } else if (userText) {
      push('', null)
      const pack = artPackOf(C)
      const rail = pack === 'engineering' ? '\u2503 ' : '\u258e '
      const bar = C.userBar || C.user
      const body = C.userText || C.user
      const surf = pack === 'atelier' && C.reset ? (C.userSurface || '') : ''
      for (const line of userText.split('\n')) {
        if ((bar || surf) && body && (bar !== body || surf) && C.reset) {
          activeLines.push(bar + rail + C.reset + surf + body + line + C.reset)
        } else {
          push(rail + line, body)
        }
      }
      push('', null)
    } else if (isAbsorbed) {
      // Paired result/settled/end/decided already folded into its start event in Style 1/3.
      if (event?.type === 'approval/decided' && event?.data?.id && !ctx.approvalTools.has(event.data.id)) {
        // nothing extra
      }
    } else {
      renderEvent(event, {
        ...ctx,
        pairedResult,
        pairedStart,
        pairedEnd,
        pairedDecided,
        isPending: isPendingEvent ? true : undefined,
        thinkingExpanded: hasReasoning ? thinkOpen : undefined,
      })
    }

    if (activeLines.length > 0 && needsGap(lastKindIn, kind)) activeLines.unshift('')
    if (activeLines.length > 0 || !isAbsorbed) ctx.lastKind = kind

    if (!isPendingEvent && cacheKey) {
      const toolStart = event?.type === 'tool/call' && event?.data?.callId && isFiniteNumber(event?.time)
        ? { callId: event.data.callId, time: event.time }
        : null
      const approvalTool = event?.type === 'approval/asked' && event?.data?.id
        ? { id: event.data.id, tool: ctx.approvalTools.get(event.data.id) }
        : null
      const collapsedHintOut = isResult ? ctx.state.collapsedHintShown : undefined
      storeInCache(cacheKey, {
        seq,
        lastSeq: seq,
        seqs: new Set([seq]),
        event,
        kind,
        lastKindIn,
        processStyle: style,
        cap,
        width,
        detailsSig,
        themeSig,
        thinkingOpen: thinkOpen,
        isAbsorbed,
        pairedSeq,
        pairedTime,
        pairedStartSeq,
        pairedStartTime,
        collapsedHintIn,
        collapsedHintOut,
        startedAt,
        matchedTool,
        toolStart,
        approvalTool,
        baseLines: activeLines.slice(),
      })
    }

    units.push({
      id,
      kind,
      event,
      ...(hasReasoning ? { hasReasoning: true } : {}),
      ...(isPendingEvent ? { transient: true, cacheable: false } : {}),
      lines: activeLines,
    })
  }

  // Live streaming text uses the exact same Markdown & thinking pipeline as committed messages.
  const streamLines = []
  const streamMode = level('reasoning')
  const streamPush = (text, color) => streamLines.push(color ? color + text + C.reset : text)
  const streamBlockCounter = { value: 0 }
  let streamHasReasoning = false
  const streamFoldKeys = []
  for (const [attemptKey, entry] of state?.streaming ?? []) {
    if (!entry || entry.done) continue
    const cleanText = typeof entry.text === 'string'
      ? stripTerminalControls(entry.text, { preserveNewlines: true }).trimEnd()
      : ''
    const cleanReasoning = typeof entry.reasoning === 'string'
      ? stripTerminalControls(entry.reasoning, { preserveNewlines: true }).trimEnd()
      : ''
    const scope = streamEntryScope(attemptKey, entry)
    const entryThinkKey = 'think:stream:' + scope
    const showReasoning = Boolean(cleanReasoning.trim()) && streamMode !== 'hidden'
    let entryEmitted = false
    if (showReasoning) {
      const activelyThinking = !cleanText
      const defaultStreamOpen = streamMode === 'full' || (style === 2 && activelyThinking)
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
      const streamThinkOpen = (expanded?.has(entryThinkKey) || expanded?.has('think:stream'))
        ? true
        : (thinkCollapseOverride
            ? false
            : (thinkExpandOverride ? true : (hasThinkToggle ? !defaultStreamOpen : defaultStreamOpen)))
      const rStart = entry.reasoningStartedAt ?? entry.startedAt
      const rEnd = entry.reasoningEndedAt ?? (activelyThinking ? now : null)
      const rDur = isFiniteNumber(rStart) && isFiniteNumber(rEnd) && !(rEnd >= 1_000_000_000_000 && rStart < 1_000_000_000_000)
        ? Math.max(0, rEnd - rStart)
        : null
      const tLines = renderThinkingBlock({
        text: entry.reasoning,
        streaming: activelyThinking,
        expanded: streamThinkOpen,
        durationMs: rDur,
        style,
        spin,
        width,
        palette: C,
        capability: cap,
      })
      if (tLines.length > 0) {
        streamHasReasoning = true
        entryEmitted = true
      }
      for (const tl of tLines) streamLines.push(tl)
      if (cleanText && tLines.length > 0) streamLines.push('')
    }
    if (cleanText) {
      entryEmitted = true
      const textStartIdx = streamLines.length
      renderAssistantMarkdownLines(cleanText, {
        push: streamPush,
        C,
        width,
        streaming: true,
        syntaxHighlight,
        codeBlockPrefix,
        codeBlockNumbers: Boolean(codeBlockNumbers),
        codeBlockCounter: streamBlockCounter,
        osc8,
      })
      if (isFiniteNumber(spin)) {
        const breath = renderBreathCursor(spin, C)
        const safeWidth = isFiniteNumber(width) && width > 0 ? width : 80
        if (breath) {
          for (let i = streamLines.length - 1; i >= textStartIdx; i -= 1) {
            const line = streamLines[i]
            if (stripAnsi(line).trim().length === 0) continue
            if (visibleWidth(line) + 1 <= safeWidth) {
              streamLines[i] = line + breath
            }
            break
          }
        }
      }
    }
    if (entryEmitted) streamFoldKeys.push('stream:' + scope)
  }
  if (streamLines.length > 0) {
    units.push({
      id: 'stream',
      kind: 'stream',
      ...(streamHasReasoning ? { hasReasoning: true } : {}),
      ...(streamFoldKeys.length > 0 ? { streamFoldKeys } : {}),
      lines: streamLines,
      transient: true,
      cacheable: false,
    })
  }

  if (folded && folded.size > 0) {
    for (const unit of units) {
      if (unit.kind === 'process') continue
      if (processExpandSet?.has(unit.id) && !processFoldSet?.has(unit.id)) continue
      const isFolded = folded.has(unit.id)
        || (Array.isArray(unit.streamFoldKeys) && unit.streamFoldKeys.some(k => folded.has(k)))
      if (!isFolded || unit.lines.length === 0) continue
      unit.folded = true
      const body = unit.lines[0] === '' ? unit.lines.slice(1) : unit.lines
      unit.lines = [C.dim + '  \u2934 已折叠 ' + body.length + ' 行（/unfold 展开）' + C.reset]
    }
  }

  const trimmedQuery = typeof searchQuery === 'string' ? searchQuery.trim() : ''
  if (trimmedQuery && C.reset) {
    const hlCol = (C.selectionBg ? C.selectionBg + (C.selectionFg || C.bold || '') : '') || C.status || ''
    if (hlCol) {
      for (const unit of units) {
        if (unit.folded || unit.lines.length === 0) continue
        unit.lines = unit.lines.map(line => highlightAnsi(line, trimmedQuery, { highlight: hlCol, reset: C.reset }))
      }
    }
  }

  if (selectedCodeBlock && selectedCodeBlock.unitId) {
    const targetUnit = units.find(entry => entry.id === selectedCodeBlock.unitId && !entry.folded && entry.lines.length > 0)
    if (targetUnit) {
      const targetIdx = selectedCodeBlock.blockIndex ?? selectedCodeBlock.index ?? 1
      const headerRe = /^\s*\u2500\u2500\s+.+\s+\u2500\u2500\s*$/u
      const numberedNeedle = '\u00b7 #' + targetIdx + ' \u2500\u2500'
      let matchedLineIdx = -1
      let hasNumbered = false
      for (let i = 0; i < targetUnit.lines.length; i += 1) {
        const plain = stripAnsi(targetUnit.lines[i])
        if (!headerRe.test(plain)) continue
        if (/\u00b7 #\d+ \u2500\u2500$/u.test(plain.trimEnd())) hasNumbered = true
        if (plain.includes(numberedNeedle)) {
          matchedLineIdx = i
          break
        }
      }
      if (matchedLineIdx < 0 && !codeBlockNumbers && !hasNumbered) {
        let headerOrdinal = 0
        for (let i = 0; i < targetUnit.lines.length; i += 1) {
          const plain = stripAnsi(targetUnit.lines[i])
          if (headerRe.test(plain)) {
            headerOrdinal += 1
            if (headerOrdinal === targetIdx) {
              matchedLineIdx = i
              break
            }
          }
        }
      }
      if (matchedLineIdx >= 0) {
        const badge = C.reset ? ((C.accent || C.bold || '') + ' [\u5df2\u9009]' + C.reset) : ' [\u5df2\u9009]'
        targetUnit.lines[matchedLineIdx] = targetUnit.lines[matchedLineIdx] + badge
      }
    }
  }

  if (anchor) {
    const unit = units.find(entry => (entry.id === anchor || entry.memberIds?.includes(anchor)) && entry.lines.length > 0)
    if (unit) {
      unit.anchored = true
      const target = Math.max(0, unit.lines.findIndex(line => String(line ?? '').length > 0))
      const marker = (C.bold || '') + '\u25b8 ' + (C.reset || '')
      const safeW = Number.isFinite(width) && width > 0 ? width : 80
      unit.lines[target] = prependAnchorMarker(unit.lines[target], marker, safeW)
    }
  }
  return units
}

export function buildLines(state, options) {
  return buildUnits(state, options).flatMap(unit => unit.lines)
}

/**
 * Id of the newest unit that actually drew something.
 */
export function lastVisibleUnitId(state, options = {}) {
  const units = buildUnits(state, {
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
export function findToggleTarget(state, { anchor = null, details = null, processStyle = 2 } = {}) {
  const style = normalizeProcessStyle(processStyle)
  const units = buildUnits(state, {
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
export function toggleUnitFold(folded, state, idOrAnchor, { details = null, processStyle = 2 } = {}) {
  const style = normalizeProcessStyle(processStyle)
  const units = buildUnits(state, {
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

/** Compact completion menu (top thin divider + selection highlight, no rounded box). */
export function completionLines(ui, colorOrOpts = {}) {
  const list = ui?.completions ?? []
  if (list.length === 0) return []
  const opts = typeof colorOrOpts === 'object' && colorOrOpts !== null ? colorOrOpts : {}
  const width = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : 80
  const C = opts.palette ?? null

  const total = list.length
  const activeIdx = Math.max(0, Math.min(total - 1, ui?.completionIndex ?? 0))
  const winSize = Math.min(8, total)
  const start = activeIdx >= winSize ? Math.min(total - winSize, activeIdx - winSize + 1) : 0
  const slice = list.slice(start, start + winSize)

  const out = []
  const isAtList = list.some(item => item?.source === 'at')
  const label = (isAtList ? ' @引用 ' : ' 补全 ') + (start + 1) + '-' + (start + slice.length) + '/' + total + ' '
  const hint = width >= 40
    ? (isAtList ? ' Tab/Enter 展开或插入 · Esc 关 ' : ' Tab/Enter ')
    : ''
  const leftDiv = '\u2500\u2500' + label
  const rightDiv = hint ? hint + '\u2500\u2500' : ''
  const fillLen = Math.max(2, width - visibleWidth(leftDiv) - visibleWidth(rightDiv))
  const divPlain = clipTo(leftDiv + '\u2500'.repeat(fillLen) + rightDiv, width)
  const divCol = C?.reset ? (C.border || C.dim || '') : ''
  out.push(divCol ? divCol + divPlain + C.reset : divPlain)

  let colWidth = width < 60 ? Math.max(10, Math.floor(width * 0.35)) : 22
  if (isAtList && width >= 60) {
    const longest = slice.reduce((m, item) => Math.max(m, visibleWidth(clipFlat(item?.text ?? '', 48))), 22)
    colWidth = Math.min(Math.floor(width * 0.62), Math.max(22, longest + 2))
  }
  for (let i = 0; i < slice.length; i += 1) {
    const item = slice[i]
    const active = start + i === activeIdx
    const prefix = '  ' + (active ? '\u25b8 ' : '  ')
    const name = padTo(clipFlat(item?.text ?? '', colWidth), colWidth)
    const descBudget = Math.max(0, width - visibleWidth(prefix) - colWidth - 1)
    const desc = descBudget > 0 && item?.description ? ' ' + clipFlat(item.description, descBudget) : ''
    const rowPlain = clipTo(prefix + name + desc, width)
    if (C?.reset) {
      if (active) {
        const bg = C.selectionBg || C.status || ''
        const fg = C.selectionFg || C.bold || ''
        out.push(bg + fg + padTo(rowPlain, width) + C.reset)
      } else {
        const bg = C.surfacePopup || ''
        out.push(bg ? bg + rowPlain + C.reset : rowPlain)
      }
    } else {
      out.push(rowPlain)
    }
  }
  return out
}
