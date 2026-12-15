#!/usr/bin/env node
// dsh-trail: attach to a running DSH Host from any terminal.
//
// This file only wires things together: parse the arguments, resolve the Host,
// start a tunnel when the config asks for one, and hand off to either the plain
// CLI, MCP, serve daemon, or full-screen session view.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { homeDir, credentialsFile } from './connect/credentials.mjs'
import { createConnectionManager } from './connect/attach.mjs'
import { isLoopbackHost } from './connect/rpc.mjs'
import {
  DEFAULT_CONFIG,
  loadConfig,
  resolveHost,
  cookiePathFor,
  CONFIG_FILE,
  CACHE_DIR,
  sampleConfig,
  saveUserPreferences,
} from './config.mjs'
import { parseArgs, formatUsage, KNOWN_COMMANDS } from './cli/args.mjs'
import { createCli } from './cli/commands.mjs'
import { workspaceState, restoreLayout } from './cli/workspace-state.mjs'
import { cacheLines } from './cli/cache.mjs'
import { runDoctor } from './cli/doctor.mjs'
import { runMcp } from './cli/mcp-cmd.mjs'
import { createDaemonActions, runServe, runServeStatus, runServeStop } from './cli/serve-cmd.mjs'
import { ensurePrivateDir, ensurePrivateFile } from './private-fs.mjs'
import { createAppearanceStore } from './ui/appearance-store.mjs'
import { openSession } from './ui/session-view.mjs'
import { refreshGitBranch } from './ui/session-metrics.mjs'
import { buildSessionIndex } from './ui/session-index.mjs'
import { cacheDigest, digestLine } from './daemon/digest.mjs'
import { cachePath } from './cache.mjs'
import { stripTerminalControls } from './render/sanitize.mjs'
import { getBuildInfo, getBundledConfigExample, getVersion, runtimeMode } from './runtime.mjs'
import { defineLabels, resolveLocale, setLocale } from './i18n.mjs'

// Wording the entry path prints: startup, arguments, and connection.
const LABELS = defineLabels('main', {
  saveWorkspaceFailed: '未能保存工作现场，当前草稿未保存。',
  configUnreadable: file => '配置文件读不出来：' + file,
  configFixHint: '修复配置或通过 DSH_TRAIL_CONFIG 指定其他文件（dsh-trail where 可查当前路径）。',
  initRefused: file => 'config exists: ' + file + ' (use --force to overwrite)',
  initWrote: file => 'wrote ' + file,
  initExists: file => '配置文件已存在：' + file,
  initCreated: file => '已生成配置：' + file,

  unknownCommand: command => '不认识这个命令：' + command,
  unknownCommandHint: 'dsh-trail --help 看全部子命令。',
  hostResolveHint: 'dsh-trail where 看已配置的 Host；没有的话 dsh-trail init 写一份样例。',
  badBootTimeout: value => '--boot-timeout 要是大于 0 的数字：' + value,

  cookieFileMissing: file => '找不到 cookie 文件：' + file,
  cookieFileHint: '远程 Host 需从对端复制 cookie 到该路径（建议 0600）；本机无需 cookie_file。',
  credentialUnreadable: file => '读不到 dsh 的凭据：' + file,
  credentialHint: '先运行 dsh --profile <name> 或 dsh-trail --boot <profile> 生成；远程 Host 请使用 --cookie-file。',
  hostUnreachable: base => '连不上 Host：' + base,
  hostSettingsHint: '用 dsh-trail where 看当前 Host 设置；Host 没起来的话先把它启起来。',
  hostStartHint: '请确认 Host 已启动，或用 dsh-trail where 查看当前地址。',
  noSuchSession: id => '没有这个会话：' + id,
  sessionListHint: '用 dsh-trail list 看现有会话，或直接 dsh-trail 新建一个。',
  authFailed: message => '鉴权失败 (401)：' + message,
  bootTokenSpent: base => base + ' 上已有 Host 运行且启动令牌已消耗，请关闭后重试 --boot 或直连桌面版 Host。',
  webTokenHint: 'web 模式需通过 --boot 获取启动令牌 cookie。',
})

process.stdout?.on?.('error', error => {
  if (error?.code === 'EPIPE') process.exit(0)
})
process.stderr?.on?.('error', error => {
  if (error?.code === 'EPIPE') return
})

const printError = text => {
  console.error(stripTerminalControls(String(text ?? ''), { preserveNewlines: true }))
}

function usage(baseDisplay) {
  for (const line of formatUsage(getVersion(), baseDisplay)) console.log(line)
}

function writeInitConfig(configPath, { force = false } = {}) {
  if (fs.existsSync(configPath) && !force) {
    return { created: false, path: configPath }
  }
  ensurePrivateDir(path.dirname(configPath))
  const example = getBundledConfigExample(sampleConfig)
  fs.writeFileSync(configPath, example, { mode: 0o600 })
  ensurePrivateFile(configPath)
  return { created: true, path: configPath }
}

function resolveHostPreview(config, hostName, baseFromEnv) {
  return hostName === undefined && config.hosts.length === 0
    ? { base: baseFromEnv ?? config.base, allow_insecure: false }
    : resolveHost(config, hostName)
}

function buildWherePayload({
  host,
  authority,
  allowInsecure,
  sourceLabel,
  tunnel,
  boot = null,
  configFile,
  configError,
  hostError = null,
  credentials,
  cacheDir,
  hosts,
}) {
  return {
    version: getVersion(),
    runtime: runtimeMode(),
    host,
    authority,
    ...(sourceLabel !== undefined ? { sourceLabel } : {}),
    allowInsecure,
    ...(tunnel !== undefined ? { tunnel } : {}),
    ...(boot !== undefined ? { boot } : {}),
    configFile,
    ...(configError !== undefined ? { configError } : {}),
    ...(hostError ? { hostError } : {}),
    credentials,
    cacheDir,
    hosts,
    home: homeDir(),
  }
}

function buildDoctorDeps({
  config,
  configError,
  configFile,
  hostName,
  cookieFileFlag,
  cacheDirFlag,
  baseFromEnv,
  cookieFromEnv,
}) {
  return {
    config,
    configError,
    configFile,
    hostName,
    cookieFileFlag,
    cacheDirFlag,
    baseFromEnv,
    cookieFromEnv,
  }
}

function buildConnectionOptions({
  config,
  hostEntry,
  hostName,
  base,
  baseFromEnv,
  explicitProbe,
  cookieFile,
  cookieFromEnv,
  cacheRoot,
  bootProfile,
  bootPort,
  bootCommand,
  bootTimeoutMs,
}) {
  return {
    config,
    hostEntry,
    hostName,
    base,
    baseFromEnv,
    explicitProbe,
    cookieFile,
    cookieFromEnv,
    cacheRoot,
    bootProfile,
    bootPort,
    bootCommand,
    bootTimeoutMs,
  }
}

async function main() {
  const rawArgv = process.argv.slice(2)
  let parsed
  try {
    parsed = parseArgs(rawArgv)
  } catch (error) {
    printError('dsh-trail: ' + (error?.message ?? error))
    process.exitCode = 1
    return
  }

  const { positional, flag, flags, hasFlag } = parsed
  const [command, ...rest] = positional

  const BASE_FROM_ENV = (process.env.DSH_TRAIL_BASE?.trim() || process.env.DSH_TUI_BASE?.trim()) || undefined
  const COOKIE_FROM_ENV = process.env.DSH_TRAIL_COOKIE_FILE ?? process.env.DSH_TUI_COOKIE_FILE
  const CACHE_ROOT = flag('--cache-dir') ?? CACHE_DIR
  const CONFIG_PATH = flag('--config') ?? CONFIG_FILE
  const hostName = flag('--host')

  let config = { ...DEFAULT_CONFIG, hosts: [], details: {}, keybindings: {} }
  let configError = null
  try {
    config = loadConfig(CONFIG_PATH)
  } catch (error) {
    configError = String(error?.message ?? error)
  }
  setLocale(resolveLocale({ config, env: process.env }))

  let previewBase = BASE_FROM_ENV ?? config.base
  try {
    const previewHost = resolveHostPreview(config, hostName, BASE_FROM_ENV)
    previewBase = BASE_FROM_ENV ?? previewHost.base ?? config.base
  } catch {}

  // Early routes: --help, --version, doctor, init, cache, where, serve --status/--stop
  if (hasFlag('--help') || hasFlag('-h')) {
    usage(previewBase)
    return
  }

  if (hasFlag('--version') || hasFlag('-v')) {
    const info = getBuildInfo()
    const suffix = info.commit ? ' (' + info.commit.slice(0, 7) + ', ' + info.mode + ')' : ''
    console.log('dsh-trail ' + info.version + suffix)
    return
  }

  if (command === 'doctor') {
    const result = await runDoctor(rawArgv, buildDoctorDeps({
      config,
      configError,
      configFile: CONFIG_PATH,
      hostName,
      cookieFileFlag: flag('--cookie-file'),
      cacheDirFlag: flag('--cache-dir'),
      baseFromEnv: BASE_FROM_ENV,
      cookieFromEnv: COOKIE_FROM_ENV,
    }))
    process.exitCode = result?.exitCode ?? 1
    return
  }

  if (command === 'cache') {
    for (const line of cacheLines({ root: CACHE_ROOT, only: rest[0] })) console.log(line)
    return
  }

  if (command === 'serve' && hasFlag('--status')) {
    await runServeStatus(CACHE_ROOT)
    return
  }

  if (command === 'serve' && hasFlag('--stop')) {
    await runServeStop(CACHE_ROOT, { printError })
    return
  }

  if (configError && command !== 'where' && !(command === 'init' && hasFlag('--force'))) {
    printError('dsh-trail: ' + LABELS.configUnreadable(CONFIG_PATH))
    printError('  ' + configError)
    printError('  ' + LABELS.configFixHint)
    process.exitCode = 1
    return
  }

  if (command === 'init') {
    const res = writeInitConfig(CONFIG_PATH, { force: hasFlag('--force') })
    if (!res.created) {
      printError(LABELS.initRefused(CONFIG_PATH))
      process.exitCode = 1
      return
    }
    console.log(LABELS.initWrote(CONFIG_PATH))
    return
  }

  if (command === 'where') {
    let whereHostEntry = { base: BASE_FROM_ENV ?? config.base, allow_insecure: false }
    let hostError = null
    try {
      whereHostEntry = resolveHostPreview(config, hostName, BASE_FROM_ENV)
    } catch (error) {
      hostError = String(error?.message ?? error)
    }
    const whereBase = BASE_FROM_ENV ?? whereHostEntry.base ?? config.base
    let whereAuthority = whereHostEntry.authority ?? null
    if (!whereAuthority) {
      try { whereAuthority = new URL(whereBase).host } catch {}
    }
    const whereCookieFile = flag('--cookie-file') ?? COOKIE_FROM_ENV ?? cookiePathFor(whereHostEntry)
    console.log(JSON.stringify(buildWherePayload({
      host: whereBase,
      authority: whereAuthority,
      allowInsecure: Boolean(whereHostEntry?.allow_insecure),
      tunnel: whereHostEntry?.ssh
        ? {
            ssh: whereHostEntry.ssh,
            localPort: whereHostEntry.ssh_local_port ?? null,
            remotePort: whereHostEntry.ssh_remote_port ?? 3080,
          }
        : null,
      boot: null,
      configFile: CONFIG_PATH,
      configError,
      hostError,
      credentials: whereCookieFile ?? credentialsFile(),
      cacheDir: CACHE_ROOT,
      hosts: config.hosts.map(host => host.name),
    }), null, 1))
    return
  }

  if (command !== undefined && !KNOWN_COMMANDS.has(command)) {
    // A typo must be distinguishable from success in a pipeline: the usage still
    // goes to stdout (so `dsh-trail bogus | grep` reads), the verdict does not.
    printError('dsh-trail: ' + LABELS.unknownCommand(command))
    printError('  ' + LABELS.unknownCommandHint)
    usage(previewBase)
    process.exitCode = 1
    return
  }

  // Host resolution, auto-probe, transport policy, tunnel, boot, and credential signing
  let hostEntry
  try {
    hostEntry = resolveHostPreview(config, hostName, BASE_FROM_ENV)
  } catch (error) {
    printError('dsh-trail: ' + (error?.message ?? error))
    printError('  ' + LABELS.hostResolveHint)
    process.exitCode = 1
    return
  }

  const bootProfile = flag('--boot')
  const rawBootTimeout = flag('--boot-timeout')
  let bootTimeoutSec = 30
  if (rawBootTimeout !== undefined) {
    bootTimeoutSec = Number(rawBootTimeout)
    if (!Number.isFinite(bootTimeoutSec) || bootTimeoutSec <= 0) {
      printError('dsh-trail: ' + LABELS.badBootTimeout(rawBootTimeout))
      process.exitCode = 1
      return
    }
  }

  const seenWarnings = new Set()
  let tuiActive = false
  let serveWarnSink = null
  const emitWarning = msg => {
    if (!msg || seenWarnings.has(msg)) return
    seenWarnings.add(msg)
    if (serveWarnSink) {
      serveWarnSink(msg)
      return
    }
    if (tuiActive) return
    process.stderr.write(stripTerminalControls('dsh-trail: ' + msg, { preserveNewlines: true }) + '\n')
  }

  const isInteractiveHome = command === undefined && Boolean(process.stdout?.isTTY)
  const resolvedBase = BASE_FROM_ENV ?? hostEntry.base ?? config.base
  const cookieFile = flag('--cookie-file') ?? COOKIE_FROM_ENV ?? cookiePathFor(hostEntry)
  const connectionOptions = buildConnectionOptions({
    config,
    hostEntry,
    hostName,
    base: resolvedBase,
    baseFromEnv: BASE_FROM_ENV,
    explicitProbe: hasFlag('--probe'),
    cookieFile,
    cookieFromEnv: COOKIE_FROM_ENV,
    cacheRoot: CACHE_ROOT,
    bootProfile,
    bootPort: flag('--boot-port'),
    bootCommand: flag('--boot-command'),
    bootTimeoutMs: bootTimeoutSec * 1000,
  })

  if (command === 'mcp') {
    await runMcp({
      rest,
      config,
      connectionOptions,
      doctorDeps: buildDoctorDeps({
        config,
        configError,
        configFile: CONFIG_PATH,
        hostName,
        cookieFileFlag: flag('--cookie-file'),
        cacheDirFlag: CACHE_ROOT,
        baseFromEnv: BASE_FROM_ENV,
        cookieFromEnv: COOKIE_FROM_ENV,
      }),
      emitWarning,
      printError,
    })
    return
  }

  const conn = createConnectionManager({
    ...connectionOptions,
    allowUnauthenticated: isInteractiveHome,
    onWarning: emitWarning,
    onStdout: line => process.stdout.write(line + '\n'),
  })

  const onProcessExitCleanup = () => conn.cleanup()
  process.on('exit', onProcessExitCleanup)

  try {
    try {
      await conn.init()
    } catch (error) {
      if (error?.code === 'ERR_COOKIE_FILE_MISSING') {
        printError('dsh-trail: ' + LABELS.cookieFileMissing(error.cookieFile))
        printError('  ' + LABELS.cookieFileHint)
      } else if (error?.code === 'ERR_CREDENTIAL_UNAVAILABLE') {
        printError('dsh-trail: ' + LABELS.credentialUnreadable(error.credentialPath))
        printError('  ' + LABELS.credentialHint)
      } else {
        printError('dsh-trail: ' + (error?.message ?? error))
      }
      process.exitCode = 1
      return
    }

    const appearance = createAppearanceStore({
      config,
      configPath: CONFIG_PATH,
      saveConfig: prefs => saveUserPreferences(prefs, CONFIG_PATH),
    })

    const workspace = config.restoreWorkspace && process.stdout.isTTY ? workspaceState({
      cacheRoot: CACHE_ROOT, configPath: CONFIG_PATH, cwd: process.cwd(),
      base: conn.base, host: conn.hostEntry, profile: bootProfile,
    }) : null
    const open = async (id, secondId, initialPrompt, saved) => {
      const activeBase = conn.base
      let listed = null
      try {
        listed = await conn.rpc('session/list', { _request: {} })
      } catch (error) {
        if (saved) return { action: 'home' }
        printError('dsh-trail: ' + LABELS.hostUnreachable(activeBase))
        printError('  ' + String(error?.message ?? error).slice(0, 120))
        printError('  ' + LABELS.hostSettingsHint)
        process.exitCode = 1
        return
      }
      // Hiding subagents is a display default, not an access rule: a subagent
      // Session is still openable by the id someone pasted in.
      const known = new Set(buildSessionIndex(listed?.items ?? [], { includeSubagents: true })
        .entries.map(entry => entry.id))
      const layout = saved ? restoreLayout(saved, known) : null
      if (saved && !layout) return { action: 'home' }
      if (layout) [id, secondId] = layout.ids
      if (!known.has(id)) {
        printError('dsh-trail: ' + LABELS.noSuchSession(id))
        printError('  ' + LABELS.sessionListHint)
        process.exitCode = 1
        return
      }
      const digest = digestLine(cacheDigest(cachePath(CACHE_ROOT, id)))
      const isLocalHost = !conn.hostEntry?.ssh && (() => {
        if (!activeBase) return true
        try { return isLoopbackHost(new URL(activeBase).hostname) } catch { return true }
      })()
      const prevTui = tuiActive
      tuiActive = true
      if (isLocalHost) await refreshGitBranch(process.cwd())
      try {
        return await openSession({
          sessionId: id,
          secondId,
          initialPrompt,
          cacheRoot: CACHE_ROOT,
          layout,
          saveWorkspace: workspace ? snapshot => {
            try { workspace.save(snapshot) } catch { printError('dsh-trail: ' + LABELS.saveWorkspaceFailed) }
          } : null,
          BASE: activeBase,
          cookie: conn.cookie,
          authority: conn.authority,
          rpc: (...args) => conn.rpc(...args),
          config,
          appearance,
          followSession: options => conn.replayFollow(options),
          openStream: options => conn.openStream(options),
          digest,
          isLocalHost,
        })
      } finally {
        tuiActive = prevTui
      }
    }

    const runDoctorInline = async ({ verbose = false } = {}) => {
      let text = ''
      const memOut = {
        isTTY: false,
        columns: process.stdout?.columns ?? 100,
        rows: process.stdout?.rows ?? 30,
        write(chunk) { text += String(chunk); return true },
      }
      const docArgv = verbose ? ['--verbose'] : []
      const res = await runDoctor(docArgv, {
        ...buildDoctorDeps({
          config,
          configError,
          configFile: CONFIG_PATH,
          hostName: conn.hostEntry?.name && !['default', 'probe', 'manual', 'boot'].includes(conn.hostEntry.name)
            ? conn.hostEntry.name
            : hostName,
          cookieFileFlag: conn.cookieFile ?? flag('--cookie-file'),
          cacheDirFlag: CACHE_ROOT,
          baseFromEnv: conn.base,
          cookieFromEnv: COOKIE_FROM_ENV,
        }),
        stdout: memOut,
      })
      return { exitCode: res?.exitCode ?? 1, report: res?.report, text }
    }

    const daemon = createDaemonActions({
      cacheRoot: CACHE_ROOT,
      configPath: CONFIG_PATH,
      hostName,
      flag,
      conn,
    })

    const whereInfo = () => buildWherePayload({
      host: conn.base,
      authority: conn.authority,
      sourceLabel: conn.sourceLabel,
      allowInsecure: conn.allowInsecure,
      configFile: CONFIG_PATH,
      credentials: conn.cookieFile ?? credentialsFile(),
      cacheDir: CACHE_ROOT,
      hosts: config.hosts.map(host => host.name),
    })

    const initConfig = async () => {
      const res = writeInitConfig(CONFIG_PATH, { force: false })
      return res.created ? LABELS.initCreated(CONFIG_PATH) : LABELS.initExists(CONFIG_PATH)
    }

    const cli = createCli({
      resolveConnection: () => ({
        rpc: (...args) => conn.rpc(...args),
        BASE: conn.base,
        cookie: conn.cookie,
        authority: conn.authority,
        // tail follows and wants the history it missed, so it keeps the
        // replaying follow. copy/export read once and stop at the first
        // snapshot: through the daemon cache that snapshot is whatever was
        // written last, so they get the live stream instead.
        followSession: options => conn.replayFollow(options),
        followLiveSession: options => conn.followSession(options),
        openStream: options => conn.openStream(options),
      }),
      version: getVersion(),
      config,
      appearance,
      actions: {
        reprobe: () => conn.reprobe(),
        refresh: () => conn.refresh(),
        switchHost: name => conn.switchHost(name),
        connectCustomBase: url => conn.connectCustomBase(url),
        bootLocalHost: spec => conn.bootLocalHost(spec),
      },
      daemon,
      runDoctorInline,
      whereInfo,
      initConfig,
      saveConfig: prefs => saveUserPreferences(prefs, CONFIG_PATH),
      theme: config.theme,
      colorMode: config.colorMode,
      followSession: options => conn.replayFollow(options),
      followLiveSession: options => conn.followSession(options),
      open,
      openStream: options => conn.openStream(options),
    })

    const runHomeMenu = async () => {
      const [initialStatus, initialDaemonStatus] = await Promise.all([
        conn.checkStatus(),
        daemon.status(),
      ])
      tuiActive = true
      try { await cli.home({ initialStatus, initialDaemonStatus }) } finally { tuiActive = false }
    }

    try {
      if (command === 'list') await cli.list({ json: hasFlag('--json'), all: hasFlag('--all') })
      else if (command === 'tail') await cli.tail(rest, { json: hasFlag('--json') })
      else if (command === 'copy') await cli.copy(rest)
      else if (command === 'export') {
        await cli.exportSession(rest, { out: flag('--out'), includeTools: hasFlag('--tools'), format: flag('--format') })
      } else if (command === 'send') {
        await cli.send(rest, { steer: hasFlag('--steer'), json: hasFlag('--json') })
      } else if (command === 'open') {
        const res = await open(rest[0], rest[1])
        if (res?.action === 'home' && process.stdout.isTTY) await runHomeMenu()
      } else if (command === undefined) {
        const saved = workspace?.read()
        if (saved) {
          const res = await open(undefined, undefined, undefined, saved)
          if (res?.action === 'home') await runHomeMenu()
        } else if (process.stdout.isTTY) await runHomeMenu()
        else await cli.home()
      } else if (command === 'resume') {
        let res = null
        if (process.stdout.isTTY) tuiActive = true
        try { res = await cli.picker() } finally { tuiActive = false }
        if (res?.action === 'home' && process.stdout.isTTY) await runHomeMenu()
      } else if (command === 'serve') {
        await runServe({
          ids: flags('--session'),
          rawArgv,
          flag,
          hasFlag,
          cacheRoot: CACHE_ROOT,
          conn,
          setServeWarnSink: fn => { serveWarnSink = fn },
          printError,
        })
      } else usage(conn.base)
    } catch (error) {
      const message = String(error?.message ?? error)
      const refused = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT/i.test(message)
      if (/HTTP 401|unauthorized/i.test(message)) {
        printError('dsh-trail: ' + LABELS.authFailed(message.slice(0, 120)))
        if (bootProfile) {
          printError('  ' + LABELS.bootTokenSpent(conn.base))
        } else {
          printError('  ' + LABELS.webTokenHint)
        }
        process.exitCode = 1
        return
      }
      if (refused) {
        printError('dsh-trail: ' + LABELS.hostUnreachable(conn.base))
        printError('  ' + message.slice(0, 120))
        printError('  ' + LABELS.hostStartHint)
      } else {
        printError('dsh-trail: ' + message)
      }
      process.exitCode = 1
    }
  } finally {
    process.off('exit', onProcessExitCleanup)
    conn.cleanup()
  }
}

main().catch(error => {
  printError('dsh-trail: ' + (error?.message ?? error))
  process.exitCode = 1
})
