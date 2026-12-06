---
status: accepted
---

# Read-Only Tool Panels and Rendering-Free Session Pane Seam

`/files` and `/git` remain strictly read-only (full local loopback preview guarded by `fs.realpathSync`; remote Hosts browse-only with zero remote command execution), while `src/ui/pane.mjs` remains rendering-free and all three **Pane** adapters (`session`, `files`, `git`) unify `scrollBy`, restartable `start`/`stop`, and capability flags at the **Pane** seam.

## Considered Options

- **Leave `git-pane.mjs` / `file-pane.mjs` as thin wrappers with ad-hoc scroll hooks**: Keeps `session-view.mjs` synthesizing fake arrow keys for `kind === 'git'` and duplicates list scrolling, key normalization, and path checks across panels.
- **Move `view.mjs` rendering directly into `pane.mjs`**: Makes all three **Pane** objects structurally identical, but drags full transcript rendering into headless **Pane** state tests.

## Consequences

- Deleting `file-pane.mjs` and `git-pane.mjs` and having `file-browser.mjs` and `git-panel.mjs` satisfy the **Pane** seam directly over a shared panel base eliminates duplicated chrome, key parsing, and path-escape bugs without coupling `pane.mjs` to `view.mjs`.
- Read-only boundaries remain enforced: no file editing, git staging/committing, or remote shell execution is exposed through TUI panels.
