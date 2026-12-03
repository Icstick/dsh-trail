#!/usr/bin/env node
// dsh-trail: attach to a running DSH Host from any terminal.
//
// This file only wires things together: parse the arguments, resolve the Host,
// start a tunnel when the config asks for one, and hand off to either the plain
// CLI or the full-screen session view.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { homeDir, credentialsFile } from './connect/credentials.mjs'
import { createConnectionManager } from './connect/attach.mjs'
import { loadConfig, resolveHost, cookiePathFor, CONFIG_FILE, CACHE_DIR, sampleConfig } from './config.mjs'
import { createCli } from './cli/commands.mjs'
import { cacheLines } from './cli/cache.mjs'
import { runDoctor } from './cli/doctor.mjs'
import {
  pidFile,
  lockFile,
  readPid,
  writePid,
  clearPid,
  looksLikeServe,
  describeProcess,
  ensurePrivateDir,
  ensurePrivateFile,
  acquireServeLock,
  controlEndpointFor,
  startControlServer,
  queryControlServer,
} from './daemon/service.mjs'
import { openSession } from './ui/session-view.mjs'
import { buildSessionIndex } from './ui/session-index.mjs'
import { readArchivedSet } from './ui/workspaces.mjs'
import { cacheDigest, digestLine } from './daemon/digest.mjs'
import { cachePath } from './daemon/cache.mjs'
import { serve } from './daemon/serve.mjs'
import { stripTerminalControls } from './render/sanitize.mjs'
import { getBuildInfo, getBundledConfigExample, getVersion, isSea, runtimeMode } from './runtime.mjs'

process.stdout?.on?.('error', error => {
  if (error?.code === 'EPIPE') process.exit(0)
})

const VALUE_FLAGS = new Set([
  '--host',
  '--boot',
  '--boot-port',
  '--boot-command',
  '--boot-timeout',
  '--cookie-file',
  '--cache-dir',
  '--max-messages',
  '--recent',
  '--session',
])

const BOOLEAN_FLAGS = new Set([
  '--help',
  '-h',
  '--version',
  '-v',
  '--probe',
  '--force',
  '--status',
  '--stop',
  '--detach',
  '--json',
  '--verbose',
  '--all-hosts',
  '--all',
])

const KNOWN_COMMANDS = new Set([
  'list',
  'tail',
  'copy',
  'open',
  'resume',
  'serve',
  'cache',
  'where',
  'init',
  'doctor',
])

const MAX_SERVE_LOG_BYTES = 5 * 1024 * 1024

const printError = text => {
  console.error(stripTerminalControls(String(text ?? ''), { preserveNewlines: true }))
}

function parseArgs(rawArgv) {
  const singleValues = new Map()
  const multiValues = new Map()
  const bools = new Set()
  const positional = []
  let afterDoubleDash = false

  for (let i = 0; i < rawArgv.length; i += 1) {
    const arg = rawArgv[i]
    if (afterDoubleDash) {
      positional.push(arg)
      continue
    }
    if (arg === '--') {
      afterDoubleDash = true
      continue
    }
    if (arg.startsWith('--') && arg.includes('=')) {
      const eq = arg.indexOf('=')
      const name = arg.slice(0, eq)
      const val = arg.slice(eq + 1)
      if (VALUE_FLAGS.has(name)) {
        if (val.length === 0) throw new Error('参数 ' + name + ' 缺少值')
        singleValues.set(name, val)
        if (!multiValues.has(name)) multiValues.set(name, [])
        multiValues.get(name).push(val)
        continue
      }
      if (BOOLEAN_FLAGS.has(name)) {
        throw new Error('布尔参数 ' + name + ' 不接受赋值')
      }
      throw new Error('未知参数：' + name)
    }
    if (VALUE_FLAGS.has(arg)) {
      if (i + 1 >= rawArgv.length) {
        throw new Error('参数 ' + arg + ' 缺少值')
      }
      const next = rawArgv[i + 1]
      if (next === '--' || VALUE_FLAGS.has(next) || BOOLEAN_FLAGS.has(next)) {
        throw new Error('参数 ' + arg + ' 缺少值（收到 ' + next + '）')
      }
      singleValues.set(arg, next)
      if (!multiValues.has(arg)) multiValues.set(arg, [])
      multiValues.get(arg).push(next)
      i += 1
      continue
    }
    if (BOOLEAN_FLAGS.has(arg)) {
      bools.add(arg)
      continue
    }
    if (arg.startsWith('-')) {
      throw new Error('未知参数：' + arg)
    }
    positional.push(arg)
  }

  return {
    positional,
    flag: name => singleValues.get(name),
    flags: name => multiValues.get(name) ?? [],
    hasFlag: name => bools.has(name),
  }
}

function usage(baseDisplay) {
  console.log('dsh-trail ' + getVersion() + '  attach to a running DSH Host')
  console.log('')
  console.log('  dsh-trail                打开多级菜单工作台（自动探测挂钩本机 Host）')
  console.log('  dsh-trail resume         选一个已有会话接上（↑↓ 选，Enter 打开）')
  console.log('  dsh-trail open <id>      直接打开指定会话')
  console.log('  dsh-trail list [--all]   列出会话（纯文本；--all 连子代理会话一起列）')
  console.log('  dsh-trail tail <id> [n]  跟流输出，适合管道')
  console.log('  dsh-trail copy <id> [seq] 打印一条消息的纯文本，可接 clip / xclip')
  console.log('  dsh-trail serve --session <id>...  常驻跟一个或多个会话，把帧写进本地缓存（关终端不丢流）')
  console.log('  dsh-trail cache [id]     看缓存里有什么：每份多大、多少帧、最后写于何时')
  console.log('  dsh-trail serve --detach 把 serve 放到后台跑（关掉终端也不停）；--status 看，--stop 停')
  console.log('  dsh-trail doctor         只读自检（运行时/配置/凭据/工具链/Host 连通与鉴权闭环）')
  console.log('  dsh-trail where          Host、配置、隧道、凭据来源')
  console.log('  dsh-trail init [--force] 写一份配置样例（默认端口 3080）')
  console.log('')
  console.log('  --host <name>            选一个 [[hosts]] 条目')
  console.log('  --probe                  强制自动探测：先试 3080 / 2830 / 19387 / 38080，再扫本机 Host 类进程的监听端口')
  console.log('  --boot <profile>         没有 Host 时先起 dsh --profile <名字>，等它应答再连')
  console.log('  --boot-port <port>       起 Host 时钉住端口（同时关掉浏览器窗口）')
  console.log('  --boot-command <path>    用指定的 dsh 去起（PATH 上的可能不是安装版）')
  console.log('  --boot-timeout <sec>     等 --boot 就绪的超时秒数（默认 30）')
  console.log('  --cookie-file <path>     用指定的 cookie 文件（远程 Host）')
  console.log('  --cache-dir <path>       serve 的缓存目录，也是 open 回放读的地方（默认 ~/.dsh-trail/cache）')
  console.log('  --max-messages <n>       serve 每次跟流的窗口（消息数），默认 50：窗口是 snapshot 的大小，缓存自己会往后累积')
  console.log('  --recent <n>             不用逐个列 --session：跟最近更新的 n 个会话（子代理会话除外）')
  console.log('  --version, -v            打印版本号与构建信息')
  console.log('  --help, -h               打印帮助')
  console.log('')
  console.log('当前 Host：' + stripTerminalControls(String(baseDisplay ?? ''), { preserveNewlines: false }))
}

function tailLogLines(logPath, maxLines = 5) {
  let fd = null
  try {
    const stat = fs.statSync(logPath)
    if (!stat.isFile() || stat.size === 0) return []
    const readBytes = Math.min(stat.size, 16384)
    const offset = Math.max(0, stat.size - readBytes)
    const buf = Buffer.alloc(readBytes)
    fd = fs.openSync(logPath, 'r')
    const n = fs.readSync(fd, buf, 0, readBytes, offset)
    const raw = buf.subarray(0, n).toString('utf8')
    const lines = raw
      .split(/\r?\n/)
      .map(line => stripTerminalControls(line, { preserveNewlines: false }).trim())
      .filter(Boolean)
    return lines.slice(-maxLines)
  } catch {
    return []
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch {}
    }
  }
}

function isServeLockHeld(lockPath) {
  try {
    const probeLock = acquireServeLock(lockPath)
    probeLock.release()
    return false
  } catch (error) {
    return error?.code === 'ELOCKED'
  }
}

async function inspectServeStatus(cacheRoot) {
  const pid = pidFile(cacheRoot)
  const lockPath = lockFile(cacheRoot)
  const logPath = path.join(cacheRoot, 'serve.log')
  const record = readPid(pid)
  if (!record) {
    return { running: false, hasPidFile: false, pid: null, sessions: [], lines: ['没有在跑的 serve。'] }
  }

  let controlResult = null
  if (record.endpoint && record.nonce) {
    try {
      controlResult = await queryControlServer({
        endpoint: record.endpoint,
        nonce: record.nonce,
        action: 'status',
        timeoutMs: 1200,
      })
    } catch {}
  }

  const lines = []
  let running = false
  let pidOut = record.pid
  let sessionsOut = record.sessions ?? []

  if (controlResult?.ok) {
    running = true
    const st = controlResult.status ?? {}
    sessionsOut = st.sessions ?? record.sessions ?? []
    pidOut = st.pid ?? record.pid
    const startedAt = st.at ?? record.at
    lines.push('serve 在跑  pid ' + pidOut + '  (' + (st.endpoint ?? record.endpoint) + ')')
    if (startedAt) lines.push('  启动于 ' + new Date(startedAt).toLocaleString())
    if (sessionsOut.length) lines.push('  跟着 ' + sessionsOut.join(', '))
  } else {
    const posixAlive = looksLikeServe(record.pid)
    const lockHeld = !posixAlive && isServeLockHeld(lockPath)
    const alive = posixAlive || lockHeld
    running = alive
    const desc = describeProcess(record.pid) || (alive ? '控制通道未响应' : '进程不在了')
    lines.push((alive ? 'serve 在跑' : 'serve 已经不在') + '  pid ' + record.pid + '  (' + desc + ')')
    if (record.at) lines.push('  启动于 ' + new Date(record.at).toLocaleString())
    if (record.sessions?.length) lines.push('  跟着 ' + record.sessions.join(', '))
    if (!alive) lines.push('  这是上一轮留下的 pid 文件：dsh-trail serve --stop 会清掉它')
  }

  const recentLogs = tailLogLines(logPath, 5)
  if (recentLogs.length > 0) {
    lines.push('  最近日志 (' + logPath + ')：')
    for (const line of recentLogs) lines.push('    ' + line)
  }

  return { running, hasPidFile: true, pid: pidOut, sessions: sessionsOut, lines }
}

async function runServeStatus(cacheRoot) {
  const res = await inspectServeStatus(cacheRoot)
  for (const line of res.lines) console.log(line)
}

async function stopServeProcess(cacheRoot) {
  const pid = pidFile(cacheRoot)
  const lockPath = lockFile(cacheRoot)
  const record = readPid(pid)
  if (!record) {
    return { ok: true, message: '没有在跑的 serve。' }
  }

  if (record.endpoint && record.nonce) {
    let res = null
    try {
      res = await queryControlServer({
        endpoint: record.endpoint,
        nonce: record.nonce,
        action: 'stop',
        timeoutMs: 1500,
      })
    } catch {}

    if (res?.ok) {
      const deadline = Date.now() + 1500
      while (Date.now() < deadline && readPid(pid)?.nonce === record.nonce) {
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      return { ok: true, message: '已让 pid ' + record.pid + ' 停下。' }
    }
    if (res && res.error === 'unauthorized') {
      return { ok: false, message: 'pid ' + record.pid + ' 控制通道鉴权不匹配（拒绝误停）。' }
    }
  }

  if (looksLikeServe(record.pid)) {
    try {
      process.kill(record.pid)
    } catch (error) {
      return { ok: false, message: '停不下来：' + (error?.message ?? error) }
    }
    clearPid(pid, { pid: record.pid, ...(record.nonce ? { nonce: record.nonce } : {}) })
    return { ok: true, message: '已让 pid ' + record.pid + ' 停下。' }
  }

  if (isServeLockHeld(lockPath)) {
    return { ok: false, message: 'pid ' + record.pid + ' 仍持有锁但控制通道不可达，拒绝盲杀；请手动检查。' }
  }

  clearPid(pid, { pid: record.pid, ...(record.nonce ? { nonce: record.nonce } : {}) })
  return { ok: true, message: 'pid ' + record.pid + ' 已经不在了（或不是当前 serve），已清掉陈旧记录。' }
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

async function spawnDetachedServe({ argv, cacheRoot, extraEnv = {} }) {
  ensurePrivateDir(cacheRoot)
  const pid = pidFile(cacheRoot)
  const logPath = path.join(cacheRoot, 'serve.log')
  const backupPath = path.join(cacheRoot, 'serve.log.1')
  try {
    const logStat = fs.statSync(logPath)
    if (logStat.size >= MAX_SERVE_LOG_BYTES) {
      try { fs.unlinkSync(backupPath) } catch {}
      fs.renameSync(logPath, backupPath)
      ensurePrivateFile(backupPath)
    }
  } catch {}

  const logFd = fs.openSync(logPath, 'a', 0o600)
  ensurePrivateFile(logPath)
  const spawnArgs = isSea() ? argv : [process.argv[1], ...argv]
  let child
  let childExited = false
  try {
    child = spawn(process.execPath, spawnArgs, {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env, ...extraEnv, DSH_TRAIL_SERVE_CHILD: '1' },
      windowsHide: true,
    })
    child.once('exit', () => { childExited = true })
    child.unref()
  } finally {
    try { fs.closeSync(logFd) } catch {}
  }

  const deadline = Date.now() + 1500
  while (Date.now() < deadline && !childExited) {
    const rec = readPid(pid)
    if (rec?.pid === child.pid && rec?.nonce) break
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  return child.pid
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
  const hostName = flag('--host')

  let config = {
    hosts: [],
    base: 'http://127.0.0.1:3080',
    splitKeys: 'tmux',
    orientation: 'vertical',
    theme: 'midnight',
    colorMode: 'auto',
    syntaxHighlight: true,
    codeBlockPrefix: true,
    sidepanelWorkState: true,
    details: {},
    keybindings: {},
  }
  let configError = null
  try {
    config = loadConfig()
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
    printError('dsh-trail: 配置文件读不出来：' + CONFIG_FILE)
    printError('  ' + configError)
    printError('  改好它，或用 DSH_TRAIL_CONFIG 指到另一份；dsh-trail where 仍会显示当前路径。')
    process.exitCode = 1
    return
  }

  if (command === 'init') {
    if (fs.existsSync(CONFIG_FILE) && !hasFlag('--force')) {
      printError('config exists: ' + CONFIG_FILE + ' (use --force to overwrite)')
      process.exitCode = 1
      return
    }
    ensurePrivateDir(path.dirname(CONFIG_FILE))
    const example = getBundledConfigExample(sampleConfig)
    fs.writeFileSync(CONFIG_FILE, example, { mode: 0o600 })
    ensurePrivateFile(CONFIG_FILE)
    console.log('wrote ' + CONFIG_FILE)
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
      configFile: CONFIG_FILE,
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
    printError('dsh-trail: 不认识这个命令：' + command)
    printError('  dsh-trail --help 看全部子命令。')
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
    printError('  dsh-trail where 看已配置的 Host；没有的话 dsh-trail init 写一份样例。')
    process.exitCode = 1
    return
  }

  const bootProfile = flag('--boot')
  const rawBootTimeout = flag('--boot-timeout')
  let bootTimeoutSec = 30
  if (rawBootTimeout !== undefined) {
    bootTimeoutSec = Number(rawBootTimeout)
    if (!Number.isFinite(bootTimeoutSec) || bootTimeoutSec <= 0) {
      printError('dsh-trail: --boot-timeout 要是大于 0 的数字：' + rawBootTimeout)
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
        printError('dsh-trail: 找不到 cookie 文件：' + error.cookieFile)
        printError('  远程 Host 请在对端签发会话 cookie 并安全复制到该路径（建议权限 0600）；本地 Host 不需要 cookie_file。')
      } else if (error?.code === 'ERR_CREDENTIAL_UNAVAILABLE') {
        printError('dsh-trail: 读不到 dsh 的凭据。')
        printError('  找的是：' + error.credentialPath)
        printError('  dsh 启动过一次之后会自己写这份文件；没启动过就先 dsh --profile <名字>，')
        printError('  或者用 dsh-trail --boot <profile> 让它先把 Host 起起来。')
        printError('  远程 Host 请从对端获取已签发的会话 cookie 文件，再用 --cookie-file 指过去。')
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
        printError('dsh-trail: 连不上 Host：' + activeBase)
        printError('  ' + String(error?.message ?? error).slice(0, 120))
        printError('  用 dsh-trail where 看当前 Host 设置；Host 没起来的话先把它启起来。')
        process.exitCode = 1
        return
      }
      // Hiding subagents is a display default, not an access rule: a subagent
      // Session is still openable by the id someone pasted in.
      const known = buildSessionIndex(listed?.items ?? [], { includeSubagents: true })
        .entries.some(entry => entry.id === id)
      if (!known) {
        printError('dsh-trail: 没有这个会话：' + id)
        printError('  用 dsh-trail list 看现有会话，或直接 dsh-trail 新建一个。')
        process.exitCode = 1
        return
      }
      const digest = digestLine(cacheDigest(cachePath(CACHE_ROOT, id)))
      const prevTui = tuiActive
      tuiActive = true
      try {
        await openSession({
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
          syntaxHighlight: config.syntaxHighlight,
          codeBlockPrefix: config.codeBlockPrefix,
          sidepanelWorkState: config.sidepanelWorkState,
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
        console.error('dsh-trail: serve 需要至少一个 --session <id>，或者 --recent <n>。')
        console.error('  用 dsh-trail list 看现有会话。')
        process.exitCode = 1
        return
      }

      let listed = null
      try {
        listed = await conn.rpc('session/list', { _request: {} })
      } catch (error) {
        printError('dsh-trail: 连不上 Host：' + conn.base)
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
          printError('dsh-trail: Host 没有可跟的会话。')
          process.exitCode = 1
          return
        }
        console.log('跟最近 ' + ids.length + ' 个会话：' + ids.map(id => String(id).replace(/^session-/, '').slice(0, 8)).join(' '))
      }

      const known = new Set(
        buildSessionIndex(listed?.items ?? [], { includeSubagents: true }).entries.map(entry => entry.id),
      )
      const unknown = ids.filter(id => !known.has(id))
      if (unknown.length > 0) {
        printError('dsh-trail: 没有这个会话：' + unknown.join(', '))
        printError('  用 dsh-trail list 看现有会话。')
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
          console.error('dsh-trail: 已经有一个 serve 在跑' + (existing?.pid ? '（pid ' + existing.pid + '）' : '') + '。')
          console.error('  dsh-trail serve --status 看它，--stop 停下。')
          process.exitCode = 1
          return
        }
      }

      if (hasFlag('--detach')) {
        const childArgv = rawArgv.filter(value => value !== '--detach')
        const childPid = await spawnDetachedServe({ argv: childArgv, cacheRoot: CACHE_ROOT })
        console.log('serve 已在后台起来，pid ' + childPid + '。')
        console.log('  dsh-trail serve --status 看它，--stop 停下。')
        return
      }

      const endpoint = controlEndpointFor(CACHE_ROOT)
      const nonce = crypto.randomBytes(16).toString('hex')
      let lock
      try {
        lock = acquireServeLock(lockPath, { endpoint })
      } catch (error) {
        if (error?.code === 'ELOCKED') {
          console.error('dsh-trail: 已经有一个 serve 在跑。')
          console.error('  dsh-trail serve --status 看它，--stop 停下。')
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

    const daemon = {
      status: () => inspectServeStatus(CACHE_ROOT),
      statusLines: async () => (await inspectServeStatus(CACHE_ROOT)).lines,
      cacheLines: () => cacheLines({ root: CACHE_ROOT }),
      start: async ({ recent = 5 } = {}) => {
        const current = await inspectServeStatus(CACHE_ROOT)
        if (current.running) {
          throw new Error('serve 已在运行 (pid ' + current.pid + ')')
        }
        const args = ['serve', '--recent', String(recent), '--cache-dir', CACHE_ROOT]
        const childPid = await spawnDetachedServe({
          argv: args,
          cacheRoot: CACHE_ROOT,
          extraEnv: { DSH_TRAIL_BASE: conn.base },
        })
        return `serve 已后台启动 (pid ${childPid} · 最近 ${recent} 个会话)`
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
      configFile: CONFIG_FILE,
      credentials: conn.cookieFile ?? credentialsFile(),
      cacheDir: CACHE_ROOT,
      hosts: config.hosts.map(host => host.name),
      home: homeDir(),
    })

    const initConfig = async () => {
      if (fs.existsSync(CONFIG_FILE)) {
        return `配置文件已存在（保留未覆盖）：${CONFIG_FILE}`
      }
      ensurePrivateDir(path.dirname(CONFIG_FILE))
      const example = getBundledConfigExample(sampleConfig)
      fs.writeFileSync(CONFIG_FILE, example, { mode: 0o600 })
      ensurePrivateFile(CONFIG_FILE)
      return `已写入默认配置（端口 3080）：${CONFIG_FILE}`
    }

    const cli = createCli({
      resolveConnection: () => ({
        rpc: (...args) => conn.rpc(...args),
        BASE: conn.base,
        cookie: conn.cookie,
        authority: conn.authority,
        followSession: options => conn.replayFollow(options),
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
      theme: config.theme,
      colorMode: config.colorMode,
      followSession: options => conn.replayFollow(options),
      open,
      openStream: options => conn.openStream(options),
    })

    try {
      if (command === 'list') await cli.list({ all: hasFlag('--all') })
      else if (command === 'tail') await cli.tail(rest)
      else if (command === 'copy') await cli.copy(rest)
      else if (command === 'open') await open(rest[0], rest[1])
      else if (command === undefined) {
        if (process.stdout.isTTY) {
          const [initialStatus, initialDaemonStatus] = await Promise.all([
            conn.checkStatus(),
            inspectServeStatus(CACHE_ROOT),
          ])
          tuiActive = true
          try { await cli.home({ initialStatus, initialDaemonStatus }) } finally { tuiActive = false }
        } else {
          await cli.home()
        }
      } else if (command === 'resume') {
        if (process.stdout.isTTY) tuiActive = true
        try { await cli.picker() } finally { tuiActive = false }
      } else if (command === 'serve') await runServe(flags('--session'))
      else usage(conn.base)
    } catch (error) {
      const message = String(error?.message ?? error)
      const refused = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT/i.test(message)
      if (/HTTP 401|unauthorized/i.test(message)) {
        printError('dsh-trail: Host 拒绝了这次请求（401）。')
        printError('  ' + message.slice(0, 120))
        if (bootProfile) {
          printError('  ' + conn.base + ' 上已经有一个 Host 在应答，但它的启动令牌已经用掉了；')
          printError('  把它关掉再用 --boot 起一个新的，或者直接连桌面版那个 Host。')
        } else {
          printError('  web 类 profile 的 Host 只认启动令牌换来的 cookie；用 --boot 起它才有这张票。')
        }
        process.exitCode = 1
        return
      }
      if (refused) {
        printError('dsh-trail: 连不上 Host：' + conn.base)
        printError('  ' + message.slice(0, 120))
        printError('  Host 没起来的话先把它启起来；地址不对的话用 dsh-trail where 看当前设置。')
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
