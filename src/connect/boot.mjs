// Booting a Host. dsh-trail normally attaches to one that is already running;
// this is the one case where it starts one, and only when the user asked with
// --boot <profile>. The child is deliberately not tied to our lifetime: a Host
// outlives the client that started it.
import process from 'node:process'
import { spawn } from 'node:child_process'
import { isLoopbackHost } from './rpc.mjs'

const PROFILE = /^[A-Za-z0-9._-]+$/
const BAD_EXECUTABLE = /[\x00-\x1f\x7f"'&|><^%!();]/

/**
 * Trade the launch token for the session cookie the web app issues. A plain GET
 * with the token answers 303 and sets the cookie; the token itself is a one-shot
 * credential and is never logged or written anywhere.
 * @returns the `name=value` cookie, or null when the Host set none
 */
export async function cookieFromLaunch(
  launchUrl,
  { expectedBase, timeoutMs = 5000, fetchImpl = fetch } = {},
) {
  if (typeof launchUrl !== 'string' || !launchUrl) {
    throw new Error('launchUrl must be a non-empty string')
  }
  const url = new URL(launchUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('launchUrl protocol must be http or https: ' + url.protocol)
  }
  if (!isLoopbackHost(url.hostname)) {
    throw new Error('launchUrl must point to a loopback host: ' + url.hostname)
  }
  if (expectedBase !== undefined && expectedBase !== null) {
    const expected = new URL(expectedBase)
    if (url.protocol !== expected.protocol || url.host !== expected.host) {
      throw new Error('launchUrl origin mismatch: expected ' + expected.origin + ', got ' + url.origin)
    }
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive finite number: ' + timeoutMs)
  }
  let response = null
  try {
    response = await fetchImpl(url.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    const raw = response.headers?.getSetCookie?.() ?? []
    const auth = raw.find(entry => entry.startsWith('dsh-auth-'))
    return auth ? auth.split(';')[0] : null
  } finally {
    await response?.body?.cancel?.().catch(() => {})
  }
}

/**
 * @param spec { profile, port }
 * @returns { pid, stderr(), describe() }
 */
export function bootHost({
  profile,
  port,
  command,
  noOpen = true,
  spawnImpl = spawn,
  platform = process.platform,
} = {}) {
  // Which executable to boot is not obvious: a machine can have a dev checkout's
  // dsh on PATH in front of the installed one, and they are not the same program.
  const executable = command ?? process.env.DSH_TRAIL_DSH ?? 'dsh'
  if (typeof profile !== 'string' || !PROFILE.test(profile)) {
    throw new Error('profile 名字只能是字母数字和 . _ -：' + profile)
  }
  if (typeof executable !== 'string' || executable.trim().length === 0 || BAD_EXECUTABLE.test(executable)) {
    throw new Error('无效的启动命令：' + String(executable))
  }
  const args = ['--profile', profile]
  if (port !== undefined && port !== null) {
    if (typeof port === 'boolean' || String(port).trim() === '') {
      throw new Error('--boot-port 要是 1-65535 的整数：' + port)
    }
    const number = Number(port)
    if (!Number.isInteger(number) || number < 1 || number > 65535) {
      throw new Error('--boot-port 要是 1-65535 的整数：' + port)
    }
    // A fixed port is the only way this side can find it afterwards.
    args.push('--port', String(number))
  }
  // A Host started for a terminal client must not pop a browser window.
  if (noOpen !== false) args.push('--no-open')
  // On Windows the launcher is a .cmd, which spawn cannot execute directly; go
  // through the command processor the same way a shell would.
  // Every argument here is validated ASCII (profile name, port, fixed flags),
  // and executable is checked against cmd.exe metacharacters, so the one-string
  // form cmd needs cannot be broken out of. cmd also strips the outermost pair
  // of quotes on /c, so the whole line gets one more pair around it -- without
  // that, a quoted path is reported as "not a command".
  const quoted = /\s/.test(executable) ? '"' + executable + '"' : executable
  const line = [quoted, ...args].join(' ')
  // stdout is kept: a web profile prints its launch URL there, and that URL
  // carries the one-time token this client needs to get a session cookie.
  const stdio = ['ignore', 'pipe', 'pipe']
  // .exe can be spawned directly; a .cmd (or a bare name cmd has to resolve on
  // PATH) has to go through the command processor.
  const direct = platform !== 'win32' || /\.exe$/i.test(executable)
  const child = direct
    ? spawnImpl(executable, args, { stdio, windowsHide: true })
    : spawnImpl(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], {
      stdio, windowsHide: true,
      // Without this Node re-quotes each argument and the path ends up double-quoted.
      windowsVerbatimArguments: true,
    })
  let stderr = ''
  let stdout = ''
  child.stderr?.setEncoding?.('utf8')
  child.stderr?.on?.('data', chunk => { stderr += chunk; if (stderr.length > 4000) stderr = stderr.slice(-4000) })
  child.stdout?.setEncoding?.('utf8')
  child.stdout?.on?.('data', chunk => { stdout += chunk; if (stdout.length > 8000) stdout = stdout.slice(-8000) })
  // An 'error' event with no listener throws. A Host that writes after this client
  // has closed its read end would take the client down with an EPIPE that belongs
  // to the Host's side of the pipe; swallow it here and let the Host sort itself out.
  child.stderr?.on?.('error', () => {})
  child.stdout?.on?.('error', () => {})
  // The Host is meant to outlive this client, so it must not hold the process
  // open: without unref a `--boot ... list` prints its rows and then hangs.
  child.unref?.()
  child.stderr?.unref?.()
  child.stdout?.unref?.()
  let failure = null
  child.on?.('error', error => {
    failure = error?.code === 'ENOENT'
      ? '本机找不到要启动的命令：' + executable + '（用 --boot-command 指定 dsh 的完整路径）'
      : 'cannot start ' + executable + ': ' + (error?.message ?? error)
  })
  child.on?.('exit', code => {
    if (code !== 0 && !failure) failure = 'dsh 退出了（' + code + '）：' + (stderr.trim().slice(0, 200) || 'no stderr')
  })
  return {
    pid: child.pid,
    get failure() { return failure },
    stderr: () => stderr,
    describe: () => 'dsh ' + args.join(' '),
    /** The launch URL a web profile prints, once it appears. */
    async launchUrl(timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const match = /(https?:\/\/[^\s]+\?token=[A-Za-z0-9_-]+)/u.exec(stdout)
        if (match) return match[1]
        if (failure) throw new Error(failure)
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      return null
    },
    /** Wait until the Host answers, or give up. */
    async ready(base, timeoutMs = 30_000, probe) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (failure) throw new Error(failure)
        if (await probe([base])) return true
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      throw new Error('等了 ' + Math.round(timeoutMs / 1000) + ' 秒，Host 还没在 ' + base + ' 应答' +
        (stderr.trim() ? '：' + stderr.trim().split('\n').slice(-2).join(' ') : ''))
    },
  }
}
