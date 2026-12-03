// The marks that open a line in the transcript.
//
// U+2699 GEAR, U+2696 SCALES, U+2726 BLACK FOUR POINTED STAR and U+2716 HEAVY
// MULTIPLICATION X all have an emoji form. A terminal that picks it draws them two
// cells wide, and the rest of the row shifts by one: the tool lines stop lining up
// with the prose above them. U+FE0E (VARIATION SELECTOR-15) asks for the text form
// explicitly, which is one cell; `charWidth` already counts variation selectors as
// zero, so nothing downstream has to know (src/ui/width.mjs).
//
// U+29D7 WHITE HOURGLASS is deliberately absent: it has no emoji variant, so a
// selector after it would be noise.
export const S = {
  tool: '\u2699\uFE0E',
  approval: '\u2696\uFE0E',
  reasoning: '\u2726\uFE0E',
  error: '\u2716\uFE0E',
}

// Exported separately from S so every entry in S keeps its U+FE0E text selector.
export const HOURGLASS = '\u29D7'
export const CHECK = '\u2713'
export const RAIL = '\u258f'
export const THIN_RAIL = '\u2502'
export const CARET_OPEN = '\u25be'
export const CARET_CLOSED = '\u25b8'
export const TREE_BRANCH = '\u251c\u2500'
export const TREE_LAST = '\u2570\u2500'
