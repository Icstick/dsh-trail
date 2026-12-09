// Shared DSH-compatible `@` file & directory reference grammar, local fallback
// enumeration, and Host `fileReferences/list` candidate formatting.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { defineLabels } from '../i18n.mjs'
// Candidate labels shown in the @-reference picker.
const LABELS = defineLabels('fileReference', {
  refThisDir: './（引用此目录）',
  insertDirRef: '插入目录引用 @',
  dir: '目录',
  file: '文件',
})

const IGNORED_DIRS = new Set(['.git', 'node_modules'])

const sanitizeName = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false })
    .replace(/[\r\n"]/gu, '')

export const isExplicitOsPath = raw => {
  const s = String(raw ?? '')
  return s.startsWith('~') || s.startsWith('/') || s.startsWith('\\') || /^[A-Za-z]:[\\/]/u.test(s)
}

/**
 * Extract an active `@path` or `@"path with spaces` token at the cursor.
 * Follows DSH `@deepseek-ai/dsh-file-reference/grammar` (`activeAtToken`):
 * ignores `@` embedded in words like email addresses.
 */
export function extractAtMention(input, cursor) {
  const str = String(input ?? '')
  const pos = typeof cursor === 'number' && Number.isFinite(cursor)
    ? Math.max(0, Math.min(str.length, Math.floor(cursor)))
    : str.length
  const before = str.slice(0, pos)
  const after = str.slice(pos)

  const quoted = /(?:^|\s)(@"([^"]*))$/u.exec(before)
  if (quoted?.[1] !== undefined && quoted[2] !== undefined) {
    const tokenStart = quoted.index + (quoted[0].length - quoted[1].length)
    const closeTail = /^[^"\r\n]*"?/u.exec(after)
    return {
      prefix: str.slice(0, tokenStart),
      suffix: after.slice(closeTail ? closeTail[0].length : 0),
      raw: quoted[2],
      quoted: true,
      tokenStart,
    }
  }

  const plain = /(?:^|\s)(@([^\s@"]*))$/u.exec(before)
  if (plain?.[1] === undefined || plain[2] === undefined) return null
  const tokenStart = plain.index + (plain[0].length - plain[1].length)
  const tail = /^[^\s]*/u.exec(after)
  return {
    prefix: str.slice(0, tokenStart),
    suffix: after.slice(tail ? tail[0].length : 0),
    raw: plain[2],
    quoted: false,
    tokenStart,
  }
}

/**
 * Format a selected file or directory path using DSH `@` grammar.
 * - `'directory'`: leaves quoted directories unclosed (`@"dir/`) so nested completion continues.
 * - `'directory-self'`: closes any quote and appends a trailing space to finish a dir mention.
 * - `'file'`: closes any quote and appends a trailing space to finish a file mention.
 */
export function formatFileMention(candidatePath, kind, { preserveQuote = false, trailingSpace = true, osSep = '/' } = {}) {
  const clean = sanitizeName(candidatePath)
  if (!clean) return null
  const isDir = kind === 'directory' || kind === 'directory-self'
  const sep = osSep || '/'
  const withTrailing = isDir && !clean.endsWith('/') && !clean.endsWith('\\')
    ? clean + sep
    : clean
  const needsQuote = preserveQuote || /\s/u.test(withTrailing)
  const gap = trailingSpace ? ' ' : ''

  if (!needsQuote) {
    return '@' + withTrailing + (kind === 'directory' ? '' : gap)
  }
  if (kind === 'directory') {
    return '@"' + withTrailing
  }
  return '@"' + withTrailing + '"' + gap
}

/** List local filesystem candidates relative to `baseCwd` (or OS paths for `~` / abs queries). */
export function listLocalFileCandidates(rawQuery, baseCwd = '.') {
  const raw = String(rawQuery ?? '')
  const explicitOs = isExplicitOsPath(raw)
  const home = os.homedir()

  if (explicitOs) {
    const expanded = raw.startsWith('~') ? path.join(home, raw.slice(1)) : raw
    const trailingSep = expanded.endsWith('/') || expanded.endsWith('\\')
    const dir = trailingSep || expanded === '' ? (expanded || '.') : path.dirname(expanded)
    const stem = trailingSep || expanded === '' ? '' : path.basename(expanded)
    const stemLower = stem.toLowerCase()
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => {
          const name = String(entry?.name ?? '')
          if (!name) return false
          return name.toLowerCase().startsWith(stemLower)
        })
        .sort((a, b) => {
          const ad = a.isDirectory() ? 0 : 1
          const bd = b.isDirectory() ? 0 : 1
          if (ad !== bd) return ad - bd
          return String(a.name).localeCompare(String(b.name))
        })
        .slice(0, 20)

      return entries.map(entry => {
        const isDir = entry.isDirectory()
        const safeName = sanitizeName(entry.name)
        const joined = path.join(dir, safeName)
        const shown = joined.startsWith(home) ? '~' + joined.slice(home.length) : joined
        return {
          path: sanitizeName(shown),
          displayName: safeName,
          kind: isDir ? 'directory' : 'file',
          osSep: path.sep,
        }
      })
    } catch {
      return []
    }
  }

  const rootDir = path.resolve(String(baseCwd || '.'))
  const norm = raw.replace(/\\/gu, '/')
  const trailingSlash = norm.endsWith('/')
  let relDir = ''
  let stem = norm
  if (trailingSlash) {
    relDir = norm.slice(0, -1)
    stem = ''
  } else if (norm.includes('/')) {
    const last = norm.lastIndexOf('/')
    relDir = norm.slice(0, last) || '.'
    stem = norm.slice(last + 1)
  }

  const targetDir = relDir && relDir !== '.' ? path.resolve(rootDir, relDir) : rootDir
  // Prevent '..' traversal outside workspace root unless user stayed inside rootDir
  const relCheck = path.relative(rootDir, targetDir)
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return []

  const stemLower = stem.toLowerCase()
  const showIgnored = stemLower.startsWith('.') || 'node_modules'.startsWith(stemLower) && stemLower.length > 0
  try {
    const entries = fs.readdirSync(targetDir, { withFileTypes: true })
      .filter(entry => {
        const name = String(entry?.name ?? '')
        if (!name) return false
        if (!stem && (IGNORED_DIRS.has(name) || name.startsWith('.'))) return false
        if (!showIgnored && IGNORED_DIRS.has(name)) return false
        return name.toLowerCase().startsWith(stemLower)
      })
      .sort((a, b) => {
        const ad = a.isDirectory() ? 0 : 1
        const bd = b.isDirectory() ? 0 : 1
        if (ad !== bd) return ad - bd
        return String(a.name).localeCompare(String(b.name))
      })
      .slice(0, 20)

    const prefixDir = relDir && relDir !== '.'
      ? relDir.replace(/\/+$/u, '') + '/'
      : (raw.startsWith('./') ? './' : '')

    return entries.map(entry => {
      const isDir = entry.isDirectory()
      const safeName = sanitizeName(entry.name)
      const relPath = (prefixDir + safeName).replace(/\\/gu, '/')
      return {
        path: relPath,
        displayName: safeName,
        kind: isDir ? 'directory' : 'file',
        osSep: '/',
      }
    })
  } catch {
    return []
  }
}

/** Convert `{ path, kind }` candidates (Host RPC or local FS) into composer completion rows. */
export function buildCompletionItemsFromCandidates(candidates, mention, { maxItems = 20 } = {}) {
  if (!mention || !Array.isArray(candidates)) return []
  const items = []
  const raw = String(mention.raw ?? '')
  const explicitOs = isExplicitOsPath(raw)

  // Inside a relative directory (e.g. `@src/` or `@"my dir/`), offer an explicit
  // first row so users can insert `@src/ ` as a directory reference in one Enter.
  if (!explicitOs && raw.length > 0 && (raw.endsWith('/') || raw.endsWith('\\'))) {
    const dirPath = sanitizeName(raw.replace(/[\\/]+$/u, '')) || '.'
    const inserted = formatFileMention(dirPath, 'directory-self', {
      preserveQuote: mention.quoted,
      trailingSpace: true,
      osSep: '/',
    })
    if (inserted) {
      items.push({
        text: LABELS.refThisDir,
        description: LABELS.insertDirRef + dirPath + '/',
        kind: 'directory-self',
        source: 'at',
        replace: mention.prefix + inserted + mention.suffix,
        nextCursor: (mention.prefix + inserted).length,
      })
    }
  }

  for (const cand of candidates.slice(0, maxItems)) {
    if (!cand || typeof cand.path !== 'string') continue
    const cleanPath = sanitizeName(cand.path)
    if (!cleanPath) continue
    const kind = cand.kind === 'directory' ? 'directory' : 'file'
    const isDir = kind === 'directory'
    const osSep = cand.osSep || '/'
    const inserted = formatFileMention(cleanPath, kind, {
      preserveQuote: mention.quoted,
      trailingSpace: true,
      osSep,
    })
    if (!inserted) continue

    const cleanLabel = cand.displayName
      ? sanitizeName(cand.displayName)
      : cleanPath.replace(/\/+$/u, '')
    items.push({
      text: cleanLabel + (isDir ? '/' : ''),
      description: isDir ? LABELS.dir : LABELS.file,
      kind,
      source: 'at',
      replace: mention.prefix + inserted + mention.suffix,
      nextCursor: (mention.prefix + inserted).length,
    })
  }

  return items
}
