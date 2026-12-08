// Turn session state into logical lines. One renderer, reused by the plain-text
// tail and the full-screen view so both show the same thing.
import { renderUserText } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { normalizeProcessStyle } from '../config.mjs'
import { paletteOf } from './palette.mjs'
import { normalizeCapability } from './theme.mjs'
import { artPackOf } from './art-pack.mjs'
import { DEFAULTS } from './detail.mjs'
import {
  renderEvent,
  renderAssistantMarkdownLines,
  renderThinkingBlock,
  renderProcessGroup,
  capabilityOf,
} from './render-events.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent, rawTextOf } from './background.mjs'
import { visibleWidth, clipTo, clipFlat, padTo, highlightAnsi, stripAnsi, tokenizeAnsi } from './width.mjs'
import { renderBreathCursor } from './spin.mjs'
import {
  resolveContextPressure,
  resolveTimingStats,
  createUnitCache,
  evictUnitCacheBefore,
  evictUnitCacheSeqs,
  storeInCache,
  buildDetailsSig,
  buildThemeSig,
  isProcessCacheHit,
  isEventCacheHit,
} from './view-cache.mjs'
import {
  PROCESS_TYPES,
  buildCorrelationMap,
  findStyle2GroupEnd,
  buildProcessGroupMeta,
  buildProcessSteps,
} from './view-grouping.mjs'
import {
  hasVisibleText,
  streamEntryScope,
  getFoldOverrideSets,
  resolveProcessCollapseState,
  resolveCommittedThinkOpen,
  resolveStreamThinkOpen,
  applyUnitFolds,
  lastVisibleUnitId as lastVisibleUnitIdWith,
  findToggleTarget as findToggleTargetWith,
  toggleUnitFold as toggleUnitFoldWith,
  toggleThinkingFold,
} from './view-folding.mjs'

export {
  resolveContextPressure,
  resolveTimingStats,
  createUnitCache,
  evictUnitCacheBefore,
  evictUnitCacheSeqs,
  toggleThinkingFold,
}

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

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

function createHumanEchoChecker(events) {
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
  return event => {
    if (event?.type !== 'agent/inbox/spliced') return false
    const echoKeys = humanEchoKeysOf(event)
    if (echoKeys.length === 0) return false
    const known = humanTurnKeysNow()
    return echoKeys.some(key => known.has(key))
  }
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

function buildStreamingUnit(state, ctx, {
  folded,
  expanded,
  streamThinkSet,
  streamThinkExpandSet,
}) {
  const { C, processStyle: style, capability: cap, level, width, spin, now, syntaxHighlight, codeBlockPrefix, codeBlockNumbers, osc8 } = ctx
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
      const streamThinkOpen = resolveStreamThinkOpen({
        entryThinkKey,
        defaultStreamOpen,
        folded,
        expanded,
        streamThinkSet,
        streamThinkExpandSet,
      })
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
  if (streamLines.length === 0) return null
  return {
    id: 'stream',
    kind: 'stream',
    ...(streamHasReasoning ? { hasReasoning: true } : {}),
    ...(streamFoldKeys.length > 0 ? { streamFoldKeys } : {}),
    lines: streamLines,
    transient: true,
    cacheable: false,
  }
}

function applySearchHighlight(units, searchQuery, C) {
  const trimmedQuery = typeof searchQuery === 'string' ? searchQuery.trim() : ''
  if (!trimmedQuery || !C.reset) return
  const hlCol = (C.selectionBg ? C.selectionBg + (C.selectionFg || C.bold || '') : '') || C.status || ''
  if (!hlCol) return
  for (const unit of units) {
    if (unit.folded || unit.lines.length === 0) continue
    unit.lines = unit.lines.map(line => highlightAnsi(line, trimmedQuery, { highlight: hlCol, reset: C.reset }))
  }
}

function applySelectedCodeBlockBadge(units, selectedCodeBlock, codeBlockNumbers, C) {
  if (!selectedCodeBlock || !selectedCodeBlock.unitId) return
  const targetUnit = units.find(entry => entry.id === selectedCodeBlock.unitId && !entry.folded && entry.lines.length > 0)
  if (!targetUnit) return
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

function applyUnitAnchor(units, anchor, width, C) {
  if (!anchor) return
  const unit = units.find(entry => (entry.id === anchor || entry.memberIds?.includes(anchor)) && entry.lines.length > 0)
  if (!unit) return
  unit.anchored = true
  const target = Math.max(0, unit.lines.findIndex(line => String(line ?? '').length > 0))
  const marker = (C.bold || '') + '\u25b8 ' + (C.reset || '')
  const safeW = Number.isFinite(width) && width > 0 ? width : 80
  unit.lines[target] = prependAnchorMarker(unit.lines[target], marker, safeW)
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
  const detailsSig = buildDetailsSig({ level, syntaxHighlight, codeBlockPrefix, codeBlockNumbers, osc8 })
  const themeSig = buildThemeSig(C)
  const renderSig = { processStyle: style, cap, width, detailsSig, themeSig }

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
  const isHumanEcho = createHumanEchoChecker(events)
  const correlation = buildCorrelationMap(events)
  const {
    runningSet,
    processExpandSet,
    processFoldSet,
    streamThinkSet,
    streamThinkExpandSet,
  } = getFoldOverrideSets(folded)

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (isHumanEcho(event)) continue

    // Style 2: group contiguous process events (bridging zero-output housekeeping) into a collapsible tree unit.
    if (style === 2 && PROCESS_TYPES.has(event?.type)) {
      const endIndex = findStyle2GroupEnd(events, index)
      const groupEvents = events.slice(index, endIndex + 1)
      const {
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
      } = buildProcessGroupMeta(groupEvents, index, correlation, ctx, cache)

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
      const isCollapsed = resolveProcessCollapseState({
        groupId,
        memberIds,
        hasPending,
        defaultCollapsed,
        folded,
        expanded,
        runningSet,
        processExpandSet,
        processFoldSet,
      })

      const cached = (!hasPending && cacheKey) ? cache.entries.get(cacheKey) : null
      const hit = isProcessCacheHit(cached, renderSig, {
        groupSig,
        isCollapsed,
        toolStartSig,
        approvalSig,
        crossPairSig,
        lastKindIn: ctx.lastKind ?? null,
      })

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
        storeInCache(cache, cacheKey, {
          ...renderSig,
          seq: firstSeq,
          lastSeq,
          seqs,
          kind: 'process',
          event: lastEv,
          memberIds,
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
    const thinkOpen = resolveCommittedThinkOpen({
      thinkKey,
      hasReasoning,
      defaultThinkOpen,
      folded,
      expanded,
      streamThinkSet,
      streamThinkExpandSet,
    })

    const isResult = event?.type === 'tool/result'
    const isDecided = event?.type === 'approval/decided'
    const resultToolId = isResult ? event?.data?.message?.toolCallId : undefined
    const startedAt = isResult && resultToolId ? ctx.state.toolStarted.get(resultToolId) : undefined
    const collapsedHintIn = isResult ? ctx.state.collapsedHintShown : undefined
    const matchedTool = isDecided && event?.data?.id ? (ctx.approvalTools.get(event.data.id) ?? null) : undefined

    const lastKindIn = ctx.lastKind ?? null
    const cached = (!isPendingEvent && cacheKey) ? cache.entries.get(cacheKey) : null
    const hit = isEventCacheHit(cached, renderSig, {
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
    })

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
    // Not rawTextOf here: this is a decision («is this a genuine user turn?»), and
    // the strict reader — role === 'user' — is what makes that decision mean
    // something. rawTextOf is deliberately wider; it is for callers that only
    // need the prose, not for deciding whether prose is a person speaking.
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
    } else if (!isAbsorbed) {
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
      storeInCache(cache, cacheKey, {
        ...renderSig,
        seq,
        lastSeq: seq,
        seqs: new Set([seq]),
        event,
        kind,
        lastKindIn,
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

  const streamUnit = buildStreamingUnit(state, ctx, {
    folded,
    expanded,
    streamThinkSet,
    streamThinkExpandSet,
  })
  if (streamUnit) units.push(streamUnit)

  applyUnitFolds(units, { folded, processExpandSet, processFoldSet, palette: C })
  applySearchHighlight(units, searchQuery, C)
  applySelectedCodeBlockBadge(units, selectedCodeBlock, codeBlockNumbers, C)
  applyUnitAnchor(units, anchor, width, C)
  return units
}

export function buildLines(state, options) {
  return buildUnits(state, options).flatMap(unit => unit.lines)
}

/** Id of the newest unit that actually drew something. */
export function lastVisibleUnitId(state, options = {}) {
  return lastVisibleUnitIdWith(state, options, buildUnits)
}

/** Find the best collapsible process group or thinking block target for Ctrl+O. */
export function findToggleTarget(state, options = {}) {
  return findToggleTargetWith(state, options, buildUnits)
}

/**
 * Toggle fold state for a unit ID or Style 2 member ID, normalizing to canonical unit.id
 * and clearing any member IDs on unfold so /fold and Ctrl+O stay consistent across styles.
 */
export function toggleUnitFold(folded, state, idOrAnchor, options = {}) {
  return toggleUnitFoldWith(folded, state, idOrAnchor, options, buildUnits)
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
