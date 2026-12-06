// ~/.dsh-trail/config.toml: named Hosts, optional SSH tunnels, UI defaults.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'smol-toml'
import { DOCUMENTED_PORTS, listenerPorts, probeCandidates } from './connect/probe.mjs'
import { PRESETS, SEMANTIC_ROLES, normalizeCapability, CONTRAST_LEVELS, normalizeContrast } from './ui/theme.mjs'
import { ART_PACKS, isValidArtPack } from './ui/art-pack.mjs'
import { CATEGORIES, LEVELS } from './ui/detail.mjs'
import { parseKey } from './ui/keymap.mjs'

export const CONFIG_DIR = path.join(os.homedir(), '.dsh-trail')
/**
 * DSH_TRAIL_CONFIG overrides the file, for tests and for several setups side by
 * side. The old DSH_TUI_CONFIG name is still honoured so existing setups and
 * scripts keep working.
 */
export const CONFIG_FILE = process.env.DSH_TRAIL_CONFIG
  ?? process.env.DSH_TUI_CONFIG
  ?? path.join(CONFIG_DIR, 'config.toml')

/**
 * Where `serve` keeps the frame cache, one file per Session. Overridable so a
 * test (and a second setup) never writes into the reader's own cache.
 */
export const CACHE_DIR = process.env.DSH_TRAIL_CACHE ?? path.join(CONFIG_DIR, 'cache')

export const MAX_CONFIG_BYTES = 256 * 1024

export const MCP_PERMISSIONS = Object.freeze(['read-only', 'allow-prompt-and-readwrite'])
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

const DEFAULTS = {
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
  details: {},
  keybindings: {},
}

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
  ]) {
    if (parsed[flagName] !== undefined && typeof parsed[flagName] !== 'boolean') {
      throw new Error('config: ' + flagName + ' must be a boolean')
    }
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
    mcpPermission,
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

/**
 * Walk the documented ports, then — only when the caller did not name its own
 * candidates — whatever else is listening on loopback. The desktop app picks a
 * random port, so the second half is the only way to find it; a caller that asks
 * about one specific Host (`--boot` waiting for it) must not trigger a scan.
 */
export async function probeHost(candidates, options = {}) {
  const bases = candidates ?? DOCUMENTED_PORTS.map(port => 'http://127.0.0.1:' + port)
  const scan = options.scan ?? candidates === undefined
  const found = await probeCandidates(bases, options)
  if (found || !scan) return found
  const known = new Set(bases)
  const rest = listenerPorts(options)
    .map(port => 'http://127.0.0.1:' + port)
    .filter(base => !known.has(base))
  return probeCandidates(rest, options)
}

export function loadConfig(filePath = CONFIG_FILE) {
  if (!fs.existsSync(filePath)) {
    return { hosts: [], ...DEFAULTS, details: {}, keybindings: {} }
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

/** Resolve one Host entry by name (or the first entry when unnamed). */
export function resolveHost(config, name) {
  if (name === undefined) {
    if (config.hosts.length === 0) {
      return { name: 'default', base: config.base, allow_insecure: false }
    }
    const first = config.hosts[0]
    return { ...first, base: first.base ?? config.base, allow_insecure: Boolean(first.allow_insecure ?? false) }
  }
  const found = config.hosts.find(host => host.name === name)
  if (!found) {
    const known = config.hosts.map(host => host.name).join(', ') || '(none)'
    throw new Error('config: no host named "' + name + '" — known: ' + known)
  }
  return { ...found, base: found.base ?? config.base, allow_insecure: Boolean(found.allow_insecure ?? false) }
}

/** Expand ~ (only ~, ~/..., ~\\...) and resolve relative cookie paths against the config directory. */
export function cookiePathFor(host) {
  const raw = typeof host?.cookie_file === 'string' ? host.cookie_file.trim() : ''
  if (!raw) return undefined
  let expanded = raw
  if (raw === '~') expanded = os.homedir()
  else if (raw.startsWith('~/') || raw.startsWith('~\\')) expanded = path.join(os.homedir(), raw.slice(2))
  return path.isAbsolute(expanded) ? expanded : path.join(CONFIG_DIR, expanded)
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
