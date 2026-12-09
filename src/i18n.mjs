// Lightweight zero-UI-dependency bilingual i18n engine (zh-CN / en).
// Lives at top-level src/ so dsh-trail/core never leaks into ui/, cli/, daemon/, or mcp/.
import process from 'node:process'
import { EN_LABELS } from './i18n/en.mjs'

export const SUPPORTED_LOCALES = Object.freeze(['zh-CN', 'en'])
export const DEFAULT_LOCALE = 'zh-CN'

const labelRegistry = new Map()

/**
 * Parse a locale string (e.g. 'zh-CN', 'zh', 'en', 'en-US.UTF-8') into a
 * supported locale ('zh-CN' | 'en'), or return null if unrecognized.
 */
export function parseLocale(value) {
  if (typeof value !== 'string') return null
  const stripped = value.trim().replace(/[.@].*$/u, '').replace(/_/g, '-').toLowerCase()
  if (!stripped) return null
  if (stripped === 'zh' || stripped === 'zh-cn' || stripped === 'zh-hans' || stripped === 'zh-hans-cn' || stripped === 'cn') {
    return 'zh-CN'
  }
  if (stripped === 'en' || stripped === 'en-us' || stripped === 'en-gb' || stripped === 'english') {
    return 'en'
  }
  return null
}

/** Normalize any locale input to a supported locale, falling back to DEFAULT_LOCALE ('zh-CN'). */
export function normalizeLocale(value, fallback = DEFAULT_LOCALE) {
  return parseLocale(value) ?? fallback
}

/** Return true if value parses to a supported locale. */
export function isValidLocale(value) {
  return parseLocale(value) !== null
}

/**
 * Resolve initial locale from DSH_TRAIL_LOCALE / DSH_TRAIL_LANG and config.locale.
 * Intentionally ignores host LANG/LC_ALL so default output remains deterministic ('zh-CN').
 */
export function resolveLocale({ config = null, env = process.env } = {}) {
  const envRaw = env?.DSH_TRAIL_LOCALE ?? env?.DSH_TRAIL_LANG
  const fromEnv = parseLocale(envRaw)
  if (fromEnv) return fromEnv
  const fromConfig = parseLocale(config?.locale)
  if (fromConfig) return fromConfig
  return DEFAULT_LOCALE
}

let currentLocale = resolveLocale({ env: process.env })

/** Return the active locale ('zh-CN' | 'en'). */
export function getLocale() {
  return currentLocale
}

/** Switch the active locale ('zh-CN' | 'en') and return the normalized value. */
export function setLocale(locale) {
  const next = normalizeLocale(locale)
  currentLocale = next
  return next
}

/** Run `fn` under a temporary locale and restore the previous locale afterward. */
export function withLocale(locale, fn) {
  const prev = currentLocale
  currentLocale = normalizeLocale(locale)
  try {
    const result = fn()
    if (result && typeof result.then === 'function') {
      return result.finally(() => { currentLocale = prev })
    }
    currentLocale = prev
    return result
  } catch (error) {
    currentLocale = prev
    throw error
  }
}

/**
 * Register a zh-CN label table under `namespace` and return a read-only Proxy
 * whose properties dynamically resolve to `en` or `zh-CN` based on `getLocale()`.
 */
export function defineLabels(namespace, zhTable, { register = true } = {}) {
  const ns = String(namespace)
  const zh = Object.freeze({ ...zhTable })
  if (register) labelRegistry.set(ns, zh)

  // Keep the Proxy target unfrozen so V8 never rejects returning dynamic `en` values
  // under the non-writable, non-configurable Proxy get invariant.
  const target = { ...zhTable }
  return new Proxy(target, {
    get(t, prop) {
      if (typeof prop === 'symbol') return Reflect.get(t, prop)
      if (currentLocale === 'en') {
        const enNs = EN_LABELS[ns]
        if (enNs && Object.hasOwn(enNs, prop)) return enNs[prop]
      }
      return Object.hasOwn(zh, prop) ? zh[prop] : undefined
    },
    set() {
      return false
    },
    defineProperty() {
      return false
    },
    deleteProperty() {
      return false
    },
    setPrototypeOf() {
      return false
    },
    has(_t, prop) {
      return Object.hasOwn(zh, prop)
    },
    ownKeys() {
      return Reflect.ownKeys(zh)
    },
    getOwnPropertyDescriptor(t, prop) {
      if (!Object.hasOwn(zh, prop)) return undefined
      return {
        value: currentLocale === 'en' && EN_LABELS[ns] && Object.hasOwn(EN_LABELS[ns], prop)
          ? EN_LABELS[ns][prop]
          : zh[prop],
        writable: false,
        enumerable: true,
        configurable: true,
      }
    },
  })
}

/** List all registered label namespaces (for structural coverage tests). */
export function getRegisteredNamespaces() {
  return [...labelRegistry.keys()]
}

/** Return `{ zh, en }` tables for a registered namespace. */
export function getLabelTable(namespace) {
  return {
    zh: labelRegistry.get(namespace) ?? null,
    en: EN_LABELS[namespace] ?? null,
  }
}
