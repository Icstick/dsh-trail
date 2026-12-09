// Doctor Domain 4: External toolchain availability (`ssh`, `dsh`, and port probe commands).
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { defineLabels } from '../../i18n.mjs'

const LABELS = defineLabels('doctorTools', {
  sshBadHost: (name, ssh) => `Host "${name}" 的 ssh 参数无效：${ssh}`,
  sshBadLocalPort: name => `Host "${name}" 的 ssh_local_port 必须是 1..65535 整数`,
  sshBadRemotePort: name => `Host "${name}" 的 ssh_remote_port 必须是 1..65535 整数`,
  sshParamHint: '禁止以 "-" 开头或包含空白/控制字符的 ssh 主机名；端口须为 1..65535。',
  sshAvailable: 'ssh 可用',
  sshExecFailed: msg => `配置了 ssh 隧道但无法执行 ssh -V：${msg}`,
  installSshHint: '请安装 OpenSSH 客户端并确保 ssh 在 PATH 中。',
  sshSkipped: '未配置 ssh 隧道，已跳过',
  dshFound: p => `已定位：${p}`,
  dshMissing: cmd => `PATH 中未找到 "${cmd}"（仅影响 --boot）`,
  dshMissingHint: '不影响直连；用 --boot 需将 dsh 加入 PATH 或设 DSH_TRAIL_DSH',
  probeOkWin: 'netstat, tasklist 可用',
  probeOkMac: 'lsof, ps 可用',
  probeOkLinux: 'ss, /proc 可用',
  probeMissing: list => `缺少探测命令：${list}`,
  probeHint: '仅影响 --probe',
})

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
      sshParamInvalid = LABELS.sshBadHost(h.name ?? 'default', String(h.ssh))
      break
    }
    if (h.ssh_local_port !== undefined && !isValidPort(h.ssh_local_port)) {
      sshParamInvalid = LABELS.sshBadLocalPort(h.name ?? 'default')
      break
    }
    if (h.ssh_remote_port !== undefined && !isValidPort(h.ssh_remote_port)) {
      sshParamInvalid = LABELS.sshBadRemotePort(h.name ?? 'default')
      break
    }
  }
  if (sshParamInvalid) {
    addCheck('tools', 'tools.ssh', 'fail', sshParamInvalid, LABELS.sshParamHint)
  } else if (sshHosts.some(h => h.ssh)) {
    try {
      const sshVer = runSshVersion(run, env)
      addCheck('tools', 'tools.ssh', 'ok', sshVer || LABELS.sshAvailable)
    } catch (error) {
      addCheck(
        'tools',
        'tools.ssh',
        'fail',
        LABELS.sshExecFailed(error?.message ?? error),
        LABELS.installSshHint,
      )
    }
  } else {
    addCheck('tools', 'tools.ssh', 'ok', LABELS.sshSkipped)
  }

  const dshCmd = env.DSH_TRAIL_DSH ?? 'dsh'
  const dshResolved = whichImpl(dshCmd)
  if (dshResolved) {
    addCheck('tools', 'tools.dsh', 'ok', LABELS.dshFound(dshResolved))
  } else {
    addCheck(
      'tools',
      'tools.dsh',
      'warn',
      LABELS.dshMissing(dshCmd),
      LABELS.dshMissingHint,
    )
  }

  if (platform === 'win32') {
    const missing = ['netstat', 'tasklist'].filter(cmd => !whichImpl(cmd))
    if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', LABELS.probeOkWin)
    else addCheck('tools', 'tools.probe', 'warn', LABELS.probeMissing(missing.join(', ')), LABELS.probeHint)
  } else if (platform === 'darwin') {
    const missing = ['lsof', 'ps'].filter(cmd => !whichImpl(cmd))
    if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', LABELS.probeOkMac)
    else addCheck('tools', 'tools.probe', 'warn', LABELS.probeMissing(missing.join(', ')), LABELS.probeHint)
  } else {
    const missing = []
    if (!whichImpl('ss')) missing.push('ss')
    if (!fsImpl.existsSync('/proc')) missing.push('/proc')
    if (missing.length === 0) addCheck('tools', 'tools.probe', 'ok', LABELS.probeOkLinux)
    else addCheck('tools', 'tools.probe', 'warn', LABELS.probeMissing(missing.join(', ')), LABELS.probeHint)
  }
}
