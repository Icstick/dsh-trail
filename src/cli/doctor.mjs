// Read-only diagnostics orchestrator for `dsh-trail doctor [--host <name>] [--all-hosts] [--json] [--verbose]`.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { DEFAULT_CONFIG, MAX_CONFIG_BYTES, parseConfigText } from '../config.mjs'
import { createRpc as defaultCreateRpc } from '../connect/rpc.mjs'
import { queryControlServer as defaultQueryControlServer } from '../daemon/ipc.mjs'
import { looksLikeServe as defaultLooksLikeServe } from '../daemon/pid.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { getBuildInfo } from '../runtime.mjs'
import { checkRuntimeDomain } from './doctor/runtime.mjs'
import { checkConfigDaemonDomain } from './doctor/config-daemon.mjs'
import { checkAuthDomain } from './doctor/auth.mjs'
import { checkToolsDomain, defaultWhich } from './doctor/tools.mjs'
import { checkHostsDomain, resolveTargetHosts } from './doctor/hosts.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('doctor', {
  missingValue: arg => '参数 ' + arg + ' 缺少值',
  missingValueNext: (arg, next) => '参数 ' + arg + ' 缺少值（收到 ' + next + '）',
  missingHost: '参数 --host 缺少值',
  missingCookie: '参数 --cookie-file 缺少值',
  missingCacheDir: '参数 --cache-dir 缺少值',
  secRuntime: '运行环境',
  secConfig: '配置与缓存',
  secAuth: '凭据与权限',
  secTools: '外部工具',
  secHost: targetLabel => 'Host 连接' + targetLabel,
  summaryLine: (ok, warn, fail) => `摘要：${ok} 通过 · ${warn} 告警 · ${fail} 致命错误`,
})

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
        recordArgError(LABELS.missingValue(arg))
        continue
      }
      const next = argv[i + 1]
      if (typeof next === 'string' && (next === '--' || DOCTOR_FLAGS.has(next))) {
        recordArgError(LABELS.missingValueNext(arg, next))
        continue
      }
      if (arg === '--host') out.hostName = next
      else if (arg === '--cookie-file') out.cookieFileFlag = next
      else if (arg === '--cache-dir') out.cacheDirFlag = next
      i += 1
    } else if (typeof arg === 'string' && arg.startsWith('--host=')) {
      const val = arg.slice('--host='.length)
      if (!val) recordArgError(LABELS.missingHost)
      else out.hostName = val
    } else if (typeof arg === 'string' && arg.startsWith('--cookie-file=')) {
      const val = arg.slice('--cookie-file='.length)
      if (!val) recordArgError(LABELS.missingCookie)
      else out.cookieFileFlag = val
    } else if (typeof arg === 'string' && arg.startsWith('--cache-dir=')) {
      const val = arg.slice('--cache-dir='.length)
      if (!val) recordArgError(LABELS.missingCacheDir)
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

function formatTextReport(report, { verbose = false } = {}) {
  const lines = []
  const { version, runtime, targetHost, checks, summary } = report
  lines.push(`dsh-trail doctor  (v${version} · ${runtime.mode} · ${runtime.platform} ${runtime.arch})`)
  lines.push('')

  const targetLabel = targetHost
    ? ` (target: ${stripTerminalControls(targetHost.name, { preserveNewlines: false })} -> ${stripTerminalControls(targetHost.base, { preserveNewlines: false })})`
    : ''
  const categories = [
    ['runtime', LABELS.secRuntime],
    ['config', LABELS.secConfig],
    ['auth', LABELS.secAuth],
    ['tools', LABELS.secTools],
    ['host', LABELS.secHost(targetLabel)],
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

  lines.push(LABELS.summaryLine(summary.ok, summary.warn, summary.fail))
  return lines.join('\n')
}

function loadDoctorConfig({ deps, fsImpl, configFile }) {
  let config = { ...DEFAULT_CONFIG, hosts: [], details: {}, keybindings: {} }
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
  return { config, configError, configExists }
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
  const whichImpl = deps.which ?? (cmd => defaultWhich(cmd, env, platform, fsImpl))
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
    const { config, configError, configExists } = loadDoctorConfig({ deps, fsImpl, configFile })

    checkRuntimeDomain({ nodeVersion, runtimeInfo, env, stdout, platform, config, addCheck })

    await checkConfigDaemonDomain({
      env,
      configExists,
      configError,
      configFile,
      config,
      cacheDir,
      platform,
      fsImpl,
      secretBag,
      queryControlImpl,
      looksLikeServeImpl,
      run: deps.run,
      addCheck,
    })

    const rawBaseFromEnv = deps.baseFromEnv ?? ((env.DSH_TRAIL_BASE?.trim() || env.DSH_TUI_BASE?.trim()) || undefined)
    const baseFromEnv = typeof rawBaseFromEnv === 'string' ? (rawBaseFromEnv.trim() || undefined) : undefined
    const cookieFromEnv = parsedArgs.cookieFileFlag ?? deps.cookieFromEnv ?? env.DSH_TRAIL_COOKIE_FILE ?? env.DSH_TUI_COOKIE_FILE

    const { targetHosts, hostResolveError } = resolveTargetHosts({ parsedArgs, config, baseFromEnv })

    const hostAuthInfo = checkAuthDomain({
      targetHosts,
      baseFromEnv,
      config,
      cookieFromEnv,
      configDir,
      home,
      dshHome,
      platform,
      fsImpl,
      secretBag,
      addCheck,
    })

    checkToolsDomain({ targetHosts, env, platform, fsImpl, whichImpl, run: deps.run, addCheck })

    await checkHostsDomain({
      parsedArgs,
      targetHosts,
      hostResolveError,
      config,
      hostAuthInfo,
      fetchImpl,
      looksLikeHostImpl: deps.looksLikeHost,
      createRpcImpl,
      secretBag,
      addCheck,
    })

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
