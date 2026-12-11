// Terminal focus tracking (DECSET 1004) and unfocused desktop notifications
// via OSC 9 / OSC 777 with strict control sanitization and mute-on-focus gating.
import process from 'node:process'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { cleanInline, formatDuration } from '../render/text-utils.mjs'
import { clipWithEllipsis } from './width.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('desktopNotify', {
  approvalTitle: '需要授权',
  questionTitle: '需要回答',
  turnDoneTitle: '回合已完成',
  turnErrorTitle: '回合出错中断',
  approvalBody: (session, detail) => (session ? session + ' · ' : '') + detail,
  questionBody: (session, detail) => (session ? session + ' · ' : '') + detail,
  turnDoneBody: (session, duration) => (session ? session + ' · ' : '') + '耗时 ' + duration,
  turnErrorBody: (session, detail) => (session ? session + ' · ' : '') + detail,
  defaultTool: '工具调用',
  defaultQuestion: '请确认问题',
  defaultError: '执行发生错误',
})

const FOCUS_IN_SEQ = '\x1b[I'
const FOCUS_OUT_SEQ = '\x1b[O'
const MAX_TITLE_COLS = 60
const MAX_BODY_COLS = 160
const MAX_DEDUPE_ENTRIES = 512
const DEFAULT_TURN_THRESHOLD_MS = 10_000

/**
 * Track DECSET 1004 terminal focus state (`\x1b[I` focus in, `\x1b[O` focus out).
 */
export function createFocusTracker({ initialFocused = true, onChange = null } = {}) {
  let focused = Boolean(initialFocused)
  return {
    get focused() { return focused },
    isFocused() { return focused },
    handleSequence(seq) {
      if (seq === FOCUS_IN_SEQ) {
        focused = true
        onChange?.(true)
        return true
      }
      if (seq === FOCUS_OUT_SEQ) {
        focused = false
        onChange?.(false)
        return true
      }
      return false
    },
    reset(next = true) {
      focused = Boolean(next)
    },
  }
}

/**
 * Resolve desktop notification escape protocol from explicit setting and env.
 * @returns {'off' | 'osc9' | 'osc777' | 'both'}
 */
export function resolveNotifyProtocol(protocol = 'auto', env = process.env) {
  const raw = typeof protocol === 'string' ? protocol.trim().toLowerCase() : 'auto'
  if (raw === 'off' || raw === 'osc9' || raw === 'osc777' || raw === 'both') {
    return raw
  }
  const safeEnv = env && typeof env === 'object' ? env : {}
  const termProgram = String(safeEnv.TERM_PROGRAM ?? '').trim().toLowerCase()
  if (
    String(safeEnv.KITTY_WINDOW_ID ?? '').trim() !== ''
    || String(safeEnv.VTE_VERSION ?? '').trim() !== ''
    || termProgram === 'wezterm'
    || termProgram === 'kitty'
  ) {
    return 'osc777'
  }
  if (
    String(safeEnv.WT_SESSION ?? '').trim() !== ''
    || termProgram === 'iterm.app'
    || termProgram === 'ghostty'
    || termProgram === 'mintty'
  ) {
    return 'osc9'
  }
  return 'osc9'
}

const sanitizeField = (value, maxCols) => {
  const cleaned = cleanInline(stripTerminalControls(value ?? '', { preserveNewlines: false }))
  return cleaned ? clipWithEllipsis(cleaned, maxCols) : ''
}

/**
 * Build sanitized OSC 9 / OSC 777 desktop notification sequence(s).
 * Guards `;` in OSC 777 title and `4;` prefix collision in OSC 9.
 */
export function buildDesktopNotification(title, body, { protocol = 'auto', env = process.env } = {}) {
  const resolved = resolveNotifyProtocol(protocol, env)
  if (resolved === 'off') return ''

  const safeTitle = sanitizeField(title, MAX_TITLE_COLS)
  const safeBody = sanitizeField(body, MAX_BODY_COLS)
  if (!safeTitle && !safeBody) return ''

  const osc777Title = (safeTitle || 'dsh-trail').replace(/;/gu, '\u00b7')
  const osc777 = '\x1b]777;notify;' + osc777Title + ';' + safeBody + '\x07'

  let combined = safeTitle && safeBody
    ? (safeTitle + ': ' + safeBody)
    : (safeTitle || safeBody)
  if (/^4;/u.test(combined)) {
    combined = 'dsh-trail: ' + combined
  }
  const osc9 = '\x1b]9;' + combined + '\x07'

  if (resolved === 'osc777') return osc777
  if (resolved === 'both') return osc9 + osc777
  return osc9
}

/**
 * Create a focus-gated, deduplicating desktop notifier.
 */
export function createDesktopNotifier({
  isFocused = () => true,
  enabled = true,
  protocol = 'auto',
  turnThresholdMs = DEFAULT_TURN_THRESHOLD_MS,
  write = () => {},
  env = process.env,
  now = Date.now,
} = {}) {
  const parsedThreshold = (
    turnThresholdMs === null
    || turnThresholdMs === undefined
    || turnThresholdMs === ''
    || typeof turnThresholdMs === 'boolean'
  )
    ? NaN
    : Number(turnThresholdMs)
  const threshold = Number.isFinite(parsedThreshold) && parsedThreshold >= 0
    ? parsedThreshold
    : DEFAULT_TURN_THRESHOLD_MS
  const seen = new Set()
  let disposed = false

  const canEmit = () => {
    if (disposed || !enabled) return false
    const focused = typeof isFocused === 'function' ? isFocused() : Boolean(isFocused)
    return !focused
  }

  const remember = key => {
    if (!key) return true
    if (seen.has(key)) return false
    if (seen.size >= MAX_DEDUPE_ENTRIES) {
      const oldest = seen.values().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    seen.add(key)
    return true
  }

  const emit = (dedupeKey, title, body) => {
    if (dedupeKey && seen.has(dedupeKey)) return false
    const seq = buildDesktopNotification(title, body, { protocol, env })
    if (!seq) return false
    if (dedupeKey && !remember(dedupeKey)) return false
    write(seq, { at: typeof now === 'function' ? now() : Date.now() })
    return true
  }

  const notifyPending = ({
    eventId,
    sessionTitle = '',
    toolName = '',
    prompt = '',
    isApproval = false,
  } = {}) => {
    if (!canEmit()) return false
    const dedupeKey = eventId !== undefined && eventId !== null && eventId !== ''
      ? 'pending:' + String(eventId)
      : ''
    const session = cleanInline(stripTerminalControls(sessionTitle ?? '', { preserveNewlines: false }))
    const rawDetail = isApproval
      ? [toolName, prompt].filter(Boolean).join(' \u00b7 ')
      : (prompt || toolName)
    const detail = cleanInline(stripTerminalControls(rawDetail ?? '', { preserveNewlines: false }))
      || (isApproval ? LABELS.defaultTool : LABELS.defaultQuestion)
    const title = isApproval ? LABELS.approvalTitle : LABELS.questionTitle
    const body = isApproval ? LABELS.approvalBody(session, detail) : LABELS.questionBody(session, detail)
    return emit(dedupeKey, title, body)
  }

  const notifyTurnEnd = ({
    turnKey,
    sessionTitle = '',
    durationMs = null,
    isError = false,
    errorMessage = '',
  } = {}) => {
    if (!canEmit()) return false
    if (!isError && !(Number.isFinite(durationMs) && durationMs >= threshold)) {
      return false
    }
    const dedupeKey = turnKey !== undefined && turnKey !== null && turnKey !== ''
      ? 'turn:' + String(turnKey)
      : ''
    const session = cleanInline(stripTerminalControls(sessionTitle ?? '', { preserveNewlines: false }))
    if (isError) {
      const errText = cleanInline(stripTerminalControls(errorMessage ?? '', { preserveNewlines: false }))
        || LABELS.defaultError
      return emit(dedupeKey, LABELS.turnErrorTitle, LABELS.turnErrorBody(session, errText))
    }
    const duration = formatDuration(durationMs)
    return emit(dedupeKey, LABELS.turnDoneTitle, LABELS.turnDoneBody(session, duration))
  }

  const clearDedupe = () => {
    seen.clear()
  }

  const dispose = () => {
    disposed = true
    seen.clear()
  }

  return {
    notifyPending,
    notifyTurnEnd,
    clearDedupe,
    dispose,
  }
}
