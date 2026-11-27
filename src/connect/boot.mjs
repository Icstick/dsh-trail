// Booting a Host. dsh-trail normally attaches to one that is already running;
// this is the one case where it starts one, and only when the user asked with
// --boot <profile>. The child is deliberately not tied to our lifetime: a Host
// outlives the client that started it.
import process from 'node:process'
import { spawn } from 'node:child_process'

const PROFILE = /^[A-Za-z0-9._-]+$/

/**
 * @param spec { profile }
 * @returns { pid, stderr(), describe() }
 */
export function bootHost({ profile }) {
  if (!PROFILE.test(profile)) throw new Error('profile 名字只能是字母数字和 . _ -：' + profile)
  const args = ['--profile', profile]
  // On Windows the launcher is a .cmd, which spawn cannot execute directly; go
  // through the command processor the same way a shell would.
  const child = process.platform === 'win32'
    ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'dsh', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    })
    : spawn('dsh', args, { stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', chunk => { stderr += chunk; if (stderr.length > 4000) stderr = stderr.slice(-4000) })
  let failure = null
  child.on('error', error => {
    failure = error?.code === 'ENOENT'
      ? '本机找不到 dsh 命令：把 DeepSeek Harness 的 CLI 放进 PATH，或手动起 Host 再连'
      : 'cannot start dsh: ' + (error?.message ?? error)
  })
  child.on('exit', code => {
    if (code !== 0 && !failure) failure = 'dsh 退出了（' + code + '）：' + (stderr.trim().slice(0, 200) || 'no stderr')
  })
  return {
    pid: child.pid,
    get failure() { return failure },
    stderr: () => stderr,
    describe: () => 'dsh --profile ' + profile,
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
