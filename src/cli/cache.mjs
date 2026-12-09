// What the daemon has been writing. `serve` runs in the background, so the only
// honest answer to "is it actually recording while I am away" is the files.
import fs from 'node:fs'
import path from 'node:path'
import { shortAge } from '../render/text.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { scanCacheSync } from '../daemon/cache.mjs'
import { clipFlat, padTo } from '../ui/width.mjs'
import { defineLabels } from '../i18n.mjs'

// Wording for the cache report printed by `dsh-trail cache`.
const LABELS = defineLabels('cacheCli', {
  noCacheDir: '还没有缓存目录：',
  noMatchPrefix: '没有匹配 ',
  noMatchSuffix: ' 的缓存。',
  emptyDir: '缓存目录是空的：',
  serveHint: '  dsh-trail serve --session <id> 会在这里按会话写一份。',
  entriesSuffix: ' 份缓存',
  readFailed: '读取失败：',
  framesSuffix: ' 帧',
  unreadableRows: ' 行读不出来',
  justWritten: '刚刚写入',
  ageSuffix: '前',
  lastFramePrefix: '末帧 ',
})

const mb = bytes => (bytes / 1024 / 1024).toFixed(2) + ' MB'

/** One entry per cached Session, newest write first. */
export function cacheEntries({ root, only = null, now = Date.now() }) {
  let names = []
  try { names = fs.readdirSync(root).filter(name => name.endsWith('.ndjson')) } catch { return null }
  const entries = []
  for (const name of names) {
    const file = path.join(root, name)
    const rawSessionId = name.replace(/\.ndjson$/, '')
    const sessionId = cleanInline(rawSessionId)
    if (only && !sessionId.includes(only) && !rawSessionId.includes(only)) continue
    try {
      const stat = fs.statSync(file)
      if (!stat.isFile()) continue
      let rawLastType = ''
      const { total, bad, missing } = scanCacheSync(file, decoded => {
        rawLastType = decoded.type
      })
      if (missing) continue
      const lastType = cleanInline(rawLastType)
      entries.push({ sessionId, file, bytes: stat.size, frames: total, bad, lastType, age: now - stat.mtimeMs })
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      entries.push({
        sessionId,
        file,
        bytes: 0,
        frames: 0,
        bad: 0,
        lastType: '',
        age: Infinity,
        error: cleanInline(error?.message ?? error),
      })
    }
  }
  entries.sort((left, right) => left.age - right.age)
  return entries
}

/**
 * Lines for the terminal. A missing directory is not an error: it means `serve`
 * has never run here, which is a thing to say plainly rather than crash over.
 */
export function cacheLines({ root, only = null, now = Date.now() }) {
  const entries = cacheEntries({ root, only, now })
  const safeRoot = stripTerminalControls(String(root ?? ''), { preserveNewlines: false })
  const safeOnly = only == null ? null : cleanInline(only)
  if (entries === null) return [LABELS.noCacheDir + safeRoot, LABELS.serveHint]
  if (entries.length === 0) {
    return safeOnly
      ? [LABELS.noMatchPrefix + safeOnly + LABELS.noMatchSuffix]
      : [LABELS.emptyDir + safeRoot, LABELS.serveHint]
  }
  const total = entries.reduce((sum, entry) => sum + (entry.bytes || 0), 0)
  const head = entries.length + LABELS.entriesSuffix + ' · ' + mb(total) + '  (' + safeRoot + ')'
  const rows = entries.map(entry => {
    const idCol = padTo(clipFlat(entry.sessionId ?? '', 45), 46)
    if (entry.error) {
      return '  ' + idCol + LABELS.readFailed + clipFlat(entry.error, 40)
    }
    const bits = [mb(entry.bytes), entry.frames + LABELS.framesSuffix]
    if (entry.bad > 0) bits.push(entry.bad + LABELS.unreadableRows)
    const age = shortAge(now - entry.age)
    bits.push(age === '刚刚' || age === 'just now' ? LABELS.justWritten : age + LABELS.ageSuffix)
    if (entry.lastType) bits.push(LABELS.lastFramePrefix + clipFlat(entry.lastType, 32))
    return '  ' + idCol + bits.join(' · ')
  })
  return [head, ...rows]
}
