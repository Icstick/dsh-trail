// UI overlay wrapper around src/session/pending.mjs: renders rounded approval
// and question cards via card.mjs and handles empty-composer pending shortcuts.
import { isApproval, isQuestion, LOCAL_DISCARD_FAILURES } from '../session/pending.mjs'
import { S } from '../render/symbols.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { normalizeKey } from './keymap.mjs'
import { clipWithEllipsis } from './width.mjs'
import { renderCard } from './card.mjs'
import { defineLabels } from '../i18n.mjs'

// Card wording: the pane badge, status rows, the two hint sets and the fallback prompts.
const LABELS = defineLabels('pendingLayer', {
  paneBadgePrefix: '\u7a97\u683c ',
  statusReconnected: '事件流已重连 · 这张卡可能已失效',
  statusFailed: failures => '提交失败 ' + failures + ' 次 · 可能未生效',
  statusSent: '已发出 · 等待 Host 确认',
  inFlightHint: '提交中… 等待 Host 确认',
  panelOpenHint: '面板打开中 · Esc 关闭面板后再处理这张卡',
  hintAltDecision: 'Alt+Y 允许一次 · Alt+N 拒绝 · Esc 转交',
  hintApprovalDiscard: 'y 允许一次 · n 拒绝 · x 本地丢弃（可能未生效）',
  hintApproval: 'y 允许一次 · n 拒绝 · Esc 转交',
  hintComposerBusy: '输入框有内容：Esc 转交，清空后可选',
  hintQuestionDiscard: '1-9 选择 · Enter 提交 · x 本地丢弃（可能未生效）',
  hintQuestion: '1-9 选择 · Enter 提交 · Esc 转交',
  approvalTag: ' [\u6388\u6743] ',
  confirmExecution: '\u786e\u8ba4\u6267\u884c\u6b64\u64cd\u4f5c\uff1f',
  needConfirm: '\u9700\u8981\u786e\u8ba4',
  questionTitle: '? \u9700\u8981\u786e\u8ba4',
})

const firstClean = candidates => {
  for (const candidate of candidates) {
    const cleaned = cleanInline(candidate)
    if (cleaned) return cleaned
  }
  return ''
}

const isCriticalApproval = req =>
  Boolean(req?.destructive) || req?.severity === 'critical' || req?.risk === 'critical' || req?.risk === 'high'

// A reader panel (the trajectory view, /model, a mascot preview ...) is drawn over
// the card and owns the keyboard until it is closed. A card that arrives behind it
// must not answer for it: Esc there means "close the panel", not "hand this approval
// to another client".
const readerPanelOpen = ui => {
  const popup = ui?.popupOverride
  return Array.isArray(popup) ? popup.length > 0 : Boolean(popup)
}

// The failure count after which the card offers a way out that does not need the
// Host at all, and whether this card qualifies yet.
const failureCountOf = item => (Number.isInteger(item?.failCount) ? item.failCount : 0)

// Keys that would answer the card. Alt chords and kitty CSI-u sequences all start
// with ESC, so they are covered by the prefix test alongside the bare Esc itself.
const isDecisionKey = key =>
  /^[1-9]$/u.test(key) || /^[yYnN]$/u.test(key) || key === '\r' || key === '\n' || key.startsWith('\u001b')
const canDiscard = item => Boolean(item?.stale) || failureCountOf(item) >= LOCAL_DISCARD_FAILURES

export function createPendingLayer({
  pending,
  ui,
  panes = [],
  onSettle,
  settlePending,
  answerApproval,
  answerPending,
  toggleOption,
  discardPending,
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
    const ctxPanes = Array.isArray(ctx?.panes) ? ctx.panes : (Array.isArray(ctx?.panes?.panes) ? ctx.panes.panes : null)
    const basePanes = Array.isArray(panes) ? panes : (Array.isArray(panes?.panes) ? panes.panes : [])
    const paneList = ctxPanes ?? basePanes
    const multiPane = Boolean(ctx?.split ?? isSplit()) || paneList.length > 1
    if (!multiPane) return ''
    const hasAgentId = item.agentId != null && String(item.agentId) !== ''
    const paneIdx = hasAgentId
      ? paneList.findIndex(p => p?.sessionId != null && String(p.sessionId) !== '' && String(p.sessionId) === String(item.agentId))
      : -1
    const shortSid = hasAgentId ? cleanInline(String(item.agentId).replace(/^session-/, '')).slice(0, 8) : ''
    if (paneIdx >= 0) {
      return LABELS.paneBadgePrefix + (paneIdx + 1) + '/' + paneList.length + (shortSid ? ' \u00b7 ' + shortSid : '')
    }
    return shortSid
  }

  // What the card says about its own delivery: a card that has been failing, or
  // that survived a reconnect, has to admit it instead of looking freshly arrived.
  const statusRows = item => {
    const rows = []
    if (item.stale) rows.push(LABELS.statusReconnected)
    const failures = failureCountOf(item)
    if (failures > 0) rows.push(LABELS.statusFailed(failures))
    if (item.inFlight) rows.push(LABELS.statusSent)
    return rows
  }

  const approvalHint = (item, composerEmpty) => {
    if (item.inFlight) return LABELS.inFlightHint
    if (readerPanelOpen(ui)) return LABELS.panelOpenHint
    if (!composerEmpty) {
      return LABELS.hintAltDecision
    }
    return canDiscard(item)
      ? LABELS.hintApprovalDiscard
      : LABELS.hintApproval
  }

  const questionHint = (item, composerEmpty) => {
    if (item.inFlight) return LABELS.inFlightHint
    if (readerPanelOpen(ui)) return LABELS.panelOpenHint
    if (!composerEmpty) return LABELS.hintComposerBusy
    return canDiscard(item)
      ? LABELS.hintQuestionDiscard
      : LABELS.hintQuestion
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
        title: S.approval + LABELS.approvalTag + toolName,
        badge,
        rows: [reason ? clipWithEllipsis(reason, 240) : LABELS.confirmExecution, ...statusRows(item)],
        hint: approvalHint(item, composerEmpty),
        width,
        palette,
        borderRole,
      })
    }

    if (isQuestion(item.event) || Array.isArray(item.questions)) {
      const q = (Array.isArray(item.questions) ? item.questions[0] : null) ?? {}
      const options = Array.isArray(q.options) ? q.options : []
      const prompt = clipWithEllipsis(cleanInline(q.question) || cleanInline(item.event) || LABELS.needConfirm, 240)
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
        title: LABELS.questionTitle,
        badge: paneBadge,
        rows: [prompt, ...optRows, ...statusRows(item)],
        hint: questionHint(item, composerEmpty),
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
    // One decision at a time: while this card's outcome is on its way, the keys
    // that would send a second one are swallowed, so two quick "y" presses cannot
    // become two $events/result sends. Everything else keeps flowing: a request that
    // never comes back must not hold Ctrl+C or ordinary typing hostage.
    if (item.inFlight) return isDecisionKey(normalizeKey(rawKey))
    // A reader panel is drawn over the card and owns the keyboard until it closes.
    if (readerPanelOpen(ui)) return false
    const key = normalizeKey(rawKey)
    const composerEmpty = String(ui?.input ?? '').length === 0

    // The way out that does not need the Host: only offered once the card has
    // proved undeliverable (a reconnect, or repeated submission failures).
    if (composerEmpty && (key === 'x' || key === 'X') && canDiscard(item)) {
      if (discardPending) void discardPending(item)
      else pending.remove(item.eventId)
      return true
    }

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
    // Cheap visibility check for the stack's open-order routing (no card render).
    isOpen: () => pending?.first != null,
    // A card owns the keys under it only while it is actually deciding: an empty
    // composer and no reader panel. Otherwise a bare "y" has to stay a typed
    // letter, and the keys must reach whatever is under the card.
    blocksBelow: () => String(ui?.input ?? '').length === 0 && !readerPanelOpen(ui),
    lines,
    handleKey,
  }
}
