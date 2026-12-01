// Ephemeral single-line pill toast notification manager with timer hygiene.
import { S } from '../render/symbols.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipWithEllipsis, visibleWidth } from './width.mjs'
import { artPackOf } from './art-pack.mjs'

const ICONS = {
  info: '\u2022',
  success: '\u2713',
  warn: '!',
  error: S.error,
}

const VALID_LEVELS = new Set(['info', 'success', 'warn', 'error'])

const cleanToast = text =>
  stripTerminalControls(text ?? '', { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

export function createToast(onRedraw = () => {}) {
  let active = null
  let nextId = 0
  let disposed = false

  const clearTimer = () => {
    if (active?.timer) {
      clearTimeout(active.timer)
      active.timer = null
    }
  }

  const snapshot = () => (active
    ? {
        id: active.id,
        level: active.level,
        text: active.text,
        paneIndex: active.paneIndex,
        expiresAt: active.expiresAt,
      }
    : null)

  const show = (text, { level = 'info', durationMs = 2600, paneIndex = null } = {}) => {
    clearTimer()
    if (disposed) {
      active = null
      return null
    }
    const clean = cleanToast(text)
    if (!clean) {
      active = null
      onRedraw()
      return null
    }
    const safeLevel = VALID_LEVELS.has(level) ? level : 'info'
    const id = ++nextId
    const ms = Number(durationMs)
    let timer = null
    let expiresAt = null
    if (Number.isFinite(ms) && ms > 0) {
      expiresAt = Date.now() + ms
      timer = setTimeout(() => {
        if (active?.id === id) {
          active = null
          if (!disposed) onRedraw()
        }
      }, ms)
      timer.unref?.()
    }
    active = {
      id,
      level: safeLevel,
      text: clean,
      paneIndex: paneIndex ?? null,
      expiresAt,
      timer,
    }
    onRedraw()
    return snapshot()
  }

  const clearForPane = paneIndex => {
    if (!active || active.paneIndex !== paneIndex) return false
    clearTimer()
    active = null
    if (!disposed) onRedraw()
    return true
  }

  const clear = paneIndex => {
    if (paneIndex !== undefined && paneIndex !== null) {
      return clearForPane(paneIndex)
    }
    if (!active) return false
    clearTimer()
    active = null
    if (!disposed) onRedraw()
    return true
  }

  const render = (width = 80, palette = null) => {
    if (!active) return null
    const rawW = Number(width)
    const w = Number.isFinite(rawW) && rawW > 0 ? Math.floor(rawW) : 80
    const rawContent = ICONS[active.level] + ' ' + active.text
    const pack = artPackOf(palette)
    let pillText
    if (w <= 2) {
      pillText = clipWithEllipsis(rawContent, w)
    } else if (pack === 'engineering') {
      const maxInner = w >= 10 ? w - 4 : w - 2
      const body = clipWithEllipsis(rawContent, maxInner)
      pillText = '[' + body + ']'
      if (visibleWidth(pillText) > w) {
        pillText = clipWithEllipsis(rawContent, w)
      }
    } else if (pack === 'atelier') {
      const maxInner = w >= 10 ? w - 6 : w - 2
      const body = clipWithEllipsis(rawContent, maxInner)
      pillText = w >= 10 ? ' \u25c8 ' + body + ' ' : ' ' + body + ' '
      if (visibleWidth(pillText) > w) {
        pillText = clipWithEllipsis(rawContent, w)
      }
    } else {
      const maxInner = w >= 10 ? w - 4 : w - 2
      const body = clipWithEllipsis(rawContent, maxInner)
      pillText = ' ' + body + ' '
      if (visibleWidth(pillText) > w) {
        pillText = clipWithEllipsis(rawContent, w)
      }
    }
    const role = active.level === 'warn' ? 'warning' : active.level
    const bg = palette?.statusPillBg || palette?.surfacePopup || ''
    const fg = palette?.[role] || palette?.accent || ''
    const reset = palette?.reset ?? ''
    const styled = bg + fg + pillText + reset
    const leftPad = Math.max(0, w - visibleWidth(pillText) - (w >= 10 ? 1 : 0))
    return ' '.repeat(leftPad) + styled
  }

  const dispose = () => {
    disposed = true
    clearTimer()
    active = null
  }

  return {
    show,
    clear,
    clearForPane,
    current: snapshot,
    render,
    dispose,
  }
}
