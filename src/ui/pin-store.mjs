// Persistent bounded ordered store of pinned session IDs (`maxPins = 8`)
// supporting atomic 0o600 writes and wrap-around next/prev cycling.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { configDir } from '../paths.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'

export const MAX_PINS = 8

function sanitizeSessionId(raw) {
  if (raw === null || raw === undefined) return ''
  return stripTerminalControls(String(raw), { preserveNewlines: false }).trim()
}

function resolvePinStoragePath(storagePath, env) {
  if (storagePath === null) return null
  if (typeof storagePath === 'string' && storagePath.trim() !== '') {
    return storagePath
  }
  const envPins = typeof env?.DSH_TRAIL_PINS === 'string' && env.DSH_TRAIL_PINS.trim() !== ''
    ? env.DSH_TRAIL_PINS
    : null
  if (envPins) return envPins
  const envCfg = typeof env?.DSH_TRAIL_CONFIG === 'string' && env.DSH_TRAIL_CONFIG.trim() !== ''
    ? env.DSH_TRAIL_CONFIG
    : null
  if (envCfg) return path.join(path.dirname(envCfg), 'pins.json')
  return path.join(configDir(), 'pins.json')
}

/**
 * Create a session pin store backed by `pins.json` (or in-memory when
 * `storagePath === null`).
 */
export function createPinStore({
  storagePath = undefined,
  env = process.env,
  maxPins = MAX_PINS,
  fsImpl = fs,
} = {}) {
  const cap = Math.max(1, Math.floor(Number(maxPins) || MAX_PINS))
  const resolvedPath = resolvePinStoragePath(storagePath, env)

  const normalizeList = rawList => {
    const out = []
    const seen = new Set()
    for (const entry of rawList) {
      if (typeof entry !== 'string' && typeof entry !== 'number') continue
      const clean = sanitizeSessionId(entry)
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      out.push(clean)
      if (out.length >= cap) break
    }
    return out
  }

  const readInitial = () => {
    if (resolvedPath === null) return []
    try {
      const raw = fsImpl.readFileSync(resolvedPath, 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return normalizeList(parsed)
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.pins)) {
        return normalizeList(parsed.pins)
      }
      return []
    } catch {
      return []
    }
  }

  let pins = readInitial()

  const persist = () => {
    if (resolvedPath === null) return
    const dir = path.dirname(resolvedPath)
    const tmpFile = path.join(dir, `${path.basename(resolvedPath)}.${process.pid}.${randomUUID()}.tmp`)
    try {
      fsImpl.mkdirSync?.(dir, { recursive: true, mode: 0o700 })
      fsImpl.writeFileSync(tmpFile, JSON.stringify(pins, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
      fsImpl.renameSync(tmpFile, resolvedPath)
    } catch (error) {
      try { fsImpl.unlinkSync(tmpFile) } catch {}
      throw error
    }
  }

  const has = id => {
    const clean = sanitizeSessionId(id)
    return clean ? pins.includes(clean) : false
  }

  const pin = id => {
    const clean = sanitizeSessionId(id)
    if (!clean) return { ok: false, pinned: false, reason: 'invalid' }
    if (pins.includes(clean)) return { ok: true, pinned: true, already: true }
    if (pins.length >= cap) return { ok: false, pinned: false, reason: 'limit', maxPins: cap }
    pins.push(clean)
    persist()
    return { ok: true, pinned: true }
  }

  const unpin = id => {
    const clean = sanitizeSessionId(id)
    if (!clean) return { ok: false, pinned: false, reason: 'invalid' }
    const idx = pins.indexOf(clean)
    if (idx < 0) return { ok: true, pinned: false, removed: false }
    pins.splice(idx, 1)
    persist()
    return { ok: true, pinned: false, removed: true }
  }

  const toggle = id => (has(id) ? unpin(id) : pin(id))

  const next = currentId => {
    if (pins.length === 0) return null
    const clean = sanitizeSessionId(currentId)
    const idx = clean ? pins.indexOf(clean) : -1
    if (idx < 0) return pins[0]
    return pins[(idx + 1) % pins.length]
  }

  const prev = currentId => {
    if (pins.length === 0) return null
    const clean = sanitizeSessionId(currentId)
    const idx = clean ? pins.indexOf(clean) : -1
    if (idx < 0) return pins[pins.length - 1]
    return pins[(idx - 1 + pins.length) % pins.length]
  }

  const clear = () => {
    pins = []
    persist()
    return { ok: true, count: 0 }
  }

  return {
    list: () => [...pins],
    has,
    pin,
    unpin,
    toggle,
    next,
    prev,
    clear,
    get count() { return pins.length },
    get maxPins() { return cap },
    get storagePath() { return resolvedPath },
  }
}
