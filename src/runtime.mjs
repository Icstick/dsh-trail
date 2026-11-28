// Runtime environment and build metadata detection across source, bundle, and Node.js SEA modes.
import fs from 'node:fs'
import process from 'node:process'
import * as seaNamespace from 'node:sea'

function resolveSea(seaImpl) {
  if (seaImpl !== undefined) return seaImpl
  if (typeof seaNamespace?.isSea === 'function') return seaNamespace
  if (typeof seaNamespace?.default?.isSea === 'function') return seaNamespace.default
  return seaNamespace
}

function resolveMetaUrl(deps) {
  if (deps && Object.hasOwn(deps, 'metaUrl')) return deps.metaUrl
  try {
    return typeof import.meta === 'object' && import.meta?.url ? import.meta.url : null
  } catch {
    return null
  }
}

export function isSea(deps = {}) {
  try {
    const impl = resolveSea(deps?.seaImpl)
    return Boolean(typeof impl?.isSea === 'function' && impl.isSea())
  } catch {
    return false
  }
}

export function isBundle(deps = {}) {
  if (isSea(deps)) return false
  if (typeof deps?.bundled === 'boolean') return deps.bundled
  if (typeof __DSH_TRAIL_BUNDLE__ === 'boolean') return __DSH_TRAIL_BUNDLE__
  if (typeof globalThis.__DSH_TRAIL_BUNDLE__ === 'boolean') return globalThis.__DSH_TRAIL_BUNDLE__
  if (typeof __DSH_TRAIL_VERSION__ === 'string' && __DSH_TRAIL_VERSION__.length > 0) return true
  if (typeof globalThis.__DSH_TRAIL_VERSION__ === 'string' && globalThis.__DSH_TRAIL_VERSION__.length > 0) return true
  return false
}

export function runtimeMode(deps = {}) {
  if (isSea(deps)) return 'sea'
  if (isBundle(deps)) return 'bundle'
  return 'source'
}

export function getVersion(deps = {}) {
  if (typeof deps?.version === 'string' && deps.version.length > 0) return deps.version
  if (typeof __DSH_TRAIL_VERSION__ === 'string' && __DSH_TRAIL_VERSION__.length > 0) return __DSH_TRAIL_VERSION__
  if (typeof globalThis.__DSH_TRAIL_VERSION__ === 'string' && globalThis.__DSH_TRAIL_VERSION__.length > 0) {
    return globalThis.__DSH_TRAIL_VERSION__
  }
  const fsImpl = deps?.fsImpl ?? fs
  const base = resolveMetaUrl(deps)
  if (base) {
    for (const rel of ['../package.json', './package.json']) {
      try {
        const pkgUrl = new URL(rel, base)
        const parsed = JSON.parse(fsImpl.readFileSync(pkgUrl, 'utf8'))
        if (typeof parsed?.version === 'string' && parsed.version.length > 0) return parsed.version
      } catch {
        // try next candidate
      }
    }
  }
  return '0.0.0'
}

export function getBuildInfo(deps = {}) {
  const version = getVersion(deps)
  const commit = (typeof deps?.commit === 'string' ? deps.commit : undefined)
    ?? (typeof __DSH_TRAIL_COMMIT__ === 'string' ? __DSH_TRAIL_COMMIT__ : undefined)
    ?? (typeof globalThis.__DSH_TRAIL_COMMIT__ === 'string' ? globalThis.__DSH_TRAIL_COMMIT__ : '')
  const buildTime = (typeof deps?.buildTime === 'string' ? deps.buildTime : undefined)
    ?? (typeof __DSH_TRAIL_BUILD_TIME__ === 'string' ? __DSH_TRAIL_BUILD_TIME__ : undefined)
    ?? (typeof globalThis.__DSH_TRAIL_BUILD_TIME__ === 'string' ? globalThis.__DSH_TRAIL_BUILD_TIME__ : '')
  return {
    version,
    commit,
    buildTime,
    mode: runtimeMode(deps),
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  }
}

export function getBundledConfigExample(fallbackFn, deps = {}) {
  if (isSea(deps)) {
    try {
      const impl = resolveSea(deps?.seaImpl)
      const asset = impl?.getAsset?.('config.example.toml', 'utf8')
      if (typeof asset === 'string' && asset.length > 0) return asset
    } catch {
      // fall through to filesystem / fallback
    }
  }
  const fsImpl = deps?.fsImpl ?? fs
  const base = resolveMetaUrl(deps)
  if (base) {
    for (const rel of ['../deploy/config.example.toml', './deploy/config.example.toml']) {
      try {
        const fileUrl = new URL(rel, base)
        const text = fsImpl.readFileSync(fileUrl, 'utf8')
        if (typeof text === 'string' && text.length > 0) return text
      } catch {
        // try next candidate
      }
    }
  }
  return typeof fallbackFn === 'function' ? fallbackFn() : ''
}
