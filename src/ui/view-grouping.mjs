// Style 2 process-event pairing, cross-event correlation, and group construction.
import { cleanInline } from '../render/text-utils.mjs'
import { conciseToolAction, extractToolTarget, extractToolResultText } from './render-events.mjs'
import { extractEditDiffSummary } from './diff.mjs'
import { isFiniteNumber } from './session-metrics.mjs'
import { defineLabels } from '../i18n.mjs'

// Outcome wording and the fallback tool name for approval steps.
const LABELS = defineLabels('viewGrouping', {
  outcomeAllowedOnce: '已允许（本次）',
  outcomeRejected: '已拒绝',
  outcomeOther: value => '已' + value,
  outcomeDone: '已处理',
  toolFallback: '工具',
})

export const PROCESS_TYPES = new Set([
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

export const isStyle2BridgeEvent = ev => {
  if (!ev) return false
  if (STYLE2_BRIDGE_TYPES.has(ev.type)) return true
  if (ev.type === 'agent/inbox/spliced') {
    const inserted = ev.data?.inserted
    return !Array.isArray(inserted) || inserted.length === 0
  }
  return false
}

const outcomeLabelOf = outcome => {
  const clean = cleanInline(outcome)
  if (clean === 'allowed-once') return LABELS.outcomeAllowedOnce
  if (clean === 'rejected') return LABELS.outcomeRejected
  if (clean) return LABELS.outcomeOther(clean)
  return LABELS.outcomeDone
}

function applyToolResultToStep(step, resultData, resultTime, text, isErr) {
  step.endedAt = isFiniteNumber(resultTime) ? resultTime : step.endedAt
  step.isError = step.isError || isErr
  step.status = step.isError ? 'error' : 'done'
  if (text.trim()) {
    step.resultText = step.resultText ? (step.resultText + '\n' + text) : text
    step.resultLines = step.resultText.trimEnd().split('\n').length
  }
  if (!step.diffSummary) {
    step.diffSummary = extractEditDiffSummary(step.data, resultData)
  }
  if (isFiniteNumber(step.startedAt) && isFiniteNumber(step.endedAt)) {
    step.durationMs = Math.max(0, step.endedAt - step.startedAt)
  }
}

function applySettledEnd(step, time, status) {
  step.status = status
  step.endedAt = isFiniteNumber(time) ? time : null
  if (isFiniteNumber(step.startedAt) && isFiniteNumber(step.endedAt)) {
    step.durationMs = Math.max(0, step.endedAt - step.startedAt)
  }
}

/**
 * Pre-correlate open/settled process pairs across the event list for Styles 1 & 3.
 */
export function buildCorrelationMap(events) {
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
 * Find the inclusive end index of a Style 2 contiguous process run starting at startIndex,
 * bridging zero-output housekeeping events between process events.
 */
export function findStyle2GroupEnd(events, startIndex) {
  let endIndex = startIndex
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
  return endIndex
}

/** Build group identity, cache key, and cross-event signature metadata for a Style 2 process run. */
export function buildProcessGroupMeta(groupEvents, baseIndex, correlation, ctx, cache) {
  const firstEv = groupEvents[0]
  const lastEv = groupEvents[groupEvents.length - 1]
  const firstSeq = firstEv?.seq
  const lastSeq = lastEv?.seq
  const groupId = 'e' + (firstSeq ?? baseIndex)
  const memberIds = groupEvents.map((ev, offset) => 'e' + (ev?.seq ?? (baseIndex + offset)))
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
    const globalIdx = baseIndex + offset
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

  return {
    firstEv,
    lastEv,
    firstSeq,
    lastSeq,
    groupId,
    memberIds,
    seqs,
    cacheKey,
    groupSig,
    toolStartSig,
    approvalSig,
    crossPairSig,
  }
}

/**
 * Correlate a contiguous run of Style 2 process events into structured steps.
 */
export function buildProcessSteps(groupEvents, ctx, { baseIndex = 0, pairedByIndex = null, pairedStartByIndex = null, absorbedIndices = null } = {}) {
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
        applyToolResultToStep(targetStep, data, ev.time, text, isErr)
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
        applySettledEnd(match, ev.time, isErr ? 'error' : 'done')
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
        applySettledEnd(match, ev.time, isErr ? 'error' : 'done')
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
      const toolName = cleanInline(data.toolName ?? data.tool, LABELS.toolFallback)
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
        match.outcomeLabel = outcomeLabelOf(outcome)
        applySettledEnd(match, ev.time, isRejected ? 'error' : 'done')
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
        applyToolResultToStep(step, pairedEnd.data, pairedEnd.time, extractToolResultText(msg), Boolean(msg.isError))
      } else if (type === 'job/registered') {
        const isErr = Boolean(pairedEnd.data?.isError || pairedEnd.data?.failed)
        applySettledEnd(step, pairedEnd.time, isErr ? 'error' : 'done')
      } else if (type === 'subagent/start') {
        const isErr = Boolean(pairedEnd.data?.isError)
        applySettledEnd(step, pairedEnd.time, isErr ? 'error' : 'done')
      } else if (type === 'approval/asked') {
        const outcome = cleanInline(pairedEnd.data?.outcome)
        step.outcomeLabel = outcomeLabelOf(outcome)
        applySettledEnd(step, pairedEnd.time, outcome === 'rejected' ? 'error' : 'done')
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
