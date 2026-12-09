// Shared AppearanceStore for Home Menu and Session TUI: manages visual preferences,
// details verbosity, theme/palette rebuilds, config.toml atomic persistence, and change subscriptions.
import process from 'node:process'
import {
  DEFAULT_CONFIG,
  USER_PREF_KEYS,
  CONTRAST_VALUES,
  normalizeContrast,
  normalizeStatusBarLayout,
  normalizeProcessStyle,
  saveUserPreferences,
} from '../config.mjs'
import { createTheme, detectColorCapability, PRESETS } from './theme.mjs'
import { normalizeArtPack } from './art-pack.mjs'
import { createDetails } from './detail.mjs'
import { paletteOf } from './palette.mjs'
import { MASCOT_MODES } from './ascii-art.mjs'
import { detectTerminalBackground } from './terminal-query.mjs'
import { getLocale, setLocale as setI18nLocale, parseLocale, normalizeLocale } from '../i18n.mjs'

const BOOLEAN_KEYS = new Set([
  'syntaxHighlight',
  'codeBlockPrefix',
  'sidepanelWorkState',
  'outerBorder',
  'showSessionId',
  'showBranch',
  'showSparkline',
  'asciiArt',
  'bellOnPending',
  'bellOnTurnEnd',
])

const VISUAL_REBUILD_KEYS = new Set([
  'theme',
  'artPack',
  'contrast',
  'statusBarLayout',
  'processStyle',
  'showSessionId',
  'showBranch',
  'showSparkline',
  'colorMode',
  'details',
  'syntaxHighlight',
  'codeBlockPrefix',
  'sidepanelWorkState',
  'locale',
])

const FULL_INVALIDATE_KEYS = new Set(['theme', 'artPack', 'contrast', 'colorMode', 'locale'])

function setSafeConfigField(target, key, value) {
  if (!target || typeof target !== 'object' || Object.isFrozen(target)) return
  const desc = Object.getOwnPropertyDescriptor(target, key)
  if (desc) {
    if (!desc.writable && typeof desc.set !== 'function') return
  } else if (!Object.isExtensible(target)) {
    return
  }
  try {
    target[key] = value
  } catch {}
}

function normalizeMascotMode(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : 'idle'
  return MASCOT_MODES.includes(raw) ? raw : 'idle'
}

function resolvePresetName(themeValue, autoPreset) {
  if (themeValue === 'auto') return autoPreset
  if (typeof themeValue === 'string' && themeValue) return themeValue
  if (themeValue && typeof themeValue === 'object') {
    return themeValue.preset ?? themeValue.name ?? 'midnight'
  }
  return 'midnight'
}

function normalizeThemeValue(value) {
  if (value === 'auto') return 'auto'
  if (typeof value === 'string') {
    const k = value.trim().toLowerCase()
    return Object.hasOwn(PRESETS, k) ? k : 'midnight'
  }
  if (value && typeof value === 'object') return { ...value }
  return DEFAULT_CONFIG.theme
}

function pickBool(overrideVal, configVal, fallbackVal) {
  const raw = overrideVal !== undefined ? overrideVal : configVal
  return typeof raw === 'boolean' ? raw : Boolean(fallbackVal)
}

/**
 * Create a shared AppearanceStore holding visual preferences, detail levels,
 * active Theme/Palette instances, subscription listeners, and atomic config.toml persistence.
 */
export function createAppearanceStore({
  config = null,
  overrides = null,
  defaults = null,
  env = process.env,
  stream = process.stdout,
  colorMode = undefined,
  configPath = undefined,
  saveConfig = null,
  details: injectedDetails = null,
} = {}) {
  const safeConfig = config && typeof config === 'object' ? config : null
  const ov = overrides && typeof overrides === 'object' ? overrides : {}
  const fb = defaults && typeof defaults === 'object' ? defaults : {}

  let currentEnv = env ?? process.env
  let currentStream = stream ?? process.stdout

  const rawTheme = ov.theme !== undefined
    ? ov.theme
    : (safeConfig?.theme !== undefined ? safeConfig.theme : (fb.theme ?? DEFAULT_CONFIG.theme))

  const state = {
    theme: rawTheme === 'auto'
      ? 'auto'
      : (typeof rawTheme === 'string' ? rawTheme : (rawTheme && typeof rawTheme === 'object' ? { ...rawTheme } : DEFAULT_CONFIG.theme)),
    autoPreset: 'midnight',
    autoResolved: rawTheme !== 'auto',
    artPack: normalizeArtPack(ov.artPack ?? safeConfig?.artPack ?? fb.artPack ?? DEFAULT_CONFIG.artPack),
    contrast: normalizeContrast(ov.contrast ?? safeConfig?.contrast ?? fb.contrast ?? DEFAULT_CONFIG.contrast),
    statusBarLayout: normalizeStatusBarLayout(ov.statusBarLayout ?? safeConfig?.statusBarLayout ?? fb.statusBarLayout ?? DEFAULT_CONFIG.statusBarLayout),
    processStyle: normalizeProcessStyle(ov.processStyle ?? safeConfig?.processStyle ?? fb.processStyle ?? DEFAULT_CONFIG.processStyle),
    showSessionId: pickBool(ov.showSessionId, safeConfig?.showSessionId, fb.showSessionId ?? DEFAULT_CONFIG.showSessionId),
    showBranch: pickBool(ov.showBranch, safeConfig?.showBranch, fb.showBranch ?? DEFAULT_CONFIG.showBranch),
    showSparkline: pickBool(ov.showSparkline, safeConfig?.showSparkline, fb.showSparkline ?? DEFAULT_CONFIG.showSparkline),
    outerBorder: pickBool(ov.outerBorder, safeConfig?.outerBorder, fb.outerBorder ?? DEFAULT_CONFIG.outerBorder),
    asciiArt: pickBool(ov.asciiArt, safeConfig?.asciiArt, fb.asciiArt ?? DEFAULT_CONFIG.asciiArt),
    syntaxHighlight: pickBool(ov.syntaxHighlight, safeConfig?.syntaxHighlight, fb.syntaxHighlight ?? DEFAULT_CONFIG.syntaxHighlight),
    codeBlockPrefix: pickBool(ov.codeBlockPrefix, safeConfig?.codeBlockPrefix, fb.codeBlockPrefix ?? DEFAULT_CONFIG.codeBlockPrefix),
    sidepanelWorkState: pickBool(ov.sidepanelWorkState, safeConfig?.sidepanelWorkState, fb.sidepanelWorkState ?? DEFAULT_CONFIG.sidepanelWorkState),
    bellOnPending: pickBool(ov.bellOnPending, safeConfig?.bellOnPending, fb.bellOnPending ?? DEFAULT_CONFIG.bellOnPending),
    bellOnTurnEnd: pickBool(ov.bellOnTurnEnd, safeConfig?.bellOnTurnEnd, fb.bellOnTurnEnd ?? DEFAULT_CONFIG.bellOnTurnEnd),
    orientation: (ov.orientation ?? safeConfig?.orientation ?? fb.orientation ?? DEFAULT_CONFIG.orientation) === 'horizontal'
      ? 'horizontal'
      : 'vertical',
    splitKeys: (ov.splitKeys ?? safeConfig?.splitKeys ?? fb.splitKeys ?? DEFAULT_CONFIG.splitKeys) === 'alt'
      ? 'alt'
      : 'tmux',
    colorMode: String(ov.colorMode ?? colorMode ?? safeConfig?.colorMode ?? fb.colorMode ?? DEFAULT_CONFIG.colorMode),
    mascotMode: normalizeMascotMode(ov.mascotMode ?? safeConfig?.mascotMode ?? fb.mascotMode ?? 'idle'),
    locale: (() => {
      const envLoc = parseLocale(currentEnv?.DSH_TRAIL_LOCALE ?? currentEnv?.DSH_TRAIL_LANG)
      const explicit = ov.locale ?? envLoc ?? safeConfig?.locale ?? fb.locale
      if (explicit !== undefined) {
        const next = normalizeLocale(explicit)
        setI18nLocale(next)
        return next
      }
      return getLocale()
    })(),
  }

  // Mirror any explicitly supplied top-level processStyle override onto mutable config,
  // preserving frozen/non-extensible config safety guarantees.
  if (ov.processStyle !== undefined) {
    setSafeConfigField(safeConfig, 'processStyle', state.processStyle)
  }

  const details = injectedDetails ?? createDetails(safeConfig?.details ?? fb.details)

  let currentCapability = 'none'
  let currentThemeObj = null
  let currentPalette = null

  const rebuildTheme = () => {
    const themeInput = state.theme === 'auto' ? state.autoPreset : state.theme
    currentCapability = detectColorCapability(currentEnv, currentStream, state.colorMode)
    currentThemeObj = createTheme(themeInput, {
      capability: currentCapability,
      colorMode: state.colorMode,
      env: currentEnv,
      stream: currentStream,
      artPack: state.artPack,
      contrast: state.contrast,
    })
    currentPalette = paletteOf(currentThemeObj, currentCapability)
  }

  rebuildTheme()

  const listeners = new Set()
  const emit = change => {
    for (const listener of [...listeners]) {
      listener(change, store)
    }
  }

  const commitField = (key, value, { rebuild = false } = {}) => {
    state[key] = value
    setSafeConfigField(safeConfig, key, value)
    if (rebuild) rebuildTheme()
    emit({
      key,
      value,
      visualRebuild: VISUAL_REBUILD_KEYS.has(key),
      fullInvalidate: FULL_INVALIDATE_KEYS.has(key),
    })
    return value
  }

  const setTheme = nextTheme => {
    const normalized = normalizeThemeValue(nextTheme)
    state.autoResolved = normalized !== 'auto'
    return commitField('theme', normalized, { rebuild: true })
  }

  const setArtPack = nextPack => commitField('artPack', normalizeArtPack(nextPack), { rebuild: true })

  const setContrast = nextContrast => commitField('contrast', normalizeContrast(nextContrast), { rebuild: true })

  const cycleContrast = () => {
    const idx = CONTRAST_VALUES.indexOf(state.contrast)
    const next = CONTRAST_VALUES[(idx + 1) % CONTRAST_VALUES.length]
    return setContrast(next)
  }

  const setStatusBarLayout = nextLayout => commitField('statusBarLayout', normalizeStatusBarLayout(nextLayout))

  const setProcessStyle = nextStyle => commitField('processStyle', normalizeProcessStyle(nextStyle))

  const setBoolField = (key, nextVal = null) => {
    const resolved = typeof nextVal === 'boolean' ? nextVal : !state[key]
    return commitField(key, resolved)
  }

  const setMascotMode = nextMode => commitField('mascotMode', normalizeMascotMode(nextMode))

  const setColorMode = nextMode => {
    const val = typeof nextMode === 'string' && nextMode.trim() ? nextMode.trim().toLowerCase() : 'auto'
    return commitField('colorMode', val, { rebuild: true })
  }

  const setOrientation = nextOrientation => {
    const val = nextOrientation === 'horizontal' ? 'horizontal' : 'vertical'
    return commitField('orientation', val)
  }

  const setSplitKeys = nextSplitKeys => {
    const val = nextSplitKeys === 'alt' ? 'alt' : 'tmux'
    return commitField('splitKeys', val)
  }

  const setLocale = nextLocale => {
    const normalized = normalizeLocale(nextLocale)
    setI18nLocale(normalized)
    return commitField('locale', normalized)
  }

  const setDetail = (category, level) => {
    const failure = details.set(category, level)
    if (failure) return failure
    setSafeConfigField(safeConfig, 'details', details.values)
    emit({
      key: 'details',
      category,
      level,
      value: details.values,
      visualRebuild: true,
      fullInvalidate: false,
    })
    return null
  }

  const set = (key, value) => {
    if (key === 'theme') return setTheme(value)
    if (key === 'artPack') return setArtPack(value)
    if (key === 'contrast') return setContrast(value)
    if (key === 'statusBarLayout') return setStatusBarLayout(value)
    if (key === 'processStyle') return setProcessStyle(value)
    if (key === 'mascotMode') return setMascotMode(value)
    if (key === 'colorMode') return setColorMode(value)
    if (key === 'orientation') return setOrientation(value)
    if (key === 'splitKeys') return setSplitKeys(value)
    if (key === 'locale') return setLocale(value)
    if (BOOLEAN_KEYS.has(key)) return setBoolField(key, value)
    throw new Error('Unknown appearance key: ' + String(key))
  }

  const toggle = key => {
    if (key === 'orientation') return setOrientation(state.orientation === 'horizontal' ? 'vertical' : 'horizontal')
    if (key === 'splitKeys') return setSplitKeys(state.splitKeys === 'alt' ? 'tmux' : 'alt')
    if (key === 'contrast') return cycleContrast()
    if (key === 'locale') return setLocale(state.locale === 'en' ? 'zh-CN' : 'en')
    if (BOOLEAN_KEYS.has(key)) return setBoolField(key, !state[key])
    throw new Error('Cannot toggle appearance key: ' + String(key))
  }

  const bindTerminal = ({ env: nextEnv, stream: nextStream, colorMode: nextColorMode } = {}) => {
    let changed = false
    if (nextEnv !== undefined && nextEnv !== currentEnv) {
      currentEnv = nextEnv ?? process.env
      changed = true
    }
    if (nextStream !== undefined && nextStream !== currentStream) {
      currentStream = nextStream ?? process.stdout
      changed = true
    }
    if (nextColorMode !== undefined && nextColorMode !== state.colorMode) {
      state.colorMode = String(nextColorMode)
      changed = true
    }
    if (changed) rebuildTheme()
  }

  const resolveAutoTheme = async (input, targetStream = currentStream) => {
    if (state.theme !== 'auto' || state.autoResolved) return ''
    const detected = await detectTerminalBackground(input, targetStream)
    state.autoPreset = detected.kind === 'light' ? 'paper-light' : 'midnight'
    state.autoResolved = true
    rebuildTheme()
    return detected.leftover ?? ''
  }

  const toPreferences = () => {
    const prefs = {}
    for (const key of USER_PREF_KEYS) {
      prefs[key] = state[key]
    }
    prefs.details = details.values
    return prefs
  }

  const snapshot = () => ({
    ...state,
    themeName: resolvePresetName(state.theme, state.autoPreset),
    details: details.values,
  })

  const save = async targetPath => {
    const prefs = toPreferences()
    if (targetPath === undefined && typeof saveConfig === 'function') {
      return await saveConfig(prefs)
    }
    return saveUserPreferences(prefs, targetPath ?? configPath)
  }

  const store = {
    get theme() { return state.theme },
    get themeName() { return resolvePresetName(state.theme, state.autoPreset) },
    get themeObject() { return currentThemeObj },
    get capability() { return currentCapability },
    get palette() { return currentPalette },
    get artPack() { return state.artPack },
    get contrast() { return state.contrast },
    get statusBarLayout() { return state.statusBarLayout },
    get processStyle() { return state.processStyle },
    get showSessionId() { return state.showSessionId },
    get showBranch() { return state.showBranch },
    get showSparkline() { return state.showSparkline },
    get outerBorder() { return state.outerBorder },
    get asciiArt() { return state.asciiArt },
    get syntaxHighlight() { return state.syntaxHighlight },
    get codeBlockPrefix() { return state.codeBlockPrefix },
    get sidepanelWorkState() { return state.sidepanelWorkState },
    get bellOnPending() { return state.bellOnPending },
    get bellOnTurnEnd() { return state.bellOnTurnEnd },
    get orientation() { return state.orientation },
    get splitKeys() { return state.splitKeys },
    get colorMode() { return state.colorMode },
    get mascotMode() { return state.mascotMode },
    get locale() { return state.locale },
    get details() { return details },
    get canSave() { return typeof saveConfig === 'function' || typeof configPath === 'string' },
    get(key) {
      if (key === 'details') return details.values
      if (key === 'themeName') return resolvePresetName(state.theme, state.autoPreset)
      return state[key]
    },
    set,
    toggle,
    setTheme,
    setArtPack,
    setContrast,
    cycleContrast,
    setStatusBarLayout,
    setProcessStyle,
    setShowSessionId: next => setBoolField('showSessionId', next),
    setShowBranch: next => setBoolField('showBranch', next),
    setShowSparkline: next => setBoolField('showSparkline', next),
    setOuterBorder: next => setBoolField('outerBorder', next),
    setAsciiArt: next => setBoolField('asciiArt', next),
    setSyntaxHighlight: next => setBoolField('syntaxHighlight', next),
    setCodeBlockPrefix: next => setBoolField('codeBlockPrefix', next),
    setSidepanelWorkState: next => setBoolField('sidepanelWorkState', next),
    setBellOnPending: next => setBoolField('bellOnPending', next),
    setBellOnTurnEnd: next => setBoolField('bellOnTurnEnd', next),
    setMascotMode,
    setColorMode,
    setOrientation,
    setSplitKeys,
    setLocale,
    setDetail,
    bindTerminal,
    resolveAutoTheme,
    rebuildTheme,
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    toPreferences,
    snapshot,
    save,
  }

  return store
}
