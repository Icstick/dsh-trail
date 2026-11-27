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
import { signCookie, signCookieFromFile, homeDir, credentialsFile } from './connect/credentials.mjs'
import { bootHost, cookieFromLaunch } from './connect/boot.mjs'
import { loadConfig, resolveHost, cookiePathFor, probeHost, CONFIG_FILE, CONFIG_DIR, CACHE_DIR, sampleConfig } from './config.mjs'
import { createTunnel } from './connect/tunnel.mjs'
import { createCli } from './cli/commands.mjs'
import { cacheLines } from './cli/cache.mjs'
import { spawn } from 'node:child_process'
import { pidFile, readPid, writePid, clearPid, looksLikeServe, describeProcess } from './daemon/service.mjs'
import { openSession } from './ui/session-view.mjs'
import { withReplay } from './daemon/replay.mjs'
import { cacheDigest, digestLine } from './daemon/digest.mjs'
import { cachePath } from './daemon/cache.mjs'
import { serve } from './daemon/serve.mjs'

const argv = process.argv.slice(2)
// The project was renamed dsh-tui -> dsh-trail; the config file already accepts
// both prefixes, but the address and cookie overrides only ever read the old one,
// so DSH_TRAIL_BASE (the name the integration tests document) did nothing.
const BASE_FROM_ENV = process.env.DSH_TRAIL_BASE ?? process.env.DSH_TUI_BASE
const COOKIE_FROM_ENV = process.env.DSH_TRAIL_COOKIE_FILE ?? process.env.DSH_TUI_COOKIE_FILE
const flag = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
/** Every value of a repeated flag, in order: `--session a --session b`. */
const flags = name => {
  const values = []
  argv.forEach((value, index) => { if (value === name && index + 1 < argv.length) values.push(argv[index + 1]) })
  return values
}
const BOOLEAN_FLAGS = new Set(['--probe', '--force'])
const positional = argv.filter((value, index) =>
  !value.startsWith('--')
  && !(index > 0 && argv[index - 1]?.startsWith('--') && !BOOLEAN_FLAGS.has(argv[index - 1])))

let config = { hosts: [], base: 'http://127.0.0.1:2830', details: {} }
let configError = null
try { config = loadConfig() } catch (error) { configError = String(error.message) }

const hostName = flag('--host')
// A name that is not in the config is a typo, not a crash: name the hosts that
// do exist. This used to escape as a raw Node stack before any try/catch.
let hostEntry
try {
  hostEntry = hostName === undefined && config.hosts.length === 0
    ? { base: BASE_FROM_ENV ?? config.base }
    : resolveHost(config, hostName)
} catch (error) {
  console.error('dsh-trail: ' + (error?.message ?? error))
  console.error('  dsh-trail where 看已配置的 Host；没有的话 dsh-trail init 写一份样例。')
  process.exit(1)
}

let resolvedBase = BASE_FROM_ENV ?? hostEntry.base ?? config.base
if (argv.includes('--probe')) {
  const found = await probeHost()
  if (!found) {
    console.error('dsh-trail: 没有 Host 应答（试过 2830 / 19387 / 38080，以及本机由 node / dsh 持有的监听端口）')
    process.exit(1)
  }
  resolvedBase = found
}
const BASE = resolvedBase
// Help comes before anything that can fail or take time: before a tunnel, before
// a boot, before the credentials. On a machine that never ran DSH it used to
// report a missing secret instead of the usage.
if (argv.includes('--help') || argv.includes('-h')) { usage(); process.exit(0) }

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

const authority = hostEntry.authority ?? new URL(BASE).host
const cookieFile = flag('--cookie-file')
  ?? COOKIE_FROM_ENV
  ?? cookiePathFor(hostEntry)
// A missing cookie file is a setup mistake, not a crash: name the path and how
// to mint one. A raw node:fs stack here reads like the tool itself is broken.
if (cookieFile && !fs.existsSync(cookieFile)) {
  console.error('dsh-trail: 找不到 cookie 文件：' + cookieFile)
  console.error('  远程 Host 用对端的 dsh-attach.mjs cookie 签一个，写到这个路径；本地 Host 不需要 cookie_file。')
  process.exit(1)
}
// --boot is the one path where this client starts a Host instead of attaching to
// one. It runs before the cookie is signed: a Host that has never run has not
// written its credentials yet.
const bootProfile = flag('--boot')
let booted = null
// Booting when something already answers would start a second Host on the same
// port and fail confusingly; attach to the live one instead.
if (bootProfile && await probeHost([BASE])) {
  process.stdout.write('dsh-trail: ' + BASE + ' 已经有 Host 在应答，跳过 --boot。\n')
} else if (bootProfile) {
  try {
    booted = bootHost({
      profile: bootProfile,
      port: flag('--boot-port'),
      command: flag('--boot-command'),
    })
  } catch (error) {
    console.error('dsh-trail: ' + (error?.message ?? error))
    process.exit(1)
  }
  process.stdout.write('dsh-trail: 正在启动 ' + booted.describe() + ' …\n')
  try {
    await booted.ready(BASE, Number(flag('--boot-timeout') ?? 30) * 1000, probeHost)
    process.stdout.write('dsh-trail: Host 已在 ' + BASE + ' 应答（pid ' + booted.pid + '）。它不随本进程退出。\n')
  } catch (error) {
    console.error('dsh-trail: ' + (error?.message ?? error))
    process.exit(1)
  }
}

let cookie = null
if (booted) {
  // A web profile answers a launch token with a session cookie; that cookie is
  // what its /api accepts. The self-signed one is refused there (401), so the
  // exchange is the only way into a Host this client just started.
  try {
    const launch = await booted.launchUrl(12_000)
    if (launch) {
      const exchanged = await cookieFromLaunch(launch)
      if (exchanged) {
        cookie = exchanged
        process.stdout.write('dsh-trail: 已用启动令牌换到会话 cookie。\n')
      }
    }
  } catch (error) {
    console.error('dsh-trail: 启动令牌换取失败：' + (error?.message ?? error))
  }
}
if (!cookie) try {
  cookie = cookieFile ? signCookieFromFile(cookieFile) : signCookie(authority)
} catch (error) {
  // A machine where dsh has never run has no credentials file. That is a setup
  // step, not a broken tool: name the file and the command that writes it.
  console.error('dsh-trail: 读不到 dsh 的凭据。')
  console.error('  找的是：' + (cookieFile ?? credentialsFile()))
  console.error('  dsh 启动过一次之后会自己写这份文件；没启动过就先 dsh --profile <名字>，')
  console.error('  或者用 dsh-trail --boot <profile> 让它先把 Host 起起来。')
  console.error('  远程 Host 用对端的 dsh-attach.mjs cookie 签一份，再用 --cookie-file 指过去。')
  process.exit(1)
}
const rpc = createRpc({ base: BASE, cookie, authority })

const [command, ...rest] = positional

// A config file that will not parse is a setup mistake, not a dead Host. Falling
// back to the default address here is what made the original bug invisible: every
// command said "cannot reach the Host" while the real problem was one bad line.
if (configError && command !== 'where') {
  console.error('dsh-trail: 配置文件读不出来：' + CONFIG_FILE)
  console.error('  ' + configError)
  console.error('  改好它，或用 DSH_TRAIL_CONFIG 指到另一份；dsh-trail where 仍会显示当前路径。')
  process.exit(1)
}
/** The package version, read from the manifest that ships beside this file. */
function version() {
  try {
    return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch { return '' }
}

function usage() {
  console.log('dsh-trail ' + version() + '  attach to a running DSH Host')
  console.log('')
  console.log('  dsh-trail                新建会话：直接输入第一句话开始')
  console.log('  dsh-trail resume         选一个已有会话接上（↑↓ 选，Enter 打开）')
  console.log('  dsh-trail open <id>      直接打开指定会话')
  console.log('  dsh-trail list           列出会话（纯文本）')
  console.log('  dsh-trail tail <id> [n]  跟流输出，适合管道')
  console.log('  dsh-trail copy <id> [seq] 打印一条消息的纯文本，可接 clip / xclip')
  console.log('  dsh-trail serve --session <id>...  常驻跟一个或多个会话，把帧写进本地缓存（关终端不丢流）')
  console.log('  dsh-trail cache [id]     看缓存里有什么：每份多大、多少帧、最后写于何时')
  console.log('  dsh-trail serve --detach 把 serve 放到后台跑（关掉终端也不停）；--status 看，--stop 停')
  console.log('  dsh-trail where          Host、配置、隧道、凭据来源')
  console.log('  dsh-trail init [--force] 写一份配置样例')
  console.log('')
  console.log('  --host <name>            选一个 [[hosts]] 条目')
  console.log('  --probe                  自动探测：先试 2830 / 19387 / 38080，再扫本机 Host 类进程的监听端口')
  console.log('  --boot <profile>         没有 Host 时先起 dsh --profile <名字>，等它应答再连')
  console.log('  --boot-port <port>       起 Host 时钉住端口（同时关掉浏览器窗口）')
  console.log('  --boot-command <path>    用指定的 dsh 去起（PATH 上的可能不是安装版）')
  console.log('  --cookie-file <path>     用指定的 cookie 文件（远程 Host）')
  console.log('  --cache-dir <path>       serve 的缓存目录，也是 open 回放读的地方（默认 ~/.dsh-trail/cache）')
  console.log('  --max-messages <n>       serve 每次跟流的窗口（消息数），默认 50：窗口是 snapshot 的大小，缓存自己会往后累积')
  console.log('  --recent <n>             不用逐个列 --session：跟最近更新的 n 个会话（子代理会话除外）')
  console.log('')
  console.log('当前 Host：' + BASE)
}

// Where `serve` writes and `open` reads. The replay wrapper only touches the
// interactive path: tail and copy keep the plain follow they always had.
const CACHE_ROOT = flag('--cache-dir') ?? CACHE_DIR
// followSession takes the Host; a pane takes the options and binds it itself. The
// daemon calls it directly, so it needs the same binding.
const trailFollow = options => followSession({ base: BASE, cookie, ...options })
const replayFollow = withReplay({ follow: trailFollow, cacheRoot: CACHE_ROOT })

/**
 * Check the Session exists before taking over the screen. Without this a typo
 * lands you in a full-screen view that just says "disconnected" with nothing in
 * it, which reads like the tool is broken rather than the id being wrong.
 */
const open = async (id, secondId, initialPrompt) => {
  let listed = null
  try {
    // projections answers for unknown ids too, so ask the list instead.
    listed = await rpc('session/list', { _request: {} })
  } catch (error) {
    // A failure to reach the Host is not a wrong id. Saying "no such session"
    // here sends the reader looking at the id while the Host is simply down.
    console.error('dsh-trail: 连不上 Host：' + BASE)
    console.error('  ' + String(error?.message ?? error).slice(0, 120))
    console.error('  用 dsh-trail where 看当前 Host 设置；Host 没起来的话先把它启起来。')
    process.exitCode = 1
    return
  }
  const known = (listed?.items ?? []).some(item => item.sessionId === id)
  if (!known) {
    console.error('dsh-trail: 没有这个会话：' + id)
    console.error('  用 dsh-trail list 看现有会话，或直接 dsh-trail 新建一个。')
    process.exitCode = 1
    return
  }
  // The cache already knows what happened while the terminal was closed; say it
  // once at the top of the session instead of making the reader scroll for it.
  const digest = digestLine(cacheDigest(cachePath(CACHE_ROOT, id)))
  await openSession({ sessionId: id, secondId, initialPrompt, BASE, cookie, rpc, config, followSession: replayFollow, openStream, digest })
}
/**
 * Stay attached to one or more Sessions and keep their caches fed. Runs in the
 * foreground: the process lifetime is the thing being asked for, so backgrounding
 * is the caller's business (nohup, a service, a scheduled task).
 */
const runServe = async ids => {
  const pid = pidFile(CACHE_ROOT)
  if (argv.includes('--status')) {
    const record = readPid(pid)
    if (!record) { console.log('没有在跑的 serve。'); return }
    const alive = looksLikeServe(record.pid)
    console.log((alive ? 'serve 在跑' : 'serve 已经不在') + '  pid ' + record.pid + '  (' + (describeProcess(record.pid) || '进程不在了') + ')')
    if (record.at) console.log('  启动于 ' + new Date(record.at).toLocaleString())
    if (record.sessions?.length) console.log('  跟着 ' + record.sessions.join(', '))
    if (!alive) console.log('  这是上一轮留下的 pid 文件：dsh-trail serve --stop 会清掉它')
    return
  }
  if (argv.includes('--stop')) {
    const record = readPid(pid)
    if (!record) { console.log('没有在跑的 serve。'); return }
    // A reused pid is the one way this could hit something innocent; ask the OS.
    if (!looksLikeServe(record.pid)) {
      console.log('pid ' + record.pid + ' 现在不是 node 进程（多半是 pid 被复用了），没有动它，只清掉记录。')
      clearPid(pid)
      return
    }
    try { process.kill(record.pid) } catch (error) {
      console.error('dsh-trail: 停不下来：' + (error?.message ?? error))
      process.exitCode = 1
      return
    }
    clearPid(pid)
    console.log('已让 pid ' + record.pid + ' 停下。')
    return
  }
  const recent = Number(flag('--recent') ?? 0)
  if (ids.length === 0 && !(Number.isInteger(recent) && recent > 0)) {
    console.error('dsh-trail: serve 需要至少一个 --session <id>，或者 --recent <n>。')
    console.error('  用 dsh-trail list 看现有会话。')
    process.exitCode = 1
    return
  }
  let listed = null
  try {
    listed = await rpc('session/list', { _request: {} })
  } catch (error) {
    console.error('dsh-trail: 连不上 Host：' + BASE)
    console.error('  ' + String(error?.message ?? error).slice(0, 120))
    process.exitCode = 1
    return
  }
  // --recent is the shorthand for "the Sessions I would have opened anyway": most
  // recently updated first, subagent Sessions left out (they cannot be followed by
  // bare id at all).
  if (ids.length === 0) {
    const top = (listed?.items ?? [])
      .filter(item => item.origin !== 'subagent')
      .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
      .slice(0, recent)
    ids = top.map(item => item.sessionId)
    if (ids.length === 0) {
      console.error('dsh-trail: Host 没有可跟的会话。')
      process.exitCode = 1
      return
    }
    console.log('跟最近 ' + ids.length + ' 个会话：' + ids.map(id => String(id).replace(/^session-/, '').slice(0, 8)).join(' '))
  }
  const known = new Set((listed?.items ?? []).map(item => item.sessionId))
  const unknown = ids.filter(id => !known.has(id))
  if (unknown.length > 0) {
    console.error('dsh-trail: 没有这个会话：' + unknown.join(', '))
    console.error('  用 dsh-trail list 看现有会话。')
    process.exitCode = 1
    return
  }
  // One writer per cache root: a second one would interleave frames into the same
  // files, and the daemon is the thing that is supposed to be unique.
  const existing = readPid(pid)
  if (!process.env.DSH_TRAIL_SERVE_CHILD && existing && looksLikeServe(existing.pid)) {
    console.error('dsh-trail: 已经有一个 serve 在跑（pid ' + existing.pid + '）。')
    console.error('  dsh-trail serve --status 看它，--stop 停下。')
    process.exitCode = 1
    return
  }
  if (argv.includes('--detach')) {
    const childArgv = process.argv.slice(2).filter(value => value !== '--detach')
    const child = spawn(process.execPath, [process.argv[1], ...childArgv], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, DSH_TRAIL_SERVE_CHILD: '1' },
    })
    child.unref()
    writePid(pid, { pid: child.pid, at: Date.now(), sessions: ids })
    console.log('serve 已在后台起来，pid ' + child.pid + '。')
    console.log('  dsh-trail serve --status 看它，--stop 停下。')
    return
  }
  writePid(pid, { pid: process.pid, at: Date.now(), sessions: ids })
  process.on('exit', () => clearPid(pid))
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  const maxMessages = Number(flag('--max-messages') ?? 50)
  const running = serve({
    sessions: ids,
    follow: trailFollow,
    root: CACHE_ROOT,
    maxMessages: Number.isFinite(maxMessages) && maxMessages > 0 ? maxMessages : 50,
    signal: controller.signal,
    log: line => process.stderr.write('dsh-trail: ' + line + '\n'),
  })
  // Stay alive until asked to stop; the relays keep their own loops.
  await new Promise(resolve => { controller.signal.addEventListener('abort', resolve, { once: true }) })
  running.stop()
}
const cli = createCli({ rpc, BASE, cookie, followSession, open, openStream })

try {
  if (command === 'list') await cli.list()
  else if (command === 'tail') await cli.tail(rest)
  else if (command === 'copy') await cli.copy(rest)
  else if (command === 'open') await open(rest[0], rest[1])
  else if (command === undefined) await cli.home()
  else if (command === 'resume') await cli.picker()
  else if (command === 'serve') await runServe(flags('--session'))
  else if (command === 'cache') for (const line of cacheLines({ root: CACHE_ROOT, only: rest[0] })) console.log(line)
  else if (command === 'where') console.log(JSON.stringify({
    host: BASE,
    authority,
    tunnel: tunnel ? tunnel.describe() : null,
    boot: booted ? booted.describe() : null,
    configFile: CONFIG_FILE,
    configError,
    credentials: cookieFile ?? credentialsFile(),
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
  // A dead Host is the most common failure, and its raw form ("ECONNREFUSED")
  // says nothing about what to do next.
  const message = String(error?.message ?? error)
  const refused = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT/i.test(message)
  // 401 from a live web Host means it wants the launch token, not a signed cookie.
  // Saying so beats leaving the reader to guess why a Host that answers refuses.
  if (/HTTP 401|unauthorized/i.test(message)) {
    console.error('dsh-trail: Host 拒绝了这次请求（401）。')
    console.error('  ' + message.slice(0, 120))
    if (bootProfile) {
      console.error('  ' + BASE + ' 上已经有一个 Host 在应答，但它的启动令牌已经用掉了；')
      console.error('  把它关掉再用 --boot 起一个新的，或者直接连桌面版那个 Host。')
    } else {
      console.error('  web 类 profile 的 Host 只认启动令牌换来的 cookie；用 --boot 起它才有这张票。')
    }
    process.exitCode = 1
    process.exit(1)
  }
  if (refused) {
    console.error('dsh-trail: 连不上 Host：' + BASE)
    console.error('  ' + message.slice(0, 120))
    console.error('  Host 没起来的话先把它启起来；地址不对的话用 dsh-trail where 看当前设置。')
  } else {
    console.error('dsh-trail: ' + message)
  }
  process.exitCode = 1
}
