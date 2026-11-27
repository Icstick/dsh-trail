// Booting a Host. dsh-trail normally attaches to one that is already running;
// this is the one case where it starts one, and only when the user asked with
// --boot <profile>. The child is deliberately not tied to our lifetime: a Host
// outlives the client that started it.
import process from 'node:process'
import { spawn } from 'node:child_process'

const PROFILE = /^[A-Za-z0-9._-]+$/

/**
 * @param spec { profile, port }
 * @returns { pid, stderr(), describe() }
 */
export function bootHost({ profile, port, command }) {
  // Which executable to boot is not obvious: a machine can have a dev checkout's
  // dsh on PATH in front of the installed one, and they are not the same program.
  const executable = command ?? process.env.DSH_TRAIL_DSH ?? 'dsh'
  if (!PROFILE.test(profile)) throw new Error('profile 名字只能是字母数字和 . _ -：' + profile)
  const args = ['--profile', profile]
  if (port !== undefined && port !== null) {
    const number = Number(port)
    if (!Number.isInteger(number) || number < 1 || number > 65535) {
      throw new Error('--boot-port 要是 1-65535 的整数：' + port)
    }
    // A Host started for a terminal client must not pop a browser window, and a
    // fixed port is the only way this side can find it afterwards.
    args.push('--port', String(number), '--no-open')
  }
  // On Windows the launcher is a .cmd, which spawn cannot execute directly; go
  // through the command processor the same way a shell would.
  // Every argument here is validated ASCII (profile name, port, two fixed flags),
  // so the one-string form cmd needs cannot be broken out of. cmd also strips the
  // outermost pair of quotes on /c, so the whole line gets one more pair around
  // it -- without that, a quoted path is reported as "not a command".
  const quoted = /\s/.test(executable) ? '"' + executable + '"' : executable
  const line = [quoted, ...args].join(' ')
  const stdio = ['ignore', 'ignore', 'pipe']
  // .exe can be spawned directly; a .cmd (or a bare name cmd has to resolve on
  // PATH) has to go through the command processor.
  const direct = process.platform !== 'win32' || /\.exe$/i.test(executable)
  const child = direct
    ? spawn(executable, args, { stdio, windowsHide: true })
    : spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], {
      stdio, windowsHide: true,
      // Without this Node re-quotes each argument and the path ends up double-quoted.
      windowsVerbatimArguments: true,
    })
  let stderr = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', chunk => { stderr += chunk; if (stderr.length > 4000) stderr = stderr.slice(-4000) })
  // The Host is meant to outlive this client, so it must not hold the process
  // open: without unref a `--boot ... list` prints its rows and then hangs.
  child.unref()
  child.stderr?.unref?.()
  let failure = null
  child.on('error', error => {
    failure = error?.code === 'ENOENT'
      ? '本机找不到要启动的命令：' + executable + '（用 --boot-command 指定 dsh 的完整路径）'
      : 'cannot start ' + executable + ': ' + (error?.message ?? error)
  })
  child.on('exit', code => {
    if (code !== 0 && !failure) failure = 'dsh 退出了（' + code + '）：' + (stderr.trim().slice(0, 200) || 'no stderr')
  })
  return {
    pid: child.pid,
    get failure() { return failure },
    stderr: () => stderr,
    describe: () => 'dsh ' + args.join(' '),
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
