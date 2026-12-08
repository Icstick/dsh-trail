// Non-session Pane adapter wrapping createGitPanel for the split-pane host.
import { createGitPanel } from './git-panel.mjs'

// Copy-failure notices.
const LABELS = Object.freeze({
  copyTooLong: '复制失败：内容超出剪贴板上限',
  copyUnavailable: '复制失败：剪贴板不可用',
})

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

  const userOnCopy = typeof options?.onCopy === 'function' ? options.onCopy : null

  let stopped = true
  let started = false
  let panelDisposed = false
  let scroll = 0
  const extra = { connected: true, running: false, note: '' }

  let pane = null

  const notifyUpdate = () => {
    if (!stopped && pane) userOnUpdate(pane)
  }

  // The panel announces "已复制" as soon as it hands the value to onCopy, before the
  // clipboard says whether it worked. Hold that verdict and let the notice follow it.
  let copyVerdict = null

  const handleCopy = value => {
    copyVerdict = userOnCopy ? userOnCopy(value) : null
    return copyVerdict
  }

  const handleNotify = (msg, level = 'info') => {
    if (stopped) return
    let text = String(msg ?? '')
    let lv = level
    if (copyVerdict) {
      if (copyVerdict.ok === false) {
        text = copyVerdict.reason === 'too-long'
          ? LABELS.copyTooLong
          : LABELS.copyUnavailable
        lv = 'warn'
      }
      copyVerdict = null
    }
    extra.note = text
    userOnNotify?.(text, lv)
    notifyUpdate()
  }

  // A stopped pane owns nothing that can still reach the view, so stop() disposes
  // the panel; start() builds a fresh one. git-panel's dispose() is terminal, which
  // is why a restart cannot reuse it.
  const createPanel = () => createGitPanel({
    cwd,
    isLocal,
    runGit: options?.runGit ?? null,
    onUpdate: notifyUpdate,
    onCopy: userOnCopy ? handleCopy : null,
    onPromoteSplit: options?.onPromoteSplit ?? null,
    onClose: options?.onClose ?? null,
    onNotify: handleNotify,
    autoLoad: false,
  })

  let panel = createPanel()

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
      // Re-entrant: promoting an already-running pane into a split starts it again.
      if (started) return Promise.resolve()
      if (panelDisposed) {
        panel = createPanel()
        panelDisposed = false
      }
      started = true
      stopped = false
      return panel.refresh()
    },
    stop() {
      started = false
      stopped = true
      if (panelDisposed) return
      panelDisposed = true
      try { panel.dispose() } catch {}
    },
    refresh() {
      if (stopped) return Promise.resolve()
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
      if (panelDisposed) return
      panel.setCwd(cwd)
    },
    get panel() { return panel },
  }

  return pane
}
