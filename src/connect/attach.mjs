// Dynamic Host attachment, startup auto-probe, live pre-flight verification,
// and runtime target switching for interactive CLI/TUI workflows.
import fs from 'node:fs'
import { createRpc as defaultCreateRpc, assertTransportPolicy as defaultAssertTransportPolicy, isLoopbackHost } from './rpc.mjs'
import { followSession as defaultFollowSession, openStream as defaultOpenStream } from './stream.mjs'
import {
  signCookie as defaultSignCookie,
  signCookieFromFile as defaultSignCookieFromFile,
  credentialsFile as defaultCredentialsFile,
} from './credentials.mjs'
import { bootHost as defaultBootHost, cookieFromLaunch as defaultCookieFromLaunch } from './boot.mjs'
import { createTunnel as defaultCreateTunnel } from './tunnel.mjs'
import { looksLikeHost as defaultLooksLikeHost } from './probe.mjs'
import { probeHost as defaultProbeHost, resolveHost as defaultResolveHost, cookiePathFor as defaultCookiePathFor } from '../config.mjs'
import { withReplay as defaultWithReplay } from '../daemon/replay.mjs'
import { readWorkspaces as defaultReadWorkspaces } from '../ui/workspaces.mjs'
import { shortCwd } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { buildSessionIndex, cleanInline } from '../ui/session-index.mjs'

/**
 * Auto-probe runs only on default local loopback startups without explicit
 * host/base/boot/tunnel/cookie overrides, and can be disabled with DSH_TRAIL_AUTO_PROBE=0.
 */
export function shouldAutoProbe({
  explicitProbe = false,
  baseFromEnv,
  hostName,
  bootProfile,
  hostEntry,
  cookieFile,
  resolvedBase,
  env = process.env,
} = {}) {
  if (explicitProbe) return false
  if (baseFromEnv) return false
  if (hostName !== undefined) return false
  if (bootProfile) return false
  if (hostEntry?.ssh) return false
  if (cookieFile) return false
  if (env?.DSH_TRAIL_AUTO_PROBE === '0') return false
  try {
    const parsed = new URL(String(resolvedBase ?? ''))
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && isLoopbackHost(parsed.hostname)
  } catch {
    return false
  }
}

function defaultSourceLabel(hostEntry, base, hostName) {
  if (hostEntry?.ssh) return `SSH 隧道 (${hostEntry.ssh})`
  if (hostName !== undefined) return `配置节点 (${hostName})`
  if (hostEntry?.name && hostEntry.name !== 'default') return `配置 (${hostEntry.name})`
  try {
    const p = new URL(base).port
    return p === '3080' ? '默认 WebUI (3080)' : '当前配置'
  } catch {
    return '当前配置'
  }
}

export function createConnectionManager({
  config,
  hostEntry: initialHostEntry,
  hostName,
  base: initialBase,
  baseFromEnv,
  explicitProbe = false,
  cookieFile: initialCookieFile,
  cookieFromEnv,
  cacheRoot,
  bootProfile,
  bootPort,
  bootCommand,
  bootTimeoutMs = 30_000,
  allowUnauthenticated = false,
  env = process.env,
  onWarning = () => {},
  onStdout = () => {},
  deps = {},
} = {}) {
  const probeHostImpl = deps.probeHost ?? defaultProbeHost
  const looksLikeHostImpl = deps.looksLikeHost ?? defaultLooksLikeHost
  const createRpcImpl = deps.createRpc ?? defaultCreateRpc
  const assertPolicyImpl = deps.assertTransportPolicy ?? defaultAssertTransportPolicy
  const followImpl = deps.followSession ?? defaultFollowSession
  const openStreamImpl = deps.openStream ?? defaultOpenStream
  const withReplayImpl = deps.withReplay ?? defaultWithReplay
  const readWorkspacesImpl = deps.readWorkspaces ?? defaultReadWorkspaces
  const signCookieImpl = deps.signCookie ?? defaultSignCookie
  const signCookieFromFileImpl = deps.signCookieFromFile ?? defaultSignCookieFromFile
  const credentialsFileImpl = deps.credentialsFile ?? defaultCredentialsFile
  const bootHostImpl = deps.bootHost ?? defaultBootHost
  const cookieFromLaunchImpl = deps.cookieFromLaunch ?? defaultCookieFromLaunch
  const createTunnelImpl = deps.createTunnel ?? defaultCreateTunnel
  const resolveHostImpl = deps.resolveHost ?? defaultResolveHost
  const cookiePathForImpl = deps.cookiePathFor ?? defaultCookiePathFor
  const existsSyncImpl = deps.existsSync ?? fs.existsSync

  const state = {
    hostEntry: initialHostEntry ?? { name: 'default', base: initialBase ?? config?.base ?? 'http://127.0.0.1:3080', allow_insecure: false },
    base: initialBase ?? config?.base ?? 'http://127.0.0.1:3080',
    authority: null,
    allowInsecure: Boolean(initialHostEntry?.allow_insecure),
    cookieFile: initialCookieFile,
    cookie: null,
    cookieSource: 'none',
    credentialError: null,
    credentialPath: null,
    sourceLabel: baseFromEnv ? '环境变量 (DSH_TRAIL_BASE)' : defaultSourceLabel(initialHostEntry, initialBase, hostName),
    tunnel: null,
    // A tunnel still inside its ssh handshake: state.tunnel is only assigned once
    // ready, so without this slot cleanup() during the dial window cannot reach it.
    pendingTunnel: null,
    booted: null,
    rpc: null,
    followSession: null,
    openStream: null,
    replayFollow: null,
    lastStatus: null,
  }

  const cleanupTunnel = () => {
    try { state.pendingTunnel?.stop?.() } catch {}
    state.pendingTunnel = null
    try { state.tunnel?.stop?.() } catch {}
    state.tunnel = null
  }

  const rebuildClients = () => {
    state.rpc = createRpcImpl({
      base: state.base,
      cookie: state.cookie ?? '',
      authority: state.authority,
      allowInsecure: state.allowInsecure,
      onWarning,
    })
    state.followSession = options => followImpl({
      base: state.base,
      cookie: state.cookie ?? '',
      authority: state.authority,
      allowInsecure: state.allowInsecure,
      onWarning,
      ...options,
    })
    state.openStream = options => openStreamImpl({
      authority: state.authority,
      allowInsecure: state.allowInsecure,
      onWarning,
      ...options,
    })
    state.replayFollow = cacheRoot
      ? withReplayImpl({ follow: state.followSession, cacheRoot })
      : state.followSession
  }

  const bindCredentials = ({ launchCookie = null, allowMissing = allowUnauthenticated, useEntryAuthority = true } = {}) => {
    let parsedUrl
    try {
      parsedUrl = new URL(state.base)
    } catch {
      const err = new Error('无效的 Host 地址：' + state.base)
      err.code = 'ERR_INVALID_BASE'
      throw err
    }

    state.authority = (useEntryAuthority && state.hostEntry?.authority) ? state.hostEntry.authority : parsedUrl.host
    state.allowInsecure = Boolean(state.hostEntry?.allow_insecure)
    state.credentialError = null
    state.credentialPath = state.cookieFile ?? credentialsFileImpl()

    if (launchCookie) {
      state.cookie = launchCookie
      state.cookieSource = 'launch'
      rebuildClients()
      return true
    }

    try {
      state.cookie = state.cookieFile
        ? signCookieFromFileImpl(state.cookieFile, { onWarning })
        : signCookieImpl(state.authority, 1, { onWarning })
      state.cookieSource = state.cookieFile ? 'cookie_file' : 'credentials'
      rebuildClients()
      return true
    } catch (error) {
      state.cookie = null
      state.cookieSource = 'none'
      state.credentialError = error
      rebuildClients()
      if (!allowMissing) {
        const wrapped = new Error('CREDENTIAL_UNAVAILABLE')
        wrapped.code = 'ERR_CREDENTIAL_UNAVAILABLE'
        wrapped.credentialPath = state.credentialPath
        wrapped.cause = error
        throw wrapped
      }
      return false
    }
  }

  const startTunnelFor = async (entry, base) => {
    if (!entry?.ssh) return null
    let localPort
    // A detached child reads the same config, and that config names the port this
    // process is already bound to. The parent hands a free one over through the
    // environment so the two ssh processes never race for the same port.
    const overridePort = Number(process.env.DSH_TRAIL_SSH_LOCAL_PORT)
    if (Number.isInteger(overridePort) && overridePort >= 1 && overridePort <= 65535) {
      localPort = overridePort
    } else if (entry.ssh_local_port !== undefined) {
      localPort = Number(entry.ssh_local_port)
    } else {
      let parsedUrl
      try { parsedUrl = new URL(entry.base ?? base) } catch {}
      localPort = parsedUrl?.port ? Number(parsedUrl.port) : 0
    }
    const remotePort = Number(entry.ssh_remote_port ?? 3080)
    const tunnel = createTunnelImpl({ ssh: entry.ssh, localPort, remotePort })
    // A library must not install process-level signal handlers or exit the process:
    // the embedding host (MCP server, SDK caller) owns SIGINT/SIGTERM. Teardown stays
    // on cleanup() -- main.mjs registers it on process exit, client.close() and
    // switchHost() call it directly.
    // Reachable by cleanup() while the handshake is still in flight.
    state.pendingTunnel = tunnel
    try {
      await tunnel.ready
      return tunnel
    } catch (error) {
      try { tunnel?.stop?.() } catch {}
      throw error
    } finally {
      if (state.pendingTunnel === tunnel) state.pendingTunnel = null
    }
  }

  const initUnchecked = async () => {
    let resolvedViaAutoProbe = false

    if (explicitProbe) {
      const found = await probeHostImpl()
      if (!found) {
        const err = new Error('没有 Host 应答（试过 3080 / 2830 / 19387 / 38080，以及本机由 node / dsh 持有的监听端口）')
        err.code = 'ERR_PROBE_NOT_FOUND'
        throw err
      }
      state.base = found
      state.sourceLabel = '探测发现 (--probe)'
      resolvedViaAutoProbe = true
    } else if (shouldAutoProbe({
      explicitProbe,
      baseFromEnv,
      hostName,
      bootProfile,
      hostEntry: state.hostEntry,
      cookieFile: state.cookieFile,
      resolvedBase: state.base,
      env,
    })) {
      const directAlive = await looksLikeHostImpl(state.base, { timeoutMs: 450 })
      if (!directAlive) {
        const found = await probeHostImpl(undefined, { timeoutMs: 500 })
        if (found) {
          state.base = found
          state.sourceLabel = '自动发现'
          resolvedViaAutoProbe = true
        }
      }
    }

    assertPolicyImpl(state.base, { allowInsecure: Boolean(state.hostEntry?.allow_insecure), protocols: ['http:', 'https:'] })

    if (state.hostEntry?.ssh) {
      state.tunnel = await startTunnelFor(state.hostEntry, state.base)
      state.sourceLabel = `SSH 隧道 (${state.hostEntry.ssh})`
    }

    if (state.cookieFile && !existsSyncImpl(state.cookieFile)) {
      if (!allowUnauthenticated) {
        const err = new Error('COOKIE_FILE_MISSING:' + state.cookieFile)
        err.code = 'ERR_COOKIE_FILE_MISSING'
        err.cookieFile = state.cookieFile
        throw err
      }
    }

    let launchCookie = null
    if (bootProfile) {
      if (await probeHostImpl([state.base])) {
        onStdout('dsh-trail: ' + state.base + ' 已经有 Host 在应答，跳过 --boot。')
      } else {
        const booted = bootHostImpl({
          profile: bootProfile,
          port: bootPort,
          command: bootCommand,
        })
        state.booted = booted
        onStdout('dsh-trail: 正在启动 ' + booted.describe() + ' …')
        await booted.ready(state.base, bootTimeoutMs, probeHostImpl)
        onStdout('dsh-trail: Host 已在 ' + state.base + ' 应答（pid ' + booted.pid + '）。它不随本进程退出。')
        state.sourceLabel = `启动 (--boot ${bootProfile})`
        try {
          const launch = await booted.launchUrl(12_000)
          if (launch) {
            const exchanged = await cookieFromLaunchImpl(launch, { expectedBase: state.base })
            if (exchanged) {
              launchCookie = exchanged
              onStdout('dsh-trail: 已用启动令牌换到会话 cookie。')
            }
          }
        } catch (error) {
          onWarning('启动令牌换取失败：' + (error?.message ?? error))
        }
      }
    }

    bindCredentials({
      launchCookie,
      allowMissing: allowUnauthenticated,
      useEntryAuthority: !resolvedViaAutoProbe,
    })

    return state
  }

  const init = async () => {
    try {
      return await initUnchecked()
    } catch (error) {
      // A failed init leaves whatever it already dialed running behind it: the
      // caller only sees the error, so nothing else would ever stop that tunnel.
      cleanupTunnel()
      throw error
    }
  }

  const checkStatus = async () => {
    // True only when the archived set actually arrived. A caller that cannot
    // tell "nothing is archived" from "could not read the set" lists archived
    // rows as if they were live -- that is how dsh-trail list leaked them.
    let archiveKnown = false
    if (!state.cookie) {
      const hostOnline = await looksLikeHostImpl(state.base, { timeoutMs: 500 })
      if (hostOnline) {
        const missingName = state.cookieFile ? state.cookieFile : state.credentialPath
        state.lastStatus = {
          status: 'auth_failed',
          base: state.base,
          authority: state.authority,
          sourceLabel: state.sourceLabel,
          sessions: [],
          workspaces: [],
          totalCount: 0,
          allCount: 0,
          runningCount: 0,
          recentSession: null,
          error: state.cookieFile
            ? `缺少 cookie 文件 (${cleanInline(missingName)})`
            : '未找到本地凭据 (.credentials.yaml)',
          hint: state.cookieFile
            ? '放置对端签发的 cookie 文件，或切回本机 Host'
            : '先运行一次 dsh，或在「连接与 Host ▸ 启动本地 Host」启动',
          archiveKnown,
          checkedAt: Date.now(),
        }
        return state.lastStatus
      }
      state.lastStatus = {
        status: 'disconnected',
        base: state.base,
        authority: state.authority,
        sourceLabel: state.sourceLabel,
        sessions: [],
        workspaces: [],
        totalCount: 0,
        allCount: 0,
        runningCount: 0,
        recentSession: null,
        error: '未检测到运行中的 DSH Host',
        hint: '启动 DSH 后按 r 扫描，或进入「连接与 Host」启动本地 Host',
        archiveKnown,
        checkedAt: Date.now(),
      }
      return state.lastStatus
    }

    const probeRpc = createRpcImpl({
      base: state.base,
      cookie: state.cookie,
      authority: state.authority,
      allowInsecure: state.allowInsecure,
      onWarning,
      timeoutMs: 2500,
    })

    try {
      const listed = await probeRpc('session/list', { _request: {} })
      const rawItems = Array.isArray(listed?.items) ? listed.items : []
      let archived = new Set()
      let rawWorkspaces = []
      if (state.openStream && state.cookie) {
        let timer = null
        try {
          const workspaceTimeoutMs = 1200
          const timeoutPromise = new Promise(resolve => {
            timer = setTimeout(() => resolve(null), workspaceTimeoutMs)
            timer.unref?.()
          })
          const reg = await Promise.race([
            readWorkspacesImpl({
              openStream: state.openStream,
              BASE: state.base,
              cookie: state.cookie,
              authority: state.authority,
              // The reader owns the same deadline: on timeout it aborts its own
              // stream and clears its timer, so giving up here no longer leaves a
              // live WebSocket and a pending timeout behind.
              timeoutMs: workspaceTimeoutMs,
            }),
            timeoutPromise,
          ])
          if (reg?.archived instanceof Set) archived = reg.archived
          if (Array.isArray(reg?.items)) rawWorkspaces = reg.items
          archiveKnown = Boolean(reg?.loaded)
        } catch {} finally {
          if (timer !== null) clearTimeout(timer)
        }
      }

      const workspaces = rawWorkspaces
        .map(ws => {
          const allIds = Array.isArray(ws?.sessionIds) ? ws.sessionIds : []
          const sessionCount = allIds.filter(id => !archived.has(id)).length
          const rawPath = stripTerminalControls(String(ws?.path ?? ''), { preserveNewlines: false }).trim()
          return {
            workspaceId: cleanInline(ws?.workspaceId),
            title: cleanInline(ws?.title || shortCwd(rawPath)),
            path: rawPath,
            shortPath: cleanInline(shortCwd(rawPath)),
            sessionCount,
          }
        })
        .filter(ws => ws.workspaceId && ws.path)

      // Same index as the picker, /sessions and the split chooser: one shape,
      // one archive filter. `cwd` stays the full path -- renderers shorten it,
      // and matching a session by a middle path segment depends on it.
      const { entries } = buildSessionIndex(
        rawItems.filter(item => item && typeof item === 'object'),
        { archived, includeSubagents: true },
      )
      const sessions = entries
        .slice()
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .map(entry => ({
          id: entry.id,
          sessionId: entry.id,
          title: entry.title,
          running: entry.running,
          cwd: entry.cwd,
          origin: entry.origin,
          updatedAt: entry.updatedAt,
        }))

      const runningCount = sessions.filter(item => item.running).length
      const recentSession = sessions.find(item => item.origin !== 'subagent') ?? sessions[0] ?? null

      state.lastStatus = {
        status: 'connected',
        base: state.base,
        authority: state.authority,
        sourceLabel: state.sourceLabel,
        sessions,
        workspaces,
        totalCount: sessions.length,
        allCount: rawItems.length,
        runningCount,
        recentSession,
        archiveKnown,
        error: null,
        hint: null,
        checkedAt: Date.now(),
      }
      return state.lastStatus
    } catch (error) {
      const msg = String(error?.message ?? error)
      if (/HTTP 401|unauthorized/i.test(msg)) {
        state.lastStatus = {
          status: 'auth_failed',
          base: state.base,
          authority: state.authority,
          sourceLabel: state.sourceLabel,
          sessions: [],
          workspaces: [],
          totalCount: 0,
          allCount: 0,
          runningCount: 0,
          recentSession: null,
          error: '鉴权被拒 (401)',
          hint: 'Web 模式需一次性启动令牌，请用「启动本地 Host」或检查 .credentials.yaml',
          archiveKnown,
          checkedAt: Date.now(),
        }
        return state.lastStatus
      }
      const refused = /(ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT)/i.exec(msg)
      state.lastStatus = {
        status: 'disconnected',
        base: state.base,
        authority: state.authority,
        sourceLabel: state.sourceLabel,
        sessions: [],
        workspaces: [],
        totalCount: 0,
        allCount: 0,
        runningCount: 0,
        recentSession: null,
        error: refused ? `Host 无响应 (${refused[1]})` : `连接失败：${cleanInline(msg).slice(0, 72)}`,
        hint: '启动 DSH 后按 r 扫描，或在「连接与 Host」切换节点',
        archiveKnown,
        checkedAt: Date.now(),
      }
      return state.lastStatus
    }
  }

  const reprobe = async () => {
    const found = await probeHostImpl(undefined, { timeoutMs: 500 })
    if (!found) {
      state.lastStatus = {
        status: 'disconnected',
        base: state.base,
        authority: state.authority,
        sourceLabel: state.sourceLabel,
        sessions: [],
        workspaces: [],
        totalCount: 0,
        allCount: 0,
        runningCount: 0,
        recentSession: null,
        error: '扫描未发现运行中的本机 DSH Host',
        hint: '已扫描 3080 / 2830 / 19387 / 38080 及本机 node/dsh 监听端口',
        archiveKnown: false,
        checkedAt: Date.now(),
      }
      return state.lastStatus
    }
    cleanupTunnel()
    state.hostEntry = { name: 'probe', base: found, allow_insecure: false }
    state.base = found
    state.cookieFile = undefined
    state.sourceLabel = '自动发现'
    bindCredentials({ allowMissing: true, useEntryAuthority: false })
    return checkStatus()
  }

  const refresh = async () => {
    if (state.cookieSource !== 'launch') {
      bindCredentials({ allowMissing: true, useEntryAuthority: state.sourceLabel !== '自动发现' })
    }
    return checkStatus()
  }

  const switchHost = async targetName => {
    let nextEntry
    if (!targetName || targetName === 'default') {
      nextEntry = { name: 'default', base: config?.base ?? 'http://127.0.0.1:3080', allow_insecure: false }
    } else {
      nextEntry = resolveHostImpl(config, targetName)
    }
    const nextBase = nextEntry.base ?? config?.base ?? 'http://127.0.0.1:3080'
    assertPolicyImpl(nextBase, { allowInsecure: Boolean(nextEntry.allow_insecure), protocols: ['http:', 'https:'] })
    const nextCookieFile = cookieFromEnv ?? cookiePathForImpl(nextEntry)
    if (nextCookieFile && !existsSyncImpl(nextCookieFile)) {
      throw new Error('找不到 cookie 文件：' + nextCookieFile)
    }

    let nextTunnel = null
    if (nextEntry.ssh) {
      nextTunnel = await startTunnelFor(nextEntry, nextBase)
    }

    cleanupTunnel()
    state.tunnel = nextTunnel
    state.hostEntry = nextEntry
    state.base = nextBase
    state.cookieFile = nextCookieFile
    state.sourceLabel = nextEntry.ssh
      ? `SSH 隧道 (${nextEntry.ssh})`
      : `配置 (${nextEntry.name ?? 'default'})`

    bindCredentials({ allowMissing: true, useEntryAuthority: true })
    return checkStatus()
  }

  const connectCustomBase = async rawInput => {
    const trimmed = String(rawInput ?? '').trim()
    if (!trimmed) throw new Error('请输入 Host 地址，例如 http://127.0.0.1:3080')
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : ('http://' + trimmed)
    let parsedUrl
    try {
      parsedUrl = new URL(normalized)
    } catch {
      throw new Error('无效的 URL：' + trimmed)
    }
    const nextBase = parsedUrl.origin
    assertPolicyImpl(nextBase, { allowInsecure: false, protocols: ['http:', 'https:'] })

    cleanupTunnel()
    state.hostEntry = { name: 'manual', base: nextBase, allow_insecure: false }
    state.base = nextBase
    state.cookieFile = undefined
    state.sourceLabel = '手动指定'
    bindCredentials({ allowMissing: true, useEntryAuthority: false })
    return checkStatus()
  }

  const bootLocalHost = async ({ profile = 'headless', port = 3080 } = {}) => {
    const portNum = port === undefined || port === null || port === '' ? 3080 : Number(port)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error('端口必须是 1..65535 整数：' + String(port))
    }
    const targetBase = `http://127.0.0.1:${portNum}`
    let launchCookie = null
    if (!(await probeHostImpl([targetBase], { scan: false, timeoutMs: 450 }))) {
      const booted = bootHostImpl({
        profile,
        port: portNum,
        command: bootCommand,
      })
      state.booted = booted
      await booted.ready(targetBase, bootTimeoutMs, probeHostImpl)
      try {
        const launch = await booted.launchUrl(8000)
        if (launch) {
          launchCookie = await cookieFromLaunchImpl(launch, { expectedBase: targetBase })
        }
      } catch {}
    }

    cleanupTunnel()
    state.hostEntry = { name: 'boot', base: targetBase, allow_insecure: false }
    state.base = targetBase
    state.cookieFile = undefined
    state.sourceLabel = launchCookie ? `启动令牌 (${profile})` : `本地启动 (${profile})`
    bindCredentials({ launchCookie, allowMissing: true, useEntryAuthority: false })
    return checkStatus()
  }

  return {
    init,
    cleanup: cleanupTunnel,
    checkStatus,
    reprobe,
    refresh,
    switchHost,
    connectCustomBase,
    bootLocalHost,
    getStatus: () => state.lastStatus,
    get base() { return state.base },
    get authority() { return state.authority },
    get cookie() { return state.cookie },
    get allowInsecure() { return state.allowInsecure },
    get sourceLabel() { return state.sourceLabel },
    get hostEntry() { return state.hostEntry },
    get cookieFile() { return state.cookieFile },
    get credentialPath() { return state.credentialPath },
    rpc: (...args) => state.rpc(...args),
    followSession: options => state.followSession(options),
    openStream: options => state.openStream(options),
    replayFollow: options => state.replayFollow(options),
  }
}
