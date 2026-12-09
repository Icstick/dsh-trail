// Doctor Domain 3: Credential & cookie-file discovery, format validation, and POSIX permissions.
import path from 'node:path'
import { extractBrowserSessionSecret } from '../../connect/credentials.mjs'
import { defineLabels } from '../../i18n.mjs'

const LABELS = defineLabels('doctorAuth', {
  cookieNotFound: p => `找不到 cookie 文件：${p}`,
  credNotFound: p => `找不到 dsh 凭据文件：${p}`,
  copyCookieHint: '从远端 Host 复制已签发 cookie 到该路径（建议 0600）',
  runBootHint: '先运行 dsh 或 dsh-trail --boot <profile>',
  unreadable: (p, msg) => `无法读取凭据文件 ${p}：${msg}`,
  cookieEmpty: p => `cookie 文件为空：${p}`,
  cookieBadChars: p => `cookie 文件包含多行或控制字符：${p}`,
  cookieFound: p => `已找到 cookie 文件：${p}`,
  cookieFormatOk: len => `cookie_file 格式有效 (len=${len})`,
  cookieFormatBad: p => `cookie_file 格式无效（期望 dsh-auth-...=...）：${p}`,
  credFound: p => `已找到凭据文件：${p}`,
  secretTooShort: p => `凭据 secret 长度不足 16 字节：${p}`,
  secretOk: len => `.credentials.yaml browser-session.secret 有效 (${len} 字节)`,
  credParseBad: msg => `凭据格式错误：${msg}`,
  permTooWide: (fModeBad, fMode, dModeBad, dMode) =>
    `凭据权限过宽（文件 ${fModeBad ? fMode : 'ok'}，目录 ${dModeBad ? dMode : 'ok'}）`,
  permOk: '权限符合 POSIX 0600 / 0700',
})

const unurl = text => Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

function resolveCookiePath(hostEntry, configDir, home) {
  const raw = typeof hostEntry?.cookie_file === 'string' ? hostEntry.cookie_file.trim() : ''
  if (!raw) return undefined
  let expanded = raw
  if (raw === '~') expanded = home
  else if (raw.startsWith('~/') || raw.startsWith('~\\')) expanded = path.join(home, raw.slice(2))
  return path.isAbsolute(expanded) ? expanded : path.join(configDir, expanded)
}

export function checkAuthDomain({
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
}) {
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
        kind === 'cookie_file' ? LABELS.cookieNotFound(authPath) : LABELS.credNotFound(authPath),
        kind === 'cookie_file'
          ? LABELS.copyCookieHint
          : LABELS.runBootHint,
      )
      continue
    }

    let rawText
    try {
      rawText = fsImpl.readFileSync(authPath, 'utf8')
    } catch (error) {
      addCheck('auth', 'auth.source' + suffix, 'fail', LABELS.unreadable(authPath, error?.message ?? error))
      continue
    }

    if (kind === 'cookie_file') {
      const trimmed = rawText.trim()
      if (trimmed) secretBag.add(trimmed)
      if (!trimmed) {
        addCheck('auth', 'auth.source' + suffix, 'fail', LABELS.cookieEmpty(authPath))
        continue
      }
      if (/[\x00-\x1f\x7f]/.test(trimmed) || /[\r\n]/.test(rawText.trim())) {
        addCheck('auth', 'auth.source' + suffix, 'fail', LABELS.cookieBadChars(authPath))
        continue
      }
      addCheck('auth', 'auth.source' + suffix, 'ok', LABELS.cookieFound(authPath))

      if (/^dsh-auth-[A-Za-z0-9+/_=-]+=.+/.test(trimmed)) {
        hostInfo.ready = true
        hostInfo.tokenOrCookie = trimmed
        addCheck('auth', 'auth.format' + suffix, 'ok', LABELS.cookieFormatOk(trimmed.length))
      } else {
        addCheck('auth', 'auth.format' + suffix, 'fail', LABELS.cookieFormatBad(authPath))
      }
    } else {
      addCheck('auth', 'auth.source' + suffix, 'ok', LABELS.credFound(authPath))
      let token = null
      let secretBuf = null
      try {
        token = extractBrowserSessionSecret(rawText, authPath)
        secretBag.add(token)
        secretBuf = unurl(token)
        if (secretBuf.length < 16) {
          addCheck('auth', 'auth.format' + suffix, 'fail', LABELS.secretTooShort(authPath))
        } else {
          hostInfo.ready = true
          hostInfo.tokenOrCookie = token
          addCheck('auth', 'auth.format' + suffix, 'ok', LABELS.secretOk(secretBuf.length))
        }
      } catch (error) {
        addCheck('auth', 'auth.format' + suffix, 'fail', LABELS.credParseBad(error?.message ?? error))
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
          LABELS.permTooWide(fileModeBad, fMode, dirModeBad, dMode),
          hints.join(' && '),
        )
      } else {
        addCheck('auth', 'auth.permissions' + suffix, 'ok', LABELS.permOk)
      }
    } else {
      addCheck('auth', 'auth.permissions' + suffix, 'ok', 'Windows NTFS')
    }
  }

  return hostAuthInfo
}
