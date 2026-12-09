// MCP Server lifecycle, protocol dispatch, lazy Host connection, and shutdown handling.
import process from 'node:process'
import { createClient as defaultCreateClient } from '../api.mjs'
import { getVersion } from '../runtime.mjs'
import { authorizeWriteTool, isWriteTool } from './confirm.mjs'
import { TOOL_DEFINITIONS, getTool, toolErrorResult, validateToolArgs } from './tools.mjs'
import { createStdioTransport } from './transport.mjs'

export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
])

export const DEFAULT_PROTOCOL_VERSION = '2025-06-18'

const DISCONNECT_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ENOTCONN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ERR_TRANSPORT_CLOSED',
  'ERR_STREAM_CLOSED',
  'ERR_CLIENT_CLOSED',
  'ERR_SOCKET_CLOSED',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])

function isTransportDisconnectError(err) {
  if (!err || err.name === 'AbortError' || err.code === 'ABORT_ERR') return false
  const code = err.code ?? err.cause?.code
  if (typeof code === 'string' && DISCONNECT_ERROR_CODES.has(code)) return true
  const msg = String(err.message ?? '')
  return /ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|EHOSTUNREACH|socket hang up|WebSocket.*not open|transport.*closed|connection.*closed|client is closed|fetch failed/i.test(msg)
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function makeAbortError(reason) {
  if (reason instanceof Error) return reason
  const err = new Error(typeof reason === 'string' && reason ? reason : 'Operation aborted')
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  return err
}

function raceWithSignal(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(makeAbortError(signal.reason))
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      reject(makeAbortError(signal.reason))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      val => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(val)
      },
      err => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

export function createMcpServer({
  config = {},
  client,
  createClient = defaultCreateClient,
  input = process.stdin,
  output = process.stdout,
  log,
  doctorDeps,
  runDoctor,
  confirmWrite,
  elicitationTimeoutMs = 30_000,
  eofGraceMs,
  onClose,
} = {}) {
  let initialized = false
  let closed = false
  let closePromise = null
  let clientCapabilities = {}
  let clientInfo = null
  let activeClient = client ?? null
  let connected = false
  let connectPromise = null

  const inFlightRequests = new Map()

  const resetConnectionState = () => {
    connected = false
    connectPromise = null
    if (activeClient?.closed && !client) {
      activeClient = null
    }
  }

  const ensureConnectedClient = async signal => {
    if (signal?.aborted) {
      throw makeAbortError(signal.reason)
    }
    if (activeClient?.closed) {
      resetConnectionState()
    }
    if (!activeClient) {
      activeClient = createClient()
    }
    if (connected || typeof activeClient.connect !== 'function') {
      return activeClient
    }
    if (!connectPromise) {
      connectPromise = Promise.resolve()
        .then(() => activeClient.connect())
        .then(() => {
          connected = true
        })
        .catch(err => {
          resetConnectionState()
          throw err
        })
    }
    await raceWithSignal(connectPromise, signal)
    return activeClient
  }

  let transport = null

  const handleMessage = async (msg, { isRequest }) => {
    if (!isRequest) {
      if (msg.method === 'notifications/initialized') {
        return
      }
      if (msg.method === 'notifications/cancelled') {
        const targetId = msg.params?.requestId
        if (targetId !== undefined) {
          const ctrl = inFlightRequests.get(targetId)
          if (ctrl) {
            const reason = typeof msg.params?.reason === 'string' && msg.params.reason
              ? msg.params.reason
              : 'Request cancelled by client'
            const abortErr = new Error(reason)
            abortErr.name = 'AbortError'
            abortErr.code = 'ABORT_ERR'
            ctrl.abort(abortErr)
          }
        }
        return
      }
      return
    }

    if (msg.method === 'ping') {
      return { result: {} }
    }

    if (msg.method === 'initialize') {
      if (msg.params !== undefined && !isPlainObject(msg.params)) {
        return { error: { code: -32602, message: 'Invalid params: initialize expects an object' } }
      }
      const params = msg.params ?? {}
      if (params.protocolVersion !== undefined && typeof params.protocolVersion !== 'string') {
        return { error: { code: -32602, message: 'Invalid params: protocolVersion must be a string' } }
      }
      const requested = params.protocolVersion
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION
      clientCapabilities = isPlainObject(params.capabilities) ? params.capabilities : {}
      clientInfo = isPlainObject(params.clientInfo) ? params.clientInfo : null
      initialized = true
      return {
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'dsh-trail',
            version: getVersion(),
          },
        },
      }
    }

    if (!initialized) {
      return {
        error: { code: -32002, message: 'Server not initialized' },
      }
    }

    if (msg.method === 'tools/list') {
      if (msg.params !== undefined && !isPlainObject(msg.params)) {
        return { error: { code: -32602, message: 'Invalid params: tools/list expects an object' } }
      }
      return {
        result: {
          tools: TOOL_DEFINITIONS,
        },
      }
    }

    if (msg.method === 'tools/call') {
      if (!isPlainObject(msg.params) || typeof msg.params.name !== 'string' || !msg.params.name) {
        return {
          error: { code: -32602, message: 'Invalid params: tools/call requires a non-empty tool name' },
        }
      }
      if (msg.params.arguments !== undefined && !isPlainObject(msg.params.arguments)) {
        return {
          error: { code: -32602, message: 'Invalid params: tools/call arguments must be an object' },
        }
      }

      const toolName = msg.params.name
      const tool = getTool(toolName)
      if (!tool) {
        return {
          error: { code: -32602, message: 'Unknown tool: ' + toolName },
        }
      }

      const reqController = new AbortController()
      inFlightRequests.set(msg.id, reqController)
      try {
        const validatedArgs = validateToolArgs(toolName, msg.params.arguments ?? {})

        if (isWriteTool(toolName)) {
          const auth = await authorizeWriteTool({
            toolName,
            args: validatedArgs,
            mcpPermission: config?.mcpPermission ?? 'read-only',
            clientCapabilities,
            requestElicitation: (eParams, eOpts) => transport.sendRequest('elicitation/create', eParams, eOpts),
            confirmWrite,
            elicitationTimeoutMs,
            signal: reqController.signal,
          })
          if (!auth.allowed) {
            return {
              result: toolErrorResult(auth.message, auth.code, toolName, { summary: auth.summary }),
            }
          }
        }

        const connectedClient = tool.requiresConnection !== false
          ? await ensureConnectedClient(reqController.signal)
          : activeClient

        const result = await tool.execute(validatedArgs, {
          client: connectedClient,
          signal: reqController.signal,
          doctorDeps,
          runDoctor,
        })
        return { result }
      } catch (err) {
        if (isTransportDisconnectError(err)) {
          resetConnectionState()
        }
        return {
          result: toolErrorResult(
            err?.message ?? String(err),
            err?.code ?? 'ERR_TOOL_FAILED',
            toolName,
          ),
        }
      } finally {
        inFlightRequests.delete(msg.id)
      }
    }

    return {
      error: { code: -32601, message: 'Method not found: ' + msg.method },
    }
  }

  const close = () => {
    if (closePromise) return closePromise
    closed = true
    closePromise = (async () => {
      for (const ctrl of inFlightRequests.values()) {
        try {
          const err = new Error('MCP server closing')
          err.name = 'AbortError'
          err.code = 'ABORT_ERR'
          ctrl.abort(err)
        } catch {}
      }
      inFlightRequests.clear()
      transport?.close('server-close')
      try {
        await activeClient?.close?.()
      } catch {}
      onClose?.()
    })()
    return closePromise
  }

  transport = createStdioTransport({
    input,
    output,
    onMessage: handleMessage,
    onError: err => log?.('MCP transport error: ' + (err?.message ?? String(err))),
    onClose: () => {
      if (!closed) {
        void close()
      }
    },
    log,
    ...(eofGraceMs !== undefined ? { eofGraceMs } : {}),
  })

  return {
    close,
    get initialized() { return initialized },
    get closed() { return closed },
    get clientCapabilities() { return clientCapabilities },
    get clientInfo() { return clientInfo },
  }
}

export async function runMcpServer(options = {}) {
  let resolveDone
  const donePromise = new Promise(resolve => {
    resolveDone = resolve
  })

  let server
  const onSignal = () => {
    void server?.close().finally(() => resolveDone())
  }

  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)

  try {
    server = createMcpServer({
      ...options,
      onClose: () => {
        options.onClose?.()
        resolveDone()
      },
    })
    await donePromise
    await server.close()
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
}
