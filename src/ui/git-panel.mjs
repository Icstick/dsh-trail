// Read-only Git status, commit log, and diff preview panel.
// Strictly read-only: only executes read-only git subcommands via execFile
// (no shell interpolation), guards untracked previews via panel-base,
// and implements the shared non-session Pane seam directly.
import { execFile } from 'node:child_process'
import { renderDiffBlock } from './diff.mjs'
import { formatFileMention } from './file-reference.mjs'
import { clipFlat, visibleWidth } from './width.mjs'
import {
  MAX_PANEL_FILE_BYTES,
  MAX_PANEL_PREVIEW_LINES,
  cleanPanelLine,
  cleanPanelMultiline,
  toPosixPath,
  foldPathCase,
  resolveSafePanelPath,
  readSafeTextFile,
  normalizePanelKey,
  popLastGrapheme,
  extractPrintableFilterInput,
  createScrollViewport,
  createPanelFrame,
} from './panel-base.mjs'
import { defineLabels } from '../i18n.mjs'

// Titles, section labels and hints for the read-only Git status, log and diff panel.
const LABELS = defineLabels('gitPanel', {
  titleRemote: 'Git · 远端（只读不可用）',
  titleNotRepo: 'Git · 非仓库',
  commitsSummary: n => '提交 · ' + n + ' 条',
  statusSummary: (staged, unstaged, untracked) =>
    '状态 · 暂存 ' + staged + ' · 未暂存 ' + unstaged + ' · 未跟踪 ' + untracked,
  statusFailed: 'git status 失败',
  pathOutside: '路径越界，拒绝读取',
  readFileFailed: '无法读取文件',
  readFileError: '读取文件失败',
  notRegularFile: '非普通文件，无法预览 diff',
  fileTooLarge: '文件超过 512 KiB，跳过预览',
  binaryFile: '二进制文件，无法预览 diff',
  diffFailed: '获取 diff 失败',
  commitDetailFailed: '获取提交详情失败',
  badHash: '无效提交哈希',
  copied: v => '已复制: ' + v,
  copyTooLong: '复制失败：内容超出剪贴板上限',
  copyUnavailable: '复制失败：剪贴板不可用',
  remoteOnlyLocal: 'Git 面板仅支持本机回环工作区',
  remoteHint: '远端工作区不会执行本地 git 命令 · Esc/q 关闭',
  tabStatus: '状态',
  tabCommits: '提交',
  notRepoTag: '非 Git 仓库',
  notRepoBody: '当前目录不是 Git 仓库',
  truncTag: '前2000行',
  loadingDiff: '正在加载 diff…',
  noTextDiff: '(无文本差异)',
  truncatedNotice: n => '… 已截断（仅显示前 ' + n + ' 行）',
  loadingStatus: '正在读取 Git 状态…',
  cleanWorkspace: '工作区干净（无变更）',
  loadingCommits: '正在读取提交记录…',
  noCommits: '暂无提交记录',
  noMatch: '无匹配项（Esc 清除筛选）',
  hintDiff: 'j/k 滚动 · PgUp/PgDn 翻页 · Backspace/h 返回 · i 插入@ · y 复制 · q 关闭',
  hintList: 'Tab 切页 · j/k 移动 · Enter Diff · / 筛选 · i 插入@ · y 复制 · r 刷新 · s 分屏',
  noDiffForPath: p => '该文件暂无未提交变更: ' + p,
})

const READ_ONLY_GIT_SUBCOMMANDS = new Set(['status', 'log', 'diff', 'show'])
const GIT_TIMEOUT_MS = 3000
const GIT_MAX_BUFFER = 2 * 1024 * 1024
const MAX_DIFF_LINES = MAX_PANEL_PREVIEW_LINES
const MAX_UNTRACKED_BYTES = MAX_PANEL_FILE_BYTES
const COMMIT_HASH_RE = /^[0-9a-fA-F]{4,64}$/u

let nextGitPaneSeq = 0

/** Decode C-style git quoted paths (e.g. `"a\\tb"` or octal UTF-8 escapes) before sanitizing. */
function decodeGitPath(raw) {
  const str = String(raw ?? '')
  if (!(str.length >= 2 && str.startsWith('"') && str.endsWith('"'))) {
    return cleanPanelLine(str)
  }
  const inner = str.slice(1, -1)
  const bytes = []
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (ch !== '\\' || i + 1 >= inner.length) {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b)
      continue
    }
    const next = inner[i + 1]
    if (next >= '0' && next <= '7') {
      const oct = inner.slice(i + 1, i + 4).match(/^[0-7]{1,3}/u)?.[0]
      if (oct) {
        bytes.push(Number.parseInt(oct, 8) & 0xff)
        i += oct.length
        continue
      }
    }
    const escMap = { a: 0x07, b: 0x08, t: 0x09, n: 0x0a, v: 0x0b, f: 0x0c, r: 0x0d, '"': 0x22, '\\': 0x5c }
    if (Object.hasOwn(escMap, next)) {
      bytes.push(escMap[next])
    } else {
      for (const b of Buffer.from(next, 'utf8')) bytes.push(b)
    }
    i += 1
  }
  return cleanPanelLine(Buffer.from(bytes).toString('utf8'))
}

function defaultRunGit(args, { cwd = '.' } = {}) {
  if (!Array.isArray(args) || args.length === 0) {
    return Promise.reject(new Error('git args must be a non-empty array'))
  }
  const subcommand = String(args[0] ?? '')
  if (!READ_ONLY_GIT_SUBCOMMANDS.has(subcommand)) {
    return Promise.reject(new Error(`Blocked non-read-only git subcommand: ${subcommand}`))
  }
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          if (error.stdout === undefined) error.stdout = stdout
          if (error.stderr === undefined) error.stderr = stderr
          reject(error)
          return
        }
        resolve(String(stdout ?? ''))
      },
    )
  })
}

/**
 * Parse `git status --porcelain=v2 --branch` output into branch metadata and
 * Staged / Unstaged / Untracked groups. Ignored (`!`) lines are skipped, and
 * unmerged (`u`) lines are placed into `unstaged` with `unmerged: true`.
 */
export function parsePorcelainV2(stdout) {
  const branch = { head: '', oid: '', upstream: '', ahead: 0, behind: 0 }
  const staged = []
  const unstaged = []
  const untracked = []

  const text = String(stdout ?? '')
  if (!text) return { branch, staged, unstaged, untracked }

  const lines = text.split(/\r?\n/u)
  for (const line of lines) {
    if (!line) continue
    if (line.startsWith('# branch.oid ')) {
      branch.oid = cleanPanelLine(line.slice('# branch.oid '.length).trim())
      continue
    }
    if (line.startsWith('# branch.head ')) {
      branch.head = cleanPanelLine(line.slice('# branch.head '.length).trim())
      continue
    }
    if (line.startsWith('# branch.upstream ')) {
      branch.upstream = cleanPanelLine(line.slice('# branch.upstream '.length).trim())
      continue
    }
    if (line.startsWith('# branch.ab ')) {
      const m = /^# branch\.ab \+(\d+) -(\d+)/u.exec(line)
      if (m) {
        branch.ahead = Number(m[1]) || 0
        branch.behind = Number(m[2]) || 0
      }
      continue
    }
    if (line.startsWith('! ') || line.startsWith('#')) continue

    if (line.startsWith('? ')) {
      const entryPath = decodeGitPath(line.slice(2))
      if (entryPath) {
        untracked.push({
          path: entryPath,
          origPath: null,
          code: '?',
          xy: '??',
          section: 'untracked',
          unmerged: false,
        })
      }
      continue
    }

    if (line.startsWith('1 ')) {
      const m = /^1 (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/u.exec(line)
      if (!m) continue
      const x = m[1]
      const y = m[2]
      const xy = x + y
      const entryPath = decodeGitPath(m[3])
      if (!entryPath) continue
      if (x !== '.') {
        staged.push({
          path: entryPath,
          origPath: null,
          code: x,
          xy,
          section: 'staged',
          unmerged: false,
        })
      }
      if (y !== '.') {
        unstaged.push({
          path: entryPath,
          origPath: null,
          code: y,
          xy,
          section: 'unstaged',
          unmerged: false,
        })
      }
      continue
    }

    if (line.startsWith('2 ')) {
      const m = /^2 (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ (\S+) (.+)$/u.exec(line)
      if (!m) continue
      const x = m[1]
      const y = m[2]
      const xy = x + y
      const score = cleanPanelLine(m[3])
      const pathPart = m[4]
      const tabIdx = pathPart.indexOf('\t')
      const newPath = decodeGitPath(tabIdx >= 0 ? pathPart.slice(0, tabIdx) : pathPart)
      const origPath = tabIdx >= 0 ? decodeGitPath(pathPart.slice(tabIdx + 1)) : null
      if (!newPath) continue
      if (x !== '.') {
        staged.push({
          path: newPath,
          origPath,
          code: x,
          xy,
          score,
          section: 'staged',
          unmerged: false,
        })
      }
      if (y !== '.') {
        unstaged.push({
          path: newPath,
          origPath,
          code: y,
          xy,
          score,
          section: 'unstaged',
          unmerged: false,
        })
      }
      continue
    }

    if (line.startsWith('u ')) {
      const m = /^u (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/u.exec(line)
      if (!m) continue
      const xy = m[1] + m[2]
      const entryPath = decodeGitPath(m[3])
      if (!entryPath) continue
      unstaged.push({
        path: entryPath,
        origPath: null,
        code: 'U',
        xy,
        section: 'unstaged',
        unmerged: true,
      })
    }
  }

  return { branch, staged, unstaged, untracked }
}

/**
 * Parse `git log -n 20 --pretty=format:%h%x1f%cr%x1f%an%x1f%s` output.
 * Splits on `\x1f` before stripping control sequences so separators survive.
 */
export function parseGitLog(stdout) {
  const text = String(stdout ?? '')
  if (!text) return []

  const commits = []
  for (const line of text.split(/\r?\n/u)) {
    if (!line) continue
    const parts = line.split('\x1f')
    if (parts.length < 2) continue
    const hash = cleanPanelLine(parts[0]).trim()
    if (!hash) continue
    const relTime = cleanPanelLine(parts[1] ?? '').trim()
    const author = cleanPanelLine(parts[2] ?? '').trim()
    const subject = cleanPanelLine(parts.slice(3).join(' ')).trim()
    commits.push({ hash, relTime, author, subject })
  }
  return commits
}

function formatErrorMessage(err) {
  const detail = String(err?.stderr || err?.message || err || '')
  return cleanPanelLine(detail).replace(/\s+/gu, ' ').trim()
}

function isNotGitRepoError(err) {
  const msg = formatErrorMessage(err).toLowerCase()
  return msg.includes('not a git repository')
}

function isEmptyHistoryError(err) {
  const msg = formatErrorMessage(err).toLowerCase()
  return msg.includes('does not have any commits yet')
}

function capDiffLines(lines) {
  if (lines.length <= MAX_DIFF_LINES) {
    return { rawLines: lines, truncated: false }
  }
  return { rawLines: lines.slice(0, MAX_DIFF_LINES), truncated: true }
}

/**
 * Create a read-only Git panel controller + renderer conforming to the shared
 * non-session Pane seam.
 */
export function createGitPanel(options = {}) {
  const paneId = String(options?.id ?? `git-${++nextGitPaneSeq}`)
  let cwd = String(options?.cwd ?? '.')
  const isLocal = options?.isLocal !== false
  const injectedRunGit = typeof options?.runGit === 'function' ? options.runGit : defaultRunGit
  const onUpdate = typeof options?.onUpdate === 'function' ? options.onUpdate : () => {}
  const onInsertMention = typeof options?.onInsertMention === 'function' ? options.onInsertMention : null
  const onCopy = typeof options?.onCopy === 'function' ? options.onCopy : null
  const onPromoteSplit = typeof options?.onPromoteSplit === 'function' ? options.onPromoteSplit : null
  const onClose = typeof options?.onClose === 'function' ? options.onClose : null
  const onNotify = typeof options?.onNotify === 'function' ? options.onNotify : null

  let tab = 'status' // 'status' | 'commits'
  let mode = 'list'  // 'list' | 'diff'
  let loading = false
  let notGitRepo = false
  let error = ''
  let branch = { head: '', oid: '', upstream: '', ahead: 0, behind: 0 }
  let staged = []
  let unstaged = []
  let untracked = []
  let commits = []
  let statusCursor = 0
  let commitsCursor = 0
  let filter = ''
  let filtering = false
  let diff = null
  let started = false
  let stopped = false
  let refreshEpoch = 0
  let diffEpoch = 0
  let activeRefreshPromise = null
  let hasLoadedOnce = false
  let pane = null

  const listViewport = createScrollViewport(16)
  const diffViewport = createScrollViewport(16)
  const extra = { connected: true, running: false, note: '' }

  const notifyUpdate = () => {
    if (stopped || !pane) return
    onUpdate(pane)
  }

  const emitNotice = (msg, level = 'info') => {
    if (stopped) return
    const text = String(msg ?? '')
    extra.note = text
    onNotify?.(text, level)
    notifyUpdate()
  }

  const execGit = async args => {
    if (!isLocal) {
      throw new Error('Git panel is unavailable in remote mode')
    }
    if (!Array.isArray(args) || !READ_ONLY_GIT_SUBCOMMANDS.has(String(args[0] ?? ''))) {
      throw new Error('Blocked non-read-only git command')
    }
    const res = await injectedRunGit(args, { cwd })
    return typeof res === 'string' ? res : String(res?.stdout ?? '')
  }

  const matchStatusEntry = (entry, q) => {
    if (!q) return true
    if (entry.path.toLowerCase().includes(q)) return true
    return Boolean(entry.origPath && entry.origPath.toLowerCase().includes(q))
  }

  const filteredStatusGroups = () => {
    const q = filter.trim().toLowerCase()
    if (!q) {
      return {
        staged,
        unstaged,
        untracked,
        all: [...staged, ...unstaged, ...untracked],
      }
    }
    const fStaged = staged.filter(e => matchStatusEntry(e, q))
    const fUnstaged = unstaged.filter(e => matchStatusEntry(e, q))
    const fUntracked = untracked.filter(e => matchStatusEntry(e, q))
    return {
      staged: fStaged,
      unstaged: fUnstaged,
      untracked: fUntracked,
      all: [...fStaged, ...fUnstaged, ...fUntracked],
    }
  }

  const statusEntries = () => filteredStatusGroups().all

  const filteredCommits = () => {
    const q = filter.trim().toLowerCase()
    if (!q) return commits
    return commits.filter(c =>
      String(c.hash ?? '').toLowerCase().includes(q)
      || String(c.subject ?? '').toLowerCase().includes(q)
      || String(c.author ?? '').toLowerCase().includes(q)
    )
  }

  const totalListRows = () => {
    if (tab === 'commits') return filteredCommits().length
    const groups = filteredStatusGroups()
    return groups.all.length
      + (groups.staged.length > 0 ? 1 : 0)
      + (groups.unstaged.length > 0 ? 1 : 0)
      + (groups.untracked.length > 0 ? 1 : 0)
  }

  const totalDiffRows = () => (diff?.rawLines?.length ? diff.rawLines.length + (diff.truncated ? 1 : 0) : 0)

  const clampCursors = () => {
    const statusLen = statusEntries().length
    statusCursor = statusLen === 0 ? 0 : Math.max(0, Math.min(statusLen - 1, statusCursor))
    const commitsLen = filteredCommits().length
    commitsCursor = commitsLen === 0 ? 0 : Math.max(0, Math.min(commitsLen - 1, commitsCursor))
  }

  const branchSummary = () => {
    if (!branch.head) return branch.oid ? branch.oid.slice(0, 7) : ''
    const parts = [branch.head]
    if (branch.ahead > 0) parts.push(`↑${branch.ahead}`)
    if (branch.behind > 0) parts.push(`↓${branch.behind}`)
    return parts.join(' ')
  }

  const currentTitle = () => {
    if (!isLocal) return LABELS.titleRemote
    if (notGitRepo) return LABELS.titleNotRepo
    const b = branchSummary()
    return b ? `Git · ${b}` : 'Git'
  }

  const currentSubtitle = () => {
    if (!isLocal) return cleanPanelLine(cwd)
    if (notGitRepo) return cleanPanelLine(cwd)
    if (mode === 'diff' && diff) {
      return `Diff · ${diff.title}`
    }
    if (tab === 'commits') {
      return LABELS.commitsSummary(filteredCommits().length)
    }
    const groups = filteredStatusGroups()
    return LABELS.statusSummary(groups.staged.length, groups.unstaged.length, groups.untracked.length)
  }

  const refresh = () => {
    if (stopped) return Promise.resolve()
    if (!isLocal) {
      notifyUpdate()
      return Promise.resolve()
    }
    const myEpoch = ++refreshEpoch
    loading = true
    const task = (async () => {
      try {
        const [statusRes, logRes] = await Promise.allSettled([
          execGit(['status', '--porcelain=v2', '--branch']),
          execGit(['log', '-n', '20', '--pretty=format:%h%x1f%cr%x1f%an%x1f%s']),
        ])
        if (stopped || myEpoch !== refreshEpoch) return

        loading = false
        hasLoadedOnce = true
        if (statusRes.status === 'rejected') {
          notGitRepo = isNotGitRepoError(statusRes.reason)
          error = notGitRepo ? '' : (formatErrorMessage(statusRes.reason) || LABELS.statusFailed)
          branch = { head: '', oid: '', upstream: '', ahead: 0, behind: 0 }
          staged = []
          unstaged = []
          untracked = []
          commits = []
          clampCursors()
          notifyUpdate()
          return
        }

        notGitRepo = false
        error = ''
        const parsedStatus = parsePorcelainV2(statusRes.value)
        branch = parsedStatus.branch
        staged = parsedStatus.staged
        unstaged = parsedStatus.unstaged
        untracked = parsedStatus.untracked

        if (logRes.status === 'fulfilled') {
          commits = parseGitLog(logRes.value)
        } else if (isEmptyHistoryError(logRes.reason)) {
          commits = []
        } else {
          commits = []
        }
        clampCursors()
        notifyUpdate()
      } finally {
        if (activeRefreshPromise === task) activeRefreshPromise = null
      }
    })()
    activeRefreshPromise = task
    return task
  }

  const loadUntrackedDiff = entry => {
    const safePath = cleanPanelLine(entry.path)
    const makeDiffError = errMsg => ({
      title: safePath,
      sourceType: 'untracked',
      copyValue: safePath,
      rawLines: [],
      truncated: false,
      error: errMsg,
    })

    const resolved = resolveSafePanelPath(cwd, entry.path)
    if (!resolved) return makeDiffError(LABELS.pathOutside)

    const fileRes = readSafeTextFile(resolved.target, { maxBytes: MAX_UNTRACKED_BYTES })
    if (!fileRes.ok) {
      if (fileRes.reason === 'not-file') return makeDiffError(LABELS.notRegularFile)
      if (fileRes.reason === 'too-large') return makeDiffError(LABELS.fileTooLarge)
      if (fileRes.reason === 'binary') return makeDiffError(LABELS.binaryFile)
      if (fileRes.reason === 'stat-error') {
        return makeDiffError(formatErrorMessage(fileRes.error) || LABELS.readFileFailed)
      }
      return makeDiffError(formatErrorMessage(fileRes.error) || LABELS.readFileError)
    }

    const cleanText = cleanPanelMultiline(fileRes.text).replace(/\r\n?/gu, '\n')
    const rawFileLines = cleanText.length === 0 ? [] : cleanText.split('\n')
    if (rawFileLines.length > 0 && rawFileLines[rawFileLines.length - 1] === '') {
      rawFileLines.pop()
    }
    const diffLines = rawFileLines.length === 0
      ? ['--- /dev/null', `+++ b/${safePath}`, '@@ -0,0 +0,0 @@']
      : [
          '--- /dev/null',
          `+++ b/${safePath}`,
          `@@ -0,0 +1,${rawFileLines.length} @@`,
          ...rawFileLines.map(line => '+' + line),
        ]
    const capped = capDiffLines(diffLines)
    return {
      title: safePath,
      sourceType: 'untracked',
      copyValue: safePath,
      rawLines: capped.rawLines,
      truncated: capped.truncated,
      error: '',
    }
  }

  const openDiff = async () => {
    if (stopped || !isLocal || notGitRepo) return
    const myEpoch = ++diffEpoch
    diffViewport.reset()

    if (tab === 'status') {
      const entry = statusEntries()[statusCursor]
      if (!entry) return
      mode = 'diff'
      if (entry.section === 'untracked') {
        diff = loadUntrackedDiff(entry)
        notifyUpdate()
        return
      }
      const safePath = cleanPanelLine(entry.path)
      diff = {
        title: safePath,
        sourceType: entry.section,
        copyValue: safePath,
        rawLines: [],
        truncated: false,
        error: '',
        loading: true,
      }
      notifyUpdate()
      try {
        const args = entry.section === 'staged'
          ? ['diff', '--cached', '--', entry.path]
          : ['diff', '--', entry.path]
        const out = await execGit(args)
        if (stopped || myEpoch !== diffEpoch) return
        const normalized = cleanPanelMultiline(out).replace(/\r\n?/gu, '\n')
        const lines = normalized.length === 0 ? [] : normalized.split('\n')
        if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
        const capped = capDiffLines(lines)
        diff = {
          title: safePath,
          sourceType: entry.section,
          copyValue: safePath,
          rawLines: capped.rawLines,
          truncated: capped.truncated,
          error: '',
        }
      } catch (err) {
        if (stopped || myEpoch !== diffEpoch) return
        diff = {
          title: safePath,
          sourceType: entry.section,
          copyValue: safePath,
          rawLines: [],
          truncated: false,
          error: formatErrorMessage(err) || LABELS.diffFailed,
        }
      }
      notifyUpdate()
      return
    }

    const commit = filteredCommits()[commitsCursor]
    if (!commit) return
    if (!COMMIT_HASH_RE.test(commit.hash)) {
      diff = {
        title: cleanPanelLine(commit.hash),
        sourceType: 'commit',
        copyValue: cleanPanelLine(commit.hash),
        rawLines: [],
        truncated: false,
        error: LABELS.badHash,
      }
      mode = 'diff'
      notifyUpdate()
      return
    }

    mode = 'diff'
    diff = {
      title: `${commit.hash} ${commit.subject}`.trim(),
      sourceType: 'commit',
      copyValue: commit.hash,
      rawLines: [],
      truncated: false,
      error: '',
      loading: true,
    }
    notifyUpdate()
    try {
      const out = await execGit(['show', '--stat', '--patch', commit.hash])
      if (stopped || myEpoch !== diffEpoch) return
      const normalized = cleanPanelMultiline(out).replace(/\r\n?/gu, '\n')
      const lines = normalized.length === 0 ? [] : normalized.split('\n')
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      const capped = capDiffLines(lines)
      diff = {
        title: `${commit.hash} ${commit.subject}`.trim(),
        sourceType: 'commit',
        copyValue: commit.hash,
        rawLines: capped.rawLines,
        truncated: capped.truncated,
        error: '',
      }
    } catch (err) {
      if (stopped || myEpoch !== diffEpoch) return
      diff = {
        title: `${commit.hash} ${commit.subject}`.trim(),
        sourceType: 'commit',
        copyValue: commit.hash,
        rawLines: [],
        truncated: false,
        error: formatErrorMessage(err) || LABELS.commitDetailFailed,
      }
    }
    notifyUpdate()
  }

  const leaveDiff = () => {
    if (mode !== 'diff') return false
    diffEpoch += 1
    mode = 'list'
    diff = null
    diffViewport.reset()
    notifyUpdate()
    return true
  }

  const normalizeMatchPath = value =>
    foldPathCase(toPosixPath(String(value ?? '')).replace(/^\.\//u, '').replace(/\/+$/u, ''))

  const openDiffForPath = async targetPath => {
    if (stopped) return { ok: false, reason: 'stopped' }
    if (!isLocal) {
      emitNotice(LABELS.remoteOnlyLocal, 'warn')
      return { ok: false, reason: 'remote' }
    }

    const raw = String(targetPath ?? '').trim()
    if (!raw) {
      emitNotice(LABELS.noDiffForPath(''), 'info')
      return { ok: false, reason: 'no-diff' }
    }

    const safe = resolveSafePanelPath(cwd, toPosixPath(raw))
    if (!safe) {
      emitNotice(LABELS.pathOutside, 'warn')
      return { ok: false, reason: 'outside' }
    }

    const normTarget = normalizeMatchPath(safe.rel)
    if (!normTarget) {
      emitNotice(LABELS.noDiffForPath(cleanPanelLine(raw)), 'info')
      return { ok: false, reason: 'no-diff' }
    }

    let didRefresh = false
    while (activeRefreshPromise) {
      await activeRefreshPromise.catch(() => {})
      didRefresh = true
    }
    if (!hasLoadedOnce) {
      await refresh()
      didRefresh = true
      while (activeRefreshPromise) {
        await activeRefreshPromise.catch(() => {})
      }
    }
    if (stopped) return { ok: false, reason: 'stopped' }

    if (notGitRepo) {
      emitNotice(LABELS.notRepoBody, 'warn')
      return { ok: false, reason: 'not-repo' }
    }
    if (error) {
      emitNotice(error, 'warn')
      return { ok: false, reason: 'error' }
    }

    const findMatch = () => {
      const searchOrder = [...unstaged, ...staged, ...untracked]
      return searchOrder.find(entry => normalizeMatchPath(entry.path) === normTarget)
        ?? searchOrder.find(entry => entry.origPath && normalizeMatchPath(entry.origPath) === normTarget)
        ?? null
    }

    let matched = findMatch()
    if (!matched && !didRefresh) {
      await refresh()
      while (activeRefreshPromise) {
        await activeRefreshPromise.catch(() => {})
      }
      if (stopped) return { ok: false, reason: 'stopped' }
      if (notGitRepo) {
        emitNotice(LABELS.notRepoBody, 'warn')
        return { ok: false, reason: 'not-repo' }
      }
      if (error) {
        emitNotice(error, 'warn')
        return { ok: false, reason: 'error' }
      }
      matched = findMatch()
    }

    if (!matched) {
      emitNotice(LABELS.noDiffForPath(cleanPanelLine(safe.rel)), 'info')
      return { ok: false, reason: 'no-diff' }
    }

    tab = 'status'
    filter = ''
    filtering = false
    listViewport.reset()
    const idx = statusEntries().indexOf(matched)
    statusCursor = idx >= 0 ? idx : 0
    await openDiff()
    return { ok: true, entry: matched }
  }

  const moveSelection = delta => {
    const step = Math.trunc(Number(delta) || 0)
    if (mode === 'diff') {
      diffViewport.scrollContentBy(-step, totalDiffRows())
      notifyUpdate()
      return
    }
    listViewport.requestFollowCursor()
    if (tab === 'status') {
      const len = statusEntries().length
      if (len === 0) return
      statusCursor = Math.max(0, Math.min(len - 1, statusCursor + step))
    } else {
      const len = filteredCommits().length
      if (len === 0) return
      commitsCursor = Math.max(0, Math.min(len - 1, commitsCursor + step))
    }
    notifyUpdate()
  }

  const jumpEdge = toBottom => {
    if (mode === 'diff') {
      const total = totalDiffRows()
      const maxScroll = Math.max(0, total - diffViewport.lastViewportRows)
      diffViewport.setFreeScroll(toBottom ? maxScroll : 0, total)
      notifyUpdate()
      return
    }
    listViewport.requestFollowCursor()
    if (tab === 'status') {
      const len = statusEntries().length
      statusCursor = toBottom ? Math.max(0, len - 1) : 0
    } else {
      const len = filteredCommits().length
      commitsCursor = toBottom ? Math.max(0, len - 1) : 0
    }
    notifyUpdate()
  }

  const copySelected = () => {
    let value = ''
    if (mode === 'diff' && diff?.copyValue) {
      value = diff.copyValue
    } else if (tab === 'status') {
      value = statusEntries()[statusCursor]?.path ?? ''
    } else {
      value = filteredCommits()[commitsCursor]?.hash ?? ''
    }
    if (!value) return false
    const copyRes = onCopy?.(value)
    if (copyRes && copyRes.ok === false) {
      const msg = copyRes.reason === 'too-long'
        ? LABELS.copyTooLong
        : LABELS.copyUnavailable
      emitNotice(msg, 'warn')
      return true
    }
    emitNotice(LABELS.copied(value), 'info')
    return true
  }

  const insertSelectedMention = () => {
    let targetPath = ''
    if (mode === 'diff' && diff && diff.sourceType !== 'commit' && diff.copyValue) {
      targetPath = diff.copyValue
    } else if (tab === 'status') {
      targetPath = statusEntries()[statusCursor]?.path ?? ''
    }
    if (!targetPath) return false
    const mention = formatFileMention(targetPath, 'file', { osSep: '/', trailingSpace: true })
    if (!mention) return false
    onInsertMention?.(mention, targetPath)
    return true
  }

  const handleFilterKey = (key, rawKey) => {
    if (key === 'esc') {
      filtering = false
      filter = ''
      statusCursor = 0
      commitsCursor = 0
      listViewport.reset()
      clampCursors()
      notifyUpdate()
      return true
    }
    if (key === 'enter') {
      filtering = false
      notifyUpdate()
      return true
    }
    if (key === 'backspace') {
      if (filter.length > 0) {
        filter = popLastGrapheme(filter)
        statusCursor = 0
        commitsCursor = 0
        listViewport.reset()
        clampCursors()
        notifyUpdate()
      }
      return true
    }
    if (key === 'up') {
      moveSelection(-1)
      return true
    }
    if (key === 'down') {
      moveSelection(1)
      return true
    }
    if (key === 'pgup') {
      moveSelection(-Math.max(1, listViewport.lastViewportRows - 1))
      return true
    }
    if (key === 'pgdn') {
      moveSelection(Math.max(1, listViewport.lastViewportRows - 1))
      return true
    }
    const clean = extractPrintableFilterInput(key, rawKey)
    if (clean) {
      filter += clean
      statusCursor = 0
      commitsCursor = 0
      listViewport.reset()
      clampCursors()
      notifyUpdate()
      return true
    }
    return false
  }

  const handleKey = (normKey, rawKey) => {
    const key = normalizePanelKey(normKey, rawKey)
    if (!key) return false

    if (filtering && isLocal && mode === 'list') {
      return handleFilterKey(key, rawKey)
    }

    if (key === 'esc' || key === 'q') {
      if (mode === 'diff') return leaveDiff()
      onClose?.()
      return true
    }
    if (key === 's') {
      onPromoteSplit?.()
      return true
    }
    if (!isLocal) return false

    if (key === 'tab') {
      if (mode === 'diff') return false
      tab = tab === 'status' ? 'commits' : 'status'
      filtering = false
      listViewport.reset()
      clampCursors()
      notifyUpdate()
      return true
    }
    if (key === '/' && mode === 'list') {
      filtering = true
      notifyUpdate()
      return true
    }
    if (key === 'r') {
      void refresh()
      return true
    }
    if (key === 'i') {
      return insertSelectedMention()
    }
    if (key === 'y') {
      return copySelected()
    }
    if (key === 'backspace' || key === 'h') {
      return leaveDiff()
    }
    if (key === 'enter' || key === 'l') {
      if (mode === 'list') {
        void openDiff()
        return true
      }
      return false
    }
    if (key === 'j' || key === 'down') {
      moveSelection(1)
      return true
    }
    if (key === 'k' || key === 'up') {
      moveSelection(-1)
      return true
    }
    const activeViewport = mode === 'diff' ? diffViewport : listViewport
    const pageStep = Math.max(1, activeViewport.lastViewportRows - 1)
    if (key === 'pgdn') {
      moveSelection(pageStep)
      return true
    }
    if (key === 'pgup') {
      moveSelection(-pageStep)
      return true
    }
    if (key === 'g' || key === 'home') {
      jumpEdge(false)
      return true
    }
    if (key === 'G' || key === 'end') {
      jumpEdge(true)
      return true
    }
    return false
  }

  const renderLines = (width = 80, palette = null, { height = 24, focused = true } = {}) => {
    const safeH = Math.max(1, Math.floor(Number(height) || 24))
    const frame = createPanelFrame(width, palette, { focused })
    const { safeW, colors, fit, paint } = frame
    const { mutedCol, accentCol, headingCol, successCol, warnCol, errCol } = colors

    const title = currentTitle()
    const subtitle = currentSubtitle()

    if (!isLocal) {
      const remoteLines = [
        frame.header(LABELS.titleRemote, headingCol),
      ]
      if (safeH >= 3) remoteLines.push(frame.divider())
      if (safeH >= 4) remoteLines.push(fit('  ' + paint(warnCol, LABELS.remoteOnlyLocal)))
      if (safeH >= 5) remoteLines.push(fit('  ' + paint(mutedCol, LABELS.remoteHint)))
      return { lines: remoteLines.slice(0, safeH), scroll: 0, title, subtitle }
    }

    const headerLines = []
    if (mode === 'diff' && diff) {
      const truncTag = diff.truncated ? ' [' + LABELS.truncTag + ']' : ''
      headerLines.push(frame.header(`← Diff: ${diff.title}${truncTag}`, headingCol))
    } else {
      const statusTab = tab === 'status'
        ? paint(accentCol, '[' + LABELS.tabStatus + ']')
        : paint(mutedCol, ' ' + LABELS.tabStatus + ' ')
      const commitsTab = tab === 'commits'
        ? paint(accentCol, '[' + LABELS.tabCommits + ']')
        : paint(mutedCol, ' ' + LABELS.tabCommits + ' ')
      const branchPart = notGitRepo
        ? paint(warnCol, LABELS.notRepoTag)
        : paint(headingCol, branchSummary() || '(no branch)')
      const upstreamPart = (!notGitRepo && branch.upstream) ? ' ' + paint(mutedCol, `-> ${branch.upstream}`) : ''
      headerLines.push(fit(`${statusTab} ${commitsTab}  ${branchPart}${upstreamPart}`))
      if ((filtering || filter) && safeH >= 4) {
        const matchCount = tab === 'status' ? statusEntries().length : filteredCommits().length
        headerLines.push(frame.filterBar(filter, filtering, matchCount))
      }
    }

    if (safeH >= headerLines.length + 3) {
      headerLines.push(frame.divider())
    }

    const showFooter = safeH >= headerLines.length + 2
    const footerLines = showFooter
      ? [frame.footer(mode === 'diff' ? LABELS.hintDiff : LABELS.hintList)]
      : []

    const bodyH = Math.max(1, safeH - headerLines.length - footerLines.length)
    listViewport.setViewportRows(bodyH)
    diffViewport.setViewportRows(bodyH)

    let bodyLines = []
    let activeScroll = 0
    const query = filter.trim()

    if (notGitRepo) {
      bodyLines = [fit('  ' + paint(warnCol, LABELS.notRepoBody))]
    } else if (error) {
      bodyLines = [fit('  ' + paint(errCol, error))]
    } else if (mode === 'diff') {
      if (diff?.loading) {
        bodyLines = [fit('  ' + paint(mutedCol, LABELS.loadingDiff))]
      } else if (diff?.error) {
        bodyLines = [fit('  ' + paint(errCol, diff.error))]
      } else if (!diff || diff.rawLines.length === 0) {
        bodyLines = [fit('  ' + paint(mutedCol, LABELS.noTextDiff))]
      } else {
        const renderedDiff = renderDiffBlock(diff.rawLines, { palette, width: safeW }).map(item => item.line)
        if (diff.truncated) {
          renderedDiff.push(paint(mutedCol, LABELS.truncatedNotice(MAX_DIFF_LINES)))
        }
        activeScroll = diffViewport.clampContent(renderedDiff.length, bodyH)
        bodyLines = renderedDiff.slice(activeScroll, activeScroll + bodyH).map(fit)
      }
    } else if (tab === 'status') {
      const groups = filteredStatusGroups()
      const entries = groups.all
      const rawTotal = staged.length + unstaged.length + untracked.length
      if (entries.length === 0) {
        const emptyMsg = rawTotal > 0 && query
          ? LABELS.noMatch
          : (loading ? LABELS.loadingStatus : LABELS.cleanWorkspace)
        bodyLines = [fit('  ' + paint(mutedCol, emptyMsg))]
        listViewport.reset()
      } else {
        const rows = []
        const cursorRowByEntry = []
        const pushGroup = (label, list, badgeColor) => {
          if (list.length === 0) return
          const headerRowIdx = rows.length
          rows.push({
            kind: 'header',
            text: fit(paint(headingCol, `${label} (${list.length})`)),
            headerRowIdx,
          })
          for (const entry of list) {
            const entryIdx = cursorRowByEntry.length
            const rowIdx = rows.length
            cursorRowByEntry.push({ rowIdx, headerRowIdx })
            const isSel = entryIdx === statusCursor
            const marker = isSel ? (focused ? '▸ ' : '› ') : '  '
            const badge = entry.unmerged ? 'U' : entry.code
            const rawPath = entry.origPath ? `${entry.origPath} -> ${entry.path}` : entry.path
            const maxPathW = Math.max(4, safeW - 6)
            const pathText = clipFlat(rawPath, maxPathW)
            const badgeStr = paint(badgeColor, badge)
            const pathStr = isSel ? paint(accentCol, pathText) : pathText
            rows.push({
              kind: 'entry',
              text: frame.listRow({
                marker,
                plainRow: `${marker}${badge}  ${pathText}`,
                styledBody: `${badgeStr}  ${pathStr}`,
                selected: isSel,
                query,
                highlightSelectedOnlyWhenFocused: true,
              }),
            })
          }
        }
        pushGroup('Staged', groups.staged, successCol)
        pushGroup('Unstaged', groups.unstaged, warnCol)
        pushGroup('Untracked', groups.untracked, accentCol)

        const selectedMeta = cursorRowByEntry[statusCursor] ?? { rowIdx: 0, headerRowIdx: 0 }
        const win = listViewport.syncListWindow({
          totalRows: rows.length,
          viewportRows: bodyH,
          selectedRow: selectedMeta.rowIdx,
          headerRow: selectedMeta.headerRowIdx,
        })
        activeScroll = win.scroll
        bodyLines = rows.slice(win.start, win.end).map(r => r.text)
      }
    } else {
      const visibleList = filteredCommits()
      if (visibleList.length === 0) {
        const emptyMsg = commits.length > 0 && query
          ? LABELS.noMatch
          : (loading ? LABELS.loadingCommits : LABELS.noCommits)
        bodyLines = [fit('  ' + paint(mutedCol, emptyMsg))]
        listViewport.reset()
      } else {
        const win = listViewport.syncListWindow({
          totalRows: visibleList.length,
          viewportRows: bodyH,
          selectedRow: commitsCursor,
        })
        activeScroll = win.scroll

        const slice = visibleList.slice(win.start, win.end)
        bodyLines = slice.map((commit, offset) => {
          const idx = win.start + offset
          const isSel = idx === commitsCursor
          const marker = isSel ? (focused ? '▸ ' : '› ') : '  '
          const hash = commit.hash
          const metaPlain = [commit.author, commit.relTime].filter(Boolean).join(', ')
          const metaPart = metaPlain ? `  (${metaPlain})` : ''
          const fixedW = 2 + visibleWidth(hash) + 2
          const metaBudget = safeW >= 48 && metaPart ? Math.min(visibleWidth(metaPart), Math.floor(safeW * 0.35)) : 0
          const subjBudget = Math.max(4, safeW - fixedW - metaBudget)
          const subj = clipFlat(commit.subject, subjBudget)
          const clippedMeta = metaBudget > 0 ? clipFlat(metaPart, metaBudget) : ''
          const plainRow = `${marker}${hash}  ${subj}${clippedMeta ? ' ' + clippedMeta : ''}`
          const styledBody = `${paint(accentCol, hash)}  ${subj}${clippedMeta ? ' ' + paint(mutedCol, clippedMeta) : ''}`
          return frame.listRow({
            marker,
            plainRow,
            styledBody,
            selected: isSel,
            query,
            highlightSelectedOnlyWhenFocused: true,
          })
        })
      }
    }

    const lines = frame.assemble({
      headerLines,
      bodyLines,
      footerLines,
      height: safeH,
    })
    return { lines, scroll: activeScroll, title, subtitle }
  }

  const setCwd = nextCwd => {
    cwd = String(nextCwd ?? '.')
    mode = 'list'
    diff = null
    diffEpoch += 1
    hasLoadedOnce = false
    filter = ''
    filtering = false
    statusCursor = 0
    commitsCursor = 0
    listViewport.reset()
    diffViewport.reset()
    if (stopped) return
    if (isLocal) {
      void refresh()
    } else {
      notifyUpdate()
    }
  }

  const stop = () => {
    started = false
    stopped = true
    refreshEpoch += 1
    diffEpoch += 1
  }

  const start = () => {
    if (started && !stopped) return Promise.resolve()
    stopped = false
    started = true
    return refresh()
  }

  const scrollBy = delta => {
    if (mode === 'diff') {
      return diffViewport.scrollContentBy(delta, totalDiffRows())
    }
    return listViewport.scrollListBy(delta, totalListRows())
  }

  pane = {
    kind: 'git',
    id: paneId,
    sessionId: null,
    acceptsPrompt: false,
    state: null,
    extra,
    get cwd() { return cwd },
    get isLocal() { return isLocal },
    get tab() { return tab },
    get mode() { return mode },
    get filter() { return filter },
    get filtering() { return filtering },
    get branch() { return { ...branch } },
    get staged() { return staged },
    get unstaged() { return unstaged },
    get untracked() { return untracked },
    get commits() { return commits },
    get filteredCommits() { return filteredCommits() },
    get entries() { return statusEntries() },
    get statusCursor() { return statusCursor },
    get commitsCursor() { return commitsCursor },
    get scroll() {
      return mode === 'diff' ? diffViewport.scroll : listViewport.scroll
    },
    set scroll(value) {
      const n = Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0
      if (mode === 'diff') {
        diffViewport.setFreeScroll(n, totalDiffRows())
      } else {
        listViewport.setFreeScroll(n, totalListRows())
      }
    },
    get title() { return currentTitle() },
    get subtitle() { return currentSubtitle() },
    getTitle: currentTitle,
    getSubtitle: currentSubtitle,
    refresh,
    openDiff,
    openDiffForPath,
    leaveDiff,
    renderLines,
    handleKey,
    setCwd,
    scrollBy,
    start,
    stop,
    dispose: stop,
  }

  const shouldAutoLoad = options?.autoLoad !== false
  if (isLocal && shouldAutoLoad) {
    started = true
    void refresh()
  }

  return pane
}
