// What happened while the terminal was closed, counted from the cache alone.
//
// The point is orientation, not a report: when a Session reopens after three
// hours, one line that says "4 turns, 37 tool calls, 3 failures" is worth more
// than three hours of raw events nobody wants to scroll.
import { scanCacheSync } from './cache.mjs'

// A duration, not a timestamp: shortAge() answers "how long ago was this moment",
// and handing it a span made every summary read as twenty thousand days.
const span = ms => {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时'
  return Math.floor(hours / 24) + ' 天'
}

const COUNTED = {
  'turn/start': 'turns',
  'tool/call': 'tools',
  'turn/error': 'failures',
  'agent/error': 'failures',
}

/** Counts from one cache file in O(1) memory, or null when there is nothing to summarise. */
export function cacheDigest(file, now = Date.now()) {
  let first = null
  let last = null
  let frameCount = 0
  const counts = { turns: 0, tools: 0, failures: 0 }
  const { missing } = scanCacheSync(file, entry => {
    frameCount += 1
    const at = Number(entry.at)
    if (Number.isFinite(at) && at > 0) {
      if (first === null || at < first) first = at
      if (last === null || at > last) last = at
    }
    if (entry.type !== 'event') return
    const bucket = COUNTED[entry.frame?.event?.type]
    if (bucket) counts[bucket] += 1
  })
  if (missing || frameCount === 0 || first === null) return null
  return { first, last, age: Math.max(0, now - last), frames: frameCount, ...counts }
}

/**
 * One line for the top of the transcript. Quiet when the Session was only just
 * closed (nothing happened) and quiet when there is no cache at all.
 */
export function digestLine(digest, now = Date.now()) {
  if (!digest) return null
  const away = span(Math.max(0, now - digest.first))
  const bits = []
  if (digest.turns) bits.push(digest.turns + ' 个回合')
  if (digest.tools) bits.push(digest.tools + ' 次工具调用')
  if (digest.failures) bits.push(digest.failures + ' 次失败')
  // Nothing happened while nobody was watching: say nothing. This line shares the
  // status bar with the model and the context meter, so it has to earn its space.
  if (bits.length === 0) return null
  return '离开 ' + away + '：' + bits.join(' · ')
}
