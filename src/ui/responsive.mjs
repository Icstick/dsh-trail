// Terminal width decides how much chrome the view can afford. One place for
// the thresholds so the status bar and the pane layout agree.
//
//   narrow   < 60    identity only; the running state still shows
//   normal  60..119  everything the status bar has today
//   wide    >= 120   room for a side panel next to the transcript

export const BREAKPOINTS = { narrow: 0, normal: 60, wide: 120 }

export const BREAKPOINT_NAMES = ['narrow', 'normal', 'wide']

export function breakpoint(columns) {
  const width = Number(columns) || 0
  if (width >= BREAKPOINTS.wide) return 'wide'
  if (width >= BREAKPOINTS.normal) return 'normal'
  return 'narrow'
}

export const isNarrow = columns => breakpoint(columns) === 'narrow'
export const isWide = columns => breakpoint(columns) === 'wide'

/** Columns the transcript gets once the side panel takes its share. */
export function sidePanelWidth(columns) {
  if (!isWide(columns)) return 0
  return Math.min(34, Math.max(24, Math.floor(columns * 0.22)))
}
