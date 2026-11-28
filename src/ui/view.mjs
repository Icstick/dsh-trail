// Turn session state into logical lines. One renderer, reused by the plain-text
// tail and the full-screen view so both show the same thing.
import { renderUserText } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { firstLine } from '../render/text-utils.mjs'
import { S } from '../render/symbols.mjs'
import { paletteOf } from './palette.mjs'
import { CATEGORIES, DEFAULTS } from './detail.mjs'
import { renderEvent, renderAssistantMarkdownLines } from './render-events.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent } from './background.mjs'
import { breakpoint } from './responsive.mjs'
import { visibleWidth, clipTo, clipFlat, clipTailTo, padTo } from './width.mjs'

/** Keep the tail of a string within a display budget, never splitting a grapheme. */
const tailOf = (text, budget) => clipTailTo(text, budget, '\u2026 ')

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
  folded = null,
  anchor = null,
  syntaxHighlight = true,
  codeBlockPrefix = true,
  osc8 = true,
  cache = null,
} = {}) {
  const C = paletteOf(theme, capability)
  const level = category => details?.[category] ?? DEFAULTS[category] ?? 'summary'
  const detailsSig = CATEGORIES.map(cat => cat + '=' + level(cat)).join('|')
    + '|sh=' + (syntaxHighlight !== false)
    + '|cbp=' + (codeBlockPrefix !== false)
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
    syntaxHighlight,
    codeBlockPrefix,
    osc8,
  }

  const events = state?.events ?? []
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    const seq = event?.seq
    const id = 'e' + (seq ?? index)
    const cacheKey = cache?.entries && typeof seq === 'number' && Number.isFinite(seq) ? id : null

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
      const bar = C.userBar || C.user
      const body = C.userText || C.user
      for (const line of userText.split('\n')) {
        if (bar && body && bar !== body && C.reset) {
          activeLines.push(bar + '\u258e ' + C.reset + body + line + C.reset)
        } else {
          push('\u258e ' + line, body)
        }
      }
      push('', null)
    } else {
      renderEvent(event, ctx)
    }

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
  for (const [, entry] of state?.streaming ?? []) {
    if (entry.done) continue
    if (entry.text) {
      const cleanText = stripTerminalControls(entry.text, { preserveNewlines: true }).trimEnd()
      if (cleanText) {
        renderAssistantMarkdownLines(cleanText, {
          push: streamPush,
          C,
          width,
          streaming: true,
          syntaxHighlight,
          codeBlockPrefix,
          osc8,
        })
      }
    }
    if (entry.reasoning && streamMode !== 'hidden') {
      if (streamMode === 'full') {
        const cleanR = stripTerminalControls(entry.reasoning, { preserveNewlines: true }).trimEnd()
        for (const rLine of cleanR.split('\n')) {
          streamLines.push(C.reasoning + '  ' + S.reasoning + ' ' + rLine + C.reset)
        }
      } else {
        streamLines.push(C.reasoning + '  ' + S.reasoning + ' ' + firstLine(entry.reasoning) + C.reset)
      }
    }
  }
  if (streamLines.length > 0) {
    units.push({ id: 'stream', kind: 'stream', lines: streamLines, transient: true, cacheable: false })
  }

  if (folded && folded.size > 0) {
    for (const unit of units) {
      if (!folded.has(unit.id) || unit.lines.length === 0) continue
      unit.folded = true
      unit.lines = [C.dim + '  \u2934 已折叠 ' + unit.lines.length + ' 行（/unfold 展开）' + C.reset]
    }
  }

  if (anchor) {
    const unit = units.find(entry => entry.id === anchor && entry.lines.length > 0)
    if (unit) {
      unit.anchored = true
      unit.lines[0] = C.bold + '\u25b8 ' + C.reset + unit.lines[0]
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

/**
 * Segmented status bar: identity left, running state right, optional palette capsules.
 * Guaranteed visibleWidth <= width whenever width > 0.
 */
export function statusBar(state, extra = {}, width = 0, opts = {}) {
  const C = opts?.palette ?? null
  const narrow = width > 0 && breakpoint(width) === 'narrow'
  const connected = Boolean(extra?.connected)
  const dotText = connected ? '\u25cf' : '\u25cb 重连中'
  const shortId = clipFlat(String(state?.header?.id ?? '').replace('session-', ''), 8)

  const leftItems = [
    { key: 'dot', text: dotText },
    { key: 'id', text: shortId },
  ]
  if (!narrow) {
    const selection = state?.projections?.modelSelection
    const model = selection?.next ?? selection?.lastUsed
    if (model?.model) leftItems.push({ key: 'model', text: clipFlat(model.model, 32) })
    if (state?.header?.agentPreset) leftItems.push({ key: 'preset', text: clipFlat(state.header.agentPreset, 20) })
  }

  const rightItems = []
  let ctxPercent = null
  const pressure = state?.projections?.contextPressure
  if (!narrow && pressure?.contextWindow && typeof pressure.projectedTokens === 'number') {
    ctxPercent = Math.round((pressure.projectedTokens / pressure.contextWindow) * 100)
    rightItems.push({ key: 'ctx', text: 'ctx ' + ctxPercent + '%' })
  }
  if (extra?.queueSize > 0) rightItems.push({ key: 'queue', text: '队列 ' + extra.queueSize })
  if (extra?.running) rightItems.push({ key: 'run', text: '\u27f3 运行中' })
  if (extra?.note) rightItems.push({ key: 'note', text: clipFlat(extra.note, 40) })

  const joinText = items => items.map(item => item.text).join(' \u00b7 ')

  if (!width) {
    const leftText = joinText(leftItems)
    const rightText = joinText(rightItems)
    const plain = rightText ? leftText + ' \u00b7 ' + rightText : leftText
    if (!C?.reset) return plain
    const base = (C.statusBg || '') + (C.statusFg || '')
    const dotCol = connected ? (C.success || '') : (C.warning || C.error || '')
    const styledLeft = leftItems.map(it => (it.key === 'dot' && dotCol ? dotCol + it.text + C.reset + base : it.text)).join(' \u00b7 ')
    const styledRight = rightItems.map(it => styleRight(it, C, base, ctxPercent)).join(' \u00b7 ')
    return base + (styledRight ? styledLeft + ' \u00b7 ' + styledRight : styledLeft) + C.reset
  }

  let rightPlain = joinText(rightItems)
  let rightTruncated = false
  const rightBudget = Math.max(4, width - 8)
  if (visibleWidth(rightPlain) > rightBudget) {
    rightPlain = tailOf(rightPlain, rightBudget)
    rightTruncated = true
  }

  const room = Math.max(4, width - visibleWidth(rightPlain) - (rightPlain ? 2 : 0))
  while (leftItems.length > 2 && visibleWidth(joinText(leftItems)) > room) leftItems.pop()
  let leftPlain = joinText(leftItems)
  let leftTruncated = false
  if (visibleWidth(leftPlain) > room) {
    leftPlain = clipTo(leftPlain, room)
    leftTruncated = true
  }

  const gap = rightPlain ? Math.max(1, width - visibleWidth(leftPlain) - visibleWidth(rightPlain)) : Math.max(0, width - visibleWidth(leftPlain))
  const combinedPlain = leftPlain + ' '.repeat(gap) + rightPlain
  const overflowed = visibleWidth(combinedPlain) > width
  if (overflowed) {
    const clipped = clipTo(combinedPlain, width)
    if (!C?.reset) return clipped
    const base = (C.statusBg || '') + (C.statusFg || '')
    return base + clipped + C.reset
  }

  if (!C?.reset) return combinedPlain

  const base = (C.statusBg || '') + (C.statusFg || '')
  const dotCol = connected ? (C.success || '') : (C.warning || C.error || '')
  const styledLeft = leftTruncated
    ? leftPlain
    : leftItems.map(it => (it.key === 'dot' && dotCol ? dotCol + it.text + C.reset + base : it.text)).join(' \u00b7 ')
  const styledRight = rightTruncated
    ? rightPlain
    : rightItems.map(it => styleRight(it, C, base, ctxPercent)).join(' \u00b7 ')
  return base + styledLeft + ' '.repeat(gap) + styledRight + C.reset
}

function styleRight(item, C, base, ctxPercent) {
  if (!C?.reset) return item.text
  if (item.key === 'run' && C.accent) return C.accent + item.text + C.reset + base
  if (item.key === 'queue' && C.statusPillBg) return C.statusPillBg + item.text + C.reset + base
  if (item.key === 'ctx') {
    const col = ctxPercent >= 90 ? (C.error || '') : ctxPercent >= 70 ? (C.warning || '') : (C.dim || '')
    if (col) return col + item.text + C.reset + base
  }
  return item.text
}
