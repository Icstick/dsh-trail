// Re-export the canonical ECMA-48 terminal control-sequence sanitizer from
// src/render/sanitize.mjs so all UI and render layers share one implementation.
export { createControlStripper, stripTerminalControls } from '../render/sanitize.mjs'
