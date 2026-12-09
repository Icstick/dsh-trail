// Dimming for the layers above a transcript.
//
// A modal card should read as sitting *in front of* the conversation, not beside
// it. A terminal has no alpha channel, so the depth is faked by repainting the
// transcript with a palette mixed toward the darkest surface and leaving the card
// at full brightness. Truecolor roles get a real RGB blend; every other capability
// falls back to SGR 2 (faint), which is the closest thing 16 colours have.

import { SGR_RE, rewriteSgrParams, extractSgrRgb } from './ansi.mjs'

/** Mix one channel toward `toward` by `amount` (0 = untouched, 1 = fully toward). */
const blend = (value, toward, amount) => Math.round(value + (toward - value) * amount)

/** Rewrite every `38;2;r;g;b` / `48;2;r;g;b` run inside one SGR parameter list. */
function blendParams(params, toward, amount) {
  const { params: next, touchedRgb, hasReverse } = rewriteSgrParams(params, {
    onRgb: (_, [r, g, b]) => [
      blend(r, toward[0], amount),
      blend(g, toward[1], amount),
      blend(b, toward[2], amount),
    ],
  })
  return { params: next, touched: touchedRgb, hasReverse }
}

/** The darkest surface in the Catppuccin ramp, used as the mix target. */
export const DIM_TOWARD = Object.freeze([17, 17, 27])

/** Pale surface target for light-background themes (e.g. paper-light, violet-frost). */
export const LIGHT_DIM_TOWARD = Object.freeze([244, 245, 248])

/**
 * Dim one SGR string. Strings that carry no colour (a lone reset) pass through
 * untouched; colour strings without truecolor runs gain a faint attribute.
 */
export function dimSgr(text, { amount = 0.45, toward = DIM_TOWARD } = {}) {
  if (typeof text !== 'string' || text.length === 0) return text
  return text.replace(SGR_RE, (match, params) => {
    if (!params || /^[0;]*$/u.test(params)) return match
    const { params: next, touched, hasReverse } = blendParams(params, toward, amount)
    return touched || hasReverse ? '\x1b[' + next + 'm' : '\x1b[' + next + ';2m'
  })
}

/** Dim every role of a resolved palette, keeping the art pack attached. */
export function dimPalette(palette, options = {}) {
  if (!palette || typeof palette !== 'object') return palette
  let resolvedOptions = options
  if (!options || options.toward === undefined) {
    const rgb = extractSgrRgb(palette.assistantText || palette.assistant || '', 'fg')
    if (rgb) {
      const avg = (rgb[0] + rgb[1] + rgb[2]) / 3
      if (avg < 110) {
        resolvedOptions = { ...options, toward: LIGHT_DIM_TOWARD }
      }
    }
  }
  const out = {}
  for (const [role, value] of Object.entries(palette)) out[role] = dimSgr(value, resolvedOptions)
  if (palette.artPack) {
    Object.defineProperty(out, 'artPack', { value: palette.artPack, enumerable: false, configurable: true })
  }
  return out
}
