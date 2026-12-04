// Non-session Pane adapter wrapping createGitPanel for the split-pane host.
import { createGitPanel } from './git-panel.mjs'

let nextGitPaneSeq = 0

/**
 * Create a read-only Git pane conforming to the shared non-session Pane contract.
 */
export function createGitPane(options = {}) {
  const id = String(options?.id ?? `git-${++nextGitPaneSeq}`)
  let cwd = String(options?.cwd ?? '.')
  const isLocal = options?.isLocal !== false
  const userOnUpdate = typeof options?.onUpdate === 'function' ? options.onUpdate : () => {}
  const userOnNotify = typeof options?.onNotify === 'function' ? options.onNotify : null

  let stopped = false
  let scroll = 0
  const extra = { connected: true, running: false, note: '' }

  let pane = null

  const notifyUpdate = () => {
    if (!stopped && pane) userOnUpdate(pane)
  }

  const handleNotify = (msg, level = 'info') => {
    extra.note = String(msg ?? '')
    userOnNotify?.(msg, level)
    notifyUpdate()
  }

  const panel = createGitPanel({
    cwd,
    isLocal,
    runGit: options?.runGit ?? null,
    onUpdate: notifyUpdate,
    onCopy: options?.onCopy ?? null,
    onPromoteSplit: options?.onPromoteSplit ?? null,
    onClose: options?.onClose ?? null,
    onNotify: handleNotify,
    autoLoad: false,
  })

  pane = {
    kind: 'git',
    id,
    sessionId: null,
    get cwd() { return cwd },
    get title() { return panel.getTitle() },
    get scroll() { return scroll },
    set scroll(value) {
      const n = Number(value)
      scroll = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0
    },
    state: null,
    extra,
    start() {
      stopped = false
      return panel.refresh()
    },
    stop() {
      stopped = true
    },
    refresh() {
      return panel.refresh()
    },
    renderLines(width, palette, opts) {
      const res = panel.renderLines(width, palette, opts)
      scroll = res.scroll ?? 0
      return res
    },
    handleKey(normKey, rawKey) {
      return panel.handleKey(normKey, rawKey)
    },
    setCwd(nextCwd) {
      cwd = String(nextCwd ?? '.')
      scroll = 0
      panel.setCwd(cwd)
    },
    get panel() { return panel },
  }

  return pane
}
