// Non-session Pane adapter wrapping `createFileBrowser` for split/panel slots.
import path from 'node:path'
import { createFileBrowser } from './file-browser.mjs'

let nextFilePaneId = 1

export function createFilePane(options = {}) {
  const {
    id = 'files-' + nextFilePaneId++,
    cwd: initialCwd,
    rootCwd,
    isLocal = true,
    rpc = null,
    sessionId = null,
    initialPath = '',
    remoteDebounceMs,
    onUpdate = () => {},
    onInsertMention = null,
    onCopy = null,
    onPromoteSplit = null,
    onClose = null,
    onNotify = null,
  } = options ?? {}

  let currentCwd = String(initialCwd ?? rootCwd ?? '.')
  const extra = {
    connected: true,
    running: false,
    note: '',
  }

  let pane = null
  const browser = createFileBrowser({
    rootCwd: currentCwd,
    isLocal,
    rpc,
    sessionId,
    initialPath,
    remoteDebounceMs,
    onUpdate: () => onUpdate(pane),
    onInsertMention,
    onCopy,
    onPromoteSplit,
    onClose,
    onNotify,
  })

  pane = {
    kind: 'files',
    id,
    sessionId: null,
    get cwd() { return currentCwd },
    get title() { return browser.getTitle() },
    get scroll() { return browser.scroll },
    set scroll(value) { browser.scroll = value },
    state: null,
    extra,
    browser,
    start() {
      browser.start()
    },
    stop() {
      browser.stop()
    },
    refresh() {
      return browser.refresh()
    },
    renderLines(width, palette, opts) {
      return browser.renderLines(width, palette, opts)
    },
    handleKey(normKey, rawKey) {
      return browser.handleKey(normKey, rawKey)
    },
    setCwd(nextCwd) {
      currentCwd = nextCwd ? path.resolve(String(nextCwd)) : '.'
      browser.setRootCwd(currentCwd)
    },
  }

  return pane
}
