# dsh-trail

`dsh-trail` is the standalone terminal companion client that attaches to a running DeepSeek Harness (**Host**) over HTTP RPC and WebSocket streams, delivering a full-screen TUI, pipe-friendly CLI, local cache daemon (`dsh-trail serve`), stdio MCP server, and headless `dsh-trail/core` library.

## Language

### Connection & Core

**Host**:
The running DeepSeek Harness (DSH) backend process reachable over loopback HTTP/WS, HTTPS, or an SSH tunnel, owning **Sessions**, **Workspaces**, and **Journals**.
_Avoid_: server, backend, daemon (reserved for `dsh-trail serve`)

**Session**:
A persistent agent conversation on a **Host** with an append-only event **Journal** shared across desktop, Web, and `dsh-trail`.
_Avoid_: chat, thread, conversation

**Journal**:
The ordered sequence of committed events (`seq`-indexed) belonging to a **Session**, delivered via snapshots and live stream frames.
_Avoid_: log, history, transcript file

**Turn**:
One user-initiated execution cycle inside a **Session** from prompt dispatch through tool/reasoning steps to a terminal verdict (`completed`, `cancelled`, `error`), tracked locally by **TurnTracker**.
_Avoid_: round, run, request

**TurnTracker**:
The pure synchronous state machine that consumes **Journal** frames and determines **Turn** ownership, queued-turn isolation, accumulated answer/stats, and terminal verdict.
_Avoid_: turn loop, prompt closure

**PendingRequest**:
An interactive approval (`approval/asked`) or multi-choice question (`user-questions/request`) broadcast on the `$events` stream awaiting a response tied to the active `$events` `clientId`.
_Avoid_: prompt, pending item

**Workspace**:
A registered working-directory group on a **Host** that organizes **Sessions** and supplies the root directory for file references and read-only panels.
_Avoid_: project, folder, repo

### TUI & Presentation

**Pane**:
One viewport slot in the TUI layout (single or split) filled by an adapter (`session`, `files`, or `git`) conforming to the shared **Pane** seam (scroll, lifecycle, capability flags).
_Avoid_: tab, window, split-box

**PaneManager**:
The module exclusively owning the active **Pane** list, split orientation/ratio, focus, MRU order, and focus-switch/close cleanup invariants.
_Avoid_: layout bag, split state

**AppearanceStore**:
The single shared state store for visual preferences (`theme`, `artPack`, `contrast`, `outerBorder`, `statusBarLayout`, `processStyle`, `showSessionId`, `showBranch`, `showSparkline`, `mascotMode`) synchronized across Home Menu, Session TUI, and `config.toml`.
_Avoid_: theme config, UI settings

**ArtPack**:
A named visual chrome bundle (`default`, `engineering`, `atelier`) controlling border glyphs, rails, badges, mascot art, and preset token overrides.
_Avoid_: skin, theme variant

**ProcessStyle**:
The rendering density mode for agent process events inside a **Turn** (`1` left rail, `2` grouped step tree, `3` semantic micro-pills).
_Avoid_: event style, tool mode

**FoldState**:
An explicit value object recording per-unit user fold overrides (`collapse` or `expand`) across **ProcessStyle** switches without mutating during rendering.
_Avoid_: folded Set, fold WeakMap

**SanitizeTier**:
One of three explicit text-cleaning profiles (`transport` single-line identifiers, `display` terminal rendering expanding tabs to two spaces, `archive` export and `/copy` preserving tabs and newlines while stripping ECMA-48 and Unicode Bidi controls).
_Avoid_: strip mode, clean flag

### Daemon & Caching

**Relay**:
A per-**Session** background stream follower inside `dsh-trail serve` that persists **Journal** frames to the local cache, compacts on snapshots, and retries transient transport failures.
_Avoid_: worker, syncer

## Relationships

- A **Host** owns zero or more **Workspaces** and **Sessions**.
- A **Session** has exactly one **Journal** composed of zero or more **Turns** and zero or more active **PendingRequests**.
- A **TurnTracker** tracks one **Turn** from prompt submission to terminal verdict using **Journal** frames.
- A **PaneManager** manages one or two **Panes**, each backed by a `session`, `files`, or `git` adapter.
- An **AppearanceStore** is shared by Home Menu and the active Session TUI and persists user preferences to `config.toml`.
- A **FoldState** governs collapse/expand overrides across all three **ProcessStyles** for a **Session** **Pane**.
- A **Relay** follows one **Session** into one local cache file inside `dsh-trail serve`.

## Example dialogue

> **Dev:** "When a **Session** has a queued **Turn** running, how does `promptAndWait` avoid settling on the earlier **Turn**'s completion, and what happens if a **PendingRequest** pops up?"
> **Domain expert:** "**TurnTracker** tracks baseline cursor and turn-ownership flags purely from **Journal** frames so earlier **Turns** stay isolated; when `$events` delivers a **PendingRequest**, the client responds using the live `$events` `clientId`, and **TurnTracker** only settles once our owned **Turn** reaches its verdict."
> **Dev:** "And on the TUI side, if the user switches from **ProcessStyle** 2 to 1 or copies a Makefile block into a split **Pane**?"
> **Domain expert:** "**FoldState** preserves the user's explicit expand/collapse override across **ProcessStyles** without mutating during render, **PaneManager** keeps focus and cleans stale edit state across **Panes**, and `/copy` runs through the `archive` **SanitizeTier** so tabs survive intact."

## Flagged ambiguities

- **"daemon" vs "Host"**: "daemon" was occasionally used loosely for the backend. Resolved: **Host** is the DSH backend; `dsh-trail serve` is the local cache daemon running **Relays**.
- **"prompt"**: Used for both `session/prompt` user messages and interactive approval/question cards. Resolved: user submissions trigger a **Turn**; interactive approval/question cards are **PendingRequests**.
- **"PendingItem" vs "PendingRequest"**: `types/core.d.ts` previously leaked the UI-internal queue item name `PendingItem`. Resolved: **PendingRequest** is the core/client domain term; `PendingItem` is strictly UI-internal.
- **"theme" vs "ArtPack"**: Both affect appearance. Resolved: `theme` selects the 37-role color palette, while **ArtPack** selects structural chrome glyphs, mascot art, and preset token overrides layered on top of a theme.
