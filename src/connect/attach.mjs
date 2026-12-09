// Dynamic Host attachment, startup auto-probe, live pre-flight verification,
// and runtime target switching for interactive CLI/TUI workflows.
import fs from 'node:fs'
import {
  createRpc as defaultCreateRpc,
  assertTransportPolicy as defaultAssertTransportPolicy,
  isLoopbackHost,
  combineSignals,
  makeAbortError,
  throwIfAborted,
} from './rpc.mjs'
import {
  createStreamMux as defaultCreateStreamMux,
  followSession as defaultFollowSession,
  openStream as defaultOpenStream,
} from './stream.mjs'
import {
  signCookie as defaultSignCookie,
  signCookieFromFile as defaultSignCookieFromFile,
  credentialsFile as defaultCredentialsFile,
} from './credentials.mjs'
import { bootHost as defaultBootHost, cookieFromLaunch as defaultCookieFromLaunch } from './boot.mjs'
import { createTunnel as defaultCreateTunnel } from './tunnel.mjs'
import { looksLikeHost as defaultLooksLikeHost } from './probe.mjs'
import { probeHost as defaultProbeHost, resolveHost as defaultResolveHost, cookiePathFor as defaultCookiePathFor } from './host.mjs'
import { withReplay as defaultWithReplay } from '../replay.mjs'
import { readWorkspaces as defaultReadWorkspaces } from '../session/workspaces.mjs'
import { shortCwd } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { buildSessionIndex, cleanInline } from '../session/session-index.mjs'
import { defineLabels } from '../i18n.mjs'

// Source labels and connect failure copy shown by the home status line.
const LABELS = defineLabels('attach', {
  sshTunnel: ssh => 'SSH 隧道 (' + ssh + ')',
  hostNode: name => '配置节点 (' + name + ')',
  hostConfig: name => '配置 (' + name + ')',
  defaultWebui: '默认 WebUI (3080)',
  currentConfig: '当前配置',
  envBase: '环境变量 (DSH_TRAIL_BASE)',
  badHostAddr: '无效的 Host 地址：',
  noHostAnswer: '没有 Host 应答（试过 3080 / 2830 / 19387 / 38080，以及本机由 node / dsh 持有的监听端口）',
  probeFound: '探测发现 (--probe)',
  discovered: '自动发现',
  alreadyServing: base => 'dsh-trail: ' + base + ' 已经有 Host 在应答，跳过 --boot。',
  booting: desc => 'dsh-trail: 正在启动 ' + desc + ' …',
  hostReady: (base, pid) => 'dsh-trail: Host 已在 ' + base + ' 应答（pid ' + pid + '）。它不随本进程退出。',
  bootLabel: profile => '启动 (--boot ' + profile + ')',
  tokenSwapped: 'dsh-trail: 已用启动令牌换到会话 cookie。',
  tokenSwapFailed: '启动令牌换取失败：',
  missingCookieFile: name => '缺少 cookie 文件 (' + name + ')',
  noLocalCreds: '未找到本地凭据 (.credentials.yaml)',
  cookieFileHint: '放置对端签发的 cookie 文件，或切回本机 Host',
  startDshHint: '先运行一次 dsh，或在「连接与 Host ▸ 启动本地 Host」启动',
  noHostDetected: '未检测到运行中的 DSH Host',
  startThenScan: '启动 DSH 后按 r 扫描，或进入「连接与 Host」启动本地 Host',
  authRejected: '鉴权被拒 (401)',
  webTokenHint: 'Web 模式需一次性启动令牌，请用「启动本地 Host」或检查 .credentials.yaml',
  hostNoResponse: code => 'Host 无响应 (' + code + ')',
  connectFailed: msg => '连接失败：' + msg,
  scanThenSwitch: '启动 DSH 后按 r 扫描，或在「连接与 Host」切换节点',
  scanNoHost: '扫描未发现运行中的本机 DSH Host',
  scanScope: '已扫描 3080 / 2830 / 19387 / 38080 及本机 node/dsh 监听端口',
  cookieFileMissing: '找不到 cookie 文件：',
  manualHost: '手动指定',
  promptHostAddr: '请输入 Host 地址，例如 http://127.0.0.1:3080',
  badUrl: '无效的 URL：',
  badPort: '端口必须是 1..65535 整数：',
  bootTokenLabel: profile => '启动令牌 (' + profile + ')',
  localBootLabel: profile => '本地启动 (' + profile + ')',
})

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
  if (hostEntry?.ssh) return LABELS.sshTunnel(hostEntry.ssh)
  if (hostName !== undefined) return LABELS.hostNode(hostName)
  if (hostEntry?.name && hostEntry.name !== 'default') return LABELS.hostConfig(hostEntry.name)
  try {
    const p = new URL(base).port
    return p === '3080' ? LABELS.defaultWebui : LABELS.currentConfig
  } catch {
    return LABELS.currentConfig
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
  const createStreamMuxImpl = deps.createStreamMux ?? defaultCreateStreamMux
  const useMux = !deps.openStream || Boolean(deps.createStreamMux)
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
    sourceLabel: baseFromEnv ? LABELS.envBase : defaultSourceLabel(initialHostEntry, initialBase, hostName),
    tunnel: null,
    // A tunnel still inside its ssh handshake: state.tunnel is only assigned once
    // ready, so without this slot cleanup() during the dial window cannot reach it.
    pendingTunnel: null,
    booted: null,
    mux: null,
    muxKey: null,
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

  const closeMux = () => {
    try { state.mux?.close?.() } catch {}
    state.mux = null
    state.muxKey = null
  }

  const cleanup = () => {
    cleanupTunnel()
    closeMux()
  }

  const rebuildClients = () => {
    state.rpc = createRpcImpl({
      base: state.base,
      cookie: state.cookie ?? '',
      authority: state.authority,
      allowInsecure: state.allowInsecure,
      onWarning,
    })
    const nextMuxKey = JSON.stringify([
      state.base,
      state.cookie ?? '',
      state.authority ?? '',
      Boolean(state.allowInsecure),
    ])
    if (useMux && state.mux && state.muxKey !== nextMuxKey) {
      closeMux()
    }
    const ensureMux = () => {
      if (!state.mux) {
        state.mux = createStreamMuxImpl({
          base: state.base,
          cookie: state.cookie ?? '',
          authority: state.authority,
          allowInsecure: state.allowInsecure,
          onWarning,
        })
        state.muxKey = nextMuxKey
      }
      return state.mux
    }
    state.openStream = options => {
      if (useMux) {
        const opts = options ?? {}
        const sameBase = opts.base === undefined || opts.base === state.base
        const sameCookie = opts.cookie === undefined || opts.cookie === (state.cookie ?? '')
        const sameAuthority = opts.authority === undefined || opts.authority === state.authority
        const sameInsecure = opts.allowInsecure === undefined || Boolean(opts.allowInsecure) === state.allowInsecure
        if (sameBase && sameCookie && sameAuthority && sameInsecure) {
          return ensureMux().openStream(opts)
        }
      }
      return openStreamImpl({
        authority: state.authority,
        allowInsecure: state.allowInsecure,
        onWarning,
        ...options,
      })
    }
    state.followSession = options => followImpl({
      base: state.base,
      cookie: state.cookie ?? '',
      authority: state.authority,
      allowInsecure: state.allowInsecure,
      onWarning,
      ...(useMux ? { openStream: state.openStream } : {}),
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
      const err = new Error(LABELS.badHostAddr + state.base)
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

  const startTunnelFor = async (entry, base, { signal } = {}) => {
    if (!entry?.ssh) return null
    throwIfAborted(signal)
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
    const tunnel = createTunnelImpl(
      { ssh: entry.ssh, localPort, remotePort },
      signal ? { signal } : undefined,
    )
    // A library must not install process-level signal handlers or exit the process:
    // the embedding host (MCP server, SDK caller) owns SIGINT/SIGTERM. Teardown stays
    // on cleanup() -- main.mjs registers it on process exit, client.close() and
    // switchHost() call it directly.
    // Reachable by cleanup() while the handshake is still in flight.
    state.pendingTunnel = tunnel
    let tunnelStopped = false
    const stopTunnel = () => {
      if (tunnelStopped) return
      tunnelStopped = true
      try { tunnel?.stop?.() } catch {}
    }
    signal?.addEventListener('abort', stopTunnel, { once: true })
    try {
      await tunnel.ready
      throwIfAborted(signal)
      return tunnel
    } catch (error) {
      stopTunnel()
      if (signal?.aborted) throw makeAbortError(signal.reason)
      throw error
    } finally {
      signal?.removeEventListener('abort', stopTunnel)
      if (state.pendingTunnel === tunnel) state.pendingTunnel = null
    }
  }

  const initUnchecked = async ({ signal } = {}) => {
    throwIfAborted(signal)
    let resolvedViaAutoProbe = false

    if (explicitProbe) {
      const found = await probeHostImpl(undefined, signal ? { signal } : undefined)
      throwIfAborted(signal)
      if (!found) {
        const err = new Error(LABELS.noHostAnswer)
        err.code = 'ERR_PROBE_NOT_FOUND'
        throw err
      }
      state.base = found
      state.sourceLabel = LABELS.probeFound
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
      const directAlive = await looksLikeHostImpl(state.base, { timeoutMs: 450, ...(signal ? { signal } : {}) })
      throwIfAborted(signal)
      if (!directAlive) {
        const found = await probeHostImpl(undefined, { timeoutMs: 500, ...(signal ? { signal } : {}) })
        throwIfAborted(signal)
        if (found) {
          state.base = found
          state.sourceLabel = LABELS.discovered
          resolvedViaAutoProbe = true
        }
      }
    }

    assertPolicyImpl(state.base, { allowInsecure: Boolean(state.hostEntry?.allow_insecure), protocols: ['http:', 'https:'] })

    if (state.hostEntry?.ssh) {
      state.tunnel = await startTunnelFor(state.hostEntry, state.base, { signal })
      state.sourceLabel = LABELS.sshTunnel(state.hostEntry.ssh)
    }
    throwIfAborted(signal)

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
      if (await probeHostImpl([state.base], signal ? { signal } : undefined)) {
        onStdout(LABELS.alreadyServing(state.base))
      } else {
        throwIfAborted(signal)
        const booted = bootHostImpl({
          profile: bootProfile,
          port: bootPort,
          command: bootCommand,
          ...(signal ? { signal } : {}),
        })
        state.booted = booted
        onStdout(LABELS.booting(booted.describe()))
        await booted.ready(state.base, bootTimeoutMs, probeHostImpl, signal)
        throwIfAborted(signal)
        onStdout(LABELS.hostReady(state.base, booted.pid))
        state.sourceLabel = LABELS.bootLabel(bootProfile)
        try {
          const launch = await booted.launchUrl(12_000, signal)
          throwIfAborted(signal)
          if (launch) {
            const exchanged = await cookieFromLaunchImpl(launch, {
              expectedBase: state.base,
              ...(signal ? { signal } : {}),
            })
            throwIfAborted(signal)
            if (exchanged) {
              launchCookie = exchanged
              onStdout(LABELS.tokenSwapped)
            }
          }
        } catch (error) {
          if (signal?.aborted) throw makeAbortError(signal.reason)
          onWarning(LABELS.tokenSwapFailed + (error?.message ?? error))
        }
      }
    }

    throwIfAborted(signal)
    bindCredentials({
      launchCookie,
      allowMissing: allowUnauthenticated,
      useEntryAuthority: !resolvedViaAutoProbe,
    })

    return state
  }

  const init = async (options = {}) => {
    const signal = options instanceof AbortSignal ? options : options?.signal
    throwIfAborted(signal)
    try {
      return await initUnchecked({ signal })
    } catch (error) {
      // A failed init leaves whatever it already dialed running behind it: the
      // caller only sees the error, so nothing else would ever stop that tunnel.
      cleanup()
      throw error
    }
  }

  const checkStatus = async (options = {}) => {
    const signal = options instanceof AbortSignal ? options : options?.signal
    throwIfAborted(signal)
    // True only when the archived set actually arrived. A caller that cannot
    // tell "nothing is archived" from "could not read the set" lists archived
    // rows as if they were live -- that is how dsh-trail list leaked them.
    let archiveKnown = false
    if (!state.cookie) {
      const hostOnline = await looksLikeHostImpl(state.base, { timeoutMs: 500, ...(signal ? { signal } : {}) })
      throwIfAborted(signal)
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
            ? LABELS.missingCookieFile(cleanInline(missingName))
            : LABELS.noLocalCreds,
          hint: state.cookieFile
            ? LABELS.cookieFileHint
            : LABELS.startDshHint,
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
        error: LABELS.noHostDetected,
        hint: LABELS.startThenScan,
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
      const listed = await probeRpc('session/list', { _request: {} }, signal)
      throwIfAborted(signal)
      const rawItems = Array.isArray(listed?.items) ? listed.items : []
      let archived = new Set()
      let rawWorkspaces = []
      if (state.openStream && state.cookie) {
        let timer = null
        let onAbort = null
        try {
          const workspaceTimeoutMs = 1200
          const timeoutPromise = new Promise(resolve => {
            timer = setTimeout(() => resolve(null), workspaceTimeoutMs)
            timer.unref?.()
          })
          const abortPromise = signal
            ? new Promise(resolve => {
              onAbort = () => resolve(null)
              signal.addEventListener('abort', onAbort, { once: true })
            })
            : null
          const streamWithSignal = streamOpts => state.openStream({
            ...streamOpts,
            signal: combineSignals(streamOpts?.signal, signal),
          })
          const racers = [
            readWorkspacesImpl({
              openStream: streamWithSignal,
              BASE: state.base,
              cookie: state.cookie,
              authority: state.authority,
              // The reader owns the same deadline: on timeout it aborts its own
              // stream and clears its timer, so giving up here no longer leaves a
              // live WebSocket and a pending timeout behind.
              timeoutMs: workspaceTimeoutMs,
            }),
            timeoutPromise,
          ]
          if (abortPromise) racers.push(abortPromise)
          const reg = await Promise.race(racers)
          throwIfAborted(signal)
          if (reg?.archived instanceof Set) archived = reg.archived
          if (Array.isArray(reg?.items)) rawWorkspaces = reg.items
          archiveKnown = Boolean(reg?.loaded)
        } catch (err) {
          if (signal?.aborted) throw makeAbortError(signal.reason)
        } finally {
          if (timer !== null) clearTimeout(timer)
          if (onAbort && signal) signal.removeEventListener('abort', onAbort)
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
      if (signal?.aborted) throw makeAbortError(signal.reason)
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
          error: LABELS.authRejected,
          hint: LABELS.webTokenHint,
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
        error: refused ? LABELS.hostNoResponse(refused[1]) : LABELS.connectFailed(cleanInline(msg).slice(0, 72)),
        hint: LABELS.scanThenSwitch,
        archiveKnown,
        checkedAt: Date.now(),
      }
      return state.lastStatus
    }
  }

  const reprobe = async (options = {}) => {
    const signal = options instanceof AbortSignal ? options : options?.signal
    throwIfAborted(signal)
    const found = await probeHostImpl(undefined, { timeoutMs: 500, ...(signal ? { signal } : {}) })
    throwIfAborted(signal)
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
        error: LABELS.scanNoHost,
        hint: LABELS.scanScope,
        archiveKnown: false,
        checkedAt: Date.now(),
      }
      return state.lastStatus
    }
    cleanup()
    state.hostEntry = { name: 'probe', base: found, allow_insecure: false }
    state.base = found
    state.cookieFile = undefined
    state.sourceLabel = LABELS.discovered
    bindCredentials({ allowMissing: true, useEntryAuthority: false })
    return checkStatus({ signal })
  }

  const refresh = async (options = {}) => {
    const signal = options instanceof AbortSignal ? options : options?.signal
    throwIfAborted(signal)
    if (state.cookieSource !== 'launch') {
      bindCredentials({ allowMissing: true, useEntryAuthority: state.sourceLabel !== LABELS.discovered })
    }
    return checkStatus({ signal })
  }

  const switchHost = async (targetName, options = {}) => {
    const signal = options instanceof AbortSignal ? options : options?.signal
    throwIfAborted(signal)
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
      throw new Error(LABELS.cookieFileMissing + nextCookieFile)
    }

    let nextTunnel = null
    if (nextEntry.ssh) {
      nextTunnel = await startTunnelFor(nextEntry, nextBase, { signal })
    }

    cleanup()
    state.tunnel = nextTunnel
    state.hostEntry = nextEntry
    state.base = nextBase
    state.cookieFile = nextCookieFile
    state.sourceLabel = nextEntry.ssh
      ? LABELS.sshTunnel(nextEntry.ssh)
      : LABELS.hostConfig(nextEntry.name ?? 'default')

    bindCredentials({ allowMissing: true, useEntryAuthority: true })
    return checkStatus({ signal })
  }

  const connectCustomBase = async (rawInput, options = {}) => {
    const signal = options instanceof AbortSignal ? options : options?.signal
    throwIfAborted(signal)
    const trimmed = String(rawInput ?? '').trim()
    if (!trimmed) throw new Error(LABELS.promptHostAddr)
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : ('http://' + trimmed)
    let parsedUrl
    try {
      parsedUrl = new URL(normalized)
    } catch {
      throw new Error(LABELS.badUrl + trimmed)
    }
    const nextBase = parsedUrl.origin
    assertPolicyImpl(nextBase, { allowInsecure: false, protocols: ['http:', 'https:'] })

    cleanup()
    state.hostEntry = { name: 'manual', base: nextBase, allow_insecure: false }
    state.base = nextBase
    state.cookieFile = undefined
    state.sourceLabel = LABELS.manualHost
    bindCredentials({ allowMissing: true, useEntryAuthority: false })
    return checkStatus({ signal })
  }

  const bootLocalHost = async ({ profile = 'headless', port = 3080, signal } = {}) => {
    throwIfAborted(signal)
    const portNum = port === undefined || port === null || port === '' ? 3080 : Number(port)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(LABELS.badPort + String(port))
    }
    const targetBase = `http://127.0.0.1:${portNum}`
    let launchCookie = null
    if (!(await probeHostImpl([targetBase], { scan: false, timeoutMs: 450, ...(signal ? { signal } : {}) }))) {
      throwIfAborted(signal)
      const booted = bootHostImpl({
        profile,
        port: portNum,
        command: bootCommand,
        ...(signal ? { signal } : {}),
      })
      state.booted = booted
      await booted.ready(targetBase, bootTimeoutMs, probeHostImpl, signal)
      throwIfAborted(signal)
      try {
        const launch = await booted.launchUrl(8000, signal)
        throwIfAborted(signal)
        if (launch) {
          launchCookie = await cookieFromLaunchImpl(launch, {
            expectedBase: targetBase,
            ...(signal ? { signal } : {}),
          })
          throwIfAborted(signal)
        }
      } catch (err) {
        if (signal?.aborted) throw makeAbortError(signal.reason)
      }
    }

    cleanup()
    state.hostEntry = { name: 'boot', base: targetBase, allow_insecure: false }
    state.base = targetBase
    state.cookieFile = undefined
    state.sourceLabel = launchCookie ? LABELS.bootTokenLabel(profile) : LABELS.localBootLabel(profile)
    bindCredentials({ launchCookie, allowMissing: true, useEntryAuthority: false })
    return checkStatus({ signal })
  }

  return {
    init,
    cleanup,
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
