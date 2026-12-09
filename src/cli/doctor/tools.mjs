// Doctor Domain 4: External toolchain availability (`ssh`, `dsh`, and port probe commands).
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export function defaultWhich(cmd, env, platform, fsImpl) {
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

export function isValidSshHost(ssh) {
  return typeof ssh === 'string'
    && ssh.length >= 1
    && ssh.length <= 256
    && !ssh.startsWith('-')
    && !/[\s\x00-\x1f\x7f]/.test(ssh)
}

export function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function runSshVersion(run, env) {
  if (typeof run === 'function') {
    const out = run('ssh', ['-V'], { encoding: 'utf8', timeout: 2000 })
    return String(out ?? '').trim()
  }
  const res = spawnSync('ssh', ['-V'], { encoding: 'utf8', timeout: 2000, env, windowsHide: true })
  if (res.error) throw res.error
  if (res.status !== 0) throw new Error('ssh -V exited with code ' + res.status)
  return (String(res.stderr ?? '') + '\n' + String(res.stdout ?? '')).trim().split(/\r?\n/)[0] ?? ''
}

export function checkToolsDomain({
  targetHosts,
  env,
  platform,
  fsImpl,
  whichImpl,
  run,
  addCheck,
}) {
  const sshHosts = targetHosts.filter(
    h => h.ssh !== undefined || h.ssh_local_port !== undefined || h.ssh_remote_port !== undefined,
  )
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
      const sshVer = runSshVersion(run, env)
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
      `PATH 中未找到 "${dshCmd}"（仅影响 --boot）`,
      '不影响直连；用 --boot 需将 dsh 加入 PATH 或设 DSH_TRAIL_DSH',
    )
  }

  if (platform === 'win32') {
    const missing = ['netstat', 'tasklist'].filter(cmd => !whichImpl(cmd))
    if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', 'netstat, tasklist 可用')
    else addCheck('tools', 'tools.probe', 'warn', `缺少探测命令：${missing.join(', ')}`, '仅影响 --probe')
  } else if (platform === 'darwin') {
    const missing = ['lsof', 'ps'].filter(cmd => !whichImpl(cmd))
    if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', 'lsof, ps 可用')
    else addCheck('tools', 'tools.probe', 'warn', `缺少探测命令：${missing.join(', ')}`, '仅影响 --probe')
  } else {
    const missing = []
    if (!whichImpl('ss')) missing.push('ss')
    if (!fsImpl.existsSync('/proc')) missing.push('/proc')
    if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', 'ss, /proc 可用')
    else addCheck('tools', 'tools.probe', 'warn', `缺少探测命令：${missing.join(', ')}`, '仅影响 --probe')
  }
}
