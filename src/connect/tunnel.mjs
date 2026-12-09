// Owned SSH tunnel: start, watch, and tear down.
import { spawn } from 'node:child_process'
import net from 'node:net'
import { makeAbortError } from './rpc.mjs'

/** Resolve once something accepts connections on the local end of the tunnel. */
function waitForPort(port, timeoutMs, onFail, registerCancel) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    let retryTimer = null
    let deadlineTimer = null
    let activeSocket = null
    let done = false
    const finishReject = error => {
      if (done) return
      done = true
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      if (deadlineTimer) {
        clearTimeout(deadlineTimer)
        deadlineTimer = null
      }
      activeSocket?.destroy?.()
      reject(error)
    }
    const finishResolve = () => {
      if (done) return
      done = true
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      if (deadlineTimer) {
        clearTimeout(deadlineTimer)
        deadlineTimer = null
      }
      resolve()
    }
    // The deadline needs its own timer: a dial that neither connects nor errors
    // (a filtered port) never reaches the check in the error handler below, so
    // the retry loop -- and the caller awaiting it -- would never end.
    deadlineTimer = setTimeout(() => {
      finishReject(new Error('tunnel did not open 127.0.0.1:' + port + ' in time'))
    }, timeoutMs)
    registerCancel?.(() => {
      const failure = onFail?.()
      if (failure instanceof Error) finishReject(failure)
      else if (failure) finishReject(new Error(failure))
    })
    const attempt = () => {
      if (done) return
      const failure = onFail?.()
      if (failure instanceof Error) { finishReject(failure); return }
      if (failure) { finishReject(new Error(failure)); return }
      const socket = net.connect({ host: '127.0.0.1', port }, () => {
        socket.destroy()
        finishResolve()
      })
      activeSocket = socket
      socket.on('error', () => {
        socket.destroy()
        if (activeSocket === socket) activeSocket = null
        if (done) return
        const failNow = onFail?.()
        if (failNow instanceof Error) { finishReject(failNow); return }
        if (failNow) { finishReject(new Error(failNow)); return }
        if (Date.now() >= deadline) {
          finishReject(new Error('tunnel did not open 127.0.0.1:' + port + ' in time'))
        } else {
          retryTimer = setTimeout(attempt, 200)
          retryTimer.unref?.()
        }
      })
    }
    attempt()
  })
}

/**
 * @param spec { ssh, localPort, remotePort }
 * @returns { stop(), ready: Promise<void>, closed: Promise<void>, describe(): string }
 */
/** Is something already listening on this port? */
function portInUse(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.on('connect', () => { socket.destroy(); resolve(true) })
    socket.on('error', () => { socket.destroy(); resolve(false) })
  })
}

function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

// Tunnels that have not finished tearing down. `serve --detach` has to hand its
// local port over to the child process, so it needs to wait for the ssh exit
// instead of only signalling it.
const openTunnels = new Set()

/**
 * Stop every tunnel still open and resolve once their ssh processes are gone.
 * Bounded: a wedged ssh must not hang the caller that is handing its port over.
 */
export async function releaseTunnels({ timeoutMs = 5000 } = {}) {
  const tunnels = [...openTunnels]
  for (const tunnel of tunnels) {
    try { tunnel.stop() } catch {}
  }
  if (tunnels.length === 0) return
  let timer = null
  await Promise.race([
    Promise.all(tunnels.map(tunnel => tunnel.closed)),
    new Promise(resolve => { timer = setTimeout(resolve, timeoutMs) }),
  ])
  clearTimeout(timer)
}

export function createTunnel(
  spec,
  {
    spawnImpl = spawn,
    portInUseImpl = portInUse,
    waitForPortImpl = waitForPort,
    timeoutMs = 10_000,
    killGraceMs = 1500,
    signal,
  } = {},
) {
  if (!spec || typeof spec !== 'object') {
    throw new Error('tunnel spec must be an object')
  }
  if (
    typeof spec.ssh !== 'string'
    || spec.ssh.length === 0
    || spec.ssh.length > 256
    || spec.ssh.startsWith('-')
    || /[\s\x00-\x1f\x7f]/.test(spec.ssh)
  ) {
    throw new Error('无效的 ssh 主机名：' + String(spec.ssh))
  }
  if (!isValidPort(spec.localPort)) {
    throw new Error('ssh localPort 要是 1-65535 的整数：' + spec.localPort)
  }
  if (!isValidPort(spec.remotePort)) {
    throw new Error('ssh remotePort 要是 1-65535 的整数：' + spec.remotePort)
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive finite number: ' + timeoutMs)
  }
  if (!Number.isFinite(killGraceMs) || killGraceMs < 0) {
    throw new RangeError('killGraceMs must be non-negative: ' + killGraceMs)
  }

  const args = [
    '-N',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=30',
    '-L', spec.localPort + ':127.0.0.1:' + spec.remotePort,
    '--',
    spec.ssh,
  ]

  let child = null
  let stderr = ''
  let exited = false
  let stopped = false
  let abortedBySignal = false
  let killTimer = null
  let spawnFailure = null
  let cancelWait = null
  let resolveClosed = null
  const closed = new Promise(resolve => { resolveClosed = resolve })
  const settleClosed = () => {
    resolveClosed?.()
    resolveClosed = null
  }

  const stop = () => {
    if (stopped) return
    stopped = true
    cancelWait?.()
    if (killTimer) {
      clearTimeout(killTimer)
      killTimer = null
    }
    if (child && !exited) {
      try { child.kill('SIGTERM') } catch {}
      killTimer = setTimeout(() => {
        killTimer = null
        if (!exited) {
          try { child.kill('SIGKILL') } catch {}
        }
      }, killGraceMs)
      killTimer.unref?.()
    }
    if (!child || exited) settleClosed()
  }

  const onStartupAbort = () => {
    abortedBySignal = true
    stop()
  }
  if (signal) {
    if (signal.aborted) onStartupAbort()
    else signal.addEventListener('abort', onStartupAbort, { once: true })
  }

  const ready = (async () => {
    try {
      if (abortedBySignal || signal?.aborted) {
        throw makeAbortError(signal?.reason)
      }
      const occupied = await portInUseImpl(spec.localPort)
      if (abortedBySignal || signal?.aborted) {
        throw makeAbortError(signal?.reason)
      }
      if (occupied) {
        throw new Error('本地端口 ' + spec.localPort + ' 已被占用：在 config 里给这个 host 换一个 ssh_local_port')
      }
      if (stopped) {
        throw new Error('tunnel stopped before start')
      }
      child = spawnImpl('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
      child.stderr?.setEncoding?.('utf8')
      child.stderr?.on?.('data', chunk => {
        stderr += chunk
        if (stderr.length > 4000) stderr = stderr.slice(-4000)
      })
      child.on?.('error', error => {
        if (error?.code === 'ENOENT') spawnFailure = '本机找不到 ssh 命令：装 OpenSSH 客户端，或用 --host 直连不需要隧道的 Host'
        else if (error?.code === 'EACCES') spawnFailure = 'ssh 没有执行权限'
        else spawnFailure = 'cannot start ssh: ' + (error?.message ?? error)
        settleClosed()
        cancelWait?.()
      })
      child.on?.('exit', code => {
        exited = true
        if (killTimer) {
          clearTimeout(killTimer)
          killTimer = null
        }
        settleClosed()
        if (!spawnFailure) {
          const detail = stderr.trim().slice(0, 200) || 'no stderr'
          if (code === 255) spawnFailure = 'ssh 连接失败（主机不可达 / 认证失败 / 端口不通）：' + detail
          else spawnFailure = 'ssh exited (' + code + '): ' + detail
        }
        cancelWait?.()
      })
      // A live ssh process proves nothing; the forwarded port answering does.
      try {
        await waitForPortImpl(
          spec.localPort,
          timeoutMs,
          () => (abortedBySignal || signal?.aborted)
            ? makeAbortError(signal?.reason)
            : (spawnFailure || (stopped ? 'tunnel stopped' : null)),
          fn => { cancelWait = fn },
        )
      } catch (error) {
        stop()
        if (abortedBySignal || signal?.aborted) throw makeAbortError(signal?.reason)
        throw error
      }
    } finally {
      // Startup signal only governs establishing the tunnel; once ready resolves,
      // an expiring connect timeout must not tear down the live SSH tunnel.
      signal?.removeEventListener('abort', onStartupAbort)
    }
  })()

  const handle = {
    ready,
    closed,
    describe() {
      return 'ssh -N -L ' + spec.localPort + ':127.0.0.1:' + spec.remotePort + ' -- ' + spec.ssh
    },
    stop,
    get stderr() { return stderr },
  }
  openTunnels.add(handle)
  closed.then(() => { openTunnels.delete(handle) })
  return handle
}
