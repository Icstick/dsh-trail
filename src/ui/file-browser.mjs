// Read-only `/files` browser for local workspaces and remote read-only sessions.
// Strictly read-only: never writes, deletes, renames, or escapes `rootCwd`,
// and implements the shared non-session Pane seam directly over panel-base.
import fs from 'node:fs'
import path from 'node:path'
import { formatFileMention } from './file-reference.mjs'
import { highlightCodeLine } from './syntax.mjs'
import { clipTo, visibleWidth } from './width.mjs'
import {
  MAX_PANEL_FILE_BYTES,
  MAX_PANEL_PREVIEW_LINES,
  cleanPanelLine,
  toPosixPath,
  resolveSafePanelPath,
  readSafeTextFile,
  formatByteCount,
  normalizePanelKey,
  popLastGrapheme,
  extractPrintableFilterInput,
  createScrollViewport,
  createPanelFrame,
} from './panel-base.mjs'
import { defineLabels } from '../i18n.mjs'

// Titles, empty states and hints for the read-only file browser.
const LABELS = defineLabels('fileBrowser', {
  truncationNotice: '… 超过 2000 行已截断（只读预览）',
  remoteReadDenied: '远端会话仅支持浏览与插入路径，无法读取文件内容',
  dirMissing: '工作区目录不存在：',
  escapeBlocked: '路径越界，已阻止访问',
  enterBlocked: '路径越界，已阻止进入',
  previewBlocked: '路径超出工作区根目录，已拦截读取',
  dirReadFailed: '读取目录失败',
  rpcUnavailable: '远端 RPC 不可用',
  remoteListFailed: '远端列表拉取失败',
  tooLarge: '超大文件',
  fileTooLarge: size => '文件过大（' + size + ' > 512 KiB），跳过预览（只读）',
  binary: '二进制',
  binaryPreview: '二进制文件（检测到 NUL 字节），无法文本预览（只读）',
  empty: '空文件',
  emptyPreview: '（空文件）',
  readFailed: '读取失败',
  readFailedPrefix: '读取文件失败：',
  unknownError: '未知错误',
  titleRemote: '文件浏览 · 远端（只列不读）',
  titleRemoteNarrow: '文件 · 远端（只列不读）',
  titlePreview: '文件预览 · ',
  titleBrowse: '文件浏览 · ',
  errorPrefix: '错误: ',
  loading: '加载中…',
  filterInline: q => '筛选: ' + q + ' · ',
  hiddenTag: '含隐藏 · ',
  linesSuffix: ' 行',
  countSuffix: ' 项',
  emptyDir: '（空目录）',
  remoteLoading: '正在从远端加载文件列表…',
  remoteLoadFailed: '远端列表加载失败：',
  noMatch: '无匹配项（Esc 清除筛选）',
  hintRemote: 'Enter 只读提示 · / 筛选 · i 插入@ · y 复制 · s 分屏 · q 关闭',
  hintPreview: 'j/k 滚动 · Backspace 返回 · i 插入@ · y 复制 · q 关闭',
  hintList: 'Enter 打开 · Backspace 上级 · / 筛选 · . 隐藏 · i 插入@ · y 复制',
})

export const MAX_PREVIEW_LINES = MAX_PANEL_PREVIEW_LINES
export const MAX_PREVIEW_BYTES = MAX_PANEL_FILE_BYTES

let nextFilePaneSeq = 0

const EXT_TO_LANG = {
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.jsx': 'js',
  '.ts': 'ts',
  '.tsx': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.py': 'py',
  '.pyw': 'py',
  '.rs': 'rs',
  '.go': 'go',
  '.json': 'json',
  '.jsonc': 'json',
  '.toml': 'toml',
  '.md': 'md',
  '.markdown': 'md',
  '.sh': 'sh',
  '.bash': 'sh',
  '.zsh': 'sh',
  '.css': 'css',
  '.scss': 'css',
  '.html': 'html',
  '.htm': 'html',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.sql': 'sql',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.zig': 'zig',
}

function detectLanguage(filePath) {
  const ext = path.extname(String(filePath ?? '')).toLowerCase()
  return EXT_TO_LANG[ext] ?? ''
}

function checkLocalDirExists(dirPath) {
  try {
    return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function isEntryDirectory(parentDir, entry) {
  if (entry.isDirectory()) return true
  if (entry.isSymbolicLink()) {
    try {
      return fs.statSync(path.join(parentDir, entry.name)).isDirectory()
    } catch {
      return false
    }
  }
  return false
}

function compareEntries(a, b) {
  if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
  const la = a.name.toLowerCase()
  const lb = b.name.toLowerCase()
  if (la < lb) return -1
  if (la > lb) return 1
  return a.name.localeCompare(b.name)
}

export function createFileBrowser(options = {}) {
  const {
    id = null,
    cwd: initialCwd,
    rootCwd: initialRootCwd,
    isLocal = true,
    rpc = null,
    sessionId = null,
    initialPath = '',
    remoteDebounceMs = 50,
    onUpdate = () => {},
    onInsertMention = null,
    onCopy = null,
    onPromoteSplit = null,
    onClose = null,
    onNotify = null,
  } = options ?? {}

  const paneId = id ? String(id) : `files-${++nextFilePaneSeq}`
  let currentCwd = String(initialCwd ?? initialRootCwd ?? '.')
  let rootDir = path.resolve(currentCwd || '.')
  let currentRel = ''
  let showHidden = false
  let filter = ''
  let filtering = false
  let cursor = 0
  let started = false
  let stopped = false

  const listViewport = createScrollViewport(20)
  const previewViewport = createScrollViewport(20)
  const extra = { connected: true, running: false, note: '' }

  let allEntries = []
  let filteredEntries = []
  let preview = null
  let localError = ''
  let remoteError = ''
  let loadingRemote = false
  let remoteLoadedOnce = false
  let remoteInFlight = false
  let remoteReqSeq = 0
  let remoteDebounceTimer = null
  let pane = null

  const touch = () => {
    if (!pane) return
    try { onUpdate(pane) } catch {}
  }

  const clearRemoteDebounce = () => {
    if (remoteDebounceTimer !== null) {
      clearTimeout(remoteDebounceTimer)
      remoteDebounceTimer = null
    }
  }

  const syncListViewport = viewportRows => {
    const len = filteredEntries.length
    if (len === 0) {
      cursor = 0
      listViewport.reset()
      return
    }
    cursor = Math.max(0, Math.min(len - 1, cursor))
    listViewport.syncListWindow({
      totalRows: len,
      viewportRows,
      selectedRow: cursor,
    })
  }

  const clampPreviewViewport = viewportRows => {
    if (!preview || preview.isPlaceholder) {
      previewViewport.reset()
      return
    }
    previewViewport.clampContent(preview.lines.length, viewportRows)
  }

  const applyFilter = ({ keepName = null } = {}) => {
    const q = filter.trim().toLowerCase()
    filteredEntries = allEntries.filter(entry => {
      if (!q) return true
      const hay = (isLocal ? entry.name : entry.relPath).toLowerCase()
      return hay.includes(q)
    })

    if (filteredEntries.length === 0) {
      cursor = 0
      listViewport.reset()
      return
    }
    if (keepName) {
      const idx = filteredEntries.findIndex(e => e.name === keepName || e.relPath === keepName)
      if (idx !== -1) cursor = idx
    }
    listViewport.requestFollowCursor()
    cursor = Math.max(0, Math.min(filteredEntries.length - 1, cursor))
    syncListViewport(listViewport.lastViewportRows)
  }

  const loadLocalDir = ({ keepName = null } = {}) => {
    localError = ''
    if (!checkLocalDirExists(rootDir)) {
      allEntries = []
      filteredEntries = []
      cursor = 0
      listViewport.reset()
      localError = LABELS.dirMissing + cleanPanelLine(rootDir)
      return
    }

    const resolved = resolveSafePanelPath(rootDir, currentRel)
    if (!resolved) {
      currentRel = ''
      allEntries = []
      filteredEntries = []
      cursor = 0
      listViewport.reset()
      localError = LABELS.escapeBlocked
      return
    }

    try {
      const dirents = fs.readdirSync(resolved.target, { withFileTypes: true })
      const entries = []
      for (const dirent of dirents) {
        const rawName = String(dirent?.name ?? '')
        if (!rawName) continue
        if (!showHidden && (rawName === '.git' || rawName === 'node_modules' || rawName.startsWith('.'))) {
          continue
        }
        const safeName = cleanPanelLine(rawName)
        if (!safeName) continue
        const isDir = isEntryDirectory(resolved.target, dirent)
        const childResolved = resolveSafePanelPath(rootDir, currentRel ? path.join(currentRel, rawName) : rawName)
        if (!childResolved) continue
        entries.push({
          rawName,
          name: safeName,
          relPath: cleanPanelLine(childResolved.rel),
          isDir,
        })
      }
      entries.sort(compareEntries)
      allEntries = entries
      applyFilter({ keepName })
    } catch (err) {
      allEntries = []
      filteredEntries = []
      cursor = 0
      listViewport.reset()
      localError = cleanPanelLine(err?.message ?? err) || LABELS.dirReadFailed
    }
  }

  const makePlaceholderPreview = (relPath, name, lang, kindLabel, message) => {
    preview = {
      relPath,
      name,
      lang,
      isPlaceholder: true,
      kindLabel,
      message,
      lines: [],
      truncated: false,
    }
    previewViewport.reset()
    return true
  }

  const openLocalPreview = targetRel => {
    const resolved = resolveSafePanelPath(rootDir, targetRel)
    if (!resolved) {
      onNotify?.(LABELS.previewBlocked, 'warn')
      return false
    }

    const relPath = cleanPanelLine(resolved.rel)
    const name = cleanPanelLine(path.basename(resolved.target))
    const lang = detectLanguage(name)

    const fileRes = readSafeTextFile(resolved.target, { maxBytes: MAX_PREVIEW_BYTES })
    if (!fileRes.ok) {
      if (fileRes.reason === 'not-file') return false
      if (fileRes.reason === 'too-large') {
        return makePlaceholderPreview(relPath, name, lang, LABELS.tooLarge, LABELS.fileTooLarge(formatByteCount(fileRes.size)))
      }
      if (fileRes.reason === 'binary') {
        return makePlaceholderPreview(relPath, name, lang, LABELS.binary, LABELS.binaryPreview)
      }
      const errMsg = cleanPanelLine(fileRes.error?.message ?? fileRes.error) || LABELS.unknownError
      return makePlaceholderPreview(relPath, name, lang, LABELS.readFailed, LABELS.readFailedPrefix + errMsg)
    }

    if (fileRes.isEmpty) {
      return makePlaceholderPreview(relPath, name, lang, LABELS.empty, LABELS.emptyPreview)
    }

    const rawLines = fileRes.text.split(/\r?\n/u)
    const truncated = rawLines.length > MAX_PREVIEW_LINES
    const kept = (truncated ? rawLines.slice(0, MAX_PREVIEW_LINES) : rawLines).map(line => cleanPanelLine(line))
    if (truncated) kept.push(LABELS.truncationNotice)

    preview = {
      relPath,
      name,
      lang,
      isPlaceholder: false,
      kindLabel: lang || 'text',
      message: '',
      lines: kept,
      truncated,
    }
    previewViewport.reset()
    return true
  }

  const fetchRemote = async () => {
    clearRemoteDebounce()
    if (stopped || typeof rpc !== 'function') {
      allEntries = []
      filteredEntries = []
      loadingRemote = false
      remoteInFlight = false
      if (!stopped && typeof rpc !== 'function') remoteError = LABELS.rpcUnavailable
      return []
    }
    const reqId = ++remoteReqSeq
    loadingRemote = true
    remoteInFlight = true
    remoteError = ''
    try {
      const res = await rpc('fileReferences/list', { agentId: sessionId, query: filter })
      if (stopped || reqId !== remoteReqSeq) return filteredEntries
      const rawList = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : [])
      const mapped = []
      for (const item of rawList) {
        if (!item || typeof item.path !== 'string') continue
        const safePath = cleanPanelLine(toPosixPath(item.path)).replace(/^\/+/u, '')
        if (!safePath) continue
        const isDir = item.kind === 'directory' || item.kind === 'directory-self'
        mapped.push({
          rawName: safePath,
          name: cleanPanelLine(path.posix.basename(safePath.replace(/\/+$/u, ''))) || safePath,
          relPath: safePath.replace(/\/+$/u, ''),
          isDir,
        })
      }
      allEntries = mapped
      remoteLoadedOnce = true
      loadingRemote = false
      remoteInFlight = false
      applyFilter()
      touch()
      return filteredEntries
    } catch (err) {
      if (stopped || reqId !== remoteReqSeq) return []
      loadingRemote = false
      remoteInFlight = false
      remoteError = cleanPanelLine(err?.message ?? err) || LABELS.remoteListFailed
      allEntries = []
      filteredEntries = []
      touch()
      return []
    }
  }

  const scheduleRemoteFetch = () => {
    clearRemoteDebounce()
    if (stopped) return
    if (remoteDebounceMs <= 0) {
      void fetchRemote()
      return
    }
    remoteDebounceTimer = setTimeout(() => {
      remoteDebounceTimer = null
      void fetchRemote()
    }, remoteDebounceMs)
    remoteDebounceTimer.unref?.()
  }

  const refresh = () => {
    if (stopped) return Promise.resolve(filteredEntries)
    if (!isLocal) return fetchRemote()
    const currentName = filteredEntries[cursor]?.name ?? null
    loadLocalDir({ keepName: currentName })
    if (preview && !preview.isPlaceholder) {
      openLocalPreview(preview.relPath)
    }
    touch()
    return Promise.resolve(filteredEntries)
  }

  const initLocation = startPath => {
    currentRel = ''
    preview = null
    cursor = 0
    listViewport.reset()
    previewViewport.reset()
    if (!isLocal) {
      void fetchRemote()
      return
    }
    if (startPath) {
      const resolved = resolveSafePanelPath(rootDir, startPath)
      if (resolved && fs.existsSync(resolved.target)) {
        try {
          const st = fs.statSync(resolved.target)
          if (st.isDirectory()) {
            currentRel = resolved.rel
          } else if (st.isFile()) {
            const dirRel = toPosixPath(path.dirname(resolved.rel))
            currentRel = dirRel === '.' ? '' : dirRel
            const fileName = cleanPanelLine(path.basename(resolved.rel))
            loadLocalDir({ keepName: fileName })
            openLocalPreview(resolved.rel)
            return
          }
        } catch {}
      }
    }
    loadLocalDir()
  }

  initLocation(initialPath)

  const selectedItem = () => filteredEntries[cursor] ?? null

  const currentRelTarget = () => {
    if (preview) return { relPath: preview.relPath, isDir: false }
    const item = selectedItem()
    if (!item) return null
    return { relPath: item.relPath, isDir: item.isDir }
  }

  const moveListCursor = delta => {
    if (filteredEntries.length === 0) return
    listViewport.pendingBottom = false
    listViewport.requestFollowCursor()
    cursor = Math.max(0, Math.min(filteredEntries.length - 1, cursor + delta))
    syncListViewport(listViewport.lastViewportRows)
  }

  const movePreviewScroll = delta => {
    if (!preview || preview.isPlaceholder) return
    previewViewport.scrollContentBy(-delta, preview.lines.length)
  }

  const handleFilterKey = (key, rawKey) => {
    if (key === 'esc') {
      filtering = false
      filter = ''
      cursor = 0
      listViewport.reset()
      if (isLocal) applyFilter()
      else void fetchRemote()
      touch()
      return true
    }
    if (key === 'enter') {
      filtering = false
      if (!isLocal) void fetchRemote()
      touch()
      return true
    }
    if (key === 'backspace') {
      if (filter.length > 0) {
        filter = popLastGrapheme(filter)
        cursor = 0
        listViewport.reset()
        if (isLocal) applyFilter()
        else {
          applyFilter()
          scheduleRemoteFetch()
        }
        touch()
      }
      return true
    }
    if (key === 'up') {
      moveListCursor(-1)
      touch()
      return true
    }
    if (key === 'down') {
      moveListCursor(1)
      touch()
      return true
    }
    if (key === 'pgup') {
      moveListCursor(-Math.max(1, listViewport.lastViewportRows - 1))
      touch()
      return true
    }
    if (key === 'pgdn') {
      moveListCursor(Math.max(1, listViewport.lastViewportRows - 1))
      touch()
      return true
    }

    const clean = extractPrintableFilterInput(key, rawKey)
    if (clean) {
      filter += clean
      cursor = 0
      listViewport.reset()
      if (isLocal) applyFilter()
      else {
        applyFilter()
        scheduleRemoteFetch()
      }
      touch()
      return true
    }
    return false
  }

  const handleKey = (normKey, rawKey) => {
    const key = normalizePanelKey(normKey, rawKey)
    if (!key) return false

    if (filtering) {
      return handleFilterKey(key, rawKey)
    }

    if (key === 'j' || key === 'down') {
      if (preview) movePreviewScroll(1)
      else moveListCursor(1)
      touch()
      return true
    }
    if (key === 'k' || key === 'up') {
      if (preview) movePreviewScroll(-1)
      else moveListCursor(-1)
      touch()
      return true
    }
    if (key === 'pgdn') {
      const step = Math.max(1, (preview ? previewViewport : listViewport).lastViewportRows - 1)
      if (preview) movePreviewScroll(step)
      else moveListCursor(step)
      touch()
      return true
    }
    if (key === 'pgup') {
      const step = Math.max(1, (preview ? previewViewport : listViewport).lastViewportRows - 1)
      if (preview) movePreviewScroll(-step)
      else moveListCursor(-step)
      touch()
      return true
    }
    if (key === 'g' || key === 'home') {
      if (preview) {
        previewViewport.reset()
      } else {
        cursor = 0
        listViewport.reset()
      }
      touch()
      return true
    }
    if (key === 'G' || key === 'end') {
      if (preview) {
        const deferBottom = !previewViewport.hasRendered
        if (!preview.isPlaceholder) {
          previewViewport.setFreeScroll(
            Math.max(0, preview.lines.length - previewViewport.lastViewportRows),
            preview.lines.length,
          )
        }
        if (deferBottom) previewViewport.pendingBottom = true
      } else if (filteredEntries.length > 0) {
        const deferBottom = !listViewport.hasRendered
        cursor = filteredEntries.length - 1
        listViewport.requestFollowCursor()
        syncListViewport(listViewport.lastViewportRows)
        if (deferBottom) listViewport.pendingBottom = true
      }
      touch()
      return true
    }
    if (key === '/' && !preview) {
      filtering = true
      touch()
      return true
    }
    if (key === 'enter' || key === 'l') {
      const item = selectedItem()
      if (!isLocal) {
        if (item) onNotify?.(LABELS.remoteReadDenied, 'warn')
        return true
      }
      if (preview || !item) return true
      if (item.isDir) {
        const nextResolved = resolveSafePanelPath(rootDir, item.relPath)
        if (!nextResolved) {
          onNotify?.(LABELS.enterBlocked, 'warn')
          return true
        }
        currentRel = nextResolved.rel
        filter = ''
        cursor = 0
        listViewport.reset()
        loadLocalDir()
        touch()
        return true
      }
      openLocalPreview(item.relPath)
      touch()
      return true
    }
    if (key === 'backspace' || key === 'h') {
      if (preview) {
        preview = null
        previewViewport.reset()
        touch()
        return true
      }
      if (isLocal && currentRel) {
        const exitedDirName = path.posix.basename(currentRel)
        const parentPosix = path.posix.dirname(currentRel)
        currentRel = parentPosix === '.' ? '' : parentPosix
        filter = ''
        cursor = 0
        listViewport.reset()
        loadLocalDir({ keepName: exitedDirName })
        touch()
      }
      return true
    }
    if (key === 'i') {
      const target = currentRelTarget()
      if (target) {
        const mention = formatFileMention(target.relPath, target.isDir ? 'directory-self' : 'file', {
          osSep: '/',
          trailingSpace: true,
        })
        if (mention) onInsertMention?.(mention, target.relPath)
      }
      return true
    }
    if (key === 'y') {
      const target = currentRelTarget()
      if (target) onCopy?.(target.relPath)
      return true
    }
    if (key === 's') {
      onPromoteSplit?.()
      return true
    }
    if (key === '.') {
      showHidden = !showHidden
      if (isLocal) {
        const keepName = filteredEntries[cursor]?.name ?? null
        loadLocalDir({ keepName })
      }
      touch()
      return true
    }
    if (key === 'r') {
      void refresh()
      return true
    }
    if (key === 'esc' || key === 'q') {
      if (preview) {
        preview = null
        previewViewport.reset()
        touch()
        return true
      }
      onClose?.()
      return true
    }
    return false
  }

  const getTitle = () => {
    if (!isLocal) return LABELS.titleRemote
    if (preview) return LABELS.titlePreview + preview.relPath
    return LABELS.titleBrowse + (currentRel ? './' + currentRel : './')
  }

  const getSubtitle = () => {
    if (!isLocal) {
      if (remoteError) return LABELS.errorPrefix + remoteError
      if (loadingRemote) return LABELS.loading
      return (filter ? LABELS.filterInline(filter) : '') + filteredEntries.length + LABELS.countSuffix
    }
    if (preview) {
      if (preview.isPlaceholder) return preview.kindLabel
      return (preview.lang ? preview.lang + ' · ' : '') + preview.lines.length + LABELS.linesSuffix
    }
    if (localError) return localError
    return (showHidden ? LABELS.hiddenTag : '')
      + (filter ? LABELS.filterInline(filter) : '')
      + filteredEntries.length + LABELS.countSuffix
  }

  const renderLines = (width = 80, palette = null, { height = 24, focused = true } = {}) => {
    const safeHeight = Math.max(4, Math.floor(Number(height) || 24))
    const viewportRows = Math.max(1, safeHeight - 3)
    listViewport.setViewportRows(viewportRows)
    previewViewport.setViewportRows(viewportRows)

    const frame = createPanelFrame(width, palette, { focused })
    const { safeW, colors, fit, paint } = frame
    const { C, reset, mutedCol, dirCol, fileCol, warnCol, gutterCol } = colors

    const title = getTitle()
    const subtitle = getSubtitle()

    let headerPlain
    if (!isLocal) {
      headerPlain = safeW < 34 ? LABELS.titleRemoteNarrow : title
    } else if (preview) {
      const posLabel = preview.isPlaceholder
        ? ''
        : ` (${Math.min(preview.lines.length, previewViewport.scroll + 1)}/${preview.lines.length})`
      headerPlain = title + posLabel
    } else {
      headerPlain = title + (filteredEntries.length > 0 ? ` (${cursor + 1}/${filteredEntries.length})` : '')
    }

    const headerLines = [
      frame.header(headerPlain),
      (filtering || filter)
        ? frame.filterBar(filter, filtering, filteredEntries.length)
        : fit(paint(mutedCol, cleanPanelLine(subtitle))),
    ]

    const bodyLines = []
    let activeScroll = 0

    if (preview) {
      if (preview.isPlaceholder) {
        previewViewport.reset()
        bodyLines.push(fit(paint(warnCol, '  ' + cleanPanelLine(preview.message))))
      } else {
        const total = preview.lines.length
        if (previewViewport.pendingBottom) {
          previewViewport.setFreeScroll(Math.max(0, total - viewportRows), total, viewportRows)
        }
        clampPreviewViewport(viewportRows)
        activeScroll = previewViewport.scroll

        const codeEnd = Math.min(total, activeScroll + viewportRows)
        const numWidth = Math.max(2, String(preview.truncated ? MAX_PREVIEW_LINES : total).length)
        let hlState = null
        const hlEnabled = Boolean(C && C.reset && preview.lang)

        for (let i = 0; i < codeEnd; i += 1) {
          const isTruncRow = preview.truncated && i === total - 1
          if (isTruncRow) {
            if (i >= activeScroll) {
              bodyLines.push(fit(paint(warnCol, '  ' + preview.lines[i])))
            }
            continue
          }
          const hl = highlightCodeLine(preview.lines[i], preview.lang, C, {
            enabled: hlEnabled,
            state: hlState,
          })
          hlState = hl.state
          if (i >= activeScroll) {
            const gutterText = String(i + 1).padStart(numWidth, ' ') + '│ '
            const styledGutter = gutterCol ? gutterCol + gutterText + reset : gutterText
            const fullLine = styledGutter + hl.line + (hlEnabled ? reset : '')
            bodyLines.push(clipTo(fullLine, safeW, { ellipsis: '…' }))
          }
        }
      }
    } else {
      if (listViewport.pendingBottom && filteredEntries.length > 0) {
        cursor = filteredEntries.length - 1
        listViewport.setFreeScroll(Math.max(0, filteredEntries.length - viewportRows), filteredEntries.length, viewportRows)
      }
      syncListViewport(viewportRows)
      activeScroll = listViewport.scroll

      if (filteredEntries.length === 0) {
        let emptyText = '  ' + LABELS.emptyDir
        if (!isLocal && loadingRemote) emptyText = '  ' + LABELS.remoteLoading
        else if (!isLocal && remoteError) emptyText = '  ' + LABELS.remoteLoadFailed + remoteError
        else if (isLocal && localError) emptyText = '  ' + localError
        else if (filter) emptyText = '  ' + LABELS.noMatch
        bodyLines.push(fit(paint(mutedCol, cleanPanelLine(emptyText))))
      } else {
        const end = Math.min(filteredEntries.length, activeScroll + viewportRows)
        const query = filter.trim()
        for (let i = activeScroll; i < end; i += 1) {
          const entry = filteredEntries[i]
          const isSelected = i === cursor
          const marker = isSelected ? (focused ? '▸ ' : '› ') : '  '
          const label = (isLocal ? entry.name : entry.relPath) + (entry.isDir ? '/' : '')
          const cleanLabel = cleanPanelLine(label)
          const styledLabel = paint(
            entry.isDir ? dirCol : fileCol,
            clipTo(cleanLabel, Math.max(1, safeW - visibleWidth(marker)), { ellipsis: '…' }),
          )
          bodyLines.push(frame.listRow({
            marker,
            plainRow: marker + cleanLabel,
            styledBody: styledLabel,
            selected: isSelected,
            query,
          }))
        }
      }
    }

    const hintPlain = !isLocal
      ? LABELS.hintRemote
      : preview
        ? LABELS.hintPreview
        : LABELS.hintList
    const lines = frame.assemble({
      headerLines,
      bodyLines,
      footerLines: [frame.footer(hintPlain)],
      height: safeHeight,
    })

    return {
      lines,
      scroll: activeScroll,
      title,
      subtitle,
    }
  }

  const setRootCwd = nextCwd => {
    currentCwd = nextCwd ? path.resolve(String(nextCwd)) : '.'
    rootDir = path.resolve(currentCwd || '.')
    filter = ''
    filtering = false
    initLocation('')
    touch()
  }

  const stop = () => {
    started = false
    stopped = true
    remoteInFlight = false
    remoteReqSeq += 1
    clearRemoteDebounce()
  }

  const start = () => {
    if (started && !stopped) return
    const wasStopped = stopped
    stopped = false
    started = true
    if (!isLocal && (wasStopped || !remoteLoadedOnce) && !remoteInFlight) {
      void fetchRemote()
    }
  }

  const scrollBy = delta => {
    if (preview) {
      if (preview.isPlaceholder) return 0
      return previewViewport.scrollContentBy(delta, preview.lines.length)
    }
    return listViewport.scrollListBy(delta, filteredEntries.length)
  }

  pane = {
    kind: 'files',
    id: paneId,
    sessionId: null,
    acceptsPrompt: false,
    state: null,
    extra,
    get cwd() { return currentCwd },
    get rootCwd() { return rootDir },
    get currentRel() { return currentRel },
    get isLocal() { return Boolean(isLocal) },
    get showHidden() { return showHidden },
    get filter() { return filter },
    get filtering() { return filtering },
    get inPreview() { return Boolean(preview) },
    get entries() { return filteredEntries },
    get selected() { return selectedItem() },
    get cursor() { return cursor },
    get scroll() {
      return preview ? previewViewport.scroll : listViewport.scroll
    },
    set scroll(value) {
      const n = Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0
      if (preview) {
        if (preview.isPlaceholder) {
          previewViewport.reset()
          return
        }
        previewViewport.setFreeScroll(n, preview.lines.length)
      } else {
        listViewport.setFreeScroll(n, filteredEntries.length)
      }
    },
    get title() { return getTitle() },
    get subtitle() { return getSubtitle() },
    getTitle,
    getSubtitle,
    handleKey,
    renderLines,
    refresh,
    setRootCwd,
    setCwd: setRootCwd,
    scrollBy,
    start,
    stop,
  }

  return pane
}
