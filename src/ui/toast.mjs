// Ephemeral single-line pill toast notification manager with timer hygiene.
import { S } from '../render/symbols.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { dimSgr, DIM_TOWARD, LIGHT_DIM_TOWARD } from './dim.mjs'
import { clipWithEllipsis, visibleWidth } from './width.mjs'
import { artPackOf } from './art-pack.mjs'

export const TOAST_FADE_IN_MS = 150
export const TOAST_FADE_OUT_MS = 250

const FADE_DIM_AMOUNT = 0.65

const ICONS = {
  info: '\u2022',
  success: '\u2713',
  warn: '!',
  error: S.error,
}

const VALID_LEVELS = new Set(['info', 'success', 'warn', 'error'])

const cleanToast = text =>
  stripTerminalControls(text ?? '', { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

const extractRgb = (sgr, prefix) => {
  if (typeof sgr !== 'string' || !sgr) return null
  const m = new RegExp(`(?:^|[;\\[])${prefix};2;(\\d+);(\\d+);(\\d+)`, 'u').exec(sgr)
  if (!m) return null
  const rgb = [Number(m[1]), Number(m[2]), Number(m[3])]
  return rgb.every(Number.isFinite) ? rgb : null
}

const isLightRgb = rgb => Boolean(rgb) && ((rgb[0] + rgb[1] + rgb[2]) / 3) > 128

const resolveFadeStyle = (bg, fg, palette) => {
  const bgRgb = extractRgb(bg, '48')
  const fgRgb = extractRgb(fg, '38')
  if (bgRgb || fgRgb) {
    const isLight = bgRgb
      ? isLightRgb(bgRgb)
      : (fgRgb ? ((fgRgb[0] + fgRgb[1] + fgRgb[2]) / 3) < 110 : false)
    const surfaceRgb = extractRgb(palette?.surfacePopup, '48')
      || extractRgb(palette?.statusBg, '48')
      || (isLight ? LIGHT_DIM_TOWARD : DIM_TOWARD)
    const fadedBg = bgRgb ? dimSgr(bg, { amount: FADE_DIM_AMOUNT, toward: surfaceRgb }) : bg
    const fadedFg = fgRgb ? dimSgr(fg, { amount: FADE_DIM_AMOUNT, toward: bgRgb ?? surfaceRgb }) : fg
    return fadedBg + fadedFg
  }
  const dim = palette?.dim || ''
  if (dim) return dim + bg + fg
  return dimSgr(bg) + dimSgr(fg)
}

export function createToast(onRedraw = () => {}, { now = Date.now } = {}) {
  const clock = typeof now === 'function' ? now : Date.now
  let active = null
  let nextId = 0
  let disposed = false

  const clearTimer = () => {
    if (!active) return
    if (active.timer) {
      clearTimeout(active.timer)
      active.timer = null
    }
    if (active.fadeInTimer) {
      clearTimeout(active.fadeInTimer)
      active.fadeInTimer = null
    }
    if (active.fadeOutTimer) {
      clearTimeout(active.fadeOutTimer)
      active.fadeOutTimer = null
    }
  }

  const snapshot = () => (active
    ? {
        id: active.id,
        level: active.level,
        text: active.text,
        paneIndex: active.paneIndex,
        shownAt: active.shownAt,
        durationMs: active.durationMs,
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
    const shownAt = clock()
    const safeDurationMs = Number.isFinite(ms) && ms > 0 ? ms : 0
    let timer = null
    let fadeInTimer = null
    let fadeOutTimer = null
    let expiresAt = null
    if (safeDurationMs > 0) {
      expiresAt = shownAt + safeDurationMs
      timer = setTimeout(() => {
        if (active?.id === id) {
          clearTimer()
          active = null
          if (!disposed) onRedraw()
        }
      }, safeDurationMs)
      timer.unref?.()
      if (safeDurationMs > TOAST_FADE_IN_MS) {
        fadeInTimer = setTimeout(() => {
          if (active?.id === id && !disposed) onRedraw()
        }, TOAST_FADE_IN_MS)
        fadeInTimer.unref?.()
      }
      if (safeDurationMs > TOAST_FADE_IN_MS + TOAST_FADE_OUT_MS) {
        fadeOutTimer = setTimeout(() => {
          if (active?.id === id && !disposed) onRedraw()
        }, safeDurationMs - TOAST_FADE_OUT_MS)
        fadeOutTimer.unref?.()
      }
    }
    active = {
      id,
      level: safeLevel,
      text: clean,
      paneIndex: paneIndex ?? null,
      shownAt,
      durationMs: safeDurationMs,
      expiresAt,
      timer,
      fadeInTimer,
      fadeOutTimer,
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

  const phaseAt = at => {
    if (!active || active.expiresAt === null || active.durationMs <= 0) return 'steady'
    const nowAt = Number.isFinite(at) ? at : clock()
    const elapsed = Math.max(0, nowAt - active.shownAt)
    if (active.durationMs > TOAST_FADE_IN_MS && elapsed < TOAST_FADE_IN_MS) return 'in'
    const remaining = active.expiresAt - nowAt
    if (active.durationMs > TOAST_FADE_IN_MS + TOAST_FADE_OUT_MS && remaining <= TOAST_FADE_OUT_MS) return 'out'
    return 'steady'
  }

  const render = (width = 80, palette = null, at = clock()) => {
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
    let styled = pillText
    if (palette?.reset) {
      const role = active.level === 'warn' ? 'warning' : active.level
      const bg = palette.statusPillBg || palette.surfacePopup || ''
      const fg = palette[role] || palette.accent || ''
      const phase = phaseAt(at)
      const prefix = phase === 'steady' ? bg + fg : resolveFadeStyle(bg, fg, palette)
      styled = prefix + pillText + palette.reset
    }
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
