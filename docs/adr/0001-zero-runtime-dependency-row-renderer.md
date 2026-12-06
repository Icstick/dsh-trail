---
status: accepted
---

# Keep Zero-Runtime-Dependency Row-Diff Renderer

`dsh-trail` keeps its custom row-diff + `DECSET 2026` + `DECSTBM` renderer instead of adopting Ink, OpenTUI, Ratatui, or a full cell-grid buffer.

## Considered Options

- **Ink / OpenTUI / Ratatui**: OpenTUI requires Bun and Zig native addons (incompatible with single-binary Node SEA); Ink pulls ~2.9 MB of React/Yoga source dependencies into a ~1.2 MB single-file bundle; Ratatui implies rewriting the entire client in Rust.
- **Full cell-grid rendering**: Adds complexity for sparse intra-line partial updates when row-level diffing already meets latency and bandwidth budgets.

## Consequences

- Preserves zero runtime dependencies across the single-file ESM/CJS bundles and 6-platform Node SEA executables.
- Row-diff + hardware scroll already measures 0.2 ms/frame p50 at 6,000 lines and 127 B/frame on append scrolling, so rendering optimizations focus on frame coalescing, selector memoization, and zero-copy tokenization within the existing row model.
