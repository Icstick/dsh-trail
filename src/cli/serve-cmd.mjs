// CLI `serve` command runner, `--status`/`--stop` handlers, and Home daemon controls.
import crypto from 'node:crypto'
import net from 'node:net'
import process from 'node:process'
import { releaseTunnels } from '../connect/tunnel.mjs'
import {
  inspectServeStatus,
  isServeLockHeld,
  spawnDetachedServe,
  stopServeProcess,
} from '../daemon/control.mjs'
import { controlEndpointFor, queryControlServer, startControlServer } from '../daemon/ipc.mjs'
import { acquireServeLock, lockFile } from '../daemon/lock.mjs'
import { clearPid, looksLikeServe, pidFile, readPid, writePid } from '../daemon/pid.mjs'
import { serve } from '../daemon/serve.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { readArchivedSet } from '../session/workspaces.mjs'
import { buildSessionIndex } from '../ui/session-index.mjs'
import { cacheLines } from './cache.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('serveCmd', {
  noSuchSession: id => '没有这个会话：' + id,
  listSessionHint: '用 dsh-trail list 看现有会话。',
  hostUnreachable: base => '连不上 Host：' + base,
  serveNeedsTarget: 'serve 需要至少一个 --session <id>，或者 --recent <n>。',
  serveNoSessions: 'Host 没有可跟的会话。',
  recentSessions: (count, list) => '跟最近 ' + count + ' 个会话：' + list,
  serveAlreadyRunning: pid => '已经有一个 serve 在跑' + (pid ? '（pid ' + pid + '）' : '') + '。',
  serveAlreadyRunningBare: '已经有一个 serve 在跑。',
  serveControlHint: 'dsh-trail serve --status 看它，--stop 停下。',
  serveStarted: pid => 'serve 已在后台起来，pid ' + pid + '。',
  serveRunning: pid => 'serve 已在运行 (pid ' + pid + ')',
  serveStartedDetached: (pid, recent) => 'serve 已后台启动 (pid ' + pid + ' · 最近 ' + recent + ' 个会话)',
})

export async function runServeStatus(cacheRoot) {
  const res = await inspectServeStatus(cacheRoot)
  for (const line of res.lines) console.log(line)
}

export async function runServeStop(cacheRoot, { printError }) {
  const res = await stopServeProcess(cacheRoot)
  if (res.ok) {
    console.log(res.message)
    return
  }
  printError('dsh-trail: ' + res.message)
  process.exitCode = 1
}

// A port nothing is listening on, for handing to a detached child. Reserved and
// released rather than picked from the config, which names the port we hold.
function findFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.unref()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const chosen = probe.address()?.port
      probe.close(() => (chosen ? resolve(chosen) : reject(new Error('could not reserve a local port'))))
    })
  })
}

export function createDaemonActions({ cacheRoot, configPath, hostName, flag, conn }) {
  return {
    status: () => inspectServeStatus(cacheRoot),
    statusLines: async () => (await inspectServeStatus(cacheRoot)).lines,
    cacheLines: () => cacheLines({ root: cacheRoot }),
    start: async ({ recent = 5 } = {}) => {
      const current = await inspectServeStatus(cacheRoot)
      if (current.running) {
        throw new Error(LABELS.serveRunning(current.pid))
      }
      const entry = conn.hostEntry
      const entryName = entry?.name
      const namedEntry = typeof entryName === 'string'
        && entryName !== ''
        && !['default', 'probe', 'manual', 'boot'].includes(entryName)
      // Over an SSH tunnel our base is a loopback port this process owns. A child
      // told to follow it works only while we are alive; when we exit the ssh that
      // holds that port goes with us and the cache follows nothing. Give the child
      // the host name and a port we are not using, so it dials its own tunnel and
      // the two ssh processes stay independent.
      const tunnelled = Boolean(entry?.ssh && namedEntry)
      const hostForChild = tunnelled ? entryName : hostName
      const args = ['serve', '--recent', String(recent), '--cache-dir', cacheRoot]
      // The daemon is its own process: without the current --config / --host /
      // --cookie-file it would start on the defaults and follow another Host.
      args.push('--config', configPath)
      if (hostForChild !== undefined) args.push('--host', hostForChild)
      const cookieFile = flag('--cookie-file')
      if (cookieFile) args.push('--cookie-file', cookieFile)
      const extraEnv = {}
      if (tunnelled) {
        extraEnv.DSH_TRAIL_SSH_LOCAL_PORT = String(await findFreeLocalPort())
        // In the child this wins over --host and would name our dying port.
        extraEnv.DSH_TRAIL_BASE = ''
      } else {
        extraEnv.DSH_TRAIL_BASE = conn.base
      }
      const childPid = await spawnDetachedServe({
        argv: args,
        cacheRoot,
        extraEnv,
      })
      return LABELS.serveStartedDetached(childPid, recent)
    },
    stop: async () => {
      const res = await stopServeProcess(cacheRoot)
      if (!res.ok) throw new Error(res.message)
      return res.message
    },
  }
}

export async function runServe({
  ids,
  rawArgv,
  flag,
  hasFlag,
  cacheRoot,
  conn,
  setServeWarnSink,
  printError,
}) {
  const pid = pidFile(cacheRoot)
  const lockPath = lockFile(cacheRoot)
  const recent = Number(flag('--recent') ?? 0)
  if (ids.length === 0 && !(Number.isInteger(recent) && recent > 0)) {
    console.error('dsh-trail: ' + LABELS.serveNeedsTarget)
    console.error('  ' + LABELS.listSessionHint)
    process.exitCode = 1
    return
  }

  let listed = null
  try {
    listed = await conn.rpc('session/list', { _request: {} })
  } catch (error) {
    printError('dsh-trail: ' + LABELS.hostUnreachable(conn.base))
    printError('  ' + String(error?.message ?? error).slice(0, 120))
    process.exitCode = 1
    return
  }

  if (ids.length === 0) {
    // Same archived set as every other list: 'serve --recent' used to pick up
    // archived Sessions and then fail on them, or worse, follow them silently.
    const { archived } = await readArchivedSet({
      openStream: conn.openStream,
      BASE: conn.base,
      cookie: conn.cookie,
      authority: conn.authority,
    })
    // The default index view already leaves the subagent Sessions out.
    const top = buildSessionIndex(listed?.items ?? [], { archived }).entries
      .slice()
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, recent)
    ids = top.map(entry => entry.id)
    if (ids.length === 0) {
      printError('dsh-trail: ' + LABELS.serveNoSessions)
      process.exitCode = 1
      return
    }
    console.log(LABELS.recentSessions(ids.length, ids.map(id => String(id).replace(/^session-/, '').slice(0, 8)).join(' ')))
  }

  const known = new Set(
    buildSessionIndex(listed?.items ?? [], { includeSubagents: true }).entries.map(entry => entry.id),
  )
  const unknown = ids.filter(id => !known.has(id))
  if (unknown.length > 0) {
    printError('dsh-trail: ' + LABELS.noSuchSession(unknown.join(', ')))
    printError('  ' + LABELS.listSessionHint)
    process.exitCode = 1
    return
  }

  if (!process.env.DSH_TRAIL_SERVE_CHILD) {
    const existing = readPid(pid)
    let alreadyRunning = false
    if (existing?.endpoint && existing?.nonce) {
      try {
        const res = await queryControlServer({
          endpoint: existing.endpoint,
          nonce: existing.nonce,
          action: 'status',
          timeoutMs: 800,
        })
        if (res?.ok) alreadyRunning = true
      } catch {}
    }
    if (!alreadyRunning && existing && looksLikeServe(existing.pid)) {
      alreadyRunning = true
    }
    if (!alreadyRunning && isServeLockHeld(lockPath)) {
      alreadyRunning = true
    }
    if (alreadyRunning) {
      console.error('dsh-trail: ' + LABELS.serveAlreadyRunning(existing?.pid))
      console.error('  ' + LABELS.serveControlHint)
      process.exitCode = 1
      return
    }
  }

  if (hasFlag('--detach')) {
    // The child builds its own tunnel. If we keep ours while it starts, ssh still
    // holds ssh_local_port and the child's tunnel dies as occupied, so drop ours
    // and wait for the ssh process to actually go before spawning.
    conn.cleanup()
    await releaseTunnels()
    const childArgv = []
    for (let i = 0; i < rawArgv.length; i += 1) {
      const value = rawArgv[i]
      if (value === '--detach') continue
      if (value === '--session' || value === '--recent') { i += 1; continue }
      if (value.startsWith('--session=') || value.startsWith('--recent=')) continue
      childArgv.push(value)
    }
    // Hand over the session list we already resolved (--recent included) instead
    // of making the child ask the Host again through its own tunnel.
    for (const id of ids) childArgv.push('--session', id)
    const childPid = await spawnDetachedServe({ argv: childArgv, cacheRoot })
    console.log(LABELS.serveStarted(childPid))
    console.log('  ' + LABELS.serveControlHint)
    return
  }

  const endpoint = controlEndpointFor(cacheRoot)
  const nonce = crypto.randomBytes(16).toString('hex')
  let lock
  try {
    lock = acquireServeLock(lockPath, { endpoint })
  } catch (error) {
    if (error?.code === 'ELOCKED') {
      console.error('dsh-trail: ' + LABELS.serveAlreadyRunningBare)
      console.error('  ' + LABELS.serveControlHint)
      process.exitCode = 1
      return
    }
    throw error
  }

  const startedAt = Date.now()
  const controller = new AbortController()
  const stop = () => controller.abort()
  const onExitCleanup = () => {
    clearPid(pid, { pid: process.pid, nonce })
    lock.release()
  }

  let controlServer = null
  const logLine = line => process.stderr.write(stripTerminalControls('dsh-trail: ' + line, { preserveNewlines: true }) + '\n')
  try {
    controlServer = await startControlServer({
      endpoint,
      nonce,
      getStatus: () => ({ pid: process.pid, at: startedAt, sessions: ids, endpoint }),
      onStop: stop,
    })
    writePid(pid, { pid: process.pid, nonce, endpoint, at: startedAt, sessions: ids })
    process.on('exit', onExitCleanup)
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    setServeWarnSink(logLine)

    const maxMessages = Number(flag('--max-messages') ?? 50)
    const running = serve({
      sessions: ids,
      follow: options => conn.followSession(options),
      root: cacheRoot,
      maxMessages: Number.isFinite(maxMessages) && maxMessages > 0 ? maxMessages : 50,
      signal: controller.signal,
      log: logLine,
    })

    const abortPromise = new Promise(resolve => {
      if (controller.signal.aborted) resolve({ kind: 'abort' })
      else controller.signal.addEventListener('abort', () => resolve({ kind: 'abort' }), { once: true })
    })

    const outcome = await Promise.race([
      abortPromise,
      running.done.then(summary => ({ kind: 'done', summary })),
    ])
    running.stop()
    await Promise.race([running.done.catch(() => {}), new Promise(resolve => setTimeout(resolve, 150))])

    if (outcome.kind === 'done' && outcome.summary?.anyGaveUp) {
      process.exitCode = 1
    }
  } finally {
    setServeWarnSink(null)
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    process.off('exit', onExitCleanup)
    if (controlServer) {
      await controlServer.close().catch(() => {})
    }
    clearPid(pid, { pid: process.pid, nonce })
    lock.release()
  }
}
