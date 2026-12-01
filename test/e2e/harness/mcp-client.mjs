// Subprocess stdio JSON-RPC 2.0 MCP client harness for dsh-trail E2E tests.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildIsolatedEnv, REPO_ROOT } from './tui-runner.mjs'

const DEFAULT_ENTRY = path.join(REPO_ROOT, 'src', 'main.mjs')

function resolvePresetResponse(preset, req) {
  switch (preset) {
    case 'approve':
      return { result: { action: 'accept', content: { approved: true } } }
    case 'reject':
    case 'decline':
      return { result: { action: 'decline' } }
    case 'cancel':
      return { result: { action: 'cancel' } }
    case 'unsupported':
      return { error: { code: -32601, message: `Unsupported server request: ${req.method}` } }
    case 'timeout':
      return { noReply: true }
    default:
      throw new RangeError(`Unknown serverRequest preset: ${preset}`)
  }
}

export async function spawnMcpClient(options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-mcp-'))
  const entry = options.entry ? path.resolve(REPO_ROOT, options.entry) : DEFAULT_ENTRY
  const commandArgs = options.commandArgs ?? ['mcp']
  const extraArgs = options.args ?? []
  const { env, configPath } = buildIsolatedEnv(tmpDir, options)

  const child = spawn(process.execPath, [entry, ...commandArgs, ...extraArgs], {
    cwd: options.cwd ?? REPO_ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  child.stdin?.on('error', () => {})

  let nextId = 1
  let stdoutBuf = ''
  let stderrText = ''
  let exited = false
  let exitInfo = null
  let closed = false

  const pending = new Map() // id -> { resolve, reject, timer }
  const notifications = []
  const serverRequests = []
  const nullIdErrors = []
  const stdoutViolations = []
  const exitWaiters = new Set()

  let serverRequestHandler = options.onServerRequest ?? 'unsupported'

  function writeFrame(frame) {
    if (closed || exited || !child.stdin.writable || child.stdin.destroyed) {
      throw new Error('Cannot write to closed MCP server stdin')
    }
    child.stdin.write(JSON.stringify(frame) + '\n')
  }

  function sendRaw(raw) {
    if (closed || exited || !child.stdin.writable || child.stdin.destroyed) {
      throw new Error('Cannot write to closed MCP server stdin')
    }
    child.stdin.write(String(raw))
  }

  async function handleIncomingServerRequest(msg) {
    serverRequests.push(msg)
    let outcome
    try {
      if (typeof serverRequestHandler === 'string') {
        outcome = resolvePresetResponse(serverRequestHandler, msg)
      } else if (typeof serverRequestHandler === 'function') {
        outcome = await serverRequestHandler(msg)
      } else {
        outcome = resolvePresetResponse('unsupported', msg)
      }
    } catch (err) {
      outcome = { error: { code: -32603, message: err?.message ?? String(err) } }
    }

    if (!outcome || outcome.noReply) return
    if (closed || exited || !child.stdin.writable) return

    if (typeof outcome === 'object' && 'error' in outcome && outcome.error !== undefined) {
      writeFrame({ jsonrpc: '2.0', id: msg.id, error: outcome.error })
    } else if (typeof outcome === 'object' && 'result' in outcome) {
      writeFrame({ jsonrpc: '2.0', id: msg.id, result: outcome.result })
    } else {
      writeFrame({ jsonrpc: '2.0', id: msg.id, result: outcome })
    }
  }

  function processLine(rawLine) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '') return

    let obj
    try {
      obj = JSON.parse(line)
    } catch (err) {
      stdoutViolations.push({ raw: line, reason: `invalid_json: ${err.message}` })
      return
    }

    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.jsonrpc !== '2.0') {
      stdoutViolations.push({ raw: line, reason: 'not_jsonrpc_2_0' })
      return
    }

    const hasId = Object.prototype.hasOwnProperty.call(obj, 'id') && obj.id !== null && obj.id !== undefined
    const hasResultOrError = Object.prototype.hasOwnProperty.call(obj, 'result')
      || Object.prototype.hasOwnProperty.call(obj, 'error')

    if (hasId && hasResultOrError) {
      const entryReq = pending.get(obj.id)
      if (!entryReq) return
      pending.delete(obj.id)
      clearTimeout(entryReq.timer)
      if ('error' in obj && obj.error !== undefined) {
        entryReq.reject(Object.assign(
          new Error(`MCP error ${obj.error.code ?? ''}: ${obj.error.message ?? 'unknown error'}`.trim()),
          { code: obj.error.code, data: obj.error.data, rpcError: obj.error, rawResponse: obj },
        ))
      } else {
        entryReq.resolve(obj)
      }
      return
    }

    if (
      Object.prototype.hasOwnProperty.call(obj, 'id')
      && obj.id === null
      && Object.prototype.hasOwnProperty.call(obj, 'error')
      && obj.error !== null
      && typeof obj.error === 'object'
    ) {
      nullIdErrors.push(obj)
      return
    }

    if (hasId && typeof obj.method === 'string') {
      void handleIncomingServerRequest(obj)
      return
    }

    if (typeof obj.method === 'string') {
      notifications.push(obj)
      return
    }

    stdoutViolations.push({ raw: line, reason: 'unrecognized_jsonrpc_frame' })
  }

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')

  child.stdout.on('data', chunk => {
    stdoutBuf += chunk
    let nl = stdoutBuf.indexOf('\n')
    while (nl !== -1) {
      const line = stdoutBuf.slice(0, nl)
      stdoutBuf = stdoutBuf.slice(nl + 1)
      processLine(line)
      nl = stdoutBuf.indexOf('\n')
    }
  })

  child.stdout.on('end', () => {
    if (stdoutBuf.length > 0) {
      processLine(stdoutBuf)
      stdoutBuf = ''
    }
  })

  child.stderr.on('data', chunk => {
    stderrText += chunk
  })

  child.on('error', err => {
    for (const [id, item] of pending) {
      pending.delete(id)
      clearTimeout(item.timer)
      item.reject(err)
    }
  })

  child.on('close', (code, signal) => {
    exited = true
    exitInfo = { code, signal }
    for (const [id, item] of pending) {
      pending.delete(id)
      clearTimeout(item.timer)
      item.reject(new Error(`MCP server exited (code=${code}, signal=${signal}) before replying to request #${id}\nStderr:\n${stderrText}`))
    }
    for (const resolve of exitWaiters) resolve(exitInfo)
    exitWaiters.clear()
  })

  function requestRaw(method, params, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 10_000
    const id = opts.id ?? nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`MCP request '${method}' (#${id}) timed out after ${timeoutMs}ms\nStderr:\n${stderrText}`))
      }, timeoutMs)
      timer.unref?.()
      pending.set(id, { resolve, reject, timer })
      try {
        const payload = { jsonrpc: '2.0', id, method }
        if (params !== undefined) payload.params = params
        writeFrame(payload)
      } catch (err) {
        pending.delete(id)
        clearTimeout(timer)
        reject(err)
      }
    })
  }

  async function request(method, params, opts = {}) {
    const response = await requestRaw(method, params, opts)
    return response.result
  }

  function notify(method, params) {
    const payload = { jsonrpc: '2.0', method }
    if (params !== undefined) payload.params = params
    writeFrame(payload)
  }

  function onServerRequest(handlerOrPreset) {
    serverRequestHandler = handlerOrPreset
  }

  async function waitForExit(timeoutMs = 5000) {
    if (exited) return exitInfo
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        exitWaiters.delete(onExit)
        reject(new Error(`MCP server did not exit within ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()
      const onExit = info => {
        clearTimeout(timer)
        resolve(info)
      }
      exitWaiters.add(onExit)
    })
  }

  async function close() {
    if (closed) return exitInfo
    closed = true
    for (const [id, item] of pending) {
      pending.delete(id)
      clearTimeout(item.timer)
      item.reject(new Error(`MCP client closed before reply to #${id}`))
    }
    try {
      if (!exited && child.stdin.writable) child.stdin.end()
    } catch {}
    if (!exited) {
      try {
        await waitForExit(1500)
      } catch {
        try { child.kill('SIGKILL') } catch {}
        await waitForExit(2000).catch(() => {})
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
    return exitInfo
  }

  return {
    pid: child.pid,
    tmpDir,
    configPath,
    request,
    requestRaw,
    notify,
    sendRaw,
    onServerRequest,
    getNotifications: () => [...notifications],
    getServerRequests: () => [...serverRequests],
    getNullIdErrors: () => [...nullIdErrors],
    getStdoutViolations: () => [...stdoutViolations],
    getStderr: () => stderrText,
    waitForExit,
    close,
  }
}
