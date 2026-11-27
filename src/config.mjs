// ~/.dsh-trail/config.toml: named Hosts, optional SSH tunnels, UI defaults.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'smol-toml'
import { DOCUMENTED_PORTS, listenerPorts, probeCandidates } from './connect/probe.mjs'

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

const DEFAULTS = {
  base: 'http://127.0.0.1:2830',
  splitKeys: 'tmux',
  orientation: 'vertical',
  details: {},
  theme: {},
  keybindings: {},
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

export function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return { hosts: [], ...DEFAULTS }
  let parsed
  try {
    parsed = parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
  } catch (error) {
    throw new Error('config: cannot parse ' + CONFIG_FILE + ' — ' + (error?.message ?? error))
  }
  const hosts = Array.isArray(parsed.hosts) ? parsed.hosts : []
  return {
    hosts,
    base: parsed.base ?? DEFAULTS.base,
    splitKeys: parsed.splitKeys ?? DEFAULTS.splitKeys,
    orientation: parsed.orientation ?? DEFAULTS.orientation,
    details: parsed.details ?? {},
    theme: parsed.theme ?? {},
    keybindings: parsed.keybindings ?? {},
  }
}

/** Resolve one Host entry by name (or the first entry when unnamed). */
export function resolveHost(config, name) {
  if (name === undefined) {
    if (config.hosts.length === 0) return { name: 'default', base: config.base }
    return config.hosts[0]
  }
  const found = config.hosts.find(host => host.name === name)
  if (!found) {
    const known = config.hosts.map(host => host.name).join(', ') || '(none)'
    throw new Error('config: no host named "' + name + '" — known: ' + known)
  }
  return found
}

/** Expand ~ and resolve relative cookie paths against the config directory. */
export function cookiePathFor(host) {
  const raw = host.cookie_file
  if (!raw) return undefined
  const expanded = raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : raw
  return path.isAbsolute(expanded) ? expanded : path.join(CONFIG_DIR, expanded)
}

export function sampleConfig() {
  return [
    '# dsh-trail',
    'base = "http://127.0.0.1:2830"',
    '',
    '[[hosts]]',
    'name = "local"',
    'base = "http://127.0.0.1:2830"',
    '',
    '# 远程：程序自己起 ssh 隧道，退出时收掉',
    '# [[hosts]]',
    '# name = "cloud"',
    '# base = "http://127.0.0.1:13080"',
    '# authority = "127.0.0.1:3080"',
    '# cookie_file = "cookies/cloud.cookie"',
    '# ssh = "cloud-server"',
    '# ssh_remote_port = 3080',
    '# ssh_local_port = 13080',
    '',
    '# 界面',
    '# 主题可以是预设名，也可以逐项覆盖（值是不带 ESC[ 前缀的 SGR 参数）',
    '# 预设：default / dark / light / mono',
    '# theme = "dark"',
    '# theme = { user = "36", tool = "33" }',
    '',
    '# 分屏前缀键：tmux（Ctrl+B）或 alt',
    '# splitKeys = "tmux"',
    '',
    '# 键位覆盖：动作 = 按键规格（写 null 解绑）',
    '# [keybindings]',
    '# "app:prefix" = "ctrl+t"',
    '',
    '# 详细程度：按类别分档',
    '# [details]',
    '# reasoning = "summary"   # hidden / summary / full',
    '# toolCall = "line"       # hidden / line / full',
    '# toolResult = "collapsed" # collapsed / summary / full',
    '# error = "line"          # line / full',
    '',
  ].join('\n')
}
