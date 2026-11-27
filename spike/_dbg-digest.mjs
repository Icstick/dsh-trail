
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cachePath, appendFrame, readCache } from '../src/daemon/cache.mjs'
import { cacheDigest, digestLine } from '../src/daemon/digest.mjs'
const file = cachePath(fs.mkdtempSync(path.join(os.tmpdir(), 'dbg-')), 'session-x')
const now = 100 * 60_000
appendFrame(file, { type: 'snapshot' }, now - 120 * 60_000)
appendFrame(file, { type: 'event', event: { type: 'turn/start' } }, now - 30 * 60_000)
console.log('raw at:', readCache(file).frames.map(f => f.at))
const d = cacheDigest(file, now)
console.log('digest:', d)
console.log('line:', digestLine(d, now))
