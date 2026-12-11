// Cross-session pending inbox: stores approval and question waterfall frames
// for non-watched panes without stealing foreground focus, and renders the
// /inbox list-layer overlay with in-place y/n approval, Enter switch, and s split.
import {
  createPending,
  isApproval,
  isQuestion,
  LOCAL_DISCARD_FAILURES,
} from '../session/pending.mjs'
import { S } from '../render/symbols.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { clipFlat } from './width.mjs'
import { openList, closeList } from './list-layer.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('pendingInbox', {
  empty: '没有跨会话待答请求',
  modalTitle: count => '跨会话待答收件箱 (' + count + ')',
  modalHint: '↑↓ 选 · y/n 就地审批 · Enter 切换 · s 分屏 · x 丢弃 · Esc 关',
  unknownSession: '未知会话',
  subagentOnly: '↳ 子代理',
  subagentOf: parent => '↳ 子代理 → ' + parent,
  questionFallback: '待确认问题',
  badgeStale: '[已重连]',
  badgeInFlight: '[提交中]',
  badgeFailed: n => '[失败' + n + '次]',
  questionUseEnterHint: '提问卡不可直接 y/n：请按 Enter 切换或 s 分屏后作答',
  cannotDiscardYet: '尚未重连或连续失败，暂不可本地丢弃',
  discardedLocally: '已从收件箱本地丢弃（Host 可能仍在等待）',
  streamNotReady: '事件流未就绪',
  submitted: '已提交',
  handedOff: '已转交其他端',
  switched: '已切换至会话：',
  splitOpened: '已分屏打开会话：',
  secondsSuffix: ' 秒',
  millisSuffix: ' 毫秒',
  localDiscard: ' · 按 x 本地丢弃',
  submitTimeout: (failures, deadline) => '提交超时（第 ' + failures + ' 次）：Host 在 ' + deadline + '内没有确认 · 可重试',
  submitFailedNth: failures => '提交失败（第 ' + failures + ' 次）：',
})

export const DEFAULT_INBOX_MAX_ITEMS = 128
export const DEFAULT_SETTLE_TIMEOUT_MS = 10_000

const firstClean = candidates => {
  for (const candidate of candidates) {
    const cleaned = cleanInline(stripTerminalControls(candidate ?? '', { preserveNewlines: false }))
    if (cleaned) return cleaned
  }
  return ''
}

const settleTimeoutError = ms => {
  const error = new Error('Host did not confirm the settle within ' + ms + 'ms')
  error.code = 'ERR_SETTLE_TIMEOUT'
  return error
}

const deadlineLabel = ms =>
  (ms >= 1000 ? Math.round(ms / 1000) + LABELS.secondsSuffix : Math.round(ms) + LABELS.millisSuffix)

const copyItemFlags = (target, source) => {
  if (!target || !source) return
  if (source.stale) target.stale = true
  if (Number.isInteger(source.failCount) && source.failCount > 0) target.failCount = source.failCount
  if (source.inFlight) target.inFlight = true
  if (source.answered) target.answered = true
  if (source.selected && typeof source.selected[Symbol.iterator] === 'function') {
    for (const entry of source.selected) target.selected.add(entry)
  }
}

/**
 * Create the cross-session pending queue wrapping createPending with per-event
 * arrival metadata and session drain helpers.
 */
export function createPendingInbox({ maxItems = DEFAULT_INBOX_MAX_ITEMS, now = Date.now } = {}) {
  const clock = typeof now === 'function' ? now : Date.now
  const inner = createPending({ maxItems })
  const meta = new Map()

  const add = frame => {
    const added = inner.add(frame)
    if (!added) return false
    const item = inner.items.find(entry => entry.eventId === frame.eventId)
    copyItemFlags(item, frame)
    const receivedAt = Number.isFinite(frame?.receivedAt) ? frame.receivedAt : clock()
    meta.set(frame.eventId, { receivedAt })
    return true
  }

  const remove = eventId => {
    const removed = inner.remove(eventId)
    if (removed) meta.delete(eventId)
    return removed
  }

  const has = eventId => inner.items.some(item => item.eventId === eventId)

  const get = eventId => inner.items.find(item => item.eventId === eventId) ?? null

  const metaOf = eventId => meta.get(eventId) ?? null

  const forSession = sessionId => {
    if (sessionId === undefined || sessionId === null || sessionId === '') return []
    const key = String(sessionId)
    return inner.items.filter(item => item.agentId != null && String(item.agentId) === key)
  }

  const drainForSession = sessionId => {
    if (sessionId === undefined || sessionId === null || sessionId === '') return []
    const key = String(sessionId)
    const drained = []
    for (let i = inner.items.length - 1; i >= 0; i -= 1) {
      const item = inner.items[i]
      if (item.agentId != null && String(item.agentId) === key) {
        const entryMeta = meta.get(item.eventId)
        inner.items.splice(i, 1)
        meta.delete(item.eventId)
        drained.unshift({
          ...item,
          selected: new Set(item.selected),
          ...(entryMeta ? { receivedAt: entryMeta.receivedAt } : {}),
        })
      }
    }
    return drained
  }

  const clear = () => {
    meta.clear()
    return inner.clear()
  }

  return {
    get items() { return inner.items },
    get first() { return inner.first },
    get count() { return inner.items.length },
    add,
    remove,
    has,
    get,
    metaOf,
    forSession,
    drainForSession,
    markInFlight: eventId => inner.markInFlight(eventId),
    clearInFlight: eventId => inner.clearInFlight(eventId),
    markAnswered: eventId => inner.markAnswered(eventId),
    recordFailure: eventId => inner.recordFailure(eventId),
    markStale: () => inner.markStale(),
    clear,
  }
}

/**
 * Idempotently reconcile foreground `pending` (watched panes) and background
 * `inbox` (unwatched sessions), preserving item delivery flags and selections.
 */
export function syncPendingAndInbox({ pending, inbox, panes, watchedIds = null } = {}) {
  if (!pending || !inbox) return { movedToPending: 0, movedToInbox: 0 }

  let watched
  if (watchedIds != null) {
    watched = new Set([...watchedIds].filter(v => v != null && String(v) !== '').map(String))
  } else {
    const paneList = Array.isArray(panes) ? panes : (panes?.panes ?? [])
    watched = new Set(
      paneList
        .map(pane => pane?.sessionId)
        .filter(v => v !== undefined && v !== null && String(v) !== '')
        .map(String),
    )
  }

  let movedToPending = 0
  let movedToInbox = 0

  for (const sid of watched) {
    const drained = inbox.drainForSession(sid)
    for (const item of drained) {
      if (item.answered) continue
      if (pending.add(item)) {
        const target = pending.items.find(entry => entry.eventId === item.eventId)
        copyItemFlags(target, item)
        movedToPending += 1
      }
    }
  }

  const toMove = pending.items.filter(item => {
    if (item.answered) return false
    const sid = item.agentId != null && String(item.agentId) !== '' ? String(item.agentId) : ''
    return !sid || !watched.has(sid)
  })

  for (const item of toMove) {
    const snapshot = {
      ...item,
      selected: new Set(item.selected),
    }
    pending.remove(item.eventId)
    if (inbox.add(snapshot)) movedToInbox += 1
  }

  return { movedToPending, movedToInbox }
}

/**
 * Format display label and searchable filterText for one inbox item.
 */
export function formatInboxItemRow(item, { getSessionMeta = null } = {}) {
  const agentStr = item?.agentId != null ? String(item.agentId) : ''
  const meta = typeof getSessionMeta === 'function' && agentStr ? (getSessionMeta(agentStr) ?? null) : null
  const shortId = cleanInline(agentStr).replace(/^session-/u, '').slice(0, 8)
  const sessionLabel = cleanInline(meta?.title ?? meta?.sessionTitle ?? '')
    || (shortId ? '#' + shortId : LABELS.unknownSession)

  let subagentTag = ''
  if (meta?.origin === 'subagent') {
    const parentId = meta?.parentSessionId != null ? String(meta.parentSessionId) : ''
    const parentShort = cleanInline(parentId).replace(/^session-/u, '').slice(0, 8)
    const parentLabel = cleanInline(meta?.parentTitle ?? '') || (parentShort ? '#' + parentShort : '')
    subagentTag = parentLabel ? LABELS.subagentOf(parentLabel) : LABELS.subagentOnly
  }

  const req = item?.request && typeof item.request === 'object' ? item.request : {}
  const approval = isApproval(item?.event)
  const kindIcon = approval ? S.approval : '?'
  let detailText = ''
  let toolName = ''
  let reason = ''
  let prompt = ''

  if (approval) {
    toolName = clipFlat(cleanInline(req.toolName) || 'tool', 28)
    reason = firstClean([req.displayReason?.zh, req.displayReason?.en, req.reason])
    const clippedReason = reason ? clipFlat(reason, 40) : ''
    detailText = toolName + (clippedReason ? ' \u00b7 ' + clippedReason : '')
  } else {
    const q = (Array.isArray(item?.questions) ? item.questions[0] : null) ?? {}
    prompt = clipFlat(cleanInline(q.question) || cleanInline(item?.event) || LABELS.questionFallback, 48)
    detailText = prompt
  }

  const badges = []
  if (item?.stale) badges.push(LABELS.badgeStale)
  if (item?.inFlight) badges.push(LABELS.badgeInFlight)
  const failCount = Number.isInteger(item?.failCount) ? item.failCount : 0
  if (failCount > 0) badges.push(LABELS.badgeFailed(failCount))

  const head = kindIcon + ' ' + clipFlat(sessionLabel, 22) + (subagentTag ? ' ' + subagentTag : '')
  const label = cleanInline([head, detailText, badges.join(' ')].filter(Boolean).join(' \u00b7 '))
  const filterText = cleanInline([
    sessionLabel,
    agentStr,
    meta?.parentTitle ?? '',
    meta?.parentSessionId ?? '',
    toolName,
    reason,
    prompt,
    item?.event ?? '',
  ].filter(Boolean).join(' '))

  return { label, filterText, sessionLabel, subagentTag, toolName, reason, prompt }
}

/**
 * Open the /inbox filterable list-layer modal for cross-session pending items.
 * Accepts either `openInboxModal(options)` or `openInboxModal(ui, options)`.
 */
export function openInboxModal(uiOrOptions, maybeOptions = null) {
  const opts = maybeOptions && typeof maybeOptions === 'object'
    ? { ...maybeOptions, ui: uiOrOptions }
    : (uiOrOptions && typeof uiOrOptions === 'object' ? uiOrOptions : {})

  const {
    ui,
    inbox,
    pending = null,
    panes = null,
    rpc = null,
    toast = null,
    notify = null,
    redraw = () => {},
    openSplit = null,
    onSwitchSession = null,
    onSplitSession = null,
    syncPendingAndInbox: syncFn = null,
    getSessionMeta = null,
    settleTimeoutMs = DEFAULT_SETTLE_TIMEOUT_MS,
    paneIndex = null,
  } = opts

  const targetPaneIndex = paneIndex ?? panes?.focus ?? 0
  const showToast = (msg, level = 'info') => {
    if (typeof notify === 'function') notify(msg, { level, paneIndex: targetPaneIndex })
    else if (typeof toast?.show === 'function') toast.show(msg, { level, paneIndex: targetPaneIndex })
  }

  if (!ui || !inbox || inbox.count === 0) {
    if (ui) closeList(ui)
    showToast(LABELS.empty, 'info')
    redraw()
    return false
  }

  const deadlineMs = Number.isFinite(settleTimeoutMs) && settleTimeoutMs > 0
    ? settleTimeoutMs
    : DEFAULT_SETTLE_TIMEOUT_MS

  const runSync = () => {
    if (typeof syncFn === 'function') syncFn()
    else if (pending && inbox) syncPendingAndInbox({ pending, inbox, panes })
  }

  const settleItem = async (item, outcome) => {
    if (!item || !isApproval(item.event)) return
    const livePending = pending?.items?.find?.(entry => entry.eventId === item.eventId) ?? null
    const liveInbox = inbox.get(item.eventId)
    if (item.inFlight || liveInbox?.inFlight || livePending?.inFlight) return
    if (!ui.clientId) {
      showToast(LABELS.streamNotReady, 'warn')
      redraw()
      return
    }
    if (typeof rpc !== 'function') return
    if (!inbox.markInFlight(item.eventId)) return
    pending?.markInFlight?.(item.eventId)
    refreshList(true)
    redraw()

    const controller = new AbortController()
    let timer = null
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timer = null
        controller.abort()
        reject(settleTimeoutError(deadlineMs))
      }, deadlineMs)
      timer.unref?.()
    })

    try {
      const attempt = Promise.resolve().then(() =>
        rpc('$events/result', { clientId: ui.clientId, eventId: item.eventId, outcome }, controller.signal))
      attempt.catch(() => {})
      await Promise.race([attempt, deadline])
      inbox.markAnswered(item.eventId)
      inbox.remove(item.eventId)
      pending?.markAnswered?.(item.eventId)
      pending?.remove?.(item.eventId)
      showToast(outcome.kind === 'result' ? LABELS.submitted : LABELS.handedOff, 'success')
      if (inbox.count > 0) {
        if (ui.list) refreshList(true)
      } else {
        closeList(ui)
      }
    } catch (error) {
      const inInbox = inbox.has(item.eventId)
      const inPending = Boolean(pending?.items?.some?.(entry => entry.eventId === item.eventId))
      if (!inInbox && !inPending) return
      if (inInbox) inbox.clearInFlight(item.eventId)
      if (inPending) pending?.clearInFlight?.(item.eventId)
      const inboxFails = inInbox ? inbox.recordFailure(item.eventId) : 0
      const pendingFails = inPending ? (pending?.recordFailure?.(item.eventId) ?? 0) : 0
      const failures = Math.max(inboxFails, pendingFails)
      const tail = failures >= LOCAL_DISCARD_FAILURES ? LABELS.localDiscard : ''
      if (error?.code === 'ERR_SETTLE_TIMEOUT') {
        showToast(LABELS.submitTimeout(failures, deadlineLabel(deadlineMs)) + tail, 'error')
      } else {
        const msg = clipFlat(stripTerminalControls(String(error?.message ?? error), { preserveNewlines: false }), 40)
        showToast(LABELS.submitFailedNth(failures) + msg + tail, 'error')
      }
      if (ui.list) {
        if (inbox.count > 0) refreshList(true)
        else closeList(ui)
      }
    } finally {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      redraw()
    }
  }

  const buildRows = () => inbox.items.map(item => {
    const formatted = formatInboxItemRow(item, { getSessionMeta })
    const switchTarget = () => {
      closeList(ui)
      if (typeof onSwitchSession === 'function') {
        onSwitchSession(item.agentId)
      } else if (typeof panes?.retargetPane === 'function') {
        panes.retargetPane(panes.activeSessionPane?.(), item.agentId)
      }
      runSync()
      showToast(LABELS.switched + clipFlat(formatted.sessionLabel, 24), 'info')
      redraw()
    }
    const splitTarget = () => {
      closeList(ui)
      if (typeof onSplitSession === 'function') {
        onSplitSession(item.agentId)
      } else if (typeof openSplit === 'function') {
        openSplit(item.agentId)
      } else if (typeof panes?.openSplit === 'function') {
        panes.openSplit(item.agentId)
      }
      runSync()
      showToast(LABELS.splitOpened + clipFlat(formatted.sessionLabel, 24), 'success')
      redraw()
    }
    const approve = () => {
      if (!isApproval(item.event)) {
        showToast(LABELS.questionUseEnterHint, 'warn')
        redraw()
        return
      }
      void settleItem(item, { kind: 'result', value: 'allowed-once' })
    }
    const reject = () => {
      if (!isApproval(item.event)) {
        showToast(LABELS.questionUseEnterHint, 'warn')
        redraw()
        return
      }
      void settleItem(item, { kind: 'result', value: 'rejected' })
    }
    const discard = () => {
      const failCount = Number.isInteger(item.failCount) ? item.failCount : 0
      const canDiscard = Boolean(item.stale) || failCount >= LOCAL_DISCARD_FAILURES
      if (!canDiscard) {
        showToast(LABELS.cannotDiscardYet, 'warn')
        redraw()
        return
      }
      inbox.markAnswered(item.eventId)
      inbox.remove(item.eventId)
      showToast(LABELS.discardedLocally, 'warn')
      if (inbox.count > 0) refreshList(true)
      else closeList(ui)
      redraw()
    }

    return {
      label: formatted.label,
      filterText: formatted.filterText,
      eventId: item.eventId,
      agentId: item.agentId,
      onEnter: switchTarget,
      keystrokes: {
        s: splitTarget,
        S: splitTarget,
        y: approve,
        Y: approve,
        n: reject,
        N: reject,
        x: discard,
        X: discard,
      },
    }
  })

  const refreshList = (preserveState = false) => {
    const prevIndex = preserveState ? (ui.list?.index ?? 0) : 0
    const prevFilter = preserveState ? (ui.list?.filter ?? '') : ''
    const prevFiltering = preserveState ? Boolean(ui.list?.filtering) : false
    const rows = buildRows()
    const list = openList(ui, {
      title: LABELS.modalTitle(rows.length),
      hint: LABELS.modalHint,
      rows,
      filterable: true,
    })
    if (preserveState && prevFilter) {
      const needle = cleanInline(prevFilter).trim().toLowerCase()
      list.filter = prevFilter
      list.filtering = prevFiltering
      list.rows = needle
        ? list.allRows.filter(r => cleanInline(r.filterText ?? r.label).toLowerCase().includes(needle))
        : list.allRows
    } else if (preserveState) {
      list.filtering = prevFiltering
    }
    if (list.rows.length > 0) {
      list.index = Math.max(0, Math.min(prevIndex, list.rows.length - 1))
    }
  }

  ui.completions = []
  ui.popupOverride = null
  refreshList(false)
  redraw()
  return true
}
