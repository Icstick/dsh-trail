// Terminal width & height breakpoints decide how much chrome the view can
// afford. One place for the thresholds so the status bar and pane layout agree.
//
//   compact  < 44     ultra-narrow viewports (compact titles/hints)
//   narrow   < 60     identity only; the running state still shows
//   normal  60..119   everything the status bar has today
//   wide    >= 120    room for a side panel next to the transcript

export const BREAKPOINTS = { narrow: 0, normal: 60, wide: 120 }
export const COMPACT_COLUMNS = 44
export const SHORT_ROWS = 14

export function breakpoint(columns) {
  const width = Number(columns) || 0
  if (width >= BREAKPOINTS.wide) return 'wide'
  if (width >= BREAKPOINTS.normal) return 'normal'
  return 'narrow'
}

export const isWide = columns => breakpoint(columns) === 'wide'
export const isCompact = columns => (Number(columns) || 0) < COMPACT_COLUMNS
export const isShortRows = rows => (Number(rows) || 0) < SHORT_ROWS

/** Columns the transcript gets once the side panel takes its share. */
export function sidePanelWidth(columns) {
  if (!isWide(columns)) return 0
  return Math.min(40, Math.max(26, Math.floor(columns * 0.24)))
}
