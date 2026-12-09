// Doctor Domain 5: Host resolution, transport policy, HTTP probe, and authenticated RPC roundtrip.
import { resolveHost } from '../../config.mjs'
import { mintCookieFromSecret } from '../../connect/credentials.mjs'
import { probeHostEndpoint } from '../../connect/probe.mjs'
import { assertTransportPolicy } from '../../connect/rpc.mjs'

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
  if (probe.kind === 'not_host') return '非 DSH Host（期望 401 unauthorized）'
  if (probe.kind === 'redirect') return 'HTTP ' + probe.status + ' 重定向（已拒绝）'
  if (probe.kind === 'occupied') return '端口被其他程序占用（HTTP ' + probe.status + '，非 DSH Host）'
  return probe.message ?? '探测失败'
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
      looksLikeHostImpl,
    })
    if (!probe.ok) {
      const hint = probe.kind === 'network'
        ? (host.ssh
          ? `未建立 SSH 隧道或远端未监听（配置了 ssh = "${host.ssh}"）。`
          : '端口未启动：请先启动本机 DSH Host，或运行 dsh-trail --probe / --boot <profile>。')
        : '请确认目标端口对应的是 DSH Host 服务。'
      addCheck('host', 'host.probe' + suffix, 'fail', `${targetBase} ${formatProbeFailureMessage(probe)}`, hint)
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
          `Host 可达但鉴权被拒（401）：${msg}`,
          'web 模式需用 --boot；否则检查 .credentials.yaml、cookie_file 或 authority',
        )
      } else {
        addCheck('host', 'host.rpc' + suffix, 'fail', `RPC 调用失败：${msg}`)
      }
    }
  }
}
