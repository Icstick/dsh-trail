// UI overlay wrapper around src/session/pending.mjs: renders rounded approval
// and question cards via card.mjs and handles empty-composer pending shortcuts.
import { isApproval, isQuestion } from '../session/pending.mjs'
import { S } from '../render/symbols.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { normalizeKey } from './keymap.mjs'
import { clipWithEllipsis } from './width.mjs'
import { renderCard } from './card.mjs'

const firstClean = candidates => {
  for (const candidate of candidates) {
    const cleaned = cleanInline(candidate)
    if (cleaned) return cleaned
  }
  return ''
}

const isCriticalApproval = req =>
  Boolean(req?.destructive) || req?.severity === 'critical' || req?.risk === 'critical' || req?.risk === 'high'

export function createPendingLayer({
  pending,
  ui,
  panes = [],
  onSettle,
  settlePending,
  answerApproval,
  answerPending,
  toggleOption,
  getPalette,
  paletteOfFrame,
  isSplit = () => false,
} = {}) {
  const settle = settlePending ?? onSettle
  const resolvePalette = ctx =>
    ctx?.palette
    ?? (typeof getPalette === 'function' ? getPalette(ctx) : undefined)
    ?? (typeof paletteOfFrame === 'function' ? paletteOfFrame(ctx) : undefined)
    ?? null

  const buildPaneBadge = (item, ctx) => {
    const paneList = Array.isArray(ctx?.panes) ? ctx.panes : (Array.isArray(panes) ? panes : [])
    const multiPane = Boolean(ctx?.split ?? isSplit()) || paneList.length > 1
    if (!multiPane) return ''
    const hasAgentId = item.agentId != null && String(item.agentId) !== ''
    const paneIdx = hasAgentId
      ? paneList.findIndex(p => p?.sessionId != null && String(p.sessionId) !== '' && String(p.sessionId) === String(item.agentId))
      : -1
    const shortSid = hasAgentId ? cleanInline(String(item.agentId).replace(/^session-/, '')).slice(0, 8) : ''
    if (paneIdx >= 0) {
      return '\u7a97\u683c ' + (paneIdx + 1) + '/' + paneList.length + (shortSid ? ' \u00b7 ' + shortSid : '')
    }
    return shortSid
  }

  const lines = (ctx = {}) => {
    const item = pending?.first
    if (!item) return []
    // A pending card sits above a composer the user may already be typing in. The
    // hints have to say which keys actually work right now, not which ones would
    // work on an empty box.
    const composerEmpty = String(ui?.input ?? '').length === 0
    const width = ctx?.width ?? 80
    const palette = resolvePalette(ctx)
    const paneBadge = buildPaneBadge(item, ctx)

    if (isApproval(item.event)) {
      const req = item.request && typeof item.request === 'object' ? item.request : {}
      const toolName = clipWithEllipsis(cleanInline(req.toolName) || 'tool', 48)
      const callId = req.callId != null ? clipWithEllipsis(cleanInline(req.callId), 20) : ''
      const reason = firstClean([req.displayReason?.zh, req.displayReason?.en, req.reason])
      const badge = [paneBadge, callId ? '#' + callId : ''].filter(Boolean).join(' \u00b7 ')
      const borderRole = isCriticalApproval(req) ? 'error' : 'warning'
      return renderCard({
        title: S.approval + ' [\u6388\u6743] ' + toolName,
        badge,
        rows: [reason ? clipWithEllipsis(reason, 240) : '\u786e\u8ba4\u6267\u884c\u6b64\u64cd\u4f5c\uff1f'],
        hint: composerEmpty
          ? 'y \u5141\u8bb8\u4e00\u6b21 \u00b7 n \u62d2\u7edd \u00b7 Esc \u8f6c\u4ea4'
          : 'Alt+Y \u5141\u8bb8\u4e00\u6b21 \u00b7 Alt+N \u62d2\u7edd \u00b7 Esc \u8f6c\u4ea4',
        width,
        palette,
        borderRole,
      })
    }

    if (isQuestion(item.event) || Array.isArray(item.questions)) {
      const q = (Array.isArray(item.questions) ? item.questions[0] : null) ?? {}
      const options = Array.isArray(q.options) ? q.options : []
      const prompt = clipWithEllipsis(cleanInline(q.question) || cleanInline(item.event) || '\u9700\u8981\u786e\u8ba4', 240)
      const accent = palette?.accent ?? ''
      const dim = palette?.dim ?? ''
      const reset = palette?.reset ?? ''
      const optRows = options.map((opt, idx) => {
        const rawLabel = opt?.label
        const selected = Boolean(item.selected?.has?.(rawLabel))
        const mark = selected ? (accent + '\u25c9' + reset) : (dim + '\u25cb' + reset)
        const label = clipWithEllipsis(cleanInline(rawLabel), 64)
        return '  ' + (idx + 1) + '. ' + mark + ' ' + label
      })
      return renderCard({
        title: '? \u9700\u8981\u786e\u8ba4',
        badge: paneBadge,
        rows: [prompt, ...optRows],
        hint: composerEmpty
          ? '1-9 \u9009\u62e9 \u00b7 Enter \u63d0\u4ea4 \u00b7 Esc \u8f6c\u4ea4'
          : '\u8f93\u5165\u6846\u6709\u5185\u5bb9\uff1aEsc \u8f6c\u4ea4\uff0c\u6e05\u7a7a\u540e\u53ef\u9009',
        width,
        palette,
        borderRole: 'accent',
      })
    }

    return []
  }

  const toggleDefault = (item, number) => {
    const option = item?.questions?.[0]?.options?.[number - 1]
    if (!option) return
    if (item.selected?.has?.(option.label)) {
      item.selected.delete(option.label)
    } else {
      item.selected?.clear?.()
      item.selected?.add?.(option.label)
    }
  }

  const handleKey = (rawKey, _ctx = {}) => {
    const item = pending?.first
    if (!item) return false
    const key = normalizeKey(rawKey)
    const composerEmpty = String(ui?.input ?? '').length === 0

    if (key === '\u001b') {
      void settle?.({ kind: 'next' })
      return true
    }
    if (key === '\u0003' && composerEmpty) {
      void settle?.({ kind: 'next' })
      return true
    }
    if (!composerEmpty) {
      // Alt chords survive a non-empty composer: a bare "y" has to stay a typed
      // letter, but Alt+Y is unambiguously a decision. Questions keep waiting —
      // there is no Alt chord for "pick option 2".
      if (isApproval(item.event)) {
        if (key === '\u001by' || key === '\u001bY') {
          if (answerApproval) void answerApproval('allowed-once')
          else void settle?.({ kind: 'result', value: 'allowed-once' })
          return true
        }
        if (key === '\u001bn' || key === '\u001bN') {
          if (answerApproval) void answerApproval('rejected')
          else void settle?.({ kind: 'result', value: 'rejected' })
          return true
        }
      }
      return false
    }

    if (isApproval(item.event)) {
      if (key === 'y' || key === 'Y') {
        if (answerApproval) void answerApproval('allowed-once')
        else void settle?.({ kind: 'result', value: 'allowed-once' })
        return true
      }
      if (key === 'n' || key === 'N') {
        if (answerApproval) void answerApproval('rejected')
        else void settle?.({ kind: 'result', value: 'rejected' })
        return true
      }
      return false
    }

    if (isQuestion(item.event) || Array.isArray(item.questions)) {
      if (/^[1-9]$/u.test(key)) {
        if (toggleOption) toggleOption(Number(key))
        else toggleDefault(item, Number(key))
        return true
      }
      if (key === '\r' || key === '\n') {
        if (answerPending) {
          void answerPending()
        } else {
          const question = (Array.isArray(item.questions) ? item.questions[0] : null) ?? {}
          const selected = [...(item.selected ?? [])]
          void settle?.({ kind: 'result', value: { answers: [{ id: question.id, selected }] } })
        }
        return true
      }
    }

    return false
  }

  return {
    id: 'pending',
    priority: 30,
    modal: true,
    lines,
    handleKey,
  }
}
