// Owned SSH tunnel: start, watch, and tear down.
import { spawn } from 'node:child_process'
import net from 'node:net'

/** Resolve once something accepts connections on the local end of the tunnel. */
function waitForPort(port, timeoutMs, onFail) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const failure = onFail()
      if (failure) { reject(new Error(failure)); return }
      const socket = net.connect({ host: '127.0.0.1', port }, () => {
        socket.destroy()
        resolve()
      })
      socket.on('error', () => {
        socket.destroy()
        if (Date.now() > deadline) reject(new Error('tunnel did not open 127.0.0.1:' + port + ' in time'))
        else setTimeout(attempt, 200)
      })
    }
    attempt()
  })
}

/**
 * @param spec { ssh, localPort, remotePort }
 * @returns { stop(), ready: Promise<void>, describe(): string }
 */
/** Is something already listening on this port? */
function portInUse(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.on('connect', () => { socket.destroy(); resolve(true) })
    socket.on('error', () => { socket.destroy(); resolve(false) })
  })
}

export function createTunnel(spec) {
  const args = ['-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30',
    '-L', spec.localPort + ':127.0.0.1:' + spec.remotePort, spec.ssh]
  const child = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let stderr = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', chunk => { stderr += chunk; if (stderr.length > 4000) stderr = stderr.slice(-4000) })
  let exited = false
  child.on('exit', () => { exited = true })

  let spawnFailure = null
  child.on('error', error => {
    if (error?.code === 'ENOENT') spawnFailure = '本机找不到 ssh 命令：装 OpenSSH 客户端，或用 --host 直连不需要隧道的 Host'
    else if (error?.code === 'EACCES') spawnFailure = 'ssh 没有执行权限'
    else spawnFailure = 'cannot start ssh: ' + (error?.message ?? error)
  })
  child.on('exit', code => {
    if (spawnFailure) return
    const detail = stderr.trim().slice(0, 200) || 'no stderr'
    if (code === 255) spawnFailure = 'ssh 连接失败（主机不可达 / 认证失败 / 端口不通）：' + detail
    else spawnFailure = 'ssh exited (' + code + '): ' + detail
  })
  const ready = portInUse(spec.localPort).then(occupied => {
    if (occupied) {
      throw new Error('本地端口 ' + spec.localPort + ' 已被占用：在 config 里给这个 host 换一个 ssh_local_port')
    }
    // A live ssh process proves nothing; the forwarded port answering does.
    return waitForPort(spec.localPort, 10_000, () => spawnFailure)
  })

  return {
    ready,
    describe() {
      return 'ssh -N -L ' + spec.localPort + ':127.0.0.1:' + spec.remotePort + ' ' + spec.ssh
    },
    stop() {
      if (!exited) { try { child.kill() } catch {} }
    },
    get stderr() { return stderr },
  }
}
