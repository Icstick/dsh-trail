// Shared base for read-only TUI panels (`/files`, `/git`): path & file safety
// guards, keymap normalization, scrollable viewport tracking, and frame chrome.
import fs from 'node:fs'
import path from 'node:path'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { normalizeKey } from './keymap.mjs'
import { clipTo, highlightAnsi, padTo, visibleWidth } from './width.mjs'

export const MAX_PANEL_FILE_BYTES = 512 * 1024
export const MAX_PANEL_PREVIEW_LINES = 2000
export const BINARY_PROBE_BYTES = 8192

const GRAPHEME_SEGMENTER = new Intl.Segmenter('und', { granularity: 'grapheme' })

const PANEL_KEY_ALIASES = new Map([
  ['\t', 'tab'],
  ['Tab', 'tab'],
  ['\r', 'enter'],
  ['\n', 'enter'],
  ['Enter', 'enter'],
  ['\u007f', 'backspace'],
  ['\b', 'backspace'],
  ['Backspace', 'backspace'],
  ['\u001b', 'esc'],
  ['Esc', 'esc'],
  ['Escape', 'esc'],
  ['\u001b[A', 'up'],
  ['Up', 'up'],
  ['\u001b[B', 'down'],
  ['Down', 'down'],
  ['\u001b[C', 'right'],
  ['Right', 'right'],
  ['\u001b[D', 'left'],
  ['Left', 'left'],
  ['\u001b[5~', 'pgup'],
  ['PgUp', 'pgup'],
  ['\u001b[6~', 'pgdn'],
  ['PgDn', 'pgdn'],
  ['\u001b[H', 'home'],
  ['Home', 'home'],
  ['\u001b[F', 'end'],
  ['End', 'end'],
])

export const cleanPanelLine = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false })

export const cleanPanelMultiline = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: true })

export const toPosixPath = p => String(p ?? '').replace(/\\/gu, '/')

// Windows paths are case-insensitive: fold case so C:\Repo and c:\repo agree.
export const foldPathCase = value =>
  (process.platform === 'win32' ? String(value).toLowerCase() : String(value))

export const isOutsideRelative = rel =>
  rel === '..'
  || rel.startsWith('..' + path.sep)
  || rel.startsWith('../')
  || path.isAbsolute(rel)

/** True when `candidate` lexically resolves to `root` itself or below it. */
export function isPathInsideRoot(root, candidate) {
  const base = foldPathCase(path.resolve(String(root || '.')))
  const other = foldPathCase(path.resolve(String(candidate || '.')))
  return other === base || other.startsWith(base + path.sep)
}

/**
 * Resolve `candidate` inside `rootDir` with both lexical containment and
 * `fs.realpathSync` symlink-escape protection. Returns `null` when out of bounds.
 */
export function resolveSafePanelPath(rootDir, candidate = '') {
  const resolvedRoot = path.resolve(String(rootDir || '.'))
  const target = candidate ? path.resolve(resolvedRoot, String(candidate)) : resolvedRoot
  const rel = path.relative(resolvedRoot, target)
  if (isOutsideRelative(rel) || !isPathInsideRoot(resolvedRoot, target)) return null

  if (fs.existsSync(resolvedRoot) && fs.existsSync(target)) {
    try {
      const realRoot = fs.realpathSync(resolvedRoot)
      const realTarget = fs.realpathSync(target)
      const realRel = path.relative(realRoot, realTarget)
      if (isOutsideRelative(realRel) || !isPathInsideRoot(realRoot, realTarget)) return null
    } catch {
      return null
    }
  }

  return {
    resolvedRoot,
    target,
    rel: rel === '' ? '' : toPosixPath(rel),
  }
}

/**
 * Read a local file for read-only preview while enforcing regular-file, size,
 * and NUL-byte binary guards.
 */
export function readSafeTextFile(targetPath, { maxBytes = MAX_PANEL_FILE_BYTES, probeBytes = BINARY_PROBE_BYTES } = {}) {
  let stat
  try {
    stat = fs.statSync(targetPath)
  } catch (error) {
    return { ok: false, reason: 'stat-error', error }
  }
  if (!stat.isFile()) {
    return { ok: false, reason: 'not-file' }
  }
  if (stat.size > maxBytes) {
    return { ok: false, reason: 'too-large', size: stat.size }
  }

  let buf
  try {
    buf = fs.readFileSync(targetPath)
  } catch (error) {
    return { ok: false, reason: 'read-error', error }
  }
  if (buf.length > maxBytes) {
    return { ok: false, reason: 'too-large', size: buf.length }
  }
  const probeLen = Math.min(buf.length, probeBytes)
  if (buf.subarray(0, probeLen).includes(0)) {
    return { ok: false, reason: 'binary' }
  }
  return {
    ok: true,
    text: buf.toString('utf8'),
    bytes: buf.length,
    isEmpty: buf.length === 0,
  }
}

export function formatByteCount(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace(/\.0$/u, '') + ' KiB'
  return (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/u, '') + ' MiB'
}

/**
 * Normalize terminal sequences (via `keymap.normalizeKey`) and named keys into
 * canonical panel action tokens (`tab`, `enter`, `backspace`, `esc`, `up`, `down`, ...).
 */
export function normalizePanelKey(normKey, rawKey) {
  const raw = typeof rawKey === 'string' ? rawKey : ''
  const input = typeof normKey === 'string' && normKey.length > 0 ? normKey : raw
  if (!input) return ''
  const key = input.startsWith('\x1b') ? normalizeKey(input) : input
  return PANEL_KEY_ALIASES.get(key) ?? key
}

export function popLastGrapheme(str) {
  if (!str) return ''
  const segs = []
  for (const item of GRAPHEME_SEGMENTER.segment(str)) segs.push(item.segment)
  segs.pop()
  return segs.join('')
}

/** Extract sanitized printable text for inline `/` filtering, or `''` if non-printable. */
export function extractPrintableFilterInput(normKey, rawKey) {
  const candidate = typeof rawKey === 'string' && rawKey.length > 0 ? rawKey : normKey
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.includes('\x1b')) {
    return ''
  }
  const clean = cleanPanelLine(candidate)
  if (clean.length === 0) return ''
  const code = clean.charCodeAt(0)
  return code >= 0x20 && code !== 0x7f ? clean : ''
}

/**
 * Manage scrollable viewport offset and free-scroll vs cursor-following state
 * for top-aligned read-only panels.
 *
 * `scrollBy(delta)` follows the TUI wheel convention: positive `delta` scrolls
 * up toward row 0; negative `delta` scrolls down toward later rows.
 */
export function createScrollViewport(initialRows = 20) {
  let scroll = 0
  let followCursor = true
  let pendingBottom = false
  let lastViewportRows = Math.max(1, Math.floor(Number(initialRows) || 20))
  let hasRendered = false

  const clampOffset = (value, totalRows, viewportRows = lastViewportRows) => {
    const rows = Math.max(1, Math.floor(Number(viewportRows) || lastViewportRows))
    const total = Math.max(0, Math.floor(Number(totalRows) || 0))
    const maxOffset = Number.isFinite(totalRows) ? Math.max(0, total - rows) : Infinity
    const n = Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0
    return Math.min(maxOffset, n)
  }

  return {
    get scroll() { return scroll },
    get followCursor() { return followCursor },
    get pendingBottom() { return pendingBottom },
    set pendingBottom(value) { pendingBottom = Boolean(value) },
    get lastViewportRows() { return lastViewportRows },
    get hasRendered() { return hasRendered },
    setViewportRows(rows) {
      lastViewportRows = Math.max(1, Math.floor(Number(rows) || 1))
      hasRendered = true
      return lastViewportRows
    },
    requestFollowCursor() {
      followCursor = true
    },
    reset() {
      scroll = 0
      followCursor = true
      pendingBottom = false
    },
    setFreeScroll(value, totalRows = Infinity, viewportRows = lastViewportRows) {
      followCursor = false
      pendingBottom = false
      scroll = clampOffset(value, totalRows, viewportRows)
      return scroll
    },
    clampContent(totalRows, viewportRows = lastViewportRows) {
      scroll = clampOffset(scroll, totalRows, viewportRows)
      return scroll
    },
    scrollContentBy(delta, totalRows = Infinity, viewportRows = lastViewportRows) {
      const step = Math.trunc(Number(delta) || 0)
      pendingBottom = false
      if (step === 0) return this.clampContent(totalRows, viewportRows)
      scroll = clampOffset(scroll - step, totalRows, viewportRows)
      return scroll
    },
    scrollListBy(delta, totalRows = Infinity, viewportRows = lastViewportRows) {
      const step = Math.trunc(Number(delta) || 0)
      if (step === 0) return scroll
      return this.setFreeScroll(scroll - step, totalRows, viewportRows)
    },
    syncListWindow({
      totalRows,
      viewportRows = lastViewportRows,
      selectedRow = 0,
      headerRow = selectedRow,
    }) {
      const rows = Math.max(1, Math.floor(Number(viewportRows) || lastViewportRows))
      const total = Math.max(0, Math.floor(Number(totalRows) || 0))
      if (total === 0) {
        scroll = 0
        return { scroll: 0, start: 0, end: 0 }
      }
      if (followCursor) {
        const sel = Math.max(0, Math.min(total - 1, selectedRow))
        if (sel < scroll) {
          scroll = headerRow === sel - 1 && headerRow >= 0 ? headerRow : sel
        } else if (sel >= scroll + rows) {
          scroll = sel - rows + 1
        }
      }
      scroll = clampOffset(scroll, total, rows)
      return {
        scroll,
        start: scroll,
        end: Math.min(total, scroll + rows),
      }
    },
  }
}

/** Resolve semantic palette roles for panel chrome, selection highlight, and badges. */
export function resolvePanelColors(palette, focused = true) {
  const C = palette && palette.reset ? palette : null
  const reset = C ? C.reset : ''
  const selBg = C ? (C.selectionBg || C.status || '') : ''
  const selFg = C ? (C.selectionFg || '') : ''
  return {
    C,
    reset,
    headCol: C ? (focused ? (C.heading || C.accent || C.bold || '') : (C.systemMuted || C.dim || '')) : '',
    headingCol: C ? (C.heading || C.bold || '') : '',
    mutedCol: C ? (C.systemMuted || C.dim || '') : '',
    accentCol: C ? (C.accent || C.info || C.bold || '') : '',
    dirCol: C ? (C.accent || C.user || C.bold || '') : '',
    fileCol: C ? (C.assistantText || C.assistant || '') : '',
    selBg,
    selFg,
    selCol: C ? (selBg + selFg) : '',
    warnCol: C ? (C.warning || C.error || '') : '',
    errCol: C ? (C.error || '') : '',
    successCol: C ? (C.success || '') : '',
    borderCol: C ? (C.border || C.dim || '') : '',
    gutterCol: C ? (C.codeGutter || C.systemMuted || C.dim || '') : '',
    matchCol: C ? (C.warning || C.accent || C.bold || '') : '',
  }
}

/** Build width-clamped header, filter bar, divider, list row, and footer helpers. */
export function createPanelFrame(width, palette = null, { focused = true } = {}) {
  const safeW = Math.max(1, Math.floor(Number(width) || 80))
  const colors = resolvePanelColors(palette, focused)
  const { C, reset } = colors

  const fit = text => (visibleWidth(text) > safeW ? clipTo(text, safeW, { ellipsis: '\u2026' }) : text)
  const paint = (col, text) => (C && col ? col + text + reset : text)

  const header = (text, col = colors.headCol) => fit(paint(col, cleanPanelLine(text)))
  const divider = () => fit(paint(colors.borderCol, '\u2500'.repeat(safeW)))
  const filterBar = (filter, filtering, count) => {
    const barText = '/ ' + cleanPanelLine(filter) + (filtering ? '\u258f' : '') + `  (${count})`
    return fit(paint(colors.mutedCol, barText))
  }
  const footer = hint => fit(paint(colors.mutedCol, hint))

  const listRow = ({
    marker,
    plainRow,
    styledBody,
    selected = false,
    query = '',
    highlightSelectedOnlyWhenFocused = false,
  }) => {
    const canHighlightBg = selected && C && colors.selCol && (!highlightSelectedOnlyWhenFocused || focused)
    if (canHighlightBg) {
      const clipped = clipTo(cleanPanelLine(plainRow), safeW, { ellipsis: '\u2026' })
      return colors.selCol + padTo(clipped, safeW) + reset
    }
    let body = styledBody
    if (query && colors.matchCol) {
      body = highlightAnsi(body, query, { highlight: colors.matchCol, reset: reset || '\x1b[0m' })
    }
    return clipTo(marker + body, safeW)
  }

  const assemble = ({ headerLines = [], bodyLines = [], footerLines = [], height = 24 }) => {
    const safeH = Math.max(1, Math.floor(Number(height) || 24))
    return [...headerLines, ...bodyLines, ...footerLines].slice(0, safeH).map(fit)
  }

  return {
    safeW,
    colors,
    fit,
    paint,
    header,
    divider,
    filterBar,
    footer,
    listRow,
    assemble,
  }
}
