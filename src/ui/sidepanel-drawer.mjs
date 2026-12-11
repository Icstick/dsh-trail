// Wide-screen sidepanel workbench drawer: manages `status` / `monitor` / `files` / `git`
// tabs, lazy read-only panel instances, compact tab header rendering, and the
// non-modal focus-layer key router without touching session-keys.mjs.
import path from 'node:path'
import { createFileBrowser } from './file-browser.mjs'
import { createGitPanel } from './git-panel.mjs'
import { createMonitorPanel } from './monitor-panel.mjs'
import { normalizeKey } from './keymap.mjs'
import { resolvePanelColors } from './panel-base.mjs'
import { clipTo, visibleWidth } from './width.mjs'
import { defineLabels } from '../i18n.mjs'

export const DRAWER_TABS = Object.freeze(['status', 'monitor', 'files', 'git'])

const LABELS = defineLabels('sidepanelDrawer', {
  tabStatus: '总览',
  tabMonitor: '并行',
  tabFiles: '文件',
  tabGit: 'Git',
  hintStatus: '侧栏焦点 [总览] · 1-4 或 [/] 切页 · Esc 返回输入',
  hintMonitor: '侧栏焦点 [并行] · 1-4 / [/] 切页 · ↑↓/Enter 切会话 · s 分屏 · p 置顶 · / 筛选 · i 待答 · Esc 返回',
  hintFiles: '侧栏焦点 [文件] · 1-4 / [/] 切页 · ↑↓/Enter/Backspace · / 筛选 · i 插入@ · Esc 返回',
  hintGit: '侧栏焦点 [Git] · 1-4 / [/] 切页 · Tab 状态/提交 · / 筛选 · i 插入@ · Esc 返回',
})

const TAB_ITEMS = Object.freeze([
  { id: 'status', icon: '◎', get label() { return LABELS.tabStatus }, get text() { return '◎' + LABELS.tabStatus } },
  { id: 'monitor', icon: '◉', get label() { return LABELS.tabMonitor }, get text() { return '◉' + LABELS.tabMonitor } },
  { id: 'files', icon: '📁', get label() { return LABELS.tabFiles }, get text() { return '📁' + LABELS.tabFiles } },
  { id: 'git', icon: '⎇', get label() { return LABELS.tabGit }, get text() { return '⎇' + LABELS.tabGit } },
])

const TAB_SET = new Set(DRAWER_TABS)

/** Normalize a drawer tab identifier to `'status' | 'monitor' | 'files' | 'git'`. */
export function normalizeDrawerTab(tab) {
  const key = String(tab ?? '').trim().toLowerCase()
  if (TAB_SET.has(key)) return key
  if (key === '1' || key === '总览' || key === '进展' || key === 'overview' || key === 'status') return 'status'
  if (key === '2' || key === '并行' || key === 'parallel' || key === 'agents' || key === 'monitor') return 'monitor'
  if (key === '3' || key === '文件' || key === 'files') return 'files'
  if (key === '4' || key === 'git') return 'git'
  return 'status'
}

/** Return the localized display label for a drawer tab. */
export function drawerTabLabel(tab) {
  const norm = normalizeDrawerTab(tab)
  return TAB_ITEMS.find(item => item.id === norm)?.label ?? LABELS.tabStatus
}

/**
 * Render the compact drawer tab bar (and optional horizontal rule) fitted to `width`.
 * Highlights the active tab with brackets and palette accent/selection styling,
 * and shows an alert badge on the `monitor` tab when `inboxCount > 0`.
 */
export function renderDrawerTabBar(width = 26, palette = null, {
  tab = 'status',
  focused = false,
  includeDivider = true,
  inboxCount = 0,
} = {}) {
  const safeW = Math.max(1, Math.floor(Number(width) || 26))
  const activeTab = normalizeDrawerTab(tab)
  const badgeCount = Math.max(0, Math.trunc(Number(inboxCount) || 0))
  const { C, reset, accentCol, headingCol, mutedCol, borderCol, selCol, warnCol } = resolvePanelColors(palette, focused)

  const activeStyle = C
    ? (focused ? (selCol || accentCol || headingCol) : (accentCol || headingCol))
    : ''
  const badgeCol = C ? (warnCol || accentCol || '') : ''

  const parts = TAB_ITEMS.map(item => {
    const hasBadge = item.id === 'monitor' && badgeCount > 0
    const badgePlain = hasBadge ? '\u00b7' + badgeCount : ''
    if (item.id === activeTab) {
      const token = `[${item.text}${badgePlain}]`
      return activeStyle ? activeStyle + token + reset : token
    }
    const baseText = C && mutedCol ? mutedCol + item.text + reset : item.text
    if (!hasBadge) return baseText
    const badgeStyled = C && badgeCol ? badgeCol + badgePlain + reset : badgePlain
    return baseText + badgeStyled
  })

  const wideSep = C && borderCol ? borderCol + ' \u00b7 ' + reset : ' \u00b7 '
  const wideRow = parts.join(wideSep)
  let barLine = wideRow
  if (visibleWidth(wideRow) > safeW) {
    const tightSep = ' '
    const tightRow = parts.join(tightSep)
    barLine = visibleWidth(tightRow) <= safeW ? tightRow : tightRow
  }

  const lines = [clipTo(barLine, safeW, { ellipsis: '…' })]
  if (includeDivider) {
    const divCol = C ? (focused ? (C.borderFocus || accentCol || borderCol) : borderCol) : ''
    const rule = '─'.repeat(safeW)
    lines.push(divCol ? divCol + rule + reset : rule)
  }
  return lines
}

/**
 * Create a sidepanel workbench drawer controller managing `status` / `monitor` / `files` / `git`
 * tabs, lazy read-only panel lifecycles, and focus-layer keys.
 */
export function createSidepanelDrawer(options = {}) {
  const {
    cwd: initialCwd = '.',
    getCwd = null,
    isLocal = true,
    rpc = null,
    sessionId = null,
    canShow = null,
    createFileBrowser: injectFileBrowser = createFileBrowser,
    createGitPanel: injectGitPanel = createGitPanel,
    createMonitorPanel: injectMonitorPanel = createMonitorPanel,
    monitorStore = null,
    pinStore = null,
    onUpdate = () => {},
    onInsertMention = null,
    onSwitchSession = null,
    onSplitSession = null,
    onTogglePin = null,
    onOpenInbox = null,
    onCopyFile = null,
    onCopyGit = null,
    onCopy = null,
    onPromoteSplit = null,
    onNotify = null,
    onFocusChange = null,
  } = options ?? {}

  let active = false
  let tab = 'status'
  let focused = false
  let monitorPanel = null
  let fileBrowser = null
  let gitPanel = null

  const resolveCwd = () => {
    const raw = typeof getCwd === 'function' ? getCwd() : initialCwd
    return path.resolve(String(raw || '.'))
  }
  let lastCwd = resolveCwd()

  const syncCwd = (explicitCwd = null) => {
    const raw = explicitCwd ?? (typeof getCwd === 'function' ? getCwd() : null)
    if (!raw) return
    const next = path.resolve(String(raw))
    if (next === lastCwd) return
    lastCwd = next
    fileBrowser?.setRootCwd?.(next)
    gitPanel?.setCwd?.(next)
  }

  const setFocused = next => {
    const val = Boolean(next)
    if (focused === val) return
    focused = val
    try { onFocusChange?.(focused) } catch {}
  }

  const unfocus = () => {
    if (!focused) return false
    setFocused(false)
    onUpdate()
    return true
  }

  const ensureFileBrowser = () => {
    syncCwd()
    if (!fileBrowser) {
      fileBrowser = injectFileBrowser({
        id: 'drawer-files',
        cwd: lastCwd,
        isLocal,
        rpc,
        sessionId,
        onUpdate: () => onUpdate(),
        onInsertMention: (mention, relPath) => {
          setFocused(false)
          onInsertMention?.(mention, relPath)
        },
        onCopy: text => {
          if (typeof onCopyFile === 'function') return onCopyFile(text)
          return onCopy?.(text, 'files')
        },
        onPromoteSplit: () => onPromoteSplit?.('files', fileBrowser),
        onClose: () => {
          setFocused(false)
          onUpdate()
        },
        onNotify,
      })
    }
    return fileBrowser
  }

  const ensureGitPanel = () => {
    syncCwd()
    if (!gitPanel) {
      gitPanel = injectGitPanel({
        id: 'drawer-git',
        cwd: lastCwd,
        isLocal,
        autoLoad: false,
        onUpdate: () => onUpdate(),
        onInsertMention: (mention, relPath) => {
          setFocused(false)
          onInsertMention?.(mention, relPath)
        },
        onCopy: text => {
          if (typeof onCopyGit === 'function') return onCopyGit(text)
          return onCopy?.(text, 'git')
        },
        onPromoteSplit: () => onPromoteSplit?.('git', gitPanel),
        onClose: () => {
          setFocused(false)
          onUpdate()
        },
        onNotify,
      })
    }
    return gitPanel
  }

  const ensureMonitorPanel = () => {
    if (!monitorPanel) {
      monitorPanel = injectMonitorPanel({
        id: 'drawer-monitor',
        compact: true,
        store: monitorStore,
        monitorStore,
        pinStore,
        onUpdate: () => onUpdate(),
        onSwitchSession: id => {
          setFocused(false)
          onSwitchSession?.(id)
        },
        onSplitSession: id => {
          setFocused(false)
          onSplitSession?.(id)
        },
        onTogglePin: onTogglePin ?? (pinStore ? id => pinStore.toggle(id) : null),
        onOpenInbox: () => {
          setFocused(false)
          onOpenInbox?.()
        },
        onPromoteSplit: () => onPromoteSplit?.('monitor', monitorPanel),
        onClose: () => {
          setFocused(false)
          onUpdate()
        },
        onNotify,
      })
    }
    return monitorPanel
  }

  const startActivePanel = () => {
    if (tab === 'monitor') return ensureMonitorPanel().start?.()
    if (tab === 'files') return ensureFileBrowser().start?.()
    if (tab === 'git') return ensureGitPanel().start?.()
    return undefined
  }

  const setTab = (nextTab, { focus: shouldFocus } = {}) => {
    const key = String(nextTab ?? '').trim().toLowerCase()
    if (!TAB_SET.has(key)) return false
    const prevTab = tab
    active = true
    tab = key
    if (prevTab === 'monitor' && key !== 'monitor') {
      try { monitorPanel?.stop?.() } catch {}
    }
    if (shouldFocus !== undefined) setFocused(shouldFocus)
    startActivePanel()
    onUpdate()
    return true
  }

  const stepTab = (delta, opts = {}) => {
    const idx = DRAWER_TABS.indexOf(tab)
    const nextIdx = (((idx + delta) % DRAWER_TABS.length) + DRAWER_TABS.length) % DRAWER_TABS.length
    return setTab(DRAWER_TABS[nextIdx], opts)
  }

  const focus = () => {
    active = true
    setFocused(true)
    startActivePanel()
    onUpdate()
    return true
  }

  const stop = () => {
    setFocused(false)
    try { monitorPanel?.stop?.() } catch {}
    try { fileBrowser?.stop?.() } catch {}
    try { gitPanel?.stop?.() } catch {}
  }

  const close = () => {
    active = false
    tab = 'status'
    stop()
    onUpdate()
    return true
  }

  const isActive = () => active || focused || tab !== 'status'

  const checkAvailability = () => {
    if (typeof canShow === 'function') {
      const res = canShow()
      if (typeof res === 'boolean') return { ok: res, reason: res ? null : 'unavailable' }
      if (res && typeof res === 'object') return res
    }
    return { ok: true, reason: null }
  }

  const activeToolInstance = () => {
    if (tab === 'monitor') return monitorPanel
    if (tab === 'files') return fileBrowser
    if (tab === 'git') return gitPanel
    return null
  }

  const handleKey = rawKey => {
    if (!focused) return false
    const key = String(rawKey ?? '')
    if (!key) return false

    const norm = normalizeKey(key)
    // Preserve Ctrl+C (app:cancel) and SGR mouse events so they keep routing normally.
    if (norm === '\u0003' || /^\u001b\[<\d+;\d+;\d+[Mm]$/u.test(key)) return false

    const currentInst = tab === 'monitor'
      ? ensureMonitorPanel()
      : (tab === 'files'
        ? ensureFileBrowser()
        : (tab === 'git' ? ensureGitPanel() : null))

    // When inline `/` filtering is active inside monitor/files/git, delegate first so
    // `1`..`4`/`[`/`]` and `Esc` edit or exit the filter instead of switching tabs.
    if (currentInst?.filtering) {
      if (currentInst.handleKey(norm, key)) onUpdate()
      return true
    }

    if (norm === '1') return setTab('status', { focus: true })
    if (norm === '2') return setTab('monitor', { focus: true })
    if (norm === '3') return setTab('files', { focus: true })
    if (norm === '4') return setTab('git', { focus: true })
    if (norm === '[') return stepTab(-1, { focus: true })
    if (norm === ']') return stepTab(1, { focus: true })

    if (currentInst) {
      if (currentInst.handleKey(norm, key)) {
        onUpdate()
        return true
      }
    }

    if (norm === '\u001b' || (tab === 'status' && norm === 'q')) {
      unfocus()
      return true
    }

    // Absorb other keys while focused so typing does not leak into the composer.
    return true
  }

  const renderPanelBody = (width, palette = null, { height = 20, focused: isFocused = focused } = {}) => {
    syncCwd()
    if (tab === 'monitor') {
      const inst = ensureMonitorPanel()
      inst.start?.()
      const res = inst.renderLines(width, palette, { height, focused: isFocused })
      return Array.isArray(res?.lines) ? res.lines : []
    }
    if (tab === 'files') {
      const inst = ensureFileBrowser()
      inst.start?.()
      const res = inst.renderLines(width, palette, { height, focused: isFocused })
      return Array.isArray(res?.lines) ? res.lines : []
    }
    if (tab === 'git') {
      const inst = ensureGitPanel()
      inst.start?.()
      const res = inst.renderLines(width, palette, { height, focused: isFocused })
      return Array.isArray(res?.lines) ? res.lines : []
    }
    return []
  }

  const renderFocusHint = (width = 120, palette = null) => {
    if (!focused) return ''
    const safeW = Math.max(1, Math.floor(Number(width) || 120))
    const text = tab === 'monitor'
      ? LABELS.hintMonitor
      : (tab === 'files'
        ? LABELS.hintFiles
        : (tab === 'git' ? LABELS.hintGit : LABELS.hintStatus))
    const C = palette && palette.reset ? palette : null
    const style = C ? ((C.statusBg || '') + (C.accent || C.statusFg || C.dim || '')) : ''
    const clipped = clipTo(text, safeW, { ellipsis: '…' })
    return style ? style + clipped + C.reset : clipped
  }

  const scrollBy = delta => {
    const inst = activeToolInstance()
    if (!inst || typeof inst.scrollBy !== 'function') return false
    inst.scrollBy(delta)
    onUpdate()
    return true
  }

  return {
    get active() { return active },
    get tab() { return tab },
    get focused() { return focused },
    get cwd() { return lastCwd },
    get monitorPanel() { return monitorPanel },
    get fileBrowser() { return fileBrowser },
    get gitPanel() { return gitPanel },
    isActive,
    checkAvailability,
    syncCwd,
    setTab,
    nextTab: opts => stepTab(1, opts),
    prevTab: opts => stepTab(-1, opts),
    focus,
    unfocus,
    close,
    stop,
    handleKey,
    scrollBy,
    renderPanelBody,
    renderFocusHint,
  }
}
