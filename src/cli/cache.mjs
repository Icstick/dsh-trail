// What the daemon has been writing. `serve` runs in the background, so the only
// honest answer to "is it actually recording while I am away" is the files.
import fs from 'node:fs'
import path from 'node:path'
import { shortAge } from '../render/text.mjs'

const mb = bytes => (bytes / 1024 / 1024).toFixed(2) + ' MB'

/** One entry per cached Session, newest write first. */
export function cacheEntries({ root, only = null, now = Date.now() }) {
  let names = []
  try { names = fs.readdirSync(root).filter(name => name.endsWith('.ndjson')) } catch { return null }
  const entries = []
  for (const name of names) {
    const file = path.join(root, name)
    const sessionId = name.replace(/\.ndjson$/, '')
    if (only && !sessionId.includes(only)) continue
    const stat = fs.statSync(file)
    const text = fs.readFileSync(file, 'utf8')
    let frames = 0
    let bad = 0
    let lastType = ''
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try { const parsed = JSON.parse(line); frames += 1; lastType = parsed.type } catch { bad += 1 }
    }
    entries.push({ sessionId, file, bytes: stat.size, frames, bad, lastType, age: now - stat.mtimeMs })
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
  if (entries === null) return ['还没有缓存目录：' + root, '  dsh-trail serve --session <id> 会在这里按会话写一份。']
  if (entries.length === 0) {
    return only
      ? ['没有匹配 ' + only + ' 的缓存。']
      : ['缓存目录是空的：' + root, '  dsh-trail serve --session <id> 会在这里按会话写一份。']
  }
  const total = entries.reduce((sum, entry) => sum + entry.bytes, 0)
  const head = entries.length + ' 份缓存 · ' + mb(total) + '  (' + root + ')'
  const rows = entries.map(entry => {
    const bits = [mb(entry.bytes), entry.frames + ' 帧']
    if (entry.bad > 0) bits.push(entry.bad + ' 行读不出来')
    const age = shortAge(now - entry.age)
    bits.push(age === '刚刚' ? '刚刚写入' : age + '前')
    if (entry.lastType) bits.push('末帧 ' + entry.lastType)
    return '  ' + entry.sessionId.padEnd(46) + bits.join(' · ')
  })
  return [head, ...rows]
}
