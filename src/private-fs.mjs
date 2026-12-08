// Private filesystem helpers: directories at 0o700, files at 0o600 on POSIX.
//
// These lived in daemon/service.mjs, which meant the frame cache — a pure file
// format — imported the whole serve machinery just to call mkdir. Split out so
// the cache (and through it the core entry) stays free of the daemon layer.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function isProtectedRootDir(resolved) {
  const roots = new Set([path.parse(resolved).root])
  for (const candidate of [os.tmpdir(), os.homedir()]) {
    if (!candidate) continue
    roots.add(path.resolve(candidate))
    try { roots.add(fs.realpathSync(candidate)) } catch { /* ignore */ }
  }
  if (roots.has(resolved)) return true
  try {
    if (roots.has(fs.realpathSync(resolved))) return true
  } catch { /* ignore */ }
  return false
}

/**
 * Ensure `dir` exists with `0o700` on newly created segments and tighten `dir`
 * itself on POSIX only when owned by the current uid and not a shared/root dir.
 */
export function ensurePrivateDir(dir) {
  const resolved = path.resolve(dir)
  const missingSegments = []
  let probe = resolved
  while (true) {
    try {
      fs.lstatSync(probe)
      break
    } catch (error) {
      if (error?.code !== 'ENOENT') break
      missingSegments.push(probe)
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
  }

  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 })

  if (process.platform !== 'win32') {
    for (const seg of missingSegments) {
      try { fs.chmodSync(seg, 0o700) } catch { /* ignore */ }
    }
    if (!isProtectedRootDir(resolved)) {
      try {
        const stat = fs.lstatSync(resolved)
        const uid = process.getuid?.()
        if (stat.isDirectory() && !stat.isSymbolicLink() && (uid === undefined || stat.uid === uid) && (stat.mode & 0o077) !== 0) {
          fs.chmodSync(resolved, 0o700)
        }
      } catch { /* ignore */ }
    }
  }
  return resolved
}

/**
 * Tighten `file` to `0o600` on POSIX if it is a regular file owned by the current uid.
 */
export function ensurePrivateFile(file) {
  if (process.platform === 'win32') return
  try {
    const stat = fs.lstatSync(file)
    const uid = process.getuid?.()
    if (stat.isFile() && !stat.isSymbolicLink() && (uid === undefined || stat.uid === uid) && (stat.mode & 0o077) !== 0) {
      fs.chmodSync(file, 0o600)
    }
  } catch { /* ignore */ }
}
