// ~/.dsh-trail/config.toml: named Hosts, optional SSH tunnels, UI defaults.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'smol-toml'
import { PRESETS, SEMANTIC_ROLES, normalizeCapability, CONTRAST_LEVELS, normalizeContrast } from './ui/theme.mjs'
import { ART_PACKS, ART_PACK_OPTIONS, isValidArtPack, normalizeArtPack } from './ui/art-pack.mjs'
import { CATEGORIES, LEVELS } from './ui/detail.mjs'
import { parseKey } from './ui/keymap.mjs'
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  parseLocale,
  normalizeLocale,
  defineLabels,
} from './i18n.mjs'

import { configDir, configFile, cacheDir } from './paths.mjs'

// Re-derived on every module load, same as before the split: the config tests
// bust the module cache with a query string and expect the environment to win.
export const CONFIG_DIR = configDir()
export const CONFIG_FILE = configFile()
export const CACHE_DIR = cacheDir()
// The Host lookups moved to connect/host.mjs (same exports, same behaviour); this
// re-export keeps every existing `from '../config.mjs'` caller working.
export { probeHost, resolveHost, cookiePathFor } from './connect/host.mjs'

export const MAX_CONFIG_BYTES = 256 * 1024

export const MCP_PERMISSIONS = Object.freeze(['read-only', 'allow-prompt-and-readwrite'])
export const NOTIFY_PROTOCOLS = Object.freeze(['auto', 'osc9', 'osc777', 'both', 'off'])
export const CONTRAST_VALUES = CONTRAST_LEVELS
export { normalizeContrast }

export function normalizeStatusBarLayout(value) {
  if (typeof value === 'string') {
    const k = value.trim().toLowerCase()
    if (k === 'b' || k === 'top-double' || k === 'double') return 'B'
    if (k === 'c' || k === 'split-anchor' || k === 'split') return 'C'
  }
  return 'C'
}

export function normalizeProcessStyle(value) {
  if (value === 1 || value === 2 || value === 3) return value
  if (typeof value === 'string') {
    const k = value.trim().toLowerCase()
    if (k === '1' || k === 'rail') return 1
    if (k === '2' || k === 'tree') return 2
    if (k === '3' || k === 'pill') return 3
  }
  return 2
}

export const DEFAULT_CONFIG = Object.freeze({
  hosts: Object.freeze([]),
  base: 'http://127.0.0.1:3080',
  splitKeys: 'tmux',
  orientation: 'vertical',
  theme: 'midnight',
  artPack: 'default',
  contrast: 1.0,
  statusBarLayout: 'C',
  processStyle: 2,
  showSessionId: true,
  showBranch: true,
  showSparkline: true,
  colorMode: 'auto',
  syntaxHighlight: true,
  codeBlockPrefix: true,
  sidepanelWorkState: true,
  outerBorder: true,
  asciiArt: true,
  bellOnPending: true,
  bellOnTurnEnd: false,
  mcpPermission: 'read-only',
  locale: DEFAULT_LOCALE,
  details: Object.freeze({}),
  keybindings: Object.freeze({}),
})

const DEFAULTS = DEFAULT_CONFIG

// Display labels and descriptions for config options shared by Home Menu, slash commands, and completions.
const OPTION_LABELS = defineLabels('configOptions', {
  themeMidnightDesc: '深蓝（默认）',
  themeNordDesc: '低对比冷灰',
  themeMochaDesc: '暖调深色',
  themePaperDesc: '浅底黑字',
  themeVioletDesc: '浅底紫调',
  themeMonoDesc: '黑白单色',
  sysCollapsedDesc: '折叠为单行',
  sysHiddenDesc: '隐藏后台注入消息',
  sysFullDesc: '完整展开',
  layoutCLabel: 'C · 单行静态顶栏',
  layoutCDesc: '上身份 + 下分割线瞬态（默认）',
  layoutBLabel: 'B · 双层工作台顶栏',
  layoutBDesc: '双行状态、任务计数与配额条',
  style1Label: '1 · 统一左轨状态槽',
  style1Desc: '2 列状态槽 + 连续左轨',
  style2Label: '2 · 聚合步骤树',
  style2Desc: '可折叠分组 + 内联 Diff（默认）',
  style3Label: '3 · 语义微胶囊列',
  style3Desc: '着色锚点（basic16/NO_COLOR 降级为 [TAG]）',
  contrastSoftLabel: '0.9 · 柔和',
  contrastSoftDesc: '降低对比度，柔和护眼',
  contrastStdLabel: '1.0 · 标准（默认）',
  contrastStdDesc: '原始主题配色',
  contrastHighLabel: '1.15 · 高对比',
  contrastHighDesc: '增强前景色差，清晰锐利',
  boolSyntaxLabel: '代码语法高亮',
  boolSyntaxDesc: '代码块关键字着色',
  boolCodePrefixLabel: '代码块左侧竖线',
  boolCodePrefixDesc: '关闭后方便直接鼠标框选复制',
  boolSidepanelLabel: '侧栏 [work-state] 摘要',
  boolSidepanelDesc: '>=120 列时在右侧栏显示进展',
  boolOuterBorderLabel: '全屏外边框',
  boolOuterBorderDesc: '终端外围圆角边框',
  boolSessionIdLabel: '顶栏显示会话短 #ID',
  boolSessionIdDesc: '控制顶栏是否显示短会话 ID',
  boolBranchLabel: '顶栏显示目录与分支',
  boolBranchDesc: '控制顶栏是否显示工作目录与 Git 分支',
  boolSparklineLabel: '显示速率盲文微图',
  boolSparklineDesc: '在运行遥测旁显示输出速率走势',
  boolAsciiArtLabel: 'ASCII 装饰',
  boolAsciiArtDesc: '主菜单与空会话的鲸鱼娘 ASCII 图',
  boolBellPendingLabel: '待审批/提问响铃',
  boolBellPendingDesc: '收到审批或提问时响铃',
  boolBellTurnEndLabel: '回合结束响铃',
  boolBellTurnEndDesc: '回复完成时响铃',
  localeZhDesc: '简体中文（默认）',
  localeEnDesc: 'English',
})

export const THEME_OPTIONS = Object.freeze([
  Object.freeze({ id: 'midnight', label: 'midnight', get desc() { return OPTION_LABELS.themeMidnightDesc } }),
  Object.freeze({ id: 'nord-mist', label: 'nord-mist', get desc() { return OPTION_LABELS.themeNordDesc } }),
  Object.freeze({ id: 'catppuccin-mocha', label: 'catppuccin-mocha', get desc() { return OPTION_LABELS.themeMochaDesc } }),
  Object.freeze({ id: 'paper-light', label: 'paper-light', get desc() { return OPTION_LABELS.themePaperDesc } }),
  Object.freeze({ id: 'violet-frost', label: 'violet-frost', get desc() { return OPTION_LABELS.themeVioletDesc } }),
  Object.freeze({ id: 'mono', label: 'mono', get desc() { return OPTION_LABELS.themeMonoDesc } }),
])

export const SYSTEM_DETAIL_OPTIONS = Object.freeze([
  Object.freeze({ id: 'collapsed', label: 'collapsed', get desc() { return OPTION_LABELS.sysCollapsedDesc } }),
  Object.freeze({ id: 'hidden', label: 'hidden', get desc() { return OPTION_LABELS.sysHiddenDesc } }),
  Object.freeze({ id: 'full', label: 'full', get desc() { return OPTION_LABELS.sysFullDesc } }),
])

export const STATUS_BAR_LAYOUT_OPTIONS = Object.freeze([
  Object.freeze({ id: 'C', get label() { return OPTION_LABELS.layoutCLabel }, get desc() { return OPTION_LABELS.layoutCDesc } }),
  Object.freeze({ id: 'B', get label() { return OPTION_LABELS.layoutBLabel }, get desc() { return OPTION_LABELS.layoutBDesc } }),
])

export const PROCESS_STYLE_OPTIONS = Object.freeze([
  Object.freeze({ id: 1, get label() { return OPTION_LABELS.style1Label }, get desc() { return OPTION_LABELS.style1Desc } }),
  Object.freeze({ id: 2, get label() { return OPTION_LABELS.style2Label }, get desc() { return OPTION_LABELS.style2Desc } }),
  Object.freeze({ id: 3, get label() { return OPTION_LABELS.style3Label }, get desc() { return OPTION_LABELS.style3Desc } }),
])

export const CONTRAST_OPTIONS = Object.freeze([
  Object.freeze({ id: 0.9, get label() { return OPTION_LABELS.contrastSoftLabel }, get desc() { return OPTION_LABELS.contrastSoftDesc } }),
  Object.freeze({ id: 1.0, get label() { return OPTION_LABELS.contrastStdLabel }, get desc() { return OPTION_LABELS.contrastStdDesc } }),
  Object.freeze({ id: 1.15, get label() { return OPTION_LABELS.contrastHighLabel }, get desc() { return OPTION_LABELS.contrastHighDesc } }),
])

export const LOCALE_OPTIONS = Object.freeze([
  Object.freeze({ id: 'zh-CN', label: 'zh-CN', get desc() { return OPTION_LABELS.localeZhDesc } }),
  Object.freeze({ id: 'en', label: 'en', get desc() { return OPTION_LABELS.localeEnDesc } }),
])

export const BOOLEAN_PREF_OPTIONS = Object.freeze([
  Object.freeze({ id: 'pref-syntax', key: 'syntaxHighlight', get label() { return OPTION_LABELS.boolSyntaxLabel }, defaultValue: DEFAULT_CONFIG.syntaxHighlight, get desc() { return OPTION_LABELS.boolSyntaxDesc } }),
  Object.freeze({ id: 'pref-code-prefix', key: 'codeBlockPrefix', get label() { return OPTION_LABELS.boolCodePrefixLabel }, defaultValue: DEFAULT_CONFIG.codeBlockPrefix, get desc() { return OPTION_LABELS.boolCodePrefixDesc } }),
  Object.freeze({ id: 'pref-sidepanel-work', key: 'sidepanelWorkState', get label() { return OPTION_LABELS.boolSidepanelLabel }, defaultValue: DEFAULT_CONFIG.sidepanelWorkState, get desc() { return OPTION_LABELS.boolSidepanelDesc } }),
  Object.freeze({ id: 'pref-outer-border', key: 'outerBorder', get label() { return OPTION_LABELS.boolOuterBorderLabel }, defaultValue: DEFAULT_CONFIG.outerBorder, get desc() { return OPTION_LABELS.boolOuterBorderDesc } }),
  Object.freeze({ id: 'pref-show-session-id', key: 'showSessionId', get label() { return OPTION_LABELS.boolSessionIdLabel }, defaultValue: DEFAULT_CONFIG.showSessionId, get desc() { return OPTION_LABELS.boolSessionIdDesc } }),
  Object.freeze({ id: 'pref-show-branch', key: 'showBranch', get label() { return OPTION_LABELS.boolBranchLabel }, defaultValue: DEFAULT_CONFIG.showBranch, get desc() { return OPTION_LABELS.boolBranchDesc } }),
  Object.freeze({ id: 'pref-show-sparkline', key: 'showSparkline', get label() { return OPTION_LABELS.boolSparklineLabel }, defaultValue: DEFAULT_CONFIG.showSparkline, get desc() { return OPTION_LABELS.boolSparklineDesc } }),
  Object.freeze({ id: 'pref-ascii-art', key: 'asciiArt', get label() { return OPTION_LABELS.boolAsciiArtLabel }, defaultValue: DEFAULT_CONFIG.asciiArt, get desc() { return OPTION_LABELS.boolAsciiArtDesc } }),
  Object.freeze({ id: 'pref-bell-pending', key: 'bellOnPending', get label() { return OPTION_LABELS.boolBellPendingLabel }, defaultValue: DEFAULT_CONFIG.bellOnPending, get desc() { return OPTION_LABELS.boolBellPendingDesc } }),
  Object.freeze({ id: 'pref-bell-turn-end', key: 'bellOnTurnEnd', get label() { return OPTION_LABELS.boolBellTurnEndLabel }, defaultValue: DEFAULT_CONFIG.bellOnTurnEnd, get desc() { return OPTION_LABELS.boolBellTurnEndDesc } }),
])

export const CONFIG_OPTION_META = Object.freeze({
  theme: Object.freeze({ key: 'theme', type: 'theme', defaultValue: DEFAULT_CONFIG.theme, options: THEME_OPTIONS }),
  artPack: Object.freeze({ key: 'artPack', type: 'enum', defaultValue: DEFAULT_CONFIG.artPack, options: ART_PACK_OPTIONS, normalize: normalizeArtPack }),
  contrast: Object.freeze({ key: 'contrast', type: 'enum', defaultValue: DEFAULT_CONFIG.contrast, options: CONTRAST_OPTIONS, normalize: normalizeContrast }),
  statusBarLayout: Object.freeze({ key: 'statusBarLayout', type: 'enum', defaultValue: DEFAULT_CONFIG.statusBarLayout, options: STATUS_BAR_LAYOUT_OPTIONS, normalize: normalizeStatusBarLayout }),
  processStyle: Object.freeze({ key: 'processStyle', type: 'enum', defaultValue: DEFAULT_CONFIG.processStyle, options: PROCESS_STYLE_OPTIONS, normalize: normalizeProcessStyle }),
  orientation: Object.freeze({ key: 'orientation', type: 'enum', defaultValue: DEFAULT_CONFIG.orientation, values: Object.freeze(['vertical', 'horizontal']) }),
  splitKeys: Object.freeze({ key: 'splitKeys', type: 'enum', defaultValue: DEFAULT_CONFIG.splitKeys, values: Object.freeze(['tmux', 'alt']) }),
  colorMode: Object.freeze({ key: 'colorMode', type: 'string', defaultValue: DEFAULT_CONFIG.colorMode }),
  syntaxHighlight: Object.freeze({ key: 'syntaxHighlight', type: 'boolean', defaultValue: DEFAULT_CONFIG.syntaxHighlight }),
  codeBlockPrefix: Object.freeze({ key: 'codeBlockPrefix', type: 'boolean', defaultValue: DEFAULT_CONFIG.codeBlockPrefix }),
  sidepanelWorkState: Object.freeze({ key: 'sidepanelWorkState', type: 'boolean', defaultValue: DEFAULT_CONFIG.sidepanelWorkState }),
  outerBorder: Object.freeze({ key: 'outerBorder', type: 'boolean', defaultValue: DEFAULT_CONFIG.outerBorder }),
  showSessionId: Object.freeze({ key: 'showSessionId', type: 'boolean', defaultValue: DEFAULT_CONFIG.showSessionId }),
  showBranch: Object.freeze({ key: 'showBranch', type: 'boolean', defaultValue: DEFAULT_CONFIG.showBranch }),
  showSparkline: Object.freeze({ key: 'showSparkline', type: 'boolean', defaultValue: DEFAULT_CONFIG.showSparkline }),
  asciiArt: Object.freeze({ key: 'asciiArt', type: 'boolean', defaultValue: DEFAULT_CONFIG.asciiArt }),
  bellOnPending: Object.freeze({ key: 'bellOnPending', type: 'boolean', defaultValue: DEFAULT_CONFIG.bellOnPending }),
  bellOnTurnEnd: Object.freeze({ key: 'bellOnTurnEnd', type: 'boolean', defaultValue: DEFAULT_CONFIG.bellOnTurnEnd }),
  mcpPermission: Object.freeze({ key: 'mcpPermission', type: 'enum', defaultValue: DEFAULT_CONFIG.mcpPermission, values: MCP_PERMISSIONS }),
  locale: Object.freeze({ key: 'locale', type: 'enum', defaultValue: DEFAULT_CONFIG.locale, options: LOCALE_OPTIONS, normalize: normalizeLocale }),
  details: Object.freeze({ key: 'details', type: 'details', defaultValue: DEFAULT_CONFIG.details, categories: CATEGORIES, levels: LEVELS }),
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertHttpUrl(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('config: ' + label + ' must be an http/https URL string')
  }
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('config: ' + label + ' is not a valid URL: ' + value)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('config: ' + label + ' protocol must be http: or https: (got ' + url.protocol + ')')
  }
  return value
}

function validatePort(value, label) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error('config: ' + label + ' must be an integer between 1 and 65535 (got ' + String(value) + ')')
  }
  return value
}

function validateHost(raw, index) {
  const prefix = 'hosts[' + index + ']'
  if (!isPlainObject(raw)) {
    throw new Error('config: ' + prefix + ' must be a table/object')
  }
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || /[\x00-\x1f\x7f-\x9f]/.test(raw.name)) {
      throw new Error('config: ' + prefix + '.name must be a non-empty string without control chars')
    }
  }
  if (raw.base !== undefined) {
    assertHttpUrl(raw.base, prefix + '.base')
  }
  if (raw.authority !== undefined) {
    if (typeof raw.authority !== 'string' || raw.authority.length === 0 || /[\s\x00-\x1f\x7f]/.test(raw.authority)) {
      throw new Error('config: ' + prefix + '.authority must be a non-empty host[:port] without whitespace or control chars')
    }
  }
  if (raw.cookie_file !== undefined) {
    if (typeof raw.cookie_file !== 'string' || raw.cookie_file.trim().length === 0 || /[\r\n\x00]/.test(raw.cookie_file)) {
      throw new Error('config: ' + prefix + '.cookie_file must be a non-empty single-line path')
    }
  }
  if (raw.ssh !== undefined) {
    if (
      typeof raw.ssh !== 'string'
      || raw.ssh.length === 0
      || raw.ssh.length > 256
      || raw.ssh.startsWith('-')
      || /[\s\x00-\x1f\x7f]/.test(raw.ssh)
    ) {
      throw new Error('config: ' + prefix + '.ssh is invalid: ' + String(raw.ssh))
    }
  }
  if (raw.ssh_local_port !== undefined) {
    validatePort(raw.ssh_local_port, prefix + '.ssh_local_port')
  }
  if (raw.ssh_remote_port !== undefined) {
    validatePort(raw.ssh_remote_port, prefix + '.ssh_remote_port')
  }
  if (raw.allow_insecure !== undefined && typeof raw.allow_insecure !== 'boolean') {
    throw new Error('config: ' + prefix + '.allow_insecure must be a boolean')
  }
  return {
    ...raw,
    allow_insecure: Boolean(raw.allow_insecure ?? false),
  }
}

function validateTheme(theme) {
  if (theme === undefined) return DEFAULTS.theme
  // "auto" asks the terminal for its background at startup (see terminal-query.mjs).
  if (theme === 'auto') return theme
  if (typeof theme === 'string') {
    if (!Object.hasOwn(PRESETS, theme)) {
      throw new Error('config: unknown theme preset "' + theme + '" (expected one of: ' + Object.keys(PRESETS).join(', ') + ')')
    }
    return theme
  }
  if (!isPlainObject(theme)) {
    throw new Error('config: theme must be a preset name or table')
  }
  if (theme.preset !== undefined) {
    if (typeof theme.preset !== 'string' || !Object.hasOwn(PRESETS, theme.preset)) {
      throw new Error('config: unknown theme.preset "' + String(theme.preset) + '"')
    }
  }
  if (theme.name !== undefined) {
    if (typeof theme.name !== 'string' || !Object.hasOwn(PRESETS, theme.name)) {
      throw new Error('config: unknown theme.name "' + String(theme.name) + '"')
    }
  }
  for (const [key, value] of Object.entries(theme)) {
    if (key === 'preset' || key === 'name') continue
    if (!SEMANTIC_ROLES.includes(key)) {
      throw new Error('config: unknown theme role "' + key + '"')
    }
    if (typeof value !== 'string' || !/^[0-9;]*$/u.test(value)) {
      throw new Error('config: theme.' + key + ' must be an SGR parameter string matching /^[0-9;]*$/')
    }
  }
  return { ...theme }
}

function validateDetails(details) {
  if (details === undefined) return {}
  if (!isPlainObject(details)) {
    throw new Error('config: details must be a table/object')
  }
  const out = {}
  for (const [category, level] of Object.entries(details)) {
    if (!CATEGORIES.includes(category)) {
      throw new Error('config: unknown details category "' + category + '"')
    }
    if (!LEVELS[category].includes(level)) {
      throw new Error('config: details.' + category + ' must be one of: ' + LEVELS[category].join(', '))
    }
    out[category] = level
  }
  return out
}

function validateKeybindings(keybindings) {
  if (keybindings === undefined) return {}
  if (!isPlainObject(keybindings)) {
    throw new Error('config: keybindings must be a table/object')
  }
  const out = {}
  for (const [action, spec] of Object.entries(keybindings)) {
    if (spec === null || spec === '' || spec === false) {
      out[action] = spec
      continue
    }
    if (typeof spec !== 'string' || parseKey(spec) === null) {
      throw new Error('config: invalid keybinding for "' + action + '": ' + String(spec))
    }
    out[action] = spec
  }
  return out
}

function formatInvalidConfigValue(value) {
  if (typeof value === 'string') return JSON.stringify(value)
  if (value !== null && typeof value === 'object') {
    try { return JSON.stringify(value) } catch { return '[object]' }
  }
  return String(value)
}

export function validateConfig(parsed) {
  if (!isPlainObject(parsed)) {
    throw new Error('config: root must be a TOML table')
  }
  const base = parsed.base === undefined ? DEFAULTS.base : assertHttpUrl(parsed.base, 'base')

  let hosts = []
  if (parsed.hosts !== undefined) {
    if (!Array.isArray(parsed.hosts)) {
      throw new Error('config: hosts must be an array of [[hosts]] tables')
    }
    hosts = parsed.hosts.map((host, index) => validateHost(host, index))
  }

  const splitKeys = parsed.splitKeys === undefined ? DEFAULTS.splitKeys : parsed.splitKeys
  if (splitKeys !== 'tmux' && splitKeys !== 'alt') {
    throw new Error('config: splitKeys must be "tmux" or "alt" (got ' + formatInvalidConfigValue(splitKeys) + ')')
  }

  const orientation = parsed.orientation === undefined ? DEFAULTS.orientation : parsed.orientation
  if (orientation !== 'vertical' && orientation !== 'horizontal') {
    throw new Error('config: orientation must be "vertical" or "horizontal" (got ' + formatInvalidConfigValue(orientation) + ')')
  }

  const colorMode = parsed.colorMode === undefined ? DEFAULTS.colorMode : parsed.colorMode
  if (typeof colorMode !== 'string') {
    throw new Error('config: colorMode must be a string')
  }
  const normalizedColor = colorMode.trim().toLowerCase()
  if (normalizedColor !== 'auto' && normalizeCapability(normalizedColor) === null) {
    throw new Error('config: invalid colorMode "' + colorMode + '" (expected auto, truecolor, 256, 16, or none)')
  }

  for (const flagName of [
    'syntaxHighlight',
    'codeBlockPrefix',
    'sidepanelWorkState',
    'outerBorder',
    'asciiArt',
    'bellOnPending',
    'bellOnTurnEnd',
    'notifyOnBlur',
    'restoreWorkspace',
  ]) {
    if (parsed[flagName] !== undefined && typeof parsed[flagName] !== 'boolean') {
      throw new Error('config: ' + flagName + ' must be a boolean')
    }
  }

  let notifyTurnThresholdMs
  if (parsed.notifyTurnThresholdMs !== undefined) {
    if (!Number.isInteger(parsed.notifyTurnThresholdMs) || parsed.notifyTurnThresholdMs < 0) {
      throw new Error(
        'config: notifyTurnThresholdMs must be a non-negative integer (got '
        + formatInvalidConfigValue(parsed.notifyTurnThresholdMs)
        + ')',
      )
    }
    notifyTurnThresholdMs = parsed.notifyTurnThresholdMs
  }

  let notifyProtocol
  if (parsed.notifyProtocol !== undefined) {
    if (typeof parsed.notifyProtocol !== 'string') {
      throw new Error('config: notifyProtocol must be one of: ' + NOTIFY_PROTOCOLS.join(', '))
    }
    const normalizedProto = parsed.notifyProtocol.trim().toLowerCase()
    if (!NOTIFY_PROTOCOLS.includes(normalizedProto)) {
      throw new Error(
        'config: notifyProtocol must be one of: '
        + NOTIFY_PROTOCOLS.join(', ')
        + ' (got ' + formatInvalidConfigValue(parsed.notifyProtocol) + ')',
      )
    }
    notifyProtocol = normalizedProto
  }

  const artPack = parsed.artPack === undefined ? DEFAULTS.artPack : parsed.artPack
  if (!isValidArtPack(artPack)) {
    throw new Error(
      'config: artPack must be one of: '
      + ART_PACKS.join(', ')
      + ' (got '
      + formatInvalidConfigValue(artPack)
      + ')',
    )
  }

  let contrast = DEFAULTS.contrast
  if (parsed.contrast !== undefined) {
    if (
      typeof parsed.contrast !== 'number'
      || !Number.isFinite(parsed.contrast)
      || !CONTRAST_VALUES.includes(parsed.contrast)
    ) {
      throw new Error('config: contrast must be one of: 0.9, 1.0, 1.15')
    }
    contrast = parsed.contrast
  }

  const mcpPermission = parsed.mcpPermission === undefined ? DEFAULTS.mcpPermission : parsed.mcpPermission
  if (!MCP_PERMISSIONS.includes(mcpPermission)) {
    throw new Error(
      'config: mcpPermission must be one of '
      + MCP_PERMISSIONS.map(value => '"' + value + '"').join(' or ')
      + ' (got ' + formatInvalidConfigValue(mcpPermission) + ')',
    )
  }

  let locale = DEFAULTS.locale
  if (parsed.locale !== undefined) {
    const parsedLocale = parseLocale(parsed.locale)
    if (!parsedLocale) {
      throw new Error(
        'config: locale must be one of: '
        + SUPPORTED_LOCALES.join(', ')
        + ' (got ' + formatInvalidConfigValue(parsed.locale) + ')',
      )
    }
    locale = parsedLocale
  }

  return {
    hosts,
    base,
    splitKeys,
    orientation,
    theme: validateTheme(parsed.theme),
    artPack,
    contrast,
    statusBarLayout: normalizeStatusBarLayout(parsed.statusBarLayout),
    processStyle: normalizeProcessStyle(parsed.processStyle),
    showSessionId: typeof parsed.showSessionId === 'boolean' ? parsed.showSessionId : DEFAULTS.showSessionId,
    showBranch: typeof parsed.showBranch === 'boolean' ? parsed.showBranch : DEFAULTS.showBranch,
    showSparkline: typeof parsed.showSparkline === 'boolean' ? parsed.showSparkline : DEFAULTS.showSparkline,
    colorMode: normalizedColor === 'auto' ? 'auto' : normalizeCapability(normalizedColor),
    syntaxHighlight: parsed.syntaxHighlight ?? DEFAULTS.syntaxHighlight,
    codeBlockPrefix: parsed.codeBlockPrefix ?? DEFAULTS.codeBlockPrefix,
    sidepanelWorkState: parsed.sidepanelWorkState ?? DEFAULTS.sidepanelWorkState,
    outerBorder: parsed.outerBorder ?? DEFAULTS.outerBorder,
    asciiArt: parsed.asciiArt ?? DEFAULTS.asciiArt,
    bellOnPending: parsed.bellOnPending ?? DEFAULTS.bellOnPending,
    bellOnTurnEnd: parsed.bellOnTurnEnd ?? DEFAULTS.bellOnTurnEnd,
    ...(parsed.notifyOnBlur !== undefined ? { notifyOnBlur: parsed.notifyOnBlur } : {}),
    ...(parsed.restoreWorkspace !== undefined ? { restoreWorkspace: parsed.restoreWorkspace } : {}),
    ...(notifyTurnThresholdMs !== undefined ? { notifyTurnThresholdMs } : {}),
    ...(notifyProtocol !== undefined ? { notifyProtocol } : {}),
    mcpPermission,
    locale,
    details: validateDetails(parsed.details),
    keybindings: validateKeybindings(parsed.keybindings),
  }
}

export function parseConfigText(text, filePath = CONFIG_FILE) {
  let parsed
  try {
    parsed = parse(text)
  } catch (error) {
    throw new Error('config: cannot parse ' + filePath + ' — ' + (error?.message ?? error))
  }
  return validateConfig(parsed)
}

export function loadConfig(filePath = CONFIG_FILE) {
  if (!fs.existsSync(filePath)) {
    return { ...DEFAULTS, hosts: [], details: {}, keybindings: {} }
  }
  const stat = fs.statSync(filePath)
  if (!stat.isFile()) {
    throw new Error('config: not a regular file: ' + filePath)
  }
  if (stat.size > MAX_CONFIG_BYTES) {
    throw new Error('config: file exceeds ' + MAX_CONFIG_BYTES + ' bytes: ' + filePath)
  }
  return parseConfigText(fs.readFileSync(filePath, 'utf8'), filePath)
}

export function sampleConfig() {
  return [
    '# dsh-trail config (~/.dsh-trail/config.toml)',
    'base = "http://127.0.0.1:3080"',
    '',
    '[[hosts]]',
    'name = "local"',
    'base = "http://127.0.0.1:3080"',
    '',
    '# 远程 Host（自动拉起 SSH 隧道，退出时关闭）',
    '# [[hosts]]',
    '# name = "cloud"',
    '# base = "http://127.0.0.1:13080"',
    '# authority = "127.0.0.1:3080"',
    '# cookie_file = "cookies/cloud.cookie"',
    '# ssh = "<remote-ssh-alias>"',
    '# ssh_remote_port = 3080',
    '# ssh_local_port = 13080',
    '# allow_insecure = false   # 非回环明文 http/ws 默认拒绝，设为 true 放行',
    '',
    '# 主题与界面：midnight / nord-mist / catppuccin-mocha / paper-light / violet-frost / mono',
    '# theme = "midnight"',
    '# theme = { preset = "midnight", user = "36", tool = "33" }',
    '# artPack = "default"          # 视觉风格：default / engineering / atelier',
    '# contrast = 1.0               # 对比度微调：0.9（柔和）/ 1.0（标准）/ 1.15（高对比）',
    '# statusBarLayout = "C"        # 顶栏布局：B（双层工作台）/ C（单行静态身份 + 输入分割线瞬态）',
    '# processStyle = 2             # 过程事件风格：1（左轨）/ 2（聚合步骤树）/ 3（语义微胶囊）',
    '# showSessionId = true         # 顶栏显示会话短 ID',
    '# showBranch = true            # 顶栏显示工作目录与 Git 分支',
    '# showSparkline = true         # 状态遥测显示盲文速率微图',
    '# colorMode = "auto"           # auto / truecolor / 256 / 16 / none',
    '# syntaxHighlight = true       # 代码块语法高亮',
    '# codeBlockPrefix = true       # 代码块左侧竖线（false 方便直接框选复制）',
    '# sidepanelWorkState = true    # 宽屏侧栏显示 [work-state]',
    '# outerBorder = true           # 全屏外边框',
    '# asciiArt = true              # 主菜单与空会话 ASCII 图',
    '# bellOnPending = true         # 待审批/提问时响铃',
    '# bellOnTurnEnd = false        # 回合结束时响铃',
    '# restoreWorkspace = false     # 正常退出时在本地保存布局及明文草稿，下次无参数启动时恢复',
    '# notifyOnBlur = true          # 终端失焦时发送桌面通知（OSC 9 / OSC 777）',
    '# notifyTurnThresholdMs = 10000 # 失焦长回合完成通知阈值（毫秒，0 表示每轮都通知）',
    '# notifyProtocol = "auto"      # 桌面通知协议：auto / osc9 / osc777 / both / off',
    '',
    '# 分屏：splitKeys = "tmux" (Ctrl+B) | "alt"；orientation = "vertical" | "horizontal"',
    '# splitKeys = "tmux"',
    '# orientation = "vertical"',
    '',
    '# MCP Server 权限边界：read-only（默认，写操作需确认）| allow-prompt-and-readwrite（放行写操作）',
    '# mcpPermission = "read-only"',
    '',
    '# 自定义键位（设为 null / false 解绑）',
    '# [keybindings]',
    '# "app:prefix" = "ctrl+t"',
    '',
    '# 消息详细度（会话内可用 /details 实时调整）',
    '# [details]',
    '# system = "collapsed"      # hidden / collapsed / full',
    '# job = "line"              # hidden / line / full',
    '# approval = "line"         # hidden / line / full',
    '# reasoning = "summary"     # hidden / summary / full',
    '# toolCall = "line"         # hidden / line / full',
    '# toolResult = "collapsed"  # collapsed / summary / full',
    '# error = "line"            # line / full',
    '# attachment = "line"       # line / full',
    '# subagent = "collapsed"    # collapsed / inline',
    '',
  ].join('\n')
}

export const USER_PREF_KEYS = Object.freeze([
  'theme',
  'artPack',
  'contrast',
  'statusBarLayout',
  'processStyle',
  'showSessionId',
  'showBranch',
  'showSparkline',
  'orientation',
  'splitKeys',
  'syntaxHighlight',
  'codeBlockPrefix',
  'sidepanelWorkState',
  'outerBorder',
  'asciiArt',
  'bellOnPending',
  'bellOnTurnEnd',
  'locale',
])

const PREF_KEYS = USER_PREF_KEYS

function formatTomlValue(value) {
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  return null
}

/** The active [name] table's header and the line where the next table starts. */
function findSectionRange(lines, name) {
  const headerRe = new RegExp('^\\s*\\[\\s*' + name + '\\s*\\]\\s*(?:#.*)?$')
  const headerIdx = lines.findIndex(line => headerRe.test(line))
  if (headerIdx === -1) return null
  let end = lines.length
  for (let i = headerIdx + 1; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i])) { end = i; break }
  }
  return { headerIdx, end }
}

/** Index of a root-level `theme = { ... }` inline table, or -1. A commented line is not one. */
function findRootInlineTheme(lines) {
  const stop = lines.findIndex(line => /^\s*\[/.test(line))
  const end = stop === -1 ? lines.length : stop
  for (let i = 0; i < end; i += 1) {
    if (/^\s*theme\s*=\s*\{/.test(lines[i])) return i
  }
  return -1
}

/**
 * Read `{ preset = "dark", user = "1;36" }` off one line. Returns null for a table
 * that spans lines -- rewriting one of those from here would need a real parser.
 */
function parseInlineTheme(line) {
  const open = line.indexOf('{')
  const close = line.lastIndexOf('}')
  if (open === -1 || close < open) return null
  const body = line.slice(open + 1, close)
  const out = {}
  for (const match of body.matchAll(/([A-Za-z_][\w-]*)\s*=\s*"([^"]*)"/gu)) out[match[1]] = match[2]
  return Object.keys(out).length > 0 ? out : null
}

/** Make sure an active [name] table exists, uncommenting the template when present. */
function ensureSection(lines, name) {
  if (findSectionRange(lines, name)) return
  const commentedRe = new RegExp('^\\s*#\\s*\\[\\s*' + name + '\\s*\\]')
  const commentedIdx = lines.findIndex(line => commentedRe.test(line))
  if (commentedIdx !== -1) {
    lines[commentedIdx] = '[' + name + ']'
    return
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
  lines.push('', '[' + name + ']')
}

/** Replace key = ... inside [name], reusing its commented template line, or insert it. */
function setSectionEntry(lines, name, key, assignment) {
  const range = findSectionRange(lines, name)
  if (!range) return false
  const activeRe = new RegExp('^\\s*' + key + '\\s*=')
  const commentedRe = new RegExp('^\\s*#\\s*' + key + '\\s*=')
  for (let i = range.headerIdx + 1; i < range.end; i += 1) {
    if (activeRe.test(lines[i])) { lines[i] = assignment; return true }
  }
  for (let i = range.headerIdx + 1; i < range.end; i += 1) {
    if (commentedRe.test(lines[i])) { lines[i] = assignment; return true }
  }
  let insertAt = range.end
  while (insertAt > range.headerIdx + 1 && lines[insertAt - 1].trim() === '') insertAt -= 1
  lines.splice(insertAt, 0, assignment)
  return true
}

/**
 * Persist user UI preferences into config.toml without clobbering [[hosts]] or comments.
 * Validates the resulting TOML via parseConfigText() before writing to disk.
 */
export function saveUserPreferences(prefs = {}, filePath = CONFIG_FILE) {
  const existing = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf8')
    : sampleConfig()

  const lines = existing.split(/\r?\n/)

  // A root-level inline table is a theme table as far as TOML is concerned: writing
  // either a flat `theme` key or a [theme] heading beside it is a duplicate key and
  // the whole save fails. Normalise it into heading form before anything else looks
  // at the file.
  const inlineIdx = findRootInlineTheme(lines)
  let inlineTheme = null
  let inlineUnparsed = false
  if (inlineIdx !== -1) {
    const parsed = parseInlineTheme(lines[inlineIdx])
    if (parsed) {
      inlineTheme = parsed
      lines.splice(inlineIdx, 1)
    } else {
      // Built from an earlier line and closed on a later one. Rewriting it without a
      // real TOML parser is not worth it; say so instead of failing later with a
      // duplicate-key error the user cannot act on.
      inlineUnparsed = true
    }
  }
  const inlineRoles = inlineTheme
    ? Object.fromEntries(Object.entries(inlineTheme).filter(([key]) => key !== 'preset' && key !== 'name'))
    : null

  let firstSectionIdx = lines.findIndex(line => /^\s*\[/.test(line))
  if (firstSectionIdx === -1) firstSectionIdx = lines.length

  // TOML cannot carry both `theme = "..."` and a [theme] table: the table wins.
  const themeValue = Object.hasOwn(prefs, 'theme') ? prefs.theme : (inlineTheme ?? undefined)
  const themeTable = findSectionRange(lines, 'theme') !== null
  const themeInTable = themeTable || isPlainObject(themeValue) || inlineTheme !== null || inlineUnparsed

  const pendingRootInserts = []
  for (const key of PREF_KEYS) {
    if (!Object.hasOwn(prefs, key)) continue
    if (key === 'theme' && themeInTable) continue
    let val = prefs[key]
    if (key === 'statusBarLayout') {
      val = normalizeStatusBarLayout(val)
    } else if (key === 'processStyle') {
      val = normalizeProcessStyle(val)
    } else if (key === 'contrast') {
      val = normalizeContrast(val)
    } else if (key === 'locale') {
      val = normalizeLocale(val)
    } else if (key === 'showSessionId' || key === 'showBranch' || key === 'showSparkline') {
      val = typeof val === 'boolean' ? val : DEFAULTS[key]
    }
    const formatted = key === 'contrast'
      ? (val === 1 ? '1.0' : String(val))
      : formatTomlValue(val)
    if (formatted === null) continue
    const assignment = `${key} = ${formatted}`
    const activeRe = new RegExp(`^\\s*${key}\\s*=`)
    const commentedRe = new RegExp(`^\\s*#\\s*${key}\\s*=`)
    let hit = -1
    for (let i = 0; i < firstSectionIdx; i += 1) {
      if (activeRe.test(lines[i])) { hit = i; break }
    }
    if (hit === -1) {
      for (let i = 0; i < firstSectionIdx; i += 1) {
        if (commentedRe.test(lines[i])) { hit = i; break }
      }
    }
    if (hit !== -1) {
      lines[hit] = assignment
    } else {
      pendingRootInserts.push(assignment)
    }
  }

  if (pendingRootInserts.length > 0) {
    let insertAt = firstSectionIdx
    while (insertAt > 0 && lines[insertAt - 1].trim() === '') insertAt -= 1
    lines.splice(insertAt, 0, ...pendingRootInserts)
  }

  if (themeInTable) {
    if (inlineUnparsed) {
      throw new Error('config: theme = { ... } spans several lines; rewrite it as a [theme] table before saving preferences')
    }
    if (!themeTable) ensureSection(lines, 'theme')
    const themeEntries = new Map()
    // Role overrides are not part of what the caller chose; they came from the file
    // (an inline table or an existing [theme] heading) and survive either form.
    if (inlineRoles) {
      for (const role of SEMANTIC_ROLES) {
        if (typeof inlineRoles[role] === 'string') themeEntries.set(role, inlineRoles[role])
      }
    }
    if (isPlainObject(themeValue)) {
      for (const key of ['preset', 'name']) {
        if (typeof themeValue[key] === 'string' && themeValue[key] !== '') themeEntries.set(key, themeValue[key])
      }
      for (const role of SEMANTIC_ROLES) {
        if (typeof themeValue[role] === 'string') themeEntries.set(role, themeValue[role])
      }
    } else if (typeof themeValue === 'string' && themeValue !== '') {
      // A preset chosen from the menu keeps the table's role overrides.
      themeEntries.set('preset', themeValue)
    }
    for (const [key, value] of themeEntries) {
      setSectionEntry(lines, 'theme', key, key + ' = ' + JSON.stringify(value))
    }
    // A flat root assignment left behind would be the same key twice.
    let rootEnd = lines.findIndex(line => /^\s*\[/.test(line))
    if (rootEnd === -1) rootEnd = lines.length
    for (let i = 0; i < rootEnd; i += 1) {
      if (/^\s*theme\s*=/.test(lines[i])) lines[i] = '# ' + lines[i]
    }
  }

  const detailEntries = []
  if (isPlainObject(prefs.details)) {
    for (const category of CATEGORIES) {
      if (!Object.hasOwn(prefs.details, category)) continue
      const level = prefs.details[category]
      if (!LEVELS[category].includes(level)) continue
      detailEntries.push([category, category + ' = ' + JSON.stringify(level)])
    }
  }
  if (detailEntries.length > 0) {
    ensureSection(lines, 'details')
    for (const [category, assignment] of detailEntries) {
      setSectionEntry(lines, 'details', category, assignment)
    }
  }

  const nextText = lines.join('\n').replace(/\n*$/, '\n')
  parseConfigText(nextText, filePath)

  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700) } catch {}
  }
  // Write beside the target and rename over it: a crash or a failed write leaves
  // the old config intact and never exposes a half-written file.
  const tmpPath = filePath + '.' + process.pid + '.' + crypto.randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmpPath, nextText, { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') {
      try { fs.chmodSync(tmpPath, 0o600) } catch {}
    }
    fs.renameSync(tmpPath, filePath)
  } catch (error) {
    try { fs.unlinkSync(tmpPath) } catch {}
    throw error
  }
  return filePath
}
