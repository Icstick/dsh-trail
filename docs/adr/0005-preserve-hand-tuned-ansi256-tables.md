---
status: accepted
---

# Consolidate SGR Utilities While Preserving Hand-Tuned `ansi256` Tables

SGR parsing, palette capability detection, and O(1) `rgbToAnsi256` are consolidated into one shared `src/ui/ansi.mjs` module, while the hand-tuned `ansi256` token tables in `src/ui/theme.mjs` and `src/ui/art-pack.mjs` are intentionally preserved rather than dynamically derived from `truecolor`.

## Considered Options

- **Auto-derive `ansi256` tokens from `truecolor` via `rgbToAnsi256`**: Removes ~500 lines of static token tables, but shifts carefully balanced low-saturation grays and accent contrast across 6 themes × 3 **ArtPacks** and invalidates 256-color golden-frame snapshots.

## Consequences

- Future maintainers should treat `ansi256` tables in `theme.mjs` and `art-pack.mjs` as intentional visual tuning, not accidental duplication, while keeping all SGR parsing and capability logic in `src/ui/ansi.mjs`.
