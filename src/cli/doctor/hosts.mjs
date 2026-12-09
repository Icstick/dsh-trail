// Doctor Domain 5: Host resolution, transport policy, HTTP probe, and authenticated RPC roundtrip.
import { resolveHost } from '../../config.mjs'
import { mintCookieFromSecret } from '../../connect/credentials.mjs'
import { probeHostEndpoint } from '../../connect/probe.mjs'
import { assertTransportPolicy } from '../../connect/rpc.mjs'
import { defineLabels } from '../../i18n.mjs'

const LABELS = defineLabels('doctorHosts', {
  notHost: '非 DSH Host（期望 401 unauthorized）',
  redirect: status => 'HTTP ' + status + ' 重定向（已拒绝）',
  occupied: status => '端口被其他程序占用（HTTP ' + status + '，非 DSH Host）',
  probeFailed: '探测失败',
  checkArgsHint: '请检查命令行参数并补充缺失值。',
  usageDoctor: '用法：dsh-trail doctor [--host <name>] [--all-hosts] [--json] [--verbose]',
  whereHostsHint: '请运行 dsh-trail where 查看已配置的 [[hosts]]。',
  insecureHint: '非回环地址请改用 ssh 隧道或 https:，或在对应 [[hosts]] 显式设置 allow_insecure = true。',
  tunnelDown: ssh => `未建立 SSH 隧道或远端未监听（配置了 ssh = "${ssh}"）。`,
  portClosed: '端口未启动：请先启动本机 DSH Host，或运行 dsh-trail --probe / --boot <profile>。',
  confirmDshHint: '请确认目标端口对应的是 DSH Host 服务。',
  probeOk: base => `${base} 应答正常 (401 unauthorized)`,
  rpcSkipped: '跳过 RPC 验证：前置凭据检查未通过。',
  rpcOk: n => `session/list 鉴权通过（${n} 个会话）`,
  rpcBadShape: 'session/list 返回结构异常（缺少 items 数组）',
  rpcAuthRejected: msg => `Host 可达但鉴权被拒（401）：${msg}`,
  rpcAuthHint: 'web 模式需用 --boot；否则检查 .credentials.yaml、cookie_file 或 authority',
  rpcFailed: msg => `RPC 调用失败：${msg}`,
})

export function resolveTargetHosts({ parsedArgs, config, baseFromEnv }) {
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
  return { targetHosts, hostResolveError }
}

function formatProbeFailureMessage(probe) {
  if (probe.kind === 'not_host') return LABELS.notHost
  if (probe.kind === 'redirect') return LABELS.redirect(probe.status)
  if (probe.kind === 'occupied') return LABELS.occupied(probe.status)
  return probe.message ?? LABELS.probeFailed
}

export async function checkHostsDomain({
  parsedArgs,
  targetHosts,
  hostResolveError,
  config,
  hostAuthInfo,
  fetchImpl,
  looksLikeHostImpl,
  createRpcImpl,
  secretBag,
  addCheck,
}) {
  if (parsedArgs.argError && !parsedArgs.argError.includes('--host')) {
    addCheck('config', 'cli.args', 'fail', parsedArgs.argError, LABELS.checkArgsHint)
  }
  if (hostResolveError) {
    const isArgErr = Boolean(parsedArgs.argError && hostResolveError === parsedArgs.argError)
    addCheck(
      'host',
      isArgErr ? 'host.args' : 'host.config',
      'fail',
      hostResolveError,
      isArgErr ? LABELS.usageDoctor : LABELS.whereHostsHint,
    )
    return
  }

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
        LABELS.insecureHint,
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
      looksLikeHostImpl,
    })
    if (!probe.ok) {
      const hint = probe.kind === 'network'
        ? (host.ssh
          ? LABELS.tunnelDown(host.ssh)
          : LABELS.portClosed)
        : LABELS.confirmDshHint
      addCheck('host', 'host.probe' + suffix, 'fail', `${targetBase} ${formatProbeFailureMessage(probe)}`, hint)
      continue
    }
    addCheck('host', 'host.probe' + suffix, 'ok', LABELS.probeOk(targetBase))

    const auth = hostAuthInfo.get(hName)
    if (!auth?.ready) {
      addCheck('host', 'host.rpc' + suffix, 'fail', LABELS.rpcSkipped)
      continue
    }

    const authority = host.authority ?? policy.url.host
    let mintedCookie = null
    try {
      if (auth.isCookieFile) {
        mintedCookie = auth.tokenOrCookie
      } else {
        mintedCookie = mintCookieFromSecret(auth.tokenOrCookie, authority)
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
        addCheck('host', 'host.rpc' + suffix, 'ok', LABELS.rpcOk(res.items.length))
      } else {
        addCheck('host', 'host.rpc' + suffix, 'fail', LABELS.rpcBadShape)
      }
    } catch (error) {
      const msg = String(error?.message ?? error)
      if (/HTTP 401|unauthorized/i.test(msg)) {
        addCheck(
          'host',
          'host.rpc' + suffix,
          'fail',
          LABELS.rpcAuthRejected(msg),
          LABELS.rpcAuthHint,
        )
      } else {
        addCheck('host', 'host.rpc' + suffix, 'fail', LABELS.rpcFailed(msg))
      }
    }
  }
}
