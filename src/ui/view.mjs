// Turn session state into logical lines. One renderer, reused by the plain-text
// tail and the full-screen view so both show the same thing.
import { renderUserText } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { firstLine, formatDuration } from '../render/text-utils.mjs'
import { S } from '../render/symbols.mjs'
import { paletteOf } from './palette.mjs'
import { artPackOf } from './art-pack.mjs'
import { CATEGORIES, DEFAULTS } from './detail.mjs'
import { renderEvent, renderAssistantMarkdownLines } from './render-events.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent, rawTextOf } from './background.mjs'
import { breakpoint, isCompact } from './responsive.mjs'
import { spinGlyph } from './spin.mjs'
import { visibleWidth, clipTo, clipFlat, clipTailTo, padTo, highlightAnsi, stripAnsi } from './width.mjs'

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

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
    for (const [, entry] of state?.streaming ?? []) {
      if (!entry || entry.done) continue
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
    const latestUpdate = Math.max(
      clockNow,
      isFiniteNumber(extra?.streamUpdatedAt) ? extra.streamUpdatedAt : clockNow,
      activeUpdatedAt ?? clockNow,
    )
    const rateCps = streamChars > 0 && streamStart !== null && !streamEpochSkew
      ? Math.round((streamChars * 1000) / Math.max(250, latestUpdate - streamStart))
      : null
    return { running: true, elapsedMs, rateCps, lastTurnDurationMs: null }
  }
  return {
    running: false,
    elapsedMs: null,
    rateCps: isFiniteNumber(extra?.lastStreamRateCps) ? extra.lastStreamRateCps : null,
    lastTurnDurationMs: isFiniteNumber(extra?.lastTurnDurationMs) ? extra.lastTurnDurationMs : null,
  }
}

/** Keep the tail of a string within a display budget, never splitting a grapheme. */
const tailOf = (text, budget) => clipTailTo(text, budget, '\u2026 ')

/** Kinds that deserve a blank line when the neighbour is a different kind. */
const SPACED_KINDS = new Set(['assistant', 'tool', 'result', 'job', 'subagent', 'error', 'other'])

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
  if (type === 'tool/call' || type === 'tool/ptc-dispatch') return 'tool'
  if (type === 'tool/result') return 'result'
  if (String(type ?? '').startsWith('job/')) return 'job'
  if (String(type ?? '').startsWith('approval/')) return 'approval'
  if (type === 'turn/error' || type === 'agent/error') return 'error'
  if (String(type ?? '').startsWith('subagent/')) return 'subagent'
  return 'other'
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
    if (typeof entry?.seq === 'number' && entry.seq < minSeq) {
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
    if (cache.entries.delete('e' + seq)) removed += 1
  }
  return removed
}

/**
 * The transcript as units: one per event, each with an id, the event it came
 * from, and the lines it drew. Supports bounded incremental caching for
 * immutable committed events while keeping cross-event state exact.
 */
export function buildUnits(state, {
  width = 80,
  details,
  theme,
  capability,
  palette = null,
  folded = null,
  anchor = null,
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
    state: { collapsedHintShown: false, toolStarted: new Map() },
    approvalTools: new Map(),
    lastKind: null,
    syntaxHighlight,
    codeBlockPrefix,
    codeBlockNumbers: Boolean(codeBlockNumbers),
    osc8,
  }

  const events = state?.events ?? []
  // The host echoes every human turn twice: once as user/message, once spliced
  // into the agent inbox. The splice is the same turn, not a second one — but it
  // does not always arrive after the message it echoes, so matching on arrival
  // order left both copies on screen. Match on the turn's own identity instead:
  // the rpcId the client stamped, falling back to the text.
  const normalizeForDedup = text => String(text ?? '').replace(/\s+/gu, ' ').trim().slice(0, 400)
  const sourceKindOf = source => (typeof source === 'string' ? source : source?.kind)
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
    // Every payload is recorded twice — once spliced into the inbox, once as a
    // user/message carrying the same source stamp. That holds for plugin
    // injections too (an attached image showed up as both 系统注入 and ptc-mode),
    // so the splice yields to the message whatever the source says.
    for (const entry of entries) keys.push(...turnKeysOf(entry?.source, entryTextOf(entry)))
    return keys
  }
  // Every human turn that exists as a user/message anywhere in the stream. Built
  // on first need, so a transcript without echoes never pays for the pass.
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

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    const seq = event?.seq
    const id = 'e' + (seq ?? index)
    const cacheKey = cache?.entries && typeof seq === 'number' && Number.isFinite(seq) ? id : null

    if (event?.type === 'agent/inbox/spliced') {
      const echoKeys = humanEchoKeysOf(event)
      if (echoKeys.length > 0) {
        const known = humanTurnKeysNow()
        if (echoKeys.some(key => known.has(key))) continue
      }
    }

    const isResult = event?.type === 'tool/result'
    const isDecided = event?.type === 'approval/decided'
    const resultToolId = isResult ? event?.data?.message?.toolCallId : undefined
    const startedAt = isResult && resultToolId ? ctx.state.toolStarted.get(resultToolId) : undefined
    const collapsedHintIn = isResult ? ctx.state.collapsedHintShown : undefined
    const matchedTool = isDecided && event?.data?.id ? (ctx.approvalTools.get(event.data.id) ?? null) : undefined

    const cached = cacheKey ? cache.entries.get(cacheKey) : null
    const hit = Boolean(
      cached
      && cached.event === event
      && cached.width === width
      && cached.detailsSig === detailsSig
      && cached.themeSig === themeSig
      && (!isResult || (cached.collapsedHintIn === collapsedHintIn && cached.startedAt === startedAt))
      && (!isDecided || cached.matchedTool === matchedTool),
    )

    if (hit) {
      if (cached.toolStart) ctx.state.toolStarted.set(cached.toolStart.callId, cached.toolStart.time)
      if (cached.approvalTool) ctx.approvalTools.set(cached.approvalTool.id, cached.approvalTool.tool)
      if (typeof cached.collapsedHintOut === 'boolean') ctx.state.collapsedHintShown = cached.collapsedHintOut
      units.push({ id, kind: cached.kind, event, lines: cached.baseLines.slice() })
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
    } else {
      renderEvent(event, ctx)
    }

    // Breathing room between unlike things. Tool calls used to run straight into
    // the reasoning above them and the result below them, which is what made a
    // turn read as one dense wall. Same-kind neighbours stay joined so a run of
    // tool calls still reads as one block.
    if (activeLines.length > 0 && needsGap(ctx.lastKind ?? null, kind)) activeLines.unshift('')
    ctx.lastKind = kind

    if (cacheKey) {
      if (!cache.entries.has(cacheKey) && cache.entries.size >= (cache.maxEntries ?? 4000)) {
        const oldestKey = cache.entries.keys().next().value
        if (oldestKey !== undefined) cache.entries.delete(oldestKey)
      }
      const toolStart = event?.type === 'tool/call' && event?.data?.callId && typeof event?.time === 'number'
        ? { callId: event.data.callId, time: event.time }
        : null
      const approvalTool = event?.type === 'approval/asked' && event?.data?.id
        ? { id: event.data.id, tool: ctx.approvalTools.get(event.data.id) }
        : null
      const collapsedHintOut = isResult ? ctx.state.collapsedHintShown : undefined
      cache.entries.set(cacheKey, {
        seq,
        event,
        kind,
        width,
        detailsSig,
        themeSig,
        collapsedHintIn,
        collapsedHintOut,
        startedAt,
        matchedTool,
        toolStart,
        approvalTool,
        baseLines: activeLines.slice(),
      })
    }

    units.push({ id, kind, event, lines: activeLines })
  }

  // Live streaming text uses the exact same Markdown pipeline as committed messages.
  const streamLines = []
  const streamMode = level('reasoning')
  const streamPush = (text, color) => streamLines.push(color ? color + text + C.reset : text)
  const streamBlockCounter = { value: 0 }
  for (const [, entry] of state?.streaming ?? []) {
    if (entry.done) continue
    const cleanText = entry.text ? stripTerminalControls(entry.text, { preserveNewlines: true }).trimEnd() : ''
    const showReasoning = Boolean(entry.reasoning) && streamMode !== 'hidden'
    // Thinking comes first, then the answer, with a break between them — the same
    // seam the committed-message path draws.
    if (showReasoning) {
      if (streamMode === 'full') {
        const cleanR = stripTerminalControls(entry.reasoning, { preserveNewlines: true }).trimEnd()
        for (const rLine of cleanR.split('\n')) {
          streamLines.push(C.reasoning + '  ' + S.reasoning + ' ' + rLine + C.reset)
        }
      } else {
        streamLines.push(C.reasoning + '  ' + S.reasoning + ' ' + firstLine(entry.reasoning) + C.reset)
      }
      if (cleanText) streamLines.push('')
    }
    if (cleanText) {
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
    }
  }
  if (streamLines.length > 0) {
    units.push({ id: 'stream', kind: 'stream', lines: streamLines, transient: true, cacheable: false })
  }

  if (folded && folded.size > 0) {
    for (const unit of units) {
      if (!folded.has(unit.id) || unit.lines.length === 0) continue
      unit.folded = true
      // The leading blank line belongs to the neighbour, not to this unit: counting
      // it would report one line more than the reader is folding away.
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
    const unit = units.find(entry => entry.id === anchor && entry.lines.length > 0)
    if (unit) {
      unit.anchored = true
      // The marker goes on the first line that carries something; a unit may open
      // with the blank line that separates it from its neighbour.
      const target = Math.max(0, unit.lines.findIndex(line => String(line ?? '').length > 0))
      unit.lines[target] = C.bold + '\u25b8 ' + C.reset + unit.lines[target]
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

const renderStatusBarGauge = (percent, cells, pack) => {
  if (pack === 'engineering') {
    const filled = Math.max(0, Math.min(cells, Math.round((Math.min(100, percent) / 100) * cells)))
    return '[' + '\u2588'.repeat(filled) + '\u2591'.repeat(cells - filled) + ']'
  }
  if (pack === 'atelier') {
    const clamped = Math.max(0, Math.min(100, percent))
    const exact = (clamped / 100) * cells
    const full = Math.floor(exact)
    const hasMid = full < cells && (exact - full) >= 0.25 && clamped > 0 && clamped < 100
    const empty = Math.max(0, cells - full - (hasMid ? 1 : 0))
    return '\u2593'.repeat(full) + (hasMid ? '\u2592' : '') + '\u2591'.repeat(empty)
  }
  const filled = Math.max(0, Math.min(cells, Math.round((Math.min(100, percent) / 100) * cells)))
  return '\u2593'.repeat(filled) + '\u2591'.repeat(cells - filled)
}

/**
 * Segmented status bar: identity left, running state right, optional palette capsules.
 * Guaranteed visibleWidth <= width whenever width > 0.
 */
export function statusBar(state, extra = {}, width = 0, opts = {}) {
  const C = opts?.palette ?? null
  const pack = artPackOf(C)
  const compact = width > 0 && isCompact(width)
  const narrow = width > 0 && breakpoint(width) === 'narrow'
  const connected = Boolean(extra?.connected)
  const dotText = connected ? '\u25cf' : '\u25cb 重连中'
  const shortId = clipFlat(String(state?.header?.id ?? '').replace('session-', ''), 8)
  const usePill = pack !== 'default' && !compact && (width === 0 || width >= 60)
  // Who you are talking to, not which row in a database this is: the preset names
  // the assistant, and the session id only stands in when there is no preset.
  const identity = clipFlat(state?.header?.agentPreset ?? shortId, 20)

  const leftItems = usePill
    ? [{
        key: 'dotPill',
        text: pack === 'engineering'
          ? '[' + dotText + ' ' + identity + ']'
          : ' ' + dotText + ' ' + identity + ' ',
      }]
    : [
        { key: 'dot', text: dotText },
        { key: 'preset', text: identity },
      ]
  if (!narrow) {
    const selection = state?.projections?.modelSelection
    const model = selection?.next ?? selection?.lastUsed
    if (model?.model) leftItems.push({ key: 'model', text: clipFlat(model.model, 32) })
  }

  const rightItems = []
  const ctxInfo = resolveContextPressure(state)
  const ctxPercent = ctxInfo?.percent ?? null
  if (ctxInfo !== null) {
    if (!narrow) {
      const barCells = width >= 90 ? 8 : 5
      const miniBar = renderStatusBarGauge(ctxInfo.percent, barCells, pack)
      const warn = ctxInfo.percent >= 85 ? '!' : ''
      rightItems.push({ key: 'ctx', text: 'ctx ' + ctxInfo.percent + '% ' + miniBar + warn })
    } else if (!compact) {
      const warn = ctxInfo.percent >= 85 ? '!' : ''
      rightItems.push({ key: 'ctx', text: 'ctx ' + ctxInfo.percent + '%' + warn })
    } else if (ctxInfo.percent >= 90) {
      rightItems.push({ key: 'ctx', text: 'ctx ' + ctxInfo.percent + '%!' })
    }
  }
  const timing = resolveTimingStats(state, extra, opts?.now ?? Date.now())
  if (extra?.queueSize > 0) {
    const qText = (pack === 'engineering' && !compact)
      ? '[队列 ' + extra.queueSize + ']'
      : (pack === 'atelier' && !compact ? ' \u25c8 队列 ' + extra.queueSize + ' ' : '队列 ' + extra.queueSize)
    rightItems.push({ key: 'queue', text: qText })
  }
  // Without a clock the mark is static, which is what every non-interactive
  // renderer (plain tail, exports, tests) wants.
  const runGlyph = extra?.spin === undefined || extra?.spin === null ? '\u27f3' : spinGlyph(extra.spin)
  if (extra?.running) {
    if (!compact && timing.rateCps !== null) rightItems.push({ key: 'rate', text: timing.rateCps + 'c/s' })
    if (!compact && timing.elapsedMs !== null) rightItems.push({ key: 'elapsed', text: formatDuration(timing.elapsedMs) })
    const rText = (pack === 'engineering' && !compact)
      ? '[' + runGlyph + ' 运行中]'
      : (pack === 'atelier' && !compact ? ' ' + S.reasoning + ' ' + runGlyph + ' 运行中 ' : runGlyph + ' 运行中')
    rightItems.push({ key: 'run', text: rText })
  } else if (!narrow && timing.lastTurnDurationMs !== null) {
    rightItems.push({ key: 'dur', text: '耗时 ' + formatDuration(timing.lastTurnDurationMs) })
  }
  if (extra?.note) rightItems.push({ key: 'note', text: clipFlat(extra.note, 40) })

  const sep = pack === 'engineering' && !compact ? ' \u2502 ' : ' \u00b7 '
  // The connection dot labels whatever follows it: "● yuki", not "● · yuki".
  const glueAfter = item => (item.key === 'dot' || item.key === 'dotPill' ? ' ' : sep)
  const joinText = items => items
    .map((item, index) => item.text + (index + 1 < items.length ? glueAfter(item) : ''))
    .join('')
  const joinStyled = (items, styleFn, styledSep) => items.map((item, index) => {
    const glue = index + 1 < items.length ? glueAfter(item) : ''
    return styleFn(item) + (glue === sep ? styledSep : glue)
  }).join('')

  if (!width) {
    const leftText = joinText(leftItems)
    const rightText = joinText(rightItems)
    const plain = rightText ? leftText + sep + rightText : leftText
    if (!C?.reset) return plain
    const base = (C.statusBg || '') + (C.statusFg || '')
    const sepCol = pack === 'engineering' ? (C.border || C.dim || '') : ''
    const styledSep = sepCol ? sepCol + sep + C.reset + base : sep
    const styledLeft = joinStyled(leftItems, it => styleLeft(it, C, base, connected), styledSep)
    const styledRight = joinStyled(rightItems, it => styleRight(it, C, base, ctxPercent, pack), styledSep)
    return base + (styledRight ? styledLeft + styledSep + styledRight : styledLeft) + C.reset
  }

  // Three segments when the terminal is wide: who is answering on the left, what
  // the current turn is doing in the middle, what is left of the budget on the
  // right. Only the middle comes and goes, so the other two never move.
  // State first, then the numbers behind it: "◝ 运行中 · 7.7s · 152c/s" answers
  // the question the eye is asking before it reads anything else.
  const liveKeys = new Set(['rate', 'elapsed', 'run'])
  const liveItems = ['run', 'elapsed', 'rate']
    .map(key => rightItems.find(item => item.key === key))
    .filter(Boolean)
  const tailItems = rightItems.filter(item => !liveKeys.has(item.key))
  const threeWay = liveItems.length > 0 && width >= 120

  let rightPlain = joinText(threeWay ? tailItems : rightItems)
  let rightTruncated = false
  const rightBudget = Math.max(4, width - 8)
  if (visibleWidth(rightPlain) > rightBudget) {
    rightPlain = tailOf(rightPlain, rightBudget)
    rightTruncated = true
  }

  let livePlain = threeWay ? joinText(liveItems) : ''
  const room = Math.max(4, width - visibleWidth(rightPlain) - (rightPlain ? 2 : 0))
  while (leftItems.length > (usePill ? 1 : 2) && visibleWidth(joinText(leftItems)) > room) leftItems.pop()
  let leftPlain = joinText(leftItems)
  let leftTruncated = false
  if (visibleWidth(leftPlain) > room) {
    leftPlain = clipTo(leftPlain, room)
    leftTruncated = true
  }
  // The middle only earns its space when the two edges still clear each other.
  if (livePlain && visibleWidth(leftPlain) + visibleWidth(livePlain) + visibleWidth(rightPlain) + 6 > width) {
    livePlain = ''
  }

  const free = width - visibleWidth(leftPlain) - visibleWidth(livePlain) - visibleWidth(rightPlain)
  let gapHead = 0
  let gapTail = 0
  if (livePlain) {
    gapHead = Math.max(1, Math.floor(free / 2))
    gapTail = Math.max(1, free - gapHead)
  } else if (rightPlain) {
    gapHead = Math.max(1, free)
  } else {
    gapHead = Math.max(0, free)
  }
  const combinedPlain = leftPlain + ' '.repeat(gapHead) + livePlain + ' '.repeat(gapTail) + rightPlain
  const overflowed = visibleWidth(combinedPlain) > width
  if (overflowed) {
    const clipped = clipTo(combinedPlain, width)
    if (!C?.reset) return clipped
    const base = (C.statusBg || '') + (C.statusFg || '')
    return base + clipped + C.reset
  }

  if (!C?.reset) return combinedPlain

  const base = (C.statusBg || '') + (C.statusFg || '')
  const sepCol = pack === 'engineering' && !compact ? (C.border || C.dim || '') : ''
  const styledSep = sepCol ? sepCol + sep + C.reset + base : sep
  const styledLeft = leftTruncated
    ? leftPlain
    : joinStyled(leftItems, it => styleLeft(it, C, base, connected), styledSep)
  const styledRight = rightTruncated
    ? rightPlain
    : joinStyled(threeWay ? tailItems : rightItems, it => styleRight(it, C, base, ctxPercent, pack), styledSep)
  const styledLive = livePlain
    ? joinStyled(liveItems, it => styleRight(it, C, base, ctxPercent, pack), styledSep)
    : ''
  return base + styledLeft + ' '.repeat(gapHead) + styledLive + ' '.repeat(gapTail) + styledRight + C.reset
}

function styleLeft(item, C, base, connected) {
  if (!C?.reset) return item.text
  const dotCol = connected ? (C.success || '') : (C.warning || C.error || '')
  if (item.key === 'dotPill') {
    const pillBg = C.statusPillBg || ''
    const fg = dotCol || C.statusFg || ''
    return (pillBg || fg) ? pillBg + fg + item.text + C.reset + base : item.text
  }
  if (item.key === 'dot' && dotCol) return dotCol + item.text + C.reset + base
  return item.text
}

function styleRight(item, C, base, ctxPercent, pack = 'default') {
  if (!C?.reset) return item.text
  if (item.key === 'run') {
    if (pack !== 'default') {
      const col = (C.statusPillBg || '') + (C.accent || '')
      if (col) return col + item.text + C.reset + base
    } else if (C.accent) {
      return C.accent + item.text + C.reset + base
    }
  }
  if (item.key === 'queue') {
    if (pack !== 'default') {
      const col = (C.statusPillBg || '') + (C.steerAccent || C.warning || '')
      if (col) return col + item.text + C.reset + base
    } else if (C.statusPillBg) {
      return C.statusPillBg + item.text + C.reset + base
    }
  }
  if (item.key === 'rate' && C.info) return C.info + item.text + C.reset + base
  if ((item.key === 'rate' || item.key === 'elapsed' || item.key === 'dur') && C.dim) {
    return C.dim + item.text + C.reset + base
  }
  if (item.key === 'ctx') {
    const lowCol = pack !== 'default' ? (C.accent || C.dim || '') : (C.dim || '')
    const col = ctxPercent >= 90 ? (C.error || '') : ctxPercent >= 70 ? (C.warning || '') : lowCol
    if (col) return col + item.text + C.reset + base
  }
  return item.text
}
