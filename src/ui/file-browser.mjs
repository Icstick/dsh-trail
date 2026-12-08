// Read-only `/files` browser for local workspaces and remote read-only sessions.
// Strictly read-only: never writes, deletes, renames, or escapes `rootCwd`.
import fs from 'node:fs'
import path from 'node:path'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { formatFileMention } from './file-reference.mjs'
import { normalizeKey } from './keymap.mjs'
import { highlightCodeLine } from './syntax.mjs'
import { clipTo, highlightAnsi, padTo, visibleWidth } from './width.mjs'

// Titles, empty states and hints for the read-only file browser.
const LABELS = Object.freeze({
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

export const MAX_PREVIEW_LINES = 2000
export const MAX_PREVIEW_BYTES = 512 * 1024
const BINARY_PROBE_BYTES = 8192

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

const cleanText = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false })

const toPosix = p => String(p ?? '').replace(/\\/gu, '/')

const isOutsideRelative = rel =>
  rel === '..'
  || rel.startsWith('..' + path.sep)
  || rel.startsWith('../')
  || path.isAbsolute(rel)

/** Resolve `candidate` inside `rootDir`, returning null if it escapes `rootDir`. */
function resolveSafePath(rootDir, candidate = '') {
  const resolvedRoot = path.resolve(String(rootDir || '.'))
  const target = candidate ? path.resolve(resolvedRoot, String(candidate)) : resolvedRoot
  const rel = path.relative(resolvedRoot, target)
  if (isOutsideRelative(rel)) return null

  if (fs.existsSync(resolvedRoot) && fs.existsSync(target)) {
    try {
      const realRoot = fs.realpathSync(resolvedRoot)
      const realTarget = fs.realpathSync(target)
      const realRel = path.relative(realRoot, realTarget)
      if (isOutsideRelative(realRel)) return null
    } catch {
      return null
    }
  }

  return {
    resolvedRoot,
    target,
    rel: rel === '' ? '' : toPosix(rel),
  }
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

function lastGraphemeRemoved(str) {
  if (!str) return ''
  const segs = []
  const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' })
  for (const item of segmenter.segment(str)) segs.push(item.segment)
  segs.pop()
  return segs.join('')
}

function formatByteCount(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace(/\.0$/u, '') + ' KiB'
  return (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/u, '') + ' MiB'
}

export function createFileBrowser(options = {}) {
  const {
    rootCwd: initialRootCwd = '.',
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

  let rootDir = path.resolve(String(initialRootCwd || '.'))
  let currentRel = ''
  let showHidden = false
  let filter = ''
  let filtering = false
  let cursor = 0
  let listScroll = 0
  let previewScroll = 0
  let lastViewportRows = 20
  let hasRendered = false
  let pendingBottom = false
  // The viewport follows the cursor for keyboard navigation; a wheel scroll moves
  // the viewport alone, so the next render must not drag it back to the cursor.
  let followCursor = true
  let stopped = false

  let allEntries = []
  let filteredEntries = []
  let preview = null
  let localError = ''
  let remoteError = ''
  let loadingRemote = false
  let remoteLoadedOnce = false
  let remoteReqSeq = 0
  let remoteDebounceTimer = null

  const touch = () => {
    try { onUpdate() } catch {}
  }

  const clearRemoteDebounce = () => {
    if (remoteDebounceTimer !== null) {
      clearTimeout(remoteDebounceTimer)
      remoteDebounceTimer = null
    }
  }

  const applyFilter = ({ keepName = null } = {}) => {
    const q = filter.trim().toLowerCase()
    const base = allEntries.filter(entry => {
      if (!q) return true
      const hay = (isLocal ? entry.name : entry.relPath).toLowerCase()
      return hay.includes(q)
    })
    filteredEntries = base

    if (filteredEntries.length === 0) {
      cursor = 0
      listScroll = 0
      return
    }
    if (keepName) {
      const idx = filteredEntries.findIndex(e => e.name === keepName || e.relPath === keepName)
      if (idx !== -1) cursor = idx
    }
    cursor = Math.max(0, Math.min(filteredEntries.length - 1, cursor))
    clampListScroll(lastViewportRows)
  }

  const clampListScroll = viewportRows => {
    followCursor = true
    const rows = Math.max(1, viewportRows)
    const len = filteredEntries.length
    if (len === 0) {
      cursor = 0
      listScroll = 0
      return
    }
    cursor = Math.max(0, Math.min(len - 1, cursor))
    if (cursor < listScroll) listScroll = cursor
    if (cursor >= listScroll + rows) listScroll = cursor - rows + 1
    const maxOffset = Math.max(0, len - rows)
    listScroll = Math.max(0, Math.min(maxOffset, listScroll))
  }

  // Free viewport scroll: keep the offset in range without pulling it to the cursor.
  const clampListViewport = viewportRows => {
    const rows = Math.max(1, viewportRows)
    const len = filteredEntries.length
    if (len === 0) {
      listScroll = 0
      return
    }
    const maxOffset = Math.max(0, len - rows)
    listScroll = Math.max(0, Math.min(maxOffset, Math.max(0, listScroll)))
  }

  const clampPreviewScroll = viewportRows => {
    if (!preview || preview.isPlaceholder) {
      previewScroll = 0
      return
    }
    const rows = Math.max(1, viewportRows)
    const maxOffset = Math.max(0, preview.lines.length - rows)
    previewScroll = Math.max(0, Math.min(maxOffset, previewScroll))
  }

  const loadLocalDir = ({ keepName = null } = {}) => {
    localError = ''
    if (!checkLocalDirExists(rootDir)) {
      allEntries = []
      filteredEntries = []
      cursor = 0
      listScroll = 0
      localError = LABELS.dirMissing + cleanText(rootDir)
      return
    }

    const resolved = resolveSafePath(rootDir, currentRel)
    if (!resolved) {
      currentRel = ''
      allEntries = []
      filteredEntries = []
      cursor = 0
      listScroll = 0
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
        const safeName = cleanText(rawName)
        if (!safeName) continue
        const isDir = isEntryDirectory(resolved.target, dirent)
        const childResolved = resolveSafePath(rootDir, currentRel ? path.join(currentRel, rawName) : rawName)
        if (!childResolved) continue
        entries.push({
          rawName,
          name: safeName,
          relPath: cleanText(childResolved.rel),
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
      listScroll = 0
      localError = cleanText(err?.message ?? err) || LABELS.dirReadFailed
    }
  }

  const openLocalPreview = targetRel => {
    const resolved = resolveSafePath(rootDir, targetRel)
    if (!resolved) {
      onNotify?.(LABELS.previewBlocked, 'warn')
      return false
    }

    const relPath = cleanText(resolved.rel)
    const name = cleanText(path.basename(resolved.target))
    const lang = detectLanguage(name)

    try {
      const stat = fs.statSync(resolved.target)
      if (!stat.isFile()) return false
      if (stat.size > MAX_PREVIEW_BYTES) {
        preview = {
          relPath,
          name,
          lang,
          isPlaceholder: true,
          kindLabel: LABELS.tooLarge,
          message: LABELS.fileTooLarge(formatByteCount(stat.size)),
          lines: [],
          truncated: false,
        }
        previewScroll = 0
        pendingBottom = false
        return true
      }

      const buf = fs.readFileSync(resolved.target)
      if (buf.length > MAX_PREVIEW_BYTES) {
        preview = {
          relPath,
          name,
          lang,
          isPlaceholder: true,
          kindLabel: LABELS.tooLarge,
          message: LABELS.fileTooLarge(formatByteCount(buf.length)),
          lines: [],
          truncated: false,
        }
        previewScroll = 0
        pendingBottom = false
        return true
      }

      const probeLen = Math.min(buf.length, BINARY_PROBE_BYTES)
      if (buf.subarray(0, probeLen).includes(0)) {
        preview = {
          relPath,
          name,
          lang,
          isPlaceholder: true,
          kindLabel: LABELS.binary,
          message: LABELS.binaryPreview,
          lines: [],
          truncated: false,
        }
        previewScroll = 0
        pendingBottom = false
        return true
      }

      if (buf.length === 0) {
        preview = {
          relPath,
          name,
          lang,
          isPlaceholder: true,
          kindLabel: LABELS.empty,
          message: LABELS.emptyPreview,
          lines: [],
          truncated: false,
        }
        previewScroll = 0
        pendingBottom = false
        return true
      }

      const text = buf.toString('utf8')
      const rawLines = text.split(/\r?\n/u)
      const truncated = rawLines.length > MAX_PREVIEW_LINES
      const kept = (truncated ? rawLines.slice(0, MAX_PREVIEW_LINES) : rawLines)
        .map(line => cleanText(line))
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
      previewScroll = 0
      pendingBottom = false
      return true
    } catch (err) {
      preview = {
        relPath,
        name,
        lang,
        isPlaceholder: true,
        kindLabel: LABELS.readFailed,
        message: LABELS.readFailedPrefix + (cleanText(err?.message ?? err) || LABELS.unknownError),
        lines: [],
        truncated: false,
      }
      previewScroll = 0
      pendingBottom = false
      return true
    }
  }

  const fetchRemote = async () => {
    clearRemoteDebounce()
    if (stopped || typeof rpc !== 'function') {
      allEntries = []
      filteredEntries = []
      loadingRemote = false
      if (!stopped && typeof rpc !== 'function') remoteError = LABELS.rpcUnavailable
      return []
    }
    const reqId = ++remoteReqSeq
    loadingRemote = true
    remoteError = ''
    try {
      const res = await rpc('fileReferences/list', { agentId: sessionId, query: filter })
      if (stopped || reqId !== remoteReqSeq) return filteredEntries
      const rawList = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : [])
      const mapped = []
      for (const item of rawList) {
        if (!item || typeof item.path !== 'string') continue
        const safePath = cleanText(toPosix(item.path)).replace(/^\/+/u, '')
        if (!safePath) continue
        const isDir = item.kind === 'directory' || item.kind === 'directory-self'
        mapped.push({
          rawName: safePath,
          name: cleanText(path.posix.basename(safePath.replace(/\/+$/u, ''))) || safePath,
          relPath: safePath.replace(/\/+$/u, ''),
          isDir,
        })
      }
      allEntries = mapped
      remoteLoadedOnce = true
      loadingRemote = false
      applyFilter()
      touch()
      return filteredEntries
    } catch (err) {
      if (stopped || reqId !== remoteReqSeq) return []
      loadingRemote = false
      remoteError = cleanText(err?.message ?? err) || LABELS.remoteListFailed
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
    listScroll = 0
    previewScroll = 0
    pendingBottom = false
    if (!isLocal) {
      void fetchRemote()
      return
    }
    if (startPath) {
      const resolved = resolveSafePath(rootDir, startPath)
      if (resolved && fs.existsSync(resolved.target)) {
        try {
          const st = fs.statSync(resolved.target)
          if (st.isDirectory()) {
            currentRel = resolved.rel
          } else if (st.isFile()) {
            const dirRel = toPosix(path.dirname(resolved.rel))
            currentRel = dirRel === '.' ? '' : dirRel
            const fileName = cleanText(path.basename(resolved.rel))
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
    pendingBottom = false
    cursor = Math.max(0, Math.min(filteredEntries.length - 1, cursor + delta))
    clampListScroll(lastViewportRows)
  }

  const movePreviewScroll = delta => {
    if (!preview || preview.isPlaceholder) return
    pendingBottom = false
    previewScroll += delta
    clampPreviewScroll(lastViewportRows)
  }

  const handleFilterKey = (norm, raw) => {
    if (norm === '\u001b' || norm === 'Esc' || norm === 'esc' || norm === 'Escape' || norm === 'escape') {
      filtering = false
      filter = ''
      cursor = 0
      listScroll = 0
      if (isLocal) applyFilter()
      else void fetchRemote()
      touch()
      return true
    }
    if (norm === '\r' || norm === '\n' || norm === 'Enter' || norm === 'enter') {
      filtering = false
      if (!isLocal) void fetchRemote()
      touch()
      return true
    }
    if (norm === '\u007f' || norm === '\b' || norm === 'Backspace' || norm === 'backspace') {
      if (filter.length > 0) {
        filter = lastGraphemeRemoved(filter)
        cursor = 0
        listScroll = 0
        if (isLocal) applyFilter()
        else {
          applyFilter()
          scheduleRemoteFetch()
        }
        touch()
      }
      return true
    }
    if (norm === '\u001b[A' || norm === 'up' || norm === 'Up') {
      moveListCursor(-1)
      touch()
      return true
    }
    if (norm === '\u001b[B' || norm === 'down' || norm === 'Down') {
      moveListCursor(1)
      touch()
      return true
    }
    if (norm === '\u001b[5~' || norm === 'PgUp' || norm === 'pgup') {
      moveListCursor(-Math.max(1, lastViewportRows - 1))
      touch()
      return true
    }
    if (norm === '\u001b[6~' || norm === 'PgDn' || norm === 'pgdn') {
      moveListCursor(Math.max(1, lastViewportRows - 1))
      touch()
      return true
    }

    const candidate = typeof raw === 'string' && raw.length > 0 ? raw : norm
    if (typeof candidate === 'string' && candidate.length > 0 && !candidate.includes('\x1b')) {
      const clean = cleanText(candidate)
      if (clean.length > 0 && clean.charCodeAt(0) >= 0x20 && clean.charCodeAt(0) !== 0x7f) {
        filter += clean
        cursor = 0
        listScroll = 0
        if (isLocal) applyFilter()
        else {
          applyFilter()
          scheduleRemoteFetch()
        }
        touch()
        return true
      }
    }
    return false
  }

  const handleKey = (normKey, rawKey) => {
    const rawStr = typeof rawKey === 'string' ? rawKey : ''
    const normInput = typeof normKey === 'string' && normKey.length > 0 ? normKey : rawStr
    const norm = normInput.startsWith('\x1b') ? normalizeKey(normInput) : normInput
    if (!norm && !rawStr) return false

    if (filtering) {
      return handleFilterKey(norm, rawStr || norm)
    }

    // Navigation: down
    if (norm === 'j' || norm === '\u001b[B' || norm === 'down' || norm === 'Down') {
      if (preview) movePreviewScroll(1)
      else moveListCursor(1)
      touch()
      return true
    }

    // Navigation: up
    if (norm === 'k' || norm === '\u001b[A' || norm === 'up' || norm === 'Up') {
      if (preview) movePreviewScroll(-1)
      else moveListCursor(-1)
      touch()
      return true
    }

    // Navigation: page down
    if (norm === '\u001b[6~' || norm === 'PgDn' || norm === 'pgdn') {
      const step = Math.max(1, lastViewportRows - 1)
      if (preview) movePreviewScroll(step)
      else moveListCursor(step)
      touch()
      return true
    }

    // Navigation: page up
    if (norm === '\u001b[5~' || norm === 'PgUp' || norm === 'pgup') {
      const step = Math.max(1, lastViewportRows - 1)
      if (preview) movePreviewScroll(-step)
      else moveListCursor(-step)
      touch()
      return true
    }

    // Navigation: top
    if (norm === 'g' || norm === '\u001b[H' || norm === 'home' || norm === 'Home') {
      pendingBottom = false
      if (preview) {
        previewScroll = 0
      } else {
        cursor = 0
        listScroll = 0
      }
      touch()
      return true
    }

    // Navigation: bottom
    if (norm === 'G' || norm === '\u001b[F' || norm === 'end' || norm === 'End') {
      if (preview) {
        if (!hasRendered) pendingBottom = true
        if (!preview.isPlaceholder) {
          previewScroll = Math.max(0, preview.lines.length - lastViewportRows)
        }
      } else if (filteredEntries.length > 0) {
        if (!hasRendered) pendingBottom = true
        cursor = filteredEntries.length - 1
        clampListScroll(lastViewportRows)
      }
      touch()
      return true
    }

    // Start inline filter
    if (norm === '/' && !preview) {
      filtering = true
      touch()
      return true
    }

    // Enter / l: drill into dir or open file preview (local); notify read refusal (remote)
    if (norm === '\r' || norm === '\n' || norm === 'Enter' || norm === 'enter' || norm === 'l') {
      const item = selectedItem()
      if (!isLocal) {
        if (item) onNotify?.(LABELS.remoteReadDenied, 'warn')
        return true
      }
      if (preview) return true
      if (!item) return true
      if (item.isDir) {
        const nextResolved = resolveSafePath(rootDir, item.relPath)
        if (!nextResolved) {
          onNotify?.(LABELS.enterBlocked, 'warn')
          return true
        }
        currentRel = nextResolved.rel
        filter = ''
        cursor = 0
        listScroll = 0
        pendingBottom = false
        loadLocalDir()
        touch()
        return true
      }
      openLocalPreview(item.relPath)
      touch()
      return true
    }

    // Backspace / h: exit preview or go up one dir up to rootCwd
    if (norm === '\u007f' || norm === '\b' || norm === 'Backspace' || norm === 'backspace' || norm === 'h') {
      if (preview) {
        preview = null
        previewScroll = 0
        pendingBottom = false
        touch()
        return true
      }
      if (isLocal && currentRel) {
        const exitedDirName = path.posix.basename(currentRel)
        const parentPosix = path.posix.dirname(currentRel)
        currentRel = parentPosix === '.' ? '' : parentPosix
        filter = ''
        cursor = 0
        listScroll = 0
        pendingBottom = false
        loadLocalDir({ keepName: exitedDirName })
        touch()
      }
      return true
    }

    // Insert @mention
    if (norm === 'i') {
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

    // Copy relative path
    if (norm === 'y') {
      const target = currentRelTarget()
      if (target) onCopy?.(target.relPath)
      return true
    }

    // Promote to split
    if (norm === 's') {
      onPromoteSplit?.()
      return true
    }

    // Toggle hidden files
    if (norm === '.') {
      showHidden = !showHidden
      if (isLocal) {
        const keepName = filteredEntries[cursor]?.name ?? null
        loadLocalDir({ keepName })
      }
      touch()
      return true
    }

    // Refresh listing
    if (norm === 'r') {
      void refresh()
      return true
    }

    // Esc / q: close preview -> close browser
    if (norm === '\u001b' || norm === 'Esc' || norm === 'esc' || norm === 'Escape' || norm === 'escape' || norm === 'q') {
      if (preview) {
        preview = null
        previewScroll = 0
        pendingBottom = false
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
    const safeWidth = Math.max(1, Math.floor(Number(width) || 80))
    const safeHeight = Math.max(4, Math.floor(Number(height) || 24))
    const viewportRows = Math.max(1, safeHeight - 3)
    lastViewportRows = viewportRows
    hasRendered = true

    const C = palette && palette.reset ? palette : null
    const reset = C?.reset ?? ''
    const headCol = C ? (focused ? (C.heading || C.accent || C.bold || '') : (C.systemMuted || C.dim || '')) : ''
    const mutedCol = C ? (C.systemMuted || C.dim || '') : ''
    const dirCol = C ? (C.accent || C.user || C.bold || '') : ''
    const fileCol = C ? (C.assistantText || C.assistant || '') : ''
    const selCol = C ? ((C.selectionBg || C.status || '') + (C.selectionFg || '')) : ''
    const warnCol = C ? (C.warning || C.error || '') : ''
    const gutterCol = C ? (C.codeGutter || C.systemMuted || C.dim || '') : ''
    const matchCol = C ? (C.warning || C.accent || C.bold || '') : ''

    const title = getTitle()
    const subtitle = getSubtitle()
    const lines = []

    // Line 0: Header
    let headerPlain
    if (!isLocal) {
      headerPlain = safeWidth < 34 ? LABELS.titleRemoteNarrow : title
    } else if (preview) {
      const posLabel = preview.isPlaceholder
        ? ''
        : ` (${Math.min(preview.lines.length, previewScroll + 1)}/${preview.lines.length})`
      headerPlain = title + posLabel
    } else {
      headerPlain = title + (filteredEntries.length > 0 ? ` (${cursor + 1}/${filteredEntries.length})` : '')
    }
    const clippedHeader = clipTo(cleanText(headerPlain), safeWidth, { ellipsis: '…' })
    lines.push(headCol ? headCol + clippedHeader + reset : clippedHeader)

    // Line 1: Filter bar or subtitle / divider
    if (filtering || filter) {
      const filterText = '/ ' + cleanText(filter) + (filtering ? '▏' : '') + `  (${filteredEntries.length})`
      const clippedFilter = clipTo(filterText, safeWidth, { ellipsis: '…' })
      lines.push(mutedCol ? mutedCol + clippedFilter + reset : clippedFilter)
    } else {
      const clippedSub = clipTo(cleanText(subtitle), safeWidth, { ellipsis: '…' })
      lines.push(mutedCol ? mutedCol + clippedSub + reset : clippedSub)
    }

    // Body lines
    let activeScroll = 0
    if (preview) {
      if (preview.isPlaceholder) {
        previewScroll = 0
        pendingBottom = false
        const msg = clipTo('  ' + cleanText(preview.message), safeWidth, { ellipsis: '…' })
        lines.push(warnCol ? warnCol + msg + reset : msg)
      } else {
        const total = preview.lines.length
        if (pendingBottom) {
          previewScroll = Math.max(0, total - viewportRows)
          pendingBottom = false
        }
        clampPreviewScroll(viewportRows)
        activeScroll = previewScroll

        const codeEnd = Math.min(total, previewScroll + viewportRows)
        const numWidth = Math.max(2, String(preview.truncated ? MAX_PREVIEW_LINES : total).length)
        let hlState = null
        const hlEnabled = Boolean(C && C.reset && preview.lang)
        const renderedSlice = []

        for (let i = 0; i < codeEnd; i += 1) {
          const isTruncRow = preview.truncated && i === total - 1
          if (isTruncRow) {
            if (i >= previewScroll) {
              const notice = clipTo('  ' + preview.lines[i], safeWidth, { ellipsis: '…' })
              renderedSlice.push(warnCol ? warnCol + notice + reset : notice)
            }
            continue
          }
          const hl = highlightCodeLine(preview.lines[i], preview.lang, C, {
            enabled: hlEnabled,
            state: hlState,
          })
          hlState = hl.state
          if (i >= previewScroll) {
            const gutterText = String(i + 1).padStart(numWidth, ' ') + '│ '
            const styledGutter = gutterCol ? gutterCol + gutterText + reset : gutterText
            const fullLine = styledGutter + hl.line + (hlEnabled ? reset : '')
            renderedSlice.push(clipTo(fullLine, safeWidth, { ellipsis: '…' }))
          }
        }
        for (const row of renderedSlice) lines.push(row)
      }
    } else {
      if (pendingBottom && filteredEntries.length > 0) {
        cursor = filteredEntries.length - 1
        listScroll = Math.max(0, filteredEntries.length - viewportRows)
        pendingBottom = false
      }
      if (followCursor) clampListScroll(viewportRows)
      else clampListViewport(viewportRows)
      activeScroll = listScroll

      if (filteredEntries.length === 0) {
        let emptyText = '  ' + LABELS.emptyDir
        if (!isLocal && loadingRemote) emptyText = '  ' + LABELS.remoteLoading
        else if (!isLocal && remoteError) emptyText = '  ' + LABELS.remoteLoadFailed + remoteError
        else if (isLocal && localError) emptyText = '  ' + localError
        else if (filter) emptyText = '  ' + LABELS.noMatch
        const clippedEmpty = clipTo(cleanText(emptyText), safeWidth, { ellipsis: '…' })
        lines.push(mutedCol ? mutedCol + clippedEmpty + reset : clippedEmpty)
      } else {
        const end = Math.min(filteredEntries.length, listScroll + viewportRows)
        const query = filter.trim()
        for (let i = listScroll; i < end; i += 1) {
          const entry = filteredEntries[i]
          const isSelected = i === cursor
          const marker = isSelected ? (focused ? '▸ ' : '› ') : '  '
          const label = (isLocal ? entry.name : entry.relPath) + (entry.isDir ? '/' : '')
          const plainRow = clipTo(marker + cleanText(label), safeWidth, { ellipsis: '…' })

          if (isSelected && selCol) {
            const padded = padTo(plainRow, safeWidth)
            lines.push(selCol + padded + reset)
          } else {
            let styledLabel = clipTo(cleanText(label), Math.max(1, safeWidth - visibleWidth(marker)), { ellipsis: '…' })
            const baseCol = entry.isDir ? dirCol : fileCol
            if (baseCol) styledLabel = baseCol + styledLabel + reset
            if (query && matchCol) {
              styledLabel = highlightAnsi(styledLabel, query, { highlight: matchCol, reset: reset || '\x1b[0m' })
            }
            lines.push(clipTo(marker + styledLabel, safeWidth))
          }
        }
      }
    }

    // Footer hint line
    const hintPlain = !isLocal
      ? LABELS.hintRemote
      : preview
        ? LABELS.hintPreview
        : LABELS.hintList
    const clippedHint = clipTo(hintPlain, safeWidth, { ellipsis: '…' })
    lines.push(mutedCol ? mutedCol + clippedHint + reset : clippedHint)

    return {
      lines,
      scroll: activeScroll,
      title,
      subtitle,
    }
  }

  const setRootCwd = nextCwd => {
    rootDir = path.resolve(String(nextCwd || '.'))
    filter = ''
    filtering = false
    initLocation('')
    touch()
  }

  const stop = () => {
    stopped = true
    clearRemoteDebounce()
  }

  const start = () => {
    const wasStopped = stopped
    stopped = false
    if (!isLocal && (wasStopped || !remoteLoadedOnce)) {
      void fetchRemote()
    }
  }

  return {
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
      return preview ? previewScroll : listScroll
    },
    set scroll(value) {
      const n = Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0
      pendingBottom = false
      if (preview) {
        previewScroll = n
        clampPreviewScroll(lastViewportRows)
      } else {
        // A wheel scroll moves the viewport, not the cursor: bound the offset and
        // leave the cursor where it was.
        followCursor = false
        listScroll = n
        clampListViewport(lastViewportRows)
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
    start,
    stop,
  }
}
