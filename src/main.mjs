#!/usr/bin/env node
// dsh-trail: attach to a running DSH Host from any terminal.
//
// This file only wires things together: parse the arguments, resolve the Host,
// start a tunnel when the config asks for one, and hand off to either the plain
// CLI or the full-screen session view.
import process from 'node:process'
import fs from 'node:fs'
import { createRpc } from './connect/rpc.mjs'
import { followSession, openStream } from './connect/stream.mjs'
import { signCookie, signCookieFromFile, homeDir } from './connect/credentials.mjs'
import { loadConfig, resolveHost, cookiePathFor, probeHost, CONFIG_FILE, CONFIG_DIR, sampleConfig } from './config.mjs'
import { createTunnel } from './connect/tunnel.mjs'
import { createCli } from './cli/commands.mjs'
import { openSession } from './ui/session-view.mjs'
// dsh-trail: attach to a running DSH Host from any terminal.

const argv = process.argv.slice(2)
const flag = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const BOOLEAN_FLAGS = new Set(['--probe', '--force'])
const positional = argv.filter((value, index) =>
  !value.startsWith('--')
  && !(index > 0 && argv[index - 1]?.startsWith('--') && !BOOLEAN_FLAGS.has(argv[index - 1])))

let config = { hosts: [], base: 'http://127.0.0.1:2830', details: {} }
let configError = null
try { config = loadConfig() } catch (error) { configError = String(error.message) }

const hostName = flag('--host')
const hostEntry = hostName === undefined && config.hosts.length === 0
  ? { base: process.env.DSH_TUI_BASE ?? config.base }
  : resolveHost(config, hostName)

let tunnel = null
if (hostEntry.ssh) {
  tunnel = createTunnel({
    ssh: hostEntry.ssh,
    localPort: Number(hostEntry.ssh_local_port ?? new URL(hostEntry.base).port),
    remotePort: Number(hostEntry.ssh_remote_port ?? 3080),
  })
  try { await tunnel.ready } catch (error) { console.error('dsh-trail: ' + error.message); process.exit(1) }
  process.on('exit', () => tunnel?.stop())
}

let resolvedBase = process.env.DSH_TUI_BASE ?? hostEntry.base ?? config.base
if (argv.includes('--probe')) {
  const found = await probeHost()
  if (!found) {
    console.error('dsh-trail: 没有 Host 应答（试过 2830 / 19387 / 38080）')
    process.exit(1)
  }
  resolvedBase = found
}
const BASE = resolvedBase
const authority = hostEntry.authority ?? new URL(BASE).host
const cookieFile = flag('--cookie-file')
  ?? (process.env.DSH_TUI_COOKIE_FILE)
  ?? cookiePathFor(hostEntry)
const cookie = cookieFile ? signCookieFromFile(cookieFile) : signCookie(authority)
const rpc = createRpc({ base: BASE, cookie, authority })

const [command, ...rest] = positional
const titleOf = item => {
  const raw = item.projections?.values?.title
  const text = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '')
  return text || '(untitled)'
}
const shortAge = timestamp => {
  if (!timestamp) return ''
  const minutes = Math.floor((Date.now() - timestamp) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时'
  return Math.floor(hours / 24) + ' 天'
}

function usage() {
  console.log('dsh-trail <command>')
  console.log('  list                     list sessions on ' + BASE)
  console.log('  tail <sessionId> [n]     print history, then follow live')
  console.log('  open <sessionId>         full-screen view (q quit, PgUp/PgDn scroll, G bottom)')
  console.log('  where                    show host, config, tunnel and credential source')
  console.log('  init [--force]           write a sample ~/.dsh-trail/config.toml')
  console.log('  --host <name>            pick a [[hosts]] entry from the config')
}

/**
 * Check the Session exists before taking over the screen. Without this a typo
 * lands you in a full-screen view that just says "disconnected" with nothing in
 * it, which reads like the tool is broken rather than the id being wrong.
 */
const open = async (id, initialPrompt) => {
  let known = false
  try {
    // projections answers for unknown ids too, so ask the list instead.
    const listed = await rpc('session/list', { _request: {} })
    known = (listed?.items ?? []).some(item => item.sessionId === id)
  } catch {
    known = false
  }
  if (!known) {
    console.error('dsh-trail: 没有这个会话：' + id)
    console.error('  用 dsh-trail list 看现有会话，或直接 dsh-trail 新建一个。')
    process.exitCode = 1
    return
  }
  await openSession({ sessionId: id, initialPrompt, BASE, cookie, rpc, config, followSession, openStream })
}
const cli = createCli({ rpc, BASE, cookie, followSession, open })

try {
  if (command === 'list') await cli.list()
  else if (command === 'tail') await cli.tail(rest)
  else if (command === 'open') await open(rest[0], rest[1])
  else if (command === undefined) await cli.home()
  else if (command === 'where') console.log(JSON.stringify({
    host: BASE,
    authority,
    tunnel: tunnel ? tunnel.describe() : null,
    configFile: CONFIG_FILE,
    configError,
    hosts: config.hosts.map(host => host.name),
    home: homeDir(),
  }, null, 1))
  else if (command === 'init') {
    if (fs.existsSync(CONFIG_FILE) && !argv.includes('--force')) {
      console.error('config exists: ' + CONFIG_FILE + ' (use --force to overwrite)')
      process.exitCode = 1
    } else {
      fs.mkdirSync(CONFIG_DIR, { recursive: true })
      fs.writeFileSync(CONFIG_FILE, sampleConfig())
      console.log('wrote ' + CONFIG_FILE)
    }
  }
  else usage()
} catch (error) {
  console.error('dsh-trail: ' + (error?.message ?? error))
  process.exitCode = 1
}
