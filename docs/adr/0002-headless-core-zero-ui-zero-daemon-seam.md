---
status: accepted
---

# Keep `dsh-trail/core` Strictly Zero-UI and Zero-Daemon

`dsh-trail/core` (`dist/core.mjs`) strictly forbids transitive imports from `src/ui/*`, `src/daemon/*`, and `smol-toml`.

## Considered Options

- **Keep daemon replay coupled in `core`**: Leaves `daemon/replay`, `daemon/cache`, and `daemon/service` inside `dist/core.mjs`, tying headless SDK consumers to daemon locking and cache modules.
- **Move `exportMarkdown` out of `core`**: Shrinks `core` slightly, but forces headless SDK and MCP callers to drag in the full TUI barrel (`api.mjs`) just to export transcripts.

## Consequences

- Offline cache replay (`withReplay`) becomes an optional injected adapter supplied by the CLI / `api.mjs` entry points rather than a static import in `connect/attach.mjs`.
- `connect/attach.mjs` returns structured connection status and raw workspace/session data, while TUI-specific Chinese hints, `sourceLabel`, and `shortPath` formatting move to the TUI/CLI adapter layer.
- Pure `exportMarkdown`, `classifyInboxOrUserEvent`, `workspaces`, and `session-index` move out of `src/ui/` so `client.exportMarkdown()` remains on `dsh-trail/core` with zero TUI coupling, guarded in CI by a transitive dependency-graph check.
