// Thin CLI adapter re-exporting grapheme line-editing and paste-aware input
// processor primitives from src/ui/input-editor.mjs for Home Menu views.
export {
  isPrintable,
  graphemeBounds,
  clampCursor,
  prevGrapheme,
  nextGrapheme,
  prevWordStart,
  windowSlice,
  createLineEditor,
  createInputProcessor,
} from '../ui/input-editor.mjs'
