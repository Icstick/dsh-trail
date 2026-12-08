#!/usr/bin/env node
// dsh-trail: attach to a running DSH Host from any terminal.
//
// This file only wires things together: parse the arguments, resolve the Host,
// start a tunnel when the config asks for one, and hand off to either the plain
// CLI or the full-screen session view.
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { homeDir, credentialsFile } from './connect/credentials.mjs'
import { createConnectionManager } from './connect/attach.mjs'
import { isLoopbackHost } from './connect/rpc.mjs'
import { releaseTunnels } from './connect/tunnel.mjs'
import { createClient } from './api.mjs'
import { loadConfig, resolveHost, cookiePathFor, CONFIG_FILE, CACHE_DIR, sampleConfig, saveUserPreferences } from './config.mjs'
import { parseArgs, formatUsage, KNOWN_COMMANDS } from './cli/args.mjs'
import { createCli } from './cli/commands.mjs'
import { cacheLines } from './cli/cache.mjs'
import { runDoctor } from './cli/doctor.mjs'
import { runMcpServer } from './mcp/server.mjs'
import {
  pidFile,
  lockFile,
  readPid,
  writePid,
  clearPid,
  looksLikeServe,
  ensurePrivateDir,
  ensurePrivateFile,
  acquireServeLock,
  controlEndpointFor,
  startControlServer,
  queryControlServer,
} from './daemon/service.mjs'
import {
  isServeLockHeld,
  inspectServeStatus,
  stopServeProcess,
  spawnDetachedServe,
} from './daemon/control.mjs'
import { openSession } from './ui/session-view.mjs'
import { buildSessionIndex } from './ui/session-index.mjs'
import { readArchivedSet } from './session/workspaces.mjs'
import { cacheDigest, digestLine } from './daemon/digest.mjs'
import { cachePath } from './daemon/cache.mjs'
import { serve } from './daemon/serve.mjs'
import { stripTerminalControls } from './render/sanitize.mjs'
import { getBuildInfo, getBundledConfigExample, getVersion, runtimeMode } from './runtime.mjs'

// Wording the entry path prints: startup, arguments, connection, and serve.
const LABELS = Object.freeze({
  // Config file and `init`
  configUnreadable: file => '配置文件读不出来：' + file,
  configFixHint: '修复配置或通过 DSH_TRAIL_CONFIG 指定其他文件（dsh-trail where 可查当前路径）。',
  initRefused: file => 'config exists: ' + file + ' (use --force to overwrite)',
  initWrote: file => 'wrote ' + file,
  initExists: file => '配置文件已存在：' + file,
  initCreated: file => '已生成配置：' + file,

  // Command line
  unknownCommand: command => '不认识这个命令：' + command,
  unknownCommandHint: 'dsh-trail --help 看全部子命令。',
  hostResolveHint: 'dsh-trail where 看已配置的 Host；没有的话 dsh-trail init 写一份样例。',
  badBootTimeout: value => '--boot-timeout 要是大于 0 的数字：' + value,
  mcpStrayArgs: args => 'mcp 不接受额外位置参数：' + args,

  // Connection and session lookup
  cookieFileMissing: file => '找不到 cookie 文件：' + file,
  cookieFileHint: '远程 Host 需从对端复制 cookie 到该路径（建议 0600）；本机无需 cookie_file。',
  credentialUnreadable: file => '读不到 dsh 的凭据：' + file,
  credentialHint: '先运行 dsh --profile <name> 或 dsh-trail --boot <profile> 生成；远程 Host 请使用 --cookie-file。',
  hostUnreachable: base => '连不上 Host：' + base,
  hostSettingsHint: '用 dsh-trail where 看当前 Host 设置；Host 没起来的话先把它启起来。',
  hostStartHint: '请确认 Host 已启动，或用 dsh-trail where 查看当前地址。',
  noSuchSession: id => '没有这个会话：' + id,
  sessionListHint: '用 dsh-trail list 看现有会话，或直接 dsh-trail 新建一个。',
  listSessionHint: '用 dsh-trail list 看现有会话。',
  authFailed: message => '鉴权失败 (401)：' + message,
  bootTokenSpent: base => base + ' 上已有 Host 运行且启动令牌已消耗，请关闭后重试 --boot 或直连桌面版 Host。',
  webTokenHint: 'web 模式需通过 --boot 获取启动令牌 cookie。',

  // `serve` and the daemon actions behind it
  serveNeedsTarget: 'serve 需要至少一个 --session <id>，或者 --recent <n>。',
  serveNoSessions: 'Host 没有可跟的会话。',
  recentSessions: (count, list) => '跟最近 ' + count + ' 个会话：' + list,
  serveAlreadyRunning: pid => '已经有一个 serve 在跑' + (pid ? '（pid ' + pid + '）' : '') + '。',
  serveAlreadyRunningBare: '已经有一个 serve 在跑。',
  serveControlHint: 'dsh-trail serve --status 看它，--stop 停下。',
  serveStarted: pid => 'serve 已在后台起来，pid ' + pid + '。',
  serveRunning: pid => 'serve 已在运行 (pid ' + pid + ')',
  serveStartedDetached: (pid, recent) => 'serve 已后台启动 (pid ' + pid + ' · 最近 ' + recent + ' 个会话)',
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

async function runServeStatus(cacheRoot) {
  const res = await inspectServeStatus(cacheRoot)
  for (const line of res.lines) console.log(line)
}

async function runServeStop(cacheRoot) {
  const res = await stopServeProcess(cacheRoot)
  if (res.ok) {
    console.log(res.message)
    return
  }
  printError('dsh-trail: ' + res.message)
  process.exitCode = 1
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

  let config = {
    hosts: [],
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
  let configError = null
  try {
    config = loadConfig(CONFIG_PATH)
  } catch (error) {
    configError = String(error?.message ?? error)
  }

  let previewBase = BASE_FROM_ENV ?? config.base
  try {
    const previewHost = hostName === undefined && config.hosts.length === 0
      ? { base: previewBase }
      : resolveHost(config, hostName)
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
    const result = await runDoctor(rawArgv, {
      config,
      configError,
      configFile: CONFIG_PATH,
      hostName,
      cookieFileFlag: flag('--cookie-file'),
      cacheDirFlag: flag('--cache-dir'),
      baseFromEnv: BASE_FROM_ENV,
      cookieFromEnv: COOKIE_FROM_ENV,
    })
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
    await runServeStop(CACHE_ROOT)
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
    if (fs.existsSync(CONFIG_PATH) && !hasFlag('--force')) {
      printError(LABELS.initRefused(CONFIG_PATH))
      process.exitCode = 1
      return
    }
    ensurePrivateDir(path.dirname(CONFIG_PATH))
    const example = getBundledConfigExample(sampleConfig)
    fs.writeFileSync(CONFIG_PATH, example, { mode: 0o600 })
    ensurePrivateFile(CONFIG_PATH)
    console.log(LABELS.initWrote(CONFIG_PATH))
    return
  }

  if (command === 'where') {
    let whereHostEntry = { base: BASE_FROM_ENV ?? config.base, allow_insecure: false }
    let hostError = null
    try {
      whereHostEntry = hostName === undefined && config.hosts.length === 0
        ? { base: BASE_FROM_ENV ?? config.base, allow_insecure: false }
        : resolveHost(config, hostName)
    } catch (error) {
      hostError = String(error?.message ?? error)
    }
    const whereBase = BASE_FROM_ENV ?? whereHostEntry.base ?? config.base
    let whereAuthority = whereHostEntry.authority ?? null
    if (!whereAuthority) {
      try { whereAuthority = new URL(whereBase).host } catch {}
    }
    const whereCookieFile = flag('--cookie-file') ?? COOKIE_FROM_ENV ?? cookiePathFor(whereHostEntry)
    console.log(JSON.stringify({
      version: getVersion(),
      runtime: runtimeMode(),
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
      ...(hostError ? { hostError } : {}),
      credentials: whereCookieFile ?? credentialsFile(),
      cacheDir: CACHE_ROOT,
      hosts: config.hosts.map(host => host.name),
      home: homeDir(),
    }, null, 1))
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
    hostEntry = hostName === undefined && config.hosts.length === 0
      ? { base: BASE_FROM_ENV ?? config.base, allow_insecure: false }
      : resolveHost(config, hostName)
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

  if (command === 'mcp') {
    if (rest.length > 0) {
      printError('dsh-trail: ' + LABELS.mcpStrayArgs(rest.join(' ')))
      process.exitCode = 1
      return
    }
    const mcpOutput = process.stdout
    const origConsoleLog = console.log
    const origConsoleInfo = console.info
    const origConsoleDebug = console.debug
    console.log = console.error
    console.info = console.error
    console.debug = console.error

    const mcpConn = createConnectionManager({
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
      allowUnauthenticated: false,
      onWarning: emitWarning,
      onStdout: line => {
        const clean = stripTerminalControls(String(line ?? ''), { preserveNewlines: true })
        if (clean) process.stderr.write(clean + '\n')
      },
    })
    const client = createClient({ connectionManager: mcpConn })
    const onMcpExitCleanup = () => mcpConn.cleanup()
    process.on('exit', onMcpExitCleanup)

    let mcpFailed = false
    try {
      await runMcpServer({
        config,
        client,
        input: process.stdin,
        output: mcpOutput,
        log: emitWarning,
        doctorDeps: {
          config,
          configError,
          configFile: CONFIG_PATH,
          hostName,
          cookieFileFlag: flag('--cookie-file'),
          cacheDirFlag: CACHE_ROOT,
          baseFromEnv: BASE_FROM_ENV,
          cookieFromEnv: COOKIE_FROM_ENV,
        },
      })
    } catch (error) {
      mcpFailed = true
      printError('dsh-trail: ' + (error?.message ?? error))
      process.exitCode = 1
    } finally {
      process.off('exit', onMcpExitCleanup)
      console.log = origConsoleLog
      console.info = origConsoleInfo
      console.debug = origConsoleDebug
      await client.close().catch(() => {})
    }
    if (process.stdout.writable && !process.stdout.destroyed && !process.stdout.writableEnded) {
      await new Promise(resolve => process.stdout.write('', () => resolve()))
    }
    if (process.stderr.writable && !process.stderr.destroyed && !process.stderr.writableEnded) {
      await new Promise(resolve => process.stderr.write('', () => resolve()))
    }
    process.exit(mcpFailed ? (process.exitCode || 1) : (process.exitCode ?? 0))
  }

  const conn = createConnectionManager({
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

    const open = async (id, secondId, initialPrompt) => {
      const activeBase = conn.base
      let listed = null
      try {
        listed = await conn.rpc('session/list', { _request: {} })
      } catch (error) {
        printError('dsh-trail: ' + LABELS.hostUnreachable(activeBase))
        printError('  ' + String(error?.message ?? error).slice(0, 120))
        printError('  ' + LABELS.hostSettingsHint)
        process.exitCode = 1
        return
      }
      // Hiding subagents is a display default, not an access rule: a subagent
      // Session is still openable by the id someone pasted in.
      const known = buildSessionIndex(listed?.items ?? [], { includeSubagents: true })
        .entries.some(entry => entry.id === id)
      if (!known) {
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
      try {
        return await openSession({
          sessionId: id,
          secondId,
          initialPrompt,
          BASE: activeBase,
          cookie: conn.cookie,
          authority: conn.authority,
          rpc: (...args) => conn.rpc(...args),
          config,
          followSession: options => conn.replayFollow(options),
          openStream: options => conn.openStream(options),
          digest,
          isLocalHost,
          syntaxHighlight: config.syntaxHighlight,
          codeBlockPrefix: config.codeBlockPrefix,
          sidepanelWorkState: config.sidepanelWorkState,
          outerBorder: config.outerBorder,
          asciiArt: config.asciiArt,
          artPack: config.artPack,
          contrast: config.contrast,
          statusBarLayout: config.statusBarLayout,
          processStyle: config.processStyle,
          showSessionId: config.showSessionId,
          showBranch: config.showBranch,
          showSparkline: config.showSparkline,
          bellOnPending: config.bellOnPending,
          bellOnTurnEnd: config.bellOnTurnEnd,
          colorMode: config.colorMode,
        })
      } finally {
        tuiActive = prevTui
      }
    }

    const runServe = async ids => {
      const pid = pidFile(CACHE_ROOT)
      const lockPath = lockFile(CACHE_ROOT)
      const recent = Number(flag('--recent') ?? 0)
      if (ids.length === 0 && !(Number.isInteger(recent) && recent > 0)) {
        console.error('dsh-trail: ' + LABELS.serveNeedsTarget)
        console.error('  ' + LABELS.listSessionHint)
        process.exitCode = 1
        return
      }

      let listed = null
      try {
        listed = await conn.rpc('session/list', { _request: {} })
      } catch (error) {
        printError('dsh-trail: ' + LABELS.hostUnreachable(conn.base))
        printError('  ' + String(error?.message ?? error).slice(0, 120))
        process.exitCode = 1
        return
      }

      if (ids.length === 0) {
        // Same archived set as every other list: 'serve --recent' used to pick up
        // archived Sessions and then fail on them, or worse, follow them silently.
        const { archived } = await readArchivedSet({
          openStream: conn.openStream,
          BASE: conn.base,
          cookie: conn.cookie,
          authority: conn.authority,
        })
        // The default index view already leaves the subagent Sessions out.
        const top = buildSessionIndex(listed?.items ?? [], { archived }).entries
          .slice()
          .sort((left, right) => right.updatedAt - left.updatedAt)
          .slice(0, recent)
        ids = top.map(entry => entry.id)
        if (ids.length === 0) {
          printError('dsh-trail: ' + LABELS.serveNoSessions)
          process.exitCode = 1
          return
        }
        console.log(LABELS.recentSessions(ids.length, ids.map(id => String(id).replace(/^session-/, '').slice(0, 8)).join(' ')))
      }

      const known = new Set(
        buildSessionIndex(listed?.items ?? [], { includeSubagents: true }).entries.map(entry => entry.id),
      )
      const unknown = ids.filter(id => !known.has(id))
      if (unknown.length > 0) {
        printError('dsh-trail: ' + LABELS.noSuchSession(unknown.join(', ')))
        printError('  ' + LABELS.listSessionHint)
        process.exitCode = 1
        return
      }

      if (!process.env.DSH_TRAIL_SERVE_CHILD) {
        const existing = readPid(pid)
        let alreadyRunning = false
        if (existing?.endpoint && existing?.nonce) {
          try {
            const res = await queryControlServer({
              endpoint: existing.endpoint,
              nonce: existing.nonce,
              action: 'status',
              timeoutMs: 800,
            })
            if (res?.ok) alreadyRunning = true
          } catch {}
        }
        if (!alreadyRunning && existing && looksLikeServe(existing.pid)) {
          alreadyRunning = true
        }
        if (!alreadyRunning && isServeLockHeld(lockPath)) {
          alreadyRunning = true
        }
        if (alreadyRunning) {
          console.error('dsh-trail: ' + LABELS.serveAlreadyRunning(existing?.pid))
          console.error('  ' + LABELS.serveControlHint)
          process.exitCode = 1
          return
        }
      }

      if (hasFlag('--detach')) {
        // The child builds its own tunnel. If we keep ours while it starts, ssh still
        // holds ssh_local_port and the child's tunnel dies as occupied, so drop ours
        // and wait for the ssh process to actually go before spawning.
        conn.cleanup()
        await releaseTunnels()
        const childArgv = []
        for (let i = 0; i < rawArgv.length; i += 1) {
          const value = rawArgv[i]
          if (value === '--detach') continue
          if (value === '--session' || value === '--recent') { i += 1; continue }
          if (value.startsWith('--session=') || value.startsWith('--recent=')) continue
          childArgv.push(value)
        }
        // Hand over the session list we already resolved (--recent included) instead
        // of making the child ask the Host again through its own tunnel.
        for (const id of ids) childArgv.push('--session', id)
        const childPid = await spawnDetachedServe({ argv: childArgv, cacheRoot: CACHE_ROOT })
        console.log(LABELS.serveStarted(childPid))
        console.log('  ' + LABELS.serveControlHint)
        return
      }

      const endpoint = controlEndpointFor(CACHE_ROOT)
      const nonce = crypto.randomBytes(16).toString('hex')
      let lock
      try {
        lock = acquireServeLock(lockPath, { endpoint })
      } catch (error) {
        if (error?.code === 'ELOCKED') {
          console.error('dsh-trail: ' + LABELS.serveAlreadyRunningBare)
          console.error('  ' + LABELS.serveControlHint)
          process.exitCode = 1
          return
        }
        throw error
      }

      const startedAt = Date.now()
      const controller = new AbortController()
      const stop = () => controller.abort()
      const onExitCleanup = () => {
        clearPid(pid, { pid: process.pid, nonce })
        lock.release()
      }

      let controlServer = null
      const logLine = line => process.stderr.write(stripTerminalControls('dsh-trail: ' + line, { preserveNewlines: true }) + '\n')
      try {
        controlServer = await startControlServer({
          endpoint,
          nonce,
          getStatus: () => ({ pid: process.pid, at: startedAt, sessions: ids, endpoint }),
          onStop: stop,
        })
        writePid(pid, { pid: process.pid, nonce, endpoint, at: startedAt, sessions: ids })
        process.on('exit', onExitCleanup)
        process.on('SIGINT', stop)
        process.on('SIGTERM', stop)
        serveWarnSink = logLine

        const maxMessages = Number(flag('--max-messages') ?? 50)
        const running = serve({
          sessions: ids,
          follow: options => conn.followSession(options),
          root: CACHE_ROOT,
          maxMessages: Number.isFinite(maxMessages) && maxMessages > 0 ? maxMessages : 50,
          signal: controller.signal,
          log: logLine,
        })

        const abortPromise = new Promise(resolve => {
          if (controller.signal.aborted) resolve({ kind: 'abort' })
          else controller.signal.addEventListener('abort', () => resolve({ kind: 'abort' }), { once: true })
        })

        const outcome = await Promise.race([
          abortPromise,
          running.done.then(summary => ({ kind: 'done', summary })),
        ])
        running.stop()
        await Promise.race([running.done.catch(() => {}), new Promise(resolve => setTimeout(resolve, 150))])

        if (outcome.kind === 'done' && outcome.summary?.anyGaveUp) {
          process.exitCode = 1
        }
      } finally {
        serveWarnSink = null
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
        process.off('exit', onExitCleanup)
        if (controlServer) {
          await controlServer.close().catch(() => {})
        }
        clearPid(pid, { pid: process.pid, nonce })
        lock.release()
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
        config,
        configError,
        configFile: CONFIG_PATH,
        hostName: conn.hostEntry?.name && conn.hostEntry.name !== 'default' && conn.hostEntry.name !== 'probe' && conn.hostEntry.name !== 'manual' && conn.hostEntry.name !== 'boot'
          ? conn.hostEntry.name
          : hostName,
        cookieFileFlag: conn.cookieFile ?? flag('--cookie-file'),
        cacheDirFlag: CACHE_ROOT,
        baseFromEnv: conn.base,
        cookieFromEnv: COOKIE_FROM_ENV,
        stdout: memOut,
      })
      return { exitCode: res?.exitCode ?? 1, report: res?.report, text }
    }

    // A port nothing is listening on, for handing to a detached child. Reserved and
    // released rather than picked from the config, which names the port we hold.
    const findFreeLocalPort = () => new Promise((resolve, reject) => {
      const probe = net.createServer()
      probe.unref()
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => {
        const chosen = probe.address()?.port
        probe.close(() => (chosen ? resolve(chosen) : reject(new Error('could not reserve a local port'))))
      })
    })

    const daemon = {
      status: () => inspectServeStatus(CACHE_ROOT),
      statusLines: async () => (await inspectServeStatus(CACHE_ROOT)).lines,
      cacheLines: () => cacheLines({ root: CACHE_ROOT }),
      start: async ({ recent = 5 } = {}) => {
        const current = await inspectServeStatus(CACHE_ROOT)
        if (current.running) {
          throw new Error(LABELS.serveRunning(current.pid))
        }
        const entry = conn.hostEntry
        const entryName = entry?.name
        const namedEntry = typeof entryName === 'string'
          && entryName !== ''
          && !['default', 'probe', 'manual', 'boot'].includes(entryName)
        // Over an SSH tunnel our base is a loopback port this process owns. A child
        // told to follow it works only while we are alive; when we exit the ssh that
        // holds that port goes with us and the cache follows nothing. Give the child
        // the host name and a port we are not using, so it dials its own tunnel and
        // the two ssh processes stay independent.
        const tunnelled = Boolean(entry?.ssh && namedEntry)
        const hostForChild = tunnelled ? entryName : hostName
        const args = ['serve', '--recent', String(recent), '--cache-dir', CACHE_ROOT]
        // The daemon is its own process: without the current --config / --host /
        // --cookie-file it would start on the defaults and follow another Host.
        args.push('--config', CONFIG_PATH)
        if (hostForChild !== undefined) args.push('--host', hostForChild)
        const cookieFile = flag('--cookie-file')
        if (cookieFile) args.push('--cookie-file', cookieFile)
        const extraEnv = {}
        if (tunnelled) {
          extraEnv.DSH_TRAIL_SSH_LOCAL_PORT = String(await findFreeLocalPort())
          // In the child this wins over --host and would name our dying port.
          extraEnv.DSH_TRAIL_BASE = ''
        } else {
          extraEnv.DSH_TRAIL_BASE = conn.base
        }
        const childPid = await spawnDetachedServe({
          argv: args,
          cacheRoot: CACHE_ROOT,
          extraEnv,
        })
        return LABELS.serveStartedDetached(childPid, recent)
      },
      stop: async () => {
        const res = await stopServeProcess(CACHE_ROOT)
        if (!res.ok) throw new Error(res.message)
        return res.message
      },
    }

    const whereInfo = () => ({
      version: getVersion(),
      runtime: runtimeMode(),
      host: conn.base,
      authority: conn.authority,
      sourceLabel: conn.sourceLabel,
      allowInsecure: conn.allowInsecure,
      configFile: CONFIG_PATH,
      credentials: conn.cookieFile ?? credentialsFile(),
      cacheDir: CACHE_ROOT,
      hosts: config.hosts.map(host => host.name),
      home: homeDir(),
    })

    const initConfig = async () => {
      if (fs.existsSync(CONFIG_PATH)) {
        return LABELS.initExists(CONFIG_PATH)
      }
      ensurePrivateDir(path.dirname(CONFIG_PATH))
      const example = getBundledConfigExample(sampleConfig)
      fs.writeFileSync(CONFIG_PATH, example, { mode: 0o600 })
      ensurePrivateFile(CONFIG_PATH)
      return LABELS.initCreated(CONFIG_PATH)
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
        inspectServeStatus(CACHE_ROOT),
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
        if (process.stdout.isTTY) await runHomeMenu()
        else await cli.home()
      } else if (command === 'resume') {
        let res = null
        if (process.stdout.isTTY) tuiActive = true
        try { res = await cli.picker() } finally { tuiActive = false }
        if (res?.action === 'home' && process.stdout.isTTY) await runHomeMenu()
      } else if (command === 'serve') await runServe(flags('--session'))
      else usage(conn.base)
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
