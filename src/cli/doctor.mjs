// Read-only diagnostics for dsh-trail (`dsh-trail doctor [--host <name>] [--all-hosts] [--json] [--verbose]`).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import { MAX_CONFIG_BYTES, parseConfigText, resolveHost } from '../config.mjs'
import { extractBrowserSessionSecret } from '../connect/credentials.mjs'
import { assertTransportPolicy, createRpc as defaultCreateRpc, isLoopbackHost } from '../connect/rpc.mjs'
import { controlEndpointFor, looksLikeServe as defaultLooksLikeServe, pidFile, queryControlServer as defaultQueryControlServer } from '../daemon/service.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { getBuildInfo } from '../runtime.mjs'
import { detectColorCapability } from '../ui/theme.mjs'

const b64url = input => Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unurl = text => Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

const DEFAULT_CONFIG = {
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

const DOCTOR_FLAGS = new Set(['--json', '--verbose', '--all-hosts', '--host', '--cookie-file', '--cache-dir'])

export function parseDoctorArgs(argv = []) {
  const out = {
    hostName: undefined,
    allHosts: false,
    json: false,
    verbose: false,
    cookieFileFlag: undefined,
    cacheDirFlag: undefined,
    argError: null,
  }
  const recordArgError = msg => {
    if (!out.argError) out.argError = msg
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') out.json = true
    else if (arg === '--verbose') out.verbose = true
    else if (arg === '--all-hosts') out.allHosts = true
    else if (arg === '--host' || arg === '--cookie-file' || arg === '--cache-dir') {
      if (i + 1 >= argv.length) {
        recordArgError(`参数 ${arg} 缺少值`)
        continue
      }
      const next = argv[i + 1]
      if (typeof next === 'string' && (next === '--' || DOCTOR_FLAGS.has(next))) {
        recordArgError(`参数 ${arg} 缺少值（收到 ${next}）`)
        continue
      }
      if (arg === '--host') out.hostName = next
      else if (arg === '--cookie-file') out.cookieFileFlag = next
      else if (arg === '--cache-dir') out.cacheDirFlag = next
      i += 1
    } else if (typeof arg === 'string' && arg.startsWith('--host=')) {
      const val = arg.slice('--host='.length)
      if (!val) recordArgError('参数 --host 缺少值')
      else out.hostName = val
    } else if (typeof arg === 'string' && arg.startsWith('--cookie-file=')) {
      const val = arg.slice('--cookie-file='.length)
      if (!val) recordArgError('参数 --cookie-file 缺少值')
      else out.cookieFileFlag = val
    } else if (typeof arg === 'string' && arg.startsWith('--cache-dir=')) {
      const val = arg.slice('--cache-dir='.length)
      if (!val) recordArgError('参数 --cache-dir 缺少值')
      else out.cacheDirFlag = val
    }
  }
  return out
}

function redactSecrets(text, secretBag) {
  let out = String(text ?? '')
  out = out.replace(/dsh-auth-[A-Za-z0-9+/_=-]+=[^\s;,"']+/g, '[REDACTED]')
  out = out.replace(/\bv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED]')
  for (const secret of secretBag) {
    if (typeof secret === 'string' && secret.length >= 4 && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

function sanitizeAndRedact(value, secretBag) {
  const stripped = stripTerminalControls(String(value ?? ''), { preserveNewlines: false })
  return redactSecrets(stripped, secretBag)
}

function defaultWhich(cmd, env, platform, fsImpl) {
  if (!cmd || typeof cmd !== 'string') return null
  const isWin = platform === 'win32'
  const pathImpl = isWin ? path.win32 : path.posix
  const hasSep = cmd.includes('/') || cmd.includes('\\')
  const exts = isWin
    ? (env?.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']

  const checkFile = candidate => {
    try {
      if (!fsImpl.existsSync(candidate)) return false
      const st = fsImpl.statSync(candidate)
      if (!st.isFile()) return false
      if (!isWin && fs.constants?.X_OK !== undefined) {
        try { fsImpl.accessSync(candidate, fs.constants.X_OK) } catch { return false }
      }
      return true
    } catch {
      return false
    }
  }

  if (hasSep) {
    if (checkFile(cmd)) return cmd
    if (isWin && !pathImpl.extname(cmd)) {
      for (const ext of exts) {
        if (checkFile(cmd + ext)) return cmd + ext
      }
    }
    return null
  }

  const rawPath = env?.PATH ?? env?.Path ?? ''
  const dirs = rawPath.split(isWin ? ';' : ':').filter(Boolean)
  for (const dir of dirs) {
    const base = pathImpl.join(dir, cmd)
    if (isWin) {
      if (pathImpl.extname(cmd)) {
        if (checkFile(base)) return base
      } else {
        for (const ext of exts) {
          if (checkFile(base + ext)) return base + ext
        }
        if (checkFile(base)) return base
      }
    } else if (checkFile(base)) {
      return base
    }
  }
  return null
}

function resolveCookiePath(hostEntry, configDir, home) {
  const raw = typeof hostEntry?.cookie_file === 'string' ? hostEntry.cookie_file.trim() : ''
  if (!raw) return undefined
  let expanded = raw
  if (raw === '~') expanded = home
  else if (raw.startsWith('~/') || raw.startsWith('~\\')) expanded = path.join(home, raw.slice(2))
  return path.isAbsolute(expanded) ? expanded : path.join(configDir, expanded)
}

function readPidSafe(file, fsImpl) {
  let raw
  try { raw = fsImpl.readFileSync(file, 'utf8') } catch { return null }
  try {
    const parsed = JSON.parse(raw)
    if (Number.isInteger(parsed)) return parsed > 0 ? { pid: parsed, sessions: [] } : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed : null
  } catch {
    return null
  }
}

function nearestExistingDir(targetPath, fsImpl) {
  let probe = path.resolve(targetPath)
  while (true) {
    if (fsImpl.existsSync(probe)) return probe
    const parent = path.dirname(probe)
    if (parent === probe) return null
    probe = parent
  }
}

async function probeHostEndpoint(base, { fetchImpl = fetch, looksLikeHostImpl, timeoutMs = 1500, maxBytes = 1024 } = {}) {
  const url = new URL('/api/session/list', base)
  if (typeof looksLikeHostImpl === 'function' && isLoopbackHost(url.hostname)) {
    const matched = await looksLikeHostImpl(base)
    return matched
      ? { ok: true, status: 401, detail: '401 unauthorized' }
      : { ok: false, kind: 'not_host', message: '目标端口未按 DSH Host 方式应答（期望 401 unauthorized）' }
  }
  let response = null
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    const status = response?.status ?? 0
    if (status >= 300 && status < 400) {
      await response?.body?.cancel?.().catch(() => {})
      return { ok: false, kind: 'redirect', status, message: '收到重定向响应 HTTP ' + status + '（拒绝跳离目标端点）' }
    }
    let body = ''
    if (typeof response?.body?.getReader === 'function') {
      const reader = response.body.getReader()
      const chunks = []
      let total = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          const bytes = value instanceof Uint8Array ? value : Buffer.from(value)
          const take = Math.min(bytes.byteLength, maxBytes - total)
          if (take > 0) {
            chunks.push(bytes.subarray(0, take))
            total += take
          }
          if (total >= maxBytes) {
            await reader.cancel().catch(() => {})
            break
          }
        }
      } finally {
        reader.releaseLock?.()
      }
      body = Buffer.concat(chunks, total).toString('utf8').trim()
    } else if (typeof response?.text === 'function') {
      body = String(await response.text()).slice(0, maxBytes).trim()
    }
    if (status === 401 && body === 'unauthorized') {
      return { ok: true, status: 401, detail: '401 unauthorized' }
    }
    return {
      ok: false,
      kind: 'occupied',
      status,
      message: '端口被其他程序占用（HTTP ' + status + '，非 DSH Host）',
    }
  } catch (error) {
    try { await response?.body?.cancel?.().catch(() => {}) } catch {}
    const msg = String(error?.cause?.code ?? error?.code ?? error?.message ?? error)
    return { ok: false, kind: 'network', message: msg }
  }
}

function checkNodeVersion(nodeVersion) {
  const parts = String(nodeVersion ?? '').replace(/^v/, '').split('.')
  const major = Number(parts[0] ?? 0)
  const minor = Number(parts[1] ?? 0)
  return major > 22 || (major === 22 && minor >= 19)
}

function isValidSshHost(ssh) {
  return typeof ssh === 'string'
    && ssh.length >= 1
    && ssh.length <= 256
    && !ssh.startsWith('-')
    && !/[\s\x00-\x1f\x7f]/.test(ssh)
}

function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function runSshVersion(deps, env, platform) {
  if (typeof deps.run === 'function') {
    const out = deps.run('ssh', ['-V'], { encoding: 'utf8', timeout: 2000 })
    return String(out ?? '').trim()
  }
  const res = spawnSync('ssh', ['-V'], { encoding: 'utf8', timeout: 2000, env, windowsHide: true })
  if (res.error) throw res.error
  if (res.status !== 0) throw new Error('ssh -V exited with code ' + res.status)
  return (String(res.stderr ?? '') + '\n' + String(res.stdout ?? '')).trim().split(/\r?\n/)[0] ?? ''
}

function formatTextReport(report, { verbose = false } = {}) {
  const lines = []
  const { version, runtime, targetHost, checks, summary } = report
  lines.push(`dsh-trail doctor  (v${version} · ${runtime.mode} · ${runtime.platform} ${runtime.arch})`)
  lines.push('')

  const targetLabel = targetHost
    ? ` (target: ${stripTerminalControls(targetHost.name, { preserveNewlines: false })} -> ${stripTerminalControls(targetHost.base, { preserveNewlines: false })})`
    : ''
  const categories = [
    ['runtime', '运行时与终端'],
    ['config', '配置与路径'],
    ['auth', '凭据与安全边界'],
    ['tools', '外部工具链'],
    ['host', 'Host 连通与鉴权闭环' + targetLabel],
  ]

  const icon = status => (status === 'ok' ? '\u2713' : (status === 'warn' ? '!' : '\u2717'))

  for (const [category, title] of categories) {
    const items = checks.filter(c => c.category === category)
    if (items.length === 0) continue
    lines.push(title)
    for (const item of items) {
      const label = item.id.padEnd(20)
      lines.push(`  ${icon(item.status)} ${label} ${item.message}`)
      if (item.hint && (item.status !== 'ok' || verbose)) {
        lines.push(`    -> ${item.hint}`)
      }
      if (verbose && item.detail) {
        lines.push(`    [detail] ${item.detail}`)
      }
    }
    lines.push('')
  }

  lines.push(`摘要：${summary.ok} 通过 · ${summary.warn} 告警 · ${summary.fail} 致命错误`)
  return lines.join('\n')
}

export async function runDoctor(argv = [], deps = {}) {
  const parsedArgs = Array.isArray(argv) ? parseDoctorArgs(argv) : { ...argv }
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const arch = deps.arch ?? process.arch
  const nodeVersion = deps.nodeVersion ?? process.versions.node
  const stdout = deps.stdout ?? process.stdout
  const fsImpl = deps.fs ?? fs
  const home = deps.homeDir?.() ?? os.homedir()
  const configDir = deps.configDir ?? path.join(home, '.dsh-trail')
  const configFile = deps.configFile ?? env.DSH_TRAIL_CONFIG ?? env.DSH_TUI_CONFIG ?? path.join(configDir, 'config.toml')
  const cacheDir = deps.cacheDir ?? parsedArgs.cacheDirFlag ?? env.DSH_TRAIL_CACHE ?? path.join(configDir, 'cache')
  const dshHome = deps.dshHome?.() ?? env.DSH_HOME ?? path.join(home, '.dsh')
  const whichImpl = deps.which ?? ((cmd) => defaultWhich(cmd, env, platform, fsImpl))
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const createRpcImpl = deps.createRpc ?? defaultCreateRpc
  const queryControlImpl = deps.queryControlServer ?? defaultQueryControlServer
  const looksLikeServeImpl = deps.looksLikeServe ?? defaultLooksLikeServe

  const buildInfo = deps.runtime ?? getBuildInfo()
  const version = buildInfo.version ?? '0.0.0'
  const runtimeInfo = {
    mode: buildInfo.mode ?? 'source',
    node: 'v' + String(nodeVersion).replace(/^v/, ''),
    platform,
    arch,
  }

  const secretBag = new Set()
  const checks = []
  const addCheck = (category, id, status, message, hint = null, detail = null) => {
    const entry = {
      id: sanitizeAndRedact(id, secretBag),
      category,
      status,
      message: sanitizeAndRedact(message, secretBag),
      ...(hint ? { hint: sanitizeAndRedact(hint, secretBag) } : {}),
      ...(parsedArgs.verbose && detail ? { detail: sanitizeAndRedact(detail, secretBag) } : {}),
    }
    checks.push(entry)
    return entry
  }

  try {
    // 1. Load & validate config (never abort early!)
    let config = { ...DEFAULT_CONFIG, details: {}, keybindings: {}, hosts: [] }
    let configError = null
    const configExists = fsImpl.existsSync(configFile)
    if (deps.config !== undefined && deps.fs === undefined) {
      config = deps.config ?? config
      configError = deps.configError ?? null
    } else if (configExists) {
      try {
        const st = fsImpl.statSync(configFile)
        if (!st.isFile()) {
          configError = 'config: not a regular file: ' + configFile
        } else if (st.size > MAX_CONFIG_BYTES) {
          configError = 'config: file exceeds ' + MAX_CONFIG_BYTES + ' bytes: ' + configFile
        } else {
          config = parseConfigText(fsImpl.readFileSync(configFile, 'utf8'), configFile)
        }
      } catch (error) {
        configError = String(error?.message ?? error)
      }
    }

    // Domain 1: Runtime & Terminal
    if (checkNodeVersion(nodeVersion)) {
      addCheck('runtime', 'runtime.node', 'ok', `${runtimeInfo.node} (${runtimeInfo.mode})`)
    } else {
      addCheck(
        'runtime',
        'runtime.node',
        'fail',
        `${runtimeInfo.node} 低于最低要求 >=22.19.0`,
        '请升级 Node.js 至 >=22.19.0，或使用独立 SEA 二进制文件。',
      )
    }

    const colorCap = detectColorCapability(env, stdout, config.colorMode)
    const isTTY = Boolean(stdout?.isTTY)
    const cols = Number(stdout?.columns ?? 0)
    const rows = Number(stdout?.rows ?? 0)
    const localeRaw = env.LC_ALL || env.LC_CTYPE || env.LANG || ''
    const badLocale = platform !== 'win32' && localeRaw.length > 0 && !/utf-?8/i.test(localeRaw)
    if (!isTTY) {
      addCheck(
        'runtime',
        'runtime.terminal',
        'warn',
        `非 TTY 输出 · 色彩能力 ${colorCap}`,
        '交互式 TUI 需要真实终端；当前仍可使用 list / tail / copy / doctor --json 等管道命令。',
        `TERM=${env.TERM ?? ''} COLORTERM=${env.COLORTERM ?? ''}`,
      )
    } else if (cols > 0 && cols < 60) {
      addCheck(
        'runtime',
        'runtime.terminal',
        'warn',
        `终端过窄 ${cols}x${rows || '?'} (<60 列) · ${colorCap}`,
        '建议将终端宽度调整到 >=60 列（>=100 列可启用完整宽屏布局）。',
        `TERM=${env.TERM ?? ''} COLORTERM=${env.COLORTERM ?? ''}`,
      )
    } else if (badLocale) {
      addCheck(
        'runtime',
        'runtime.terminal',
        'warn',
        `TTY ${cols || '?'}x${rows || '?'} · 非 UTF-8 locale (${localeRaw})`,
        '建议设置 LANG=C.UTF-8 或 zh_CN.UTF-8 以避免 CJK 框线与字符宽度错位。',
      )
    } else {
      addCheck(
        'runtime',
        'runtime.terminal',
        'ok',
        `TTY ${cols || '?'}x${rows || '?'} · ${colorCap}`,
        null,
        `TERM=${env.TERM ?? ''} COLORTERM=${env.COLORTERM ?? ''}`,
      )
    }

    // Domain 2: Config, Cache Dir & Daemon PID/Lock/Control
    const configSource = env.DSH_TRAIL_CONFIG ? 'DSH_TRAIL_CONFIG' : (env.DSH_TUI_CONFIG ? 'DSH_TUI_CONFIG' : 'default')
    if (!configExists) {
      addCheck(
        'config',
        'config.file',
        'ok',
        `未创建配置文件（使用默认值）：${configFile}`,
        '可运行 dsh-trail init 生成样例配置。',
        `source=${configSource}`,
      )
    } else if (configError) {
      addCheck(
        'config',
        'config.file',
        'fail',
        `配置文件解析或校验失败：${configFile} — ${configError}`,
        '请修复配置文件语法/字段，或用 DSH_TRAIL_CONFIG 指定有效配置。',
        `source=${configSource}`,
      )
    } else {
      addCheck(
        'config',
        'config.file',
        'ok',
        `${configFile} (${config.hosts.length} 个 [[hosts]])`,
        null,
        `source=${configSource}`,
      )
    }

    if (fsImpl.existsSync(cacheDir)) {
      let cacheStat = null
      try { cacheStat = fsImpl.statSync(cacheDir) } catch {}
      if (!cacheStat || !cacheStat.isDirectory()) {
        addCheck('config', 'config.cacheDir', 'fail', `缓存路径不是目录：${cacheDir}`)
      } else {
        let writable = true
        try { fsImpl.accessSync(cacheDir, fs.constants.W_OK) } catch { writable = false }
        if (!writable) {
          addCheck('config', 'config.cacheDir', 'fail', `缓存目录不可写：${cacheDir}`)
        } else if (platform !== 'win32' && typeof cacheStat.mode === 'number' && (cacheStat.mode & 0o077) !== 0) {
          const modeStr = (cacheStat.mode & 0o777).toString(8).padStart(3, '0')
          addCheck(
            'config',
            'config.cacheDir',
            'warn',
            `缓存目录权限过宽 (${modeStr})：${cacheDir}`,
            `建议收紧为 0700：chmod 700 "${cacheDir}"`,
          )
        } else {
          addCheck('config', 'config.cacheDir', 'ok', `可写：${cacheDir}`)
        }
      }
    } else {
      const ancestor = nearestExistingDir(cacheDir, fsImpl)
      let writable = false
      if (ancestor) {
        try { fsImpl.accessSync(ancestor, fs.constants.W_OK); writable = true } catch { writable = false }
      }
      if (!writable) {
        addCheck('config', 'config.cacheDir', 'fail', `缓存目录尚不存在且父目录不可写：${cacheDir}`)
      } else {
        addCheck('config', 'config.cacheDir', 'ok', `尚不存在（父目录可写）：${cacheDir}`)
      }
    }

    const pFile = pidFile(cacheDir)
    const pidRecord = readPidSafe(pFile, fsImpl)
    if (!pidRecord) {
      addCheck('config', 'daemon.pid', 'ok', '未运行（无残留 serve.pid）')
    } else {
      if (pidRecord.nonce) secretBag.add(pidRecord.nonce)
      if (pidRecord.nonce) {
        const endpoint = pidRecord.endpoint ?? controlEndpointFor(cacheDir, { platform })
        let res = null
        try {
          res = await queryControlImpl({ endpoint, nonce: pidRecord.nonce, action: 'status', timeoutMs: 800 })
        } catch {}
        if (res?.ok) {
          const sessionCount = res.status?.sessions?.length ?? pidRecord.sessions?.length ?? 0
          addCheck('config', 'daemon.pid', 'ok', `serve 运行中（pid ${pidRecord.pid}，${sessionCount} 个会话）`)
        } else {
          addCheck(
            'config',
            'daemon.pid',
            'warn',
            `存在陈旧 serve.pid（pid ${pidRecord.pid} 控制通道无响应）`,
            '请运行 dsh-trail serve --stop 清理陈旧记录。',
          )
        }
      } else if (platform !== 'win32' && looksLikeServeImpl(pidRecord.pid, { platform, run: deps.run })) {
        addCheck('config', 'daemon.pid', 'ok', `serve 运行中（pid ${pidRecord.pid}，旧版无 nonce 记录）`)
      } else {
        addCheck(
          'config',
          'daemon.pid',
          'warn',
          `存在无控制通道 nonce 的旧版/陈旧 serve.pid（pid ${pidRecord.pid}）`,
          '建议运行 dsh-trail serve --stop 清理并重启守护进程。',
        )
      }
    }

    // Determine target hosts
    const rawBaseFromEnv = deps.baseFromEnv ?? ((env.DSH_TRAIL_BASE?.trim() || env.DSH_TUI_BASE?.trim()) || undefined)
    const baseFromEnv = typeof rawBaseFromEnv === 'string' ? (rawBaseFromEnv.trim() || undefined) : undefined
    const cookieFromEnv = parsedArgs.cookieFileFlag ?? deps.cookieFromEnv ?? env.DSH_TRAIL_COOKIE_FILE ?? env.DSH_TUI_COOKIE_FILE
    let targetHosts = []
    let hostResolveError = null
    if (parsedArgs.argError && parsedArgs.argError.includes('--host')) {
      hostResolveError = parsedArgs.argError
    } else if (parsedArgs.allHosts) {
      targetHosts = config.hosts.length > 0
        ? config.hosts.map(h => ({ ...h, base: baseFromEnv ?? h.base ?? config.base, allow_insecure: Boolean(h.allow_insecure) }))
        : [{ name: 'default', base: baseFromEnv ?? config.base, allow_insecure: false }]
    } else {
      try {
        const resolved = resolveHost(config, parsedArgs.hostName)
        targetHosts = [{
          ...resolved,
          base: baseFromEnv ?? resolved.base ?? config.base,
          allow_insecure: Boolean(resolved.allow_insecure),
        }]
      } catch (error) {
        hostResolveError = String(error?.message ?? error)
      }
    }

    // Domain 3: Auth & Permissions
    const authTargets = []
    const authByKey = new Map()
    const hostAuthInfo = new Map()
    const hostsForAuth = targetHosts.length > 0 ? targetHosts : [{ name: 'default', base: baseFromEnv ?? config.base }]

    for (const host of hostsForAuth) {
      const explicitPath = cookieFromEnv ?? resolveCookiePath(host, configDir, home)
      const kind = explicitPath ? 'cookie_file' : 'credentials'
      const authPath = explicitPath ?? path.join(dshHome, '.credentials.yaml')
      const key = `${kind}:${authPath}`
      const hostName = host.name ?? 'default'
      let hostInfo = authByKey.get(key)
      if (!hostInfo) {
        hostInfo = { kind, authPath, ready: false, tokenOrCookie: null, isCookieFile: kind === 'cookie_file' }
        authByKey.set(key, hostInfo)
        authTargets.push({ key, hostName, hostInfo })
      }
      hostAuthInfo.set(hostName, hostInfo)
    }

    for (const { hostName: hName, hostInfo } of authTargets) {
      const suffix = authTargets.length > 1 ? ` (${hName})` : ''
      const { kind, authPath } = hostInfo
      if (!fsImpl.existsSync(authPath)) {
        addCheck(
          'auth',
          'auth.source' + suffix,
          'fail',
          kind === 'cookie_file' ? `找不到 cookie 文件：${authPath}` : `找不到 dsh 凭据文件：${authPath}`,
          kind === 'cookie_file'
            ? '请从目标 Host 获取已签发会话 cookie 并写入该路径（建议权限 0600）。'
            : '请先运行一次 dsh（或 dsh-trail --boot <profile>）生成 .credentials.yaml。',
        )
        continue
      }

      let rawText
      try {
        rawText = fsImpl.readFileSync(authPath, 'utf8')
      } catch (error) {
        addCheck('auth', 'auth.source' + suffix, 'fail', `无法读取凭据文件 ${authPath}：${error?.message ?? error}`)
        continue
      }

      if (kind === 'cookie_file') {
        const trimmed = rawText.trim()
        if (trimmed) secretBag.add(trimmed)
        if (!trimmed) {
          addCheck('auth', 'auth.source' + suffix, 'fail', `cookie 文件为空：${authPath}`)
          continue
        }
        if (/[\x00-\x1f\x7f]/.test(trimmed) || /[\r\n]/.test(rawText.trim())) {
          addCheck('auth', 'auth.source' + suffix, 'fail', `cookie 文件包含多行或控制字符：${authPath}`)
          continue
        }
        addCheck('auth', 'auth.source' + suffix, 'ok', `已找到 cookie 文件：${authPath}`)

        if (/^dsh-auth-[A-Za-z0-9+/_=-]+=.+/.test(trimmed)) {
          hostInfo.ready = true
          hostInfo.tokenOrCookie = trimmed
          addCheck('auth', 'auth.format' + suffix, 'ok', `cookie_file 格式有效 (len=${trimmed.length})`)
        } else {
          addCheck('auth', 'auth.format' + suffix, 'fail', `cookie_file 格式无效（期望 dsh-auth-...=...）：${authPath}`)
        }
      } else {
        addCheck('auth', 'auth.source' + suffix, 'ok', `已找到凭据文件：${authPath}`)
        let token = null
        let secretBuf = null
        try {
          token = extractBrowserSessionSecret(rawText, authPath)
          secretBag.add(token)
          secretBuf = unurl(token)
          if (secretBuf.length < 16) {
            addCheck('auth', 'auth.format' + suffix, 'fail', `凭据 secret 长度不足 16 字节：${authPath}`)
          } else {
            hostInfo.ready = true
            hostInfo.tokenOrCookie = token
            addCheck('auth', 'auth.format' + suffix, 'ok', `.credentials.yaml browser-session.secret 有效 (${secretBuf.length} 字节)`)
          }
        } catch (error) {
          addCheck('auth', 'auth.format' + suffix, 'fail', `凭据格式错误：${error?.message ?? error}`)
        } finally {
          secretBuf?.fill(0)
        }
      }

      if (platform !== 'win32') {
        let fileModeBad = false
        let dirModeBad = false
        let fMode = '???'
        let dMode = '???'
        try {
          const fst = fsImpl.statSync(authPath)
          if (typeof fst.mode === 'number' && (fst.mode & 0o077) !== 0) {
            fileModeBad = true
            fMode = (fst.mode & 0o777).toString(8).padStart(3, '0')
          }
        } catch {}
        try {
          const dst = fsImpl.statSync(path.dirname(authPath))
          if (typeof dst.mode === 'number' && (dst.mode & 0o077) !== 0) {
            dirModeBad = true
            dMode = (dst.mode & 0o777).toString(8).padStart(3, '0')
          }
        } catch {}
        if (fileModeBad || dirModeBad) {
          const hints = []
          if (fileModeBad) hints.push(`chmod 600 "${authPath}"`)
          if (dirModeBad) hints.push(`chmod 700 "${path.dirname(authPath)}"`)
          addCheck(
            'auth',
            'auth.permissions' + suffix,
            'warn',
            `凭据权限过宽（文件 ${fileModeBad ? fMode : 'ok'}，目录 ${dirModeBad ? dMode : 'ok'}）`,
            hints.join(' && '),
          )
        } else {
          addCheck('auth', 'auth.permissions' + suffix, 'ok', '权限符合 POSIX 0600 / 0700')
        }
      } else {
        addCheck('auth', 'auth.permissions' + suffix, 'ok', 'Windows NTFS（请确保仅当前用户具备 ACL 访问权限）')
      }
    }

    // Domain 4: External Toolchain
    const sshHosts = targetHosts.filter(h => h.ssh !== undefined || h.ssh_local_port !== undefined || h.ssh_remote_port !== undefined)
    let sshParamInvalid = null
    for (const h of sshHosts) {
      if (h.ssh !== undefined && !isValidSshHost(h.ssh)) {
        sshParamInvalid = `Host "${h.name ?? 'default'}" 的 ssh 参数无效：${String(h.ssh)}`
        break
      }
      if (h.ssh_local_port !== undefined && !isValidPort(h.ssh_local_port)) {
        sshParamInvalid = `Host "${h.name ?? 'default'}" 的 ssh_local_port 必须是 1..65535 整数`
        break
      }
      if (h.ssh_remote_port !== undefined && !isValidPort(h.ssh_remote_port)) {
        sshParamInvalid = `Host "${h.name ?? 'default'}" 的 ssh_remote_port 必须是 1..65535 整数`
        break
      }
    }
    if (sshParamInvalid) {
      addCheck('tools', 'tools.ssh', 'fail', sshParamInvalid, '禁止以 "-" 开头或包含空白/控制字符的 ssh 主机名；端口须为 1..65535。')
    } else if (sshHosts.some(h => h.ssh)) {
      try {
        const sshVer = runSshVersion(deps, env, platform)
        addCheck('tools', 'tools.ssh', 'ok', sshVer || 'ssh 可用')
      } catch (error) {
        addCheck(
          'tools',
          'tools.ssh',
          'fail',
          `配置了 ssh 隧道但无法执行 ssh -V：${error?.message ?? error}`,
          '请安装 OpenSSH 客户端并确保 ssh 在 PATH 中。',
        )
      }
    } else {
      addCheck('tools', 'tools.ssh', 'ok', '未配置 ssh 隧道，已跳过')
    }

    const dshCmd = env.DSH_TRAIL_DSH ?? 'dsh'
    const dshResolved = whichImpl(dshCmd)
    if (dshResolved) {
      addCheck('tools', 'tools.dsh', 'ok', `已定位：${dshResolved}`)
    } else {
      addCheck(
        'tools',
        'tools.dsh',
        'warn',
        `未在 PATH 中找到 "${dshCmd}"（仅影响 --boot）`,
        '直连已运行的 Host 或通过 ssh 隧道连接不受影响；如需 --boot 请将 dsh 加入 PATH 或设置 DSH_TRAIL_DSH。',
      )
    }

    if (platform === 'win32') {
      const missing = ['netstat', 'tasklist'].filter(cmd => !whichImpl(cmd))
      if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', 'netstat, tasklist 可用')
      else addCheck('tools', 'tools.probe', 'warn', `缺少系统探测命令：${missing.join(', ')}`, '仅影响 --probe 端口发现。')
    } else if (platform === 'darwin') {
      const missing = ['lsof', 'ps'].filter(cmd => !whichImpl(cmd))
      if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', 'lsof, ps 可用')
      else addCheck('tools', 'tools.probe', 'warn', `缺少系统探测命令：${missing.join(', ')}`, '仅影响 --probe 或守护进程辅助探测。')
    } else {
      const missing = []
      if (!whichImpl('ss')) missing.push('ss')
      if (!fsImpl.existsSync('/proc')) missing.push('/proc')
      if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', 'ss, /proc 可用')
      else addCheck('tools', 'tools.probe', 'warn', `缺少系统探测能力：${missing.join(', ')}`, '仅影响 --probe 或 POSIX 进程诊断。')
    }

    // Domain 5: Host Connectivity & Auth Roundtrip
    if (parsedArgs.argError && !parsedArgs.argError.includes('--host')) {
      addCheck('config', 'cli.args', 'fail', parsedArgs.argError, '请检查命令行参数并补充缺失值。')
    }
    if (hostResolveError) {
      const isArgErr = Boolean(parsedArgs.argError && hostResolveError === parsedArgs.argError)
      addCheck(
        'host',
        isArgErr ? 'host.args' : 'host.config',
        'fail',
        hostResolveError,
        isArgErr ? '用法：dsh-trail doctor [--host <name>] [--all-hosts] [--json] [--verbose]' : '请运行 dsh-trail where 查看已配置的 [[hosts]]。',
      )
    } else {
      for (const host of targetHosts) {
        const hName = host.name ?? 'default'
        const suffix = targetHosts.length > 1 ? ` (${hName})` : ''
        const targetBase = host.base ?? config.base
        let policy = null
        try {
          policy = assertTransportPolicy(targetBase, {
            allowInsecure: Boolean(host.allow_insecure),
            protocols: ['http:', 'https:'],
          })
        } catch (error) {
          addCheck(
            'host',
            'host.url' + suffix,
            'fail',
            error?.message ?? String(error),
            '非回环地址请改用 ssh 隧道或 https:，或在对应 [[hosts]] 显式设置 allow_insecure = true。',
          )
          continue
        }

        if (policy.warning) {
          addCheck('host', 'host.url' + suffix, 'warn', policy.warning)
        } else {
          addCheck('host', 'host.url' + suffix, 'ok', `${targetBase}${host.ssh ? ` (via ssh: ${host.ssh})` : ''}`)
        }

        const probe = await probeHostEndpoint(targetBase, {
          fetchImpl,
          looksLikeHostImpl: deps.looksLikeHost,
        })
        if (!probe.ok) {
          const hint = probe.kind === 'network'
            ? (host.ssh
              ? `未建立 SSH 隧道或远端未监听（配置了 ssh = "${host.ssh}"）。`
              : '端口未启动：请先启动本机 DSH Host，或运行 dsh-trail --probe / --boot <profile>。')
            : '请确认目标端口对应的是 DSH Host 服务。'
          addCheck('host', 'host.probe' + suffix, 'fail', `${targetBase} ${probe.message}`, hint)
          continue
        }
        addCheck('host', 'host.probe' + suffix, 'ok', `${targetBase} 应答正常 (401 unauthorized)`)

        const auth = hostAuthInfo.get(hName)
        if (!auth?.ready) {
          addCheck('host', 'host.rpc' + suffix, 'fail', '跳过 RPC 验证：前置凭据检查未通过。')
          continue
        }

        const authority = host.authority ?? policy.url.host
        let mintedCookie = null
        let secretBuf = null
        try {
          if (auth.isCookieFile) {
            mintedCookie = auth.tokenOrCookie
          } else {
            secretBuf = unurl(auth.tokenOrCookie)
            const now = Date.now()
            const body = b64url(JSON.stringify({
              version: 1,
              authority,
              issuedAt: now,
              expiresAt: now + 86_400_000,
            }))
            const signature = b64url(createHmac('sha256', secretBuf).update(body).digest())
            const name = 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
            mintedCookie = name + '=v1.' + body + '.' + signature
            secretBag.add(mintedCookie)
          }

          const rpc = createRpcImpl({
            base: targetBase,
            cookie: mintedCookie,
            authority,
            allowInsecure: Boolean(host.allow_insecure),
            onWarning: () => {},
            timeoutMs: 3000,
          })
          const res = await rpc('session/list', { _request: {} })
          if (Array.isArray(res?.items)) {
            addCheck('host', 'host.rpc' + suffix, 'ok', `session/list 鉴权通过（${res.items.length} 个会话）`)
          } else {
            addCheck('host', 'host.rpc' + suffix, 'fail', 'session/list 返回结构异常（缺少 items 数组）')
          }
        } catch (error) {
          const msg = String(error?.message ?? error)
          if (/HTTP 401|unauthorized/i.test(msg)) {
            addCheck(
              'host',
              'host.rpc' + suffix,
              'fail',
              `Host 已可达但鉴权被拒（401）：${msg}`,
              'web-profile 需用 --boot 换取启动令牌；否则请核对 .credentials.yaml、cookie_file 与 authority 是否与对端一致。',
            )
          } else {
            addCheck('host', 'host.rpc' + suffix, 'fail', `RPC 调用失败：${msg}`)
          }
        } finally {
          secretBuf?.fill(0)
        }
      }
    }

    const okCount = checks.filter(c => c.status === 'ok').length
    const warnCount = checks.filter(c => c.status === 'warn').length
    const failCount = checks.filter(c => c.status === 'fail').length
    const exitCode = failCount > 0 ? 1 : (warnCount > 0 ? 2 : 0)
    const status = failCount > 0 ? 'fail' : (warnCount > 0 ? 'warn' : 'ok')

    const primaryTarget = targetHosts[0]
    const report = {
      version,
      runtime: runtimeInfo,
      targetHost: primaryTarget
        ? {
            name: sanitizeAndRedact(primaryTarget.name ?? 'default', secretBag),
            base: sanitizeAndRedact(primaryTarget.base ?? config.base, secretBag),
            viaSsh: Boolean(primaryTarget.ssh),
          }
        : null,
      summary: { status, ok: okCount, warn: warnCount, fail: failCount },
      checks,
    }

    if (parsedArgs.json) {
      stdout.write(JSON.stringify(report, null, 2) + '\n')
    } else {
      stdout.write(formatTextReport(report, { verbose: parsedArgs.verbose }) + '\n')
    }

    return { exitCode, report }
  } finally {
    secretBag.clear()
  }
}
