// Read-only Git status, commit log, and diff preview panel.
// Strictly read-only: only executes read-only git subcommands via execFile
// (no shell interpolation) and sanitizes all untrusted output before rendering.
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { renderDiffBlock } from './diff.mjs'
import { clipFlat, clipTo, padTo, visibleWidth } from './width.mjs'

// Titles, section labels and hints for the read-only Git status, log and diff panel.
const LABELS = Object.freeze({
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
  hintDiff: 'j/k 滚动 · PgUp/PgDn 翻页 · Backspace/h 返回 · y 复制 · q 关闭',
  hintList: 'Tab 切页 · j/k 移动 · Enter Diff · y 复制 · r 刷新 · s 分屏 · q 关闭',
})

const READ_ONLY_GIT_SUBCOMMANDS = new Set(['status', 'log', 'diff', 'show'])
const GIT_TIMEOUT_MS = 3000
const GIT_MAX_BUFFER = 2 * 1024 * 1024
const MAX_DIFF_LINES = 2000
const MAX_UNTRACKED_BYTES = 512 * 1024
const COMMIT_HASH_RE = /^[0-9a-fA-F]{4,64}$/u

const cleanLine = value => stripTerminalControls(value ?? '', { preserveNewlines: false })
const cleanMultiline = value => stripTerminalControls(value ?? '', { preserveNewlines: true })

// Windows paths are case-insensitive: fold case so C:\Repo and c:\repo agree.
const foldPathCase = value => (process.platform === 'win32' ? value.toLowerCase() : value)

/** True when `candidate` resolves to `root` itself or to something below it. */
function isPathInside(root, candidate) {
  const base = foldPathCase(path.resolve(root))
  const other = foldPathCase(path.resolve(candidate))
  return other === base || other.startsWith(base + path.sep)
}

/** Decode C-style git quoted paths (e.g. `"a\\tb"` or octal UTF-8 escapes) before sanitizing. */
function decodeGitPath(raw) {
  const str = String(raw ?? '')
  if (!(str.length >= 2 && str.startsWith('"') && str.endsWith('"'))) {
    return cleanLine(str)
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
  return cleanLine(Buffer.from(bytes).toString('utf8'))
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
      branch.oid = cleanLine(line.slice('# branch.oid '.length).trim())
      continue
    }
    if (line.startsWith('# branch.head ')) {
      branch.head = cleanLine(line.slice('# branch.head '.length).trim())
      continue
    }
    if (line.startsWith('# branch.upstream ')) {
      branch.upstream = cleanLine(line.slice('# branch.upstream '.length).trim())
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
      const score = cleanLine(m[3])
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
    const hash = cleanLine(parts[0]).trim()
    if (!hash) continue
    const relTime = cleanLine(parts[1] ?? '').trim()
    const author = cleanLine(parts[2] ?? '').trim()
    const subject = cleanLine(parts.slice(3).join(' ')).trim()
    commits.push({ hash, relTime, author, subject })
  }
  return commits
}

function formatErrorMessage(err) {
  const detail = String(err?.stderr || err?.message || err || '')
  return cleanLine(detail).replace(/\s+/gu, ' ').trim()
}

function isNotGitRepoError(err) {
  const msg = formatErrorMessage(err).toLowerCase()
  return msg.includes('not a git repository')
}

function isEmptyHistoryError(err) {
  const msg = formatErrorMessage(err).toLowerCase()
  return msg.includes('does not have any commits yet')
}

function normalizeActionKey(normKey, rawKey) {
  const key = (typeof normKey === 'string' && normKey.length > 0)
    ? normKey
    : (typeof rawKey === 'string' ? rawKey : '')
  if (!key) return ''
  switch (key) {
    case '\t':
    case 'Tab':
      return 'tab'
    case '\r':
    case '\n':
    case 'Enter':
      return 'enter'
    case '\u007f':
    case '\b':
    case 'Backspace':
      return 'backspace'
    case '\u001b':
    case 'Esc':
    case 'Escape':
      return 'esc'
    case '\u001b[B':
    case 'Down':
      return 'down'
    case '\u001b[A':
    case 'Up':
      return 'up'
    case '\u001b[5~':
    case 'PgUp':
      return 'pgup'
    case '\u001b[6~':
    case 'PgDn':
      return 'pgdn'
    default:
      return key
  }
}

function capDiffLines(lines) {
  if (lines.length <= MAX_DIFF_LINES) {
    return { rawLines: lines, truncated: false }
  }
  return { rawLines: lines.slice(0, MAX_DIFF_LINES), truncated: true }
}

/**
 * Create a read-only Git panel controller + renderer.
 */
export function createGitPanel(options = {}) {
  let cwd = String(options?.cwd ?? '.')
  const isLocal = options?.isLocal !== false
  const injectedRunGit = typeof options?.runGit === 'function' ? options.runGit : defaultRunGit
  const onUpdate = typeof options?.onUpdate === 'function' ? options.onUpdate : () => {}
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
  let listScroll = 0
  let diff = null
  let diffScroll = 0
  let lastBodyHeight = 16
  let disposed = false
  let refreshEpoch = 0
  let diffEpoch = 0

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

  const statusEntries = () => [...staged, ...unstaged, ...untracked]

  const clampCursors = () => {
    const statusLen = statusEntries().length
    statusCursor = statusLen === 0 ? 0 : Math.max(0, Math.min(statusLen - 1, statusCursor))
    const commitsLen = commits.length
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
    if (!isLocal) return cleanLine(cwd)
    if (notGitRepo) return cleanLine(cwd)
    if (mode === 'diff' && diff) {
      return `Diff · ${diff.title}`
    }
    if (tab === 'commits') {
      return LABELS.commitsSummary(commits.length)
    }
    return LABELS.statusSummary(staged.length, unstaged.length, untracked.length)
  }

  const refresh = async () => {
    if (disposed) return
    if (!isLocal) {
      onUpdate()
      return
    }
    const myEpoch = ++refreshEpoch
    loading = true
    const [statusRes, logRes] = await Promise.allSettled([
      execGit(['status', '--porcelain=v2', '--branch']),
      execGit(['log', '-n', '20', '--pretty=format:%h%x1f%cr%x1f%an%x1f%s']),
    ])
    if (disposed || myEpoch !== refreshEpoch) return

    loading = false
    if (statusRes.status === 'rejected') {
      notGitRepo = isNotGitRepoError(statusRes.reason)
      error = notGitRepo ? '' : (formatErrorMessage(statusRes.reason) || LABELS.statusFailed)
      branch = { head: '', oid: '', upstream: '', ahead: 0, behind: 0 }
      staged = []
      unstaged = []
      untracked = []
      commits = []
      clampCursors()
      onUpdate()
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
    onUpdate()
  }

  const loadUntrackedDiff = entry => {
    const safePath = cleanLine(entry.path)
    const root = path.resolve(cwd)
    const target = path.resolve(root, entry.path)
    const outOfBounds = () => ({
      title: safePath,
      sourceType: 'untracked',
      copyValue: safePath,
      rawLines: [],
      truncated: false,
      error: LABELS.pathOutside,
    })
    if (!isPathInside(root, target)) return outOfBounds()
    // The lexical check above cannot see through symlinks: an entry that looks inside the
    // repository may resolve outside it. Re-check the real paths. If resolution fails
    // (ENOENT and friends) fall through to statSync below, which reports the same error.
    try {
      if (!isPathInside(fs.realpathSync(root), fs.realpathSync(target))) return outOfBounds()
    } catch {
      /* unresolvable path: handled by the statSync error branch below */
    }
    let stat
    try {
      stat = fs.statSync(target)
    } catch (err) {
      return {
        title: safePath,
        sourceType: 'untracked',
        copyValue: safePath,
        rawLines: [],
        truncated: false,
        error: formatErrorMessage(err) || LABELS.readFileFailed,
      }
    }
    if (!stat.isFile()) {
      return {
        title: safePath,
        sourceType: 'untracked',
        copyValue: safePath,
        rawLines: [],
        truncated: false,
        error: LABELS.notRegularFile,
      }
    }
    if (stat.size > MAX_UNTRACKED_BYTES) {
      return {
        title: safePath,
        sourceType: 'untracked',
        copyValue: safePath,
        rawLines: [],
        truncated: false,
        error: LABELS.fileTooLarge,
      }
    }
    let buf
    try {
      buf = fs.readFileSync(target)
    } catch (err) {
      return {
        title: safePath,
        sourceType: 'untracked',
        copyValue: safePath,
        rawLines: [],
        truncated: false,
        error: formatErrorMessage(err) || LABELS.readFileError,
      }
    }
    if (buf.includes(0)) {
      return {
        title: safePath,
        sourceType: 'untracked',
        copyValue: safePath,
        rawLines: [],
        truncated: false,
        error: LABELS.binaryFile,
      }
    }
    const cleanText = cleanMultiline(buf.toString('utf8')).replace(/\r\n?/gu, '\n')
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
    if (disposed || !isLocal || notGitRepo) return
    const myEpoch = ++diffEpoch
    diffScroll = 0

    if (tab === 'status') {
      const entry = statusEntries()[statusCursor]
      if (!entry) return
      mode = 'diff'
      if (entry.section === 'untracked') {
        diff = loadUntrackedDiff(entry)
        onUpdate()
        return
      }
      const safePath = cleanLine(entry.path)
      diff = {
        title: safePath,
        sourceType: entry.section,
        copyValue: safePath,
        rawLines: [],
        truncated: false,
        error: '',
        loading: true,
      }
      onUpdate()
      try {
        const args = entry.section === 'staged'
          ? ['diff', '--cached', '--', entry.path]
          : ['diff', '--', entry.path]
        const out = await execGit(args)
        if (disposed || myEpoch !== diffEpoch) return
        const normalized = cleanMultiline(out).replace(/\r\n?/gu, '\n')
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
        if (disposed || myEpoch !== diffEpoch) return
        diff = {
          title: safePath,
          sourceType: entry.section,
          copyValue: safePath,
          rawLines: [],
          truncated: false,
          error: formatErrorMessage(err) || LABELS.diffFailed,
        }
      }
      onUpdate()
      return
    }

    const commit = commits[commitsCursor]
    if (!commit) return
    if (!COMMIT_HASH_RE.test(commit.hash)) {
      diff = {
        title: cleanLine(commit.hash),
        sourceType: 'commit',
        copyValue: cleanLine(commit.hash),
        rawLines: [],
        truncated: false,
        error: LABELS.badHash,
      }
      mode = 'diff'
      onUpdate()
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
    onUpdate()
    try {
      const out = await execGit(['show', '--stat', '--patch', commit.hash])
      if (disposed || myEpoch !== diffEpoch) return
      const normalized = cleanMultiline(out).replace(/\r\n?/gu, '\n')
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
      if (disposed || myEpoch !== diffEpoch) return
      diff = {
        title: `${commit.hash} ${commit.subject}`.trim(),
        sourceType: 'commit',
        copyValue: commit.hash,
        rawLines: [],
        truncated: false,
        error: formatErrorMessage(err) || LABELS.commitDetailFailed,
      }
    }
    onUpdate()
  }

  const leaveDiff = () => {
    if (mode !== 'diff') return false
    diffEpoch += 1
    mode = 'list'
    diff = null
    diffScroll = 0
    onUpdate()
    return true
  }

  const moveSelection = delta => {
    const step = Math.trunc(Number(delta) || 0)
    if (mode === 'diff') {
      const total = diff?.rawLines?.length ? diff.rawLines.length + (diff.truncated ? 1 : 0) : 0
      const maxScroll = Math.max(0, total - lastBodyHeight)
      diffScroll = Math.max(0, Math.min(maxScroll, diffScroll + step))
      onUpdate()
      return
    }
    if (tab === 'status') {
      const len = statusEntries().length
      if (len === 0) return
      statusCursor = Math.max(0, Math.min(len - 1, statusCursor + step))
    } else {
      const len = commits.length
      if (len === 0) return
      commitsCursor = Math.max(0, Math.min(len - 1, commitsCursor + step))
    }
    onUpdate()
  }

  const jumpEdge = toBottom => {
    if (mode === 'diff') {
      const total = diff?.rawLines?.length ? diff.rawLines.length + (diff.truncated ? 1 : 0) : 0
      const maxScroll = Math.max(0, total - lastBodyHeight)
      diffScroll = toBottom ? maxScroll : 0
      onUpdate()
      return
    }
    if (tab === 'status') {
      const len = statusEntries().length
      statusCursor = toBottom ? Math.max(0, len - 1) : 0
    } else {
      const len = commits.length
      commitsCursor = toBottom ? Math.max(0, len - 1) : 0
    }
    onUpdate()
  }

  const copySelected = () => {
    let value = ''
    if (mode === 'diff' && diff?.copyValue) {
      value = diff.copyValue
    } else if (tab === 'status') {
      value = statusEntries()[statusCursor]?.path ?? ''
    } else {
      value = commits[commitsCursor]?.hash ?? ''
    }
    if (!value) return false
    onCopy?.(value)
    onNotify?.(LABELS.copied(value), 'info')
    return true
  }

  const handleKey = (normKey, rawKey) => {
    const key = normalizeActionKey(normKey, rawKey)
    if (!key) return false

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
      listScroll = 0
      onUpdate()
      return true
    }
    if (key === 'r') {
      void refresh()
      return true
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
    const pageStep = Math.max(1, lastBodyHeight - 1)
    if (key === 'pgdn') {
      moveSelection(pageStep)
      return true
    }
    if (key === 'pgup') {
      moveSelection(-pageStep)
      return true
    }
    if (key === 'g') {
      jumpEdge(false)
      return true
    }
    if (key === 'G') {
      jumpEdge(true)
      return true
    }
    return false
  }

  const renderLines = (width, palette = null, { height = 24, focused = true } = {}) => {
    const safeW = Math.max(1, Math.floor(Number(width) || 80))
    const safeH = Math.max(1, Math.floor(Number(height) || 24))
    const C = palette && palette.reset ? palette : null
    const reset = C ? C.reset : ''
    const muted = C ? (C.systemMuted || C.dim || '') : ''
    const accent = C ? (C.accent || C.info || C.bold || '') : ''
    const heading = C ? (C.heading || C.bold || '') : ''
    const success = C ? (C.success || '') : ''
    const warning = C ? (C.warning || C.tool || '') : ''
    const errCol = C ? (C.error || '') : ''
    const borderCol = C ? (C.border || C.dim || '') : ''
    const selBg = C ? (C.selectionBg || C.status || '') : ''
    const selFg = C ? (C.selectionFg || '') : ''

    const fit = text => (visibleWidth(text) > safeW ? clipTo(text, safeW, { ellipsis: '\u2026' }) : text)
    const paint = (col, text) => (C && col ? col + text + reset : text)

    const title = currentTitle()
    const subtitle = currentSubtitle()

    if (!isLocal) {
      const remoteLines = [
        fit(paint(heading, LABELS.titleRemote)),
      ]
      if (safeH >= 3) remoteLines.push(fit(paint(borderCol, '─'.repeat(safeW))))
      if (safeH >= 4) remoteLines.push(fit('  ' + paint(warning, LABELS.remoteOnlyLocal)))
      if (safeH >= 5) remoteLines.push(fit('  ' + paint(muted, LABELS.remoteHint)))
      return { lines: remoteLines.slice(0, safeH), scroll: 0, title, subtitle }
    }

    const headerLines = []
    if (mode === 'diff' && diff) {
      const truncTag = diff.truncated ? ' [' + LABELS.truncTag + ']' : ''
      const headText = `← Diff: ${diff.title}${truncTag}`
      headerLines.push(fit(paint(heading, headText)))
    } else {
      const statusTab = tab === 'status'
        ? paint(accent, '[' + LABELS.tabStatus + ']')
        : paint(muted, ' ' + LABELS.tabStatus + ' ')
      const commitsTab = tab === 'commits'
        ? paint(accent, '[' + LABELS.tabCommits + ']')
        : paint(muted, ' ' + LABELS.tabCommits + ' ')
      const branchPart = notGitRepo
        ? paint(warning, LABELS.notRepoTag)
        : paint(heading, branchSummary() || '(no branch)')
      const upstreamPart = (!notGitRepo && branch.upstream) ? ' ' + paint(muted, `-> ${branch.upstream}`) : ''
      headerLines.push(fit(`${statusTab} ${commitsTab}  ${branchPart}${upstreamPart}`))
    }

    if (safeH >= 4) {
      headerLines.push(fit(paint(borderCol, '─'.repeat(safeW))))
    }

    const showFooter = safeH >= 5
    const footerLines = showFooter
      ? [
          fit(paint(
            muted,
            mode === 'diff'
              ? LABELS.hintDiff
              : LABELS.hintList,
          )),
        ]
      : []

    const bodyH = Math.max(1, safeH - headerLines.length - footerLines.length)
    lastBodyHeight = bodyH

    let bodyLines = []
    let activeScroll = 0

    if (notGitRepo) {
      bodyLines = [fit('  ' + paint(warning, LABELS.notRepoBody))]
    } else if (error) {
      bodyLines = [fit('  ' + paint(errCol, error))]
    } else if (mode === 'diff') {
      if (diff?.loading) {
        bodyLines = [fit('  ' + paint(muted, LABELS.loadingDiff))]
      } else if (diff?.error) {
        bodyLines = [fit('  ' + paint(errCol, diff.error))]
      } else if (!diff || diff.rawLines.length === 0) {
        bodyLines = [fit('  ' + paint(muted, LABELS.noTextDiff))]
      } else {
        const renderedDiff = renderDiffBlock(diff.rawLines, { palette, width: safeW }).map(item => item.line)
        if (diff.truncated) {
          renderedDiff.push(paint(muted, LABELS.truncatedNotice(MAX_DIFF_LINES)))
        }
        const maxScroll = Math.max(0, renderedDiff.length - bodyH)
        diffScroll = Math.max(0, Math.min(maxScroll, diffScroll))
        activeScroll = diffScroll
        bodyLines = renderedDiff.slice(diffScroll, diffScroll + bodyH).map(fit)
      }
    } else if (tab === 'status') {
      const entries = statusEntries()
      if (entries.length === 0) {
        bodyLines = [fit('  ' + paint(muted, loading ? LABELS.loadingStatus : LABELS.cleanWorkspace))]
        listScroll = 0
      } else {
        const rows = []
        const cursorRowByEntry = []
        const pushGroup = (label, list, badgeColor) => {
          if (list.length === 0) return
          const headerRowIdx = rows.length
          rows.push({
            text: fit(paint(heading, `${label} (${list.length})`)),
            entryIndex: -1,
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
            let lineText
            if (isSel && focused && C && (selBg || selFg)) {
              const plainRow = padTo(`${marker}${badge}  ${pathText}`, safeW)
              lineText = selBg + selFg + plainRow + reset
            } else {
              const badgeStr = paint(badgeColor, badge)
              const pathStr = isSel ? paint(accent, pathText) : pathText
              lineText = fit(`${marker}${badgeStr}  ${pathStr}`)
            }
            rows.push({ text: lineText, entryIndex: entryIdx, headerRowIdx })
          }
        }
        pushGroup('Staged', staged, success)
        pushGroup('Unstaged', unstaged, warning)
        pushGroup('Untracked', untracked, accent)

        const selectedMeta = cursorRowByEntry[statusCursor] ?? { rowIdx: 0, headerRowIdx: 0 }
        if (selectedMeta.rowIdx < listScroll) {
          listScroll = selectedMeta.headerRowIdx === selectedMeta.rowIdx - 1
            ? selectedMeta.headerRowIdx
            : selectedMeta.rowIdx
        } else if (selectedMeta.rowIdx >= listScroll + bodyH) {
          listScroll = selectedMeta.rowIdx - bodyH + 1
        }
        const maxScroll = Math.max(0, rows.length - bodyH)
        listScroll = Math.max(0, Math.min(maxScroll, listScroll))
        activeScroll = listScroll
        bodyLines = rows.slice(listScroll, listScroll + bodyH).map(r => r.text)
      }
    } else {
      if (commits.length === 0) {
        bodyLines = [fit('  ' + paint(muted, loading ? LABELS.loadingCommits : LABELS.noCommits))]
        listScroll = 0
      } else {
        if (commitsCursor < listScroll) listScroll = commitsCursor
        else if (commitsCursor >= listScroll + bodyH) listScroll = commitsCursor - bodyH + 1
        const maxScroll = Math.max(0, commits.length - bodyH)
        listScroll = Math.max(0, Math.min(maxScroll, listScroll))
        activeScroll = listScroll

        const visibleCommits = commits.slice(listScroll, listScroll + bodyH)
        bodyLines = visibleCommits.map((commit, offset) => {
          const idx = listScroll + offset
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
          if (isSel && focused && C && (selBg || selFg)) {
            const plainRow = padTo(`${marker}${hash}  ${subj}${clippedMeta ? ' ' + clippedMeta : ''}`, safeW)
            return selBg + selFg + plainRow + reset
          }
          return fit(
            `${marker}${paint(accent, hash)}  ${subj}${clippedMeta ? ' ' + paint(muted, clippedMeta) : ''}`,
          )
        })
      }
    }

    const lines = [...headerLines, ...bodyLines, ...footerLines].slice(0, safeH).map(fit)
    return { lines, scroll: activeScroll, title, subtitle }
  }

  const setCwd = nextCwd => {
    cwd = String(nextCwd ?? '.')
    mode = 'list'
    diff = null
    diffEpoch += 1
    statusCursor = 0
    commitsCursor = 0
    listScroll = 0
    diffScroll = 0
    if (isLocal) {
      void refresh()
    } else {
      onUpdate()
    }
  }

  const dispose = () => {
    disposed = true
    refreshEpoch += 1
    diffEpoch += 1
  }

  const shouldAutoLoad = options?.autoLoad !== false
  if (isLocal && shouldAutoLoad) {
    void refresh()
  }

  return {
    get cwd() { return cwd },
    get isLocal() { return isLocal },
    get tab() { return tab },
    get mode() { return mode },
    get branch() { return { ...branch } },
    get staged() { return staged },
    get unstaged() { return unstaged },
    get untracked() { return untracked },
    get commits() { return commits },
    get statusCursor() { return statusCursor },
    get commitsCursor() { return commitsCursor },
    getTitle: currentTitle,
    getSubtitle: currentSubtitle,
    refresh,
    openDiff,
    leaveDiff,
    renderLines,
    handleKey,
    setCwd,
    dispose,
  }
}
