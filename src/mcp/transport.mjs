// Zero-dependency newline-delimited JSON-RPC 2.0 stdio transport for MCP.
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isValidIdValue(id) {
  return id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id))
}

function makeTaggedError(message, code, extra = {}) {
  const err = new Error(message)
  err.code = code
  return Object.assign(err, extra)
}

function makeAbortError(reason) {
  if (reason instanceof Error) return reason
  const err = new Error(typeof reason === 'string' && reason ? reason : 'Operation aborted')
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  return err
}

export function createStdioTransport({
  input = process.stdin,
  output = process.stdout,
  onMessage,
  onError,
  onClose,
  log,
  eofGraceMs = 250,
} = {}) {
  let buffer = ''
  let closed = false
  let inputEnded = false
  let nextServerId = 0
  let eofDrainPromise = null
  let eofTimer = null
  let cancelEofTimer = null
  const decoder = new StringDecoder('utf8')
  const graceMs = Number.isFinite(eofGraceMs) && eofGraceMs >= 0 ? eofGraceMs : 250

  const pendingServerRequests = new Map()
  const inFlightIncoming = new Set()

  const send = frame => {
    if (closed || !output || !output.writable || output.writableEnded || output.destroyed) {
      return false
    }
    try {
      const serialized = JSON.stringify(frame) + '\n'
      output.write(serialized)
      return true
    } catch (err) {
      onError?.(err)
      return false
    }
  }

  const sendError = (id, code, message, data) => {
    const error = data === undefined ? { code, message } : { code, message, data }
    return send({ jsonrpc: '2.0', id, error })
  }

  const rejectAllPendingServerRequests = reason => {
    for (const [id, entry] of pendingServerRequests.entries()) {
      pendingServerRequests.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener('abort', entry.onAbort)
      }
      entry.reject(reason)
    }
  }

  const dispatchIncoming = async (msg, isRequest) => {
    let settled
    const task = (async () => {
      if (typeof onMessage !== 'function') {
        if (isRequest) {
          sendError(msg.id, -32601, 'Method not found')
        }
        return
      }
      try {
        const outcome = await onMessage(msg, { isRequest })
        if (!isRequest) return
        if (outcome && Object.hasOwn(outcome, 'error') && outcome.error !== undefined) {
          send({ jsonrpc: '2.0', id: msg.id, error: outcome.error })
        } else {
          send({ jsonrpc: '2.0', id: msg.id, result: outcome?.result ?? {} })
        }
      } catch (err) {
        if (!isRequest) {
          log?.('MCP notification error (' + msg.method + '): ' + (err?.message ?? String(err)))
          return
        }
        const code = Number.isInteger(err?.rpcCode)
          ? err.rpcCode
          : (Number.isInteger(err?.code) ? err.code : -32603)
        sendError(msg.id, code, String(err?.message ?? err))
      }
    })()

    inFlightIncoming.add(task)
    settled = task.finally(() => {
      inFlightIncoming.delete(task)
    })
    return settled
  }

  const handleLine = rawLine => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (!line.trim()) return

    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      sendError(null, -32700, 'Parse error')
      return
    }

    if (!isPlainObject(msg) || msg.jsonrpc !== '2.0') {
      const id = isPlainObject(msg) && isValidIdValue(msg.id) ? msg.id : null
      sendError(id, -32600, 'Invalid Request')
      return
    }

    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined
    const hasResultOrError = Object.hasOwn(msg, 'result') || Object.hasOwn(msg, 'error')

    // Handle response to an outgoing server->client request (e.g. elicitation/create)
    if (hasId && msg.id !== null && hasResultOrError && typeof msg.method !== 'string') {
      const entry = pendingServerRequests.get(msg.id)
      if (!entry) return
      pendingServerRequests.delete(msg.id)
      if (entry.timer) clearTimeout(entry.timer)
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener('abort', entry.onAbort)
      }
      if (Object.hasOwn(msg, 'error') && msg.error !== undefined) {
        const rpcErr = isPlainObject(msg.error) ? msg.error : { code: -32603, message: String(msg.error) }
        const err = new Error(String(rpcErr.message ?? 'Client RPC error'))
        err.code = rpcErr.code ?? -32603
        err.data = rpcErr.data
        err.rpcError = rpcErr
        entry.reject(err)
      } else {
        entry.resolve(msg.result)
      }
      return
    }

    if (hasId && !isValidIdValue(msg.id)) {
      sendError(null, -32600, 'Invalid Request')
      return
    }

    if (typeof msg.method !== 'string' || msg.method.length === 0) {
      if (hasId) {
        sendError(msg.id, -32600, 'Invalid Request')
      }
      return
    }

    if (msg.params !== undefined && !isPlainObject(msg.params) && !Array.isArray(msg.params)) {
      if (hasId) {
        sendError(msg.id, -32602, 'Invalid params')
      }
      return
    }

    void dispatchIncoming(msg, hasId)
  }

  const sendRequest = (method, params, { timeoutMs = 30_000, signal, timeoutCode = 'ERR_REQUEST_TIMEOUT' } = {}) => {
    if (closed || inputEnded) {
      return Promise.reject(makeTaggedError('MCP transport is closed', 'ERR_TRANSPORT_CLOSED'))
    }
    if (signal?.aborted) {
      return Promise.reject(makeAbortError(signal.reason))
    }

    const id = 'srv-' + (++nextServerId)
    return new Promise((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        timer: null,
        signal,
        onAbort: null,
      }

      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!pendingServerRequests.has(id)) return
          pendingServerRequests.delete(id)
          if (signal && entry.onAbort) signal.removeEventListener('abort', entry.onAbort)
          reject(makeTaggedError(
            `Server request "${method}" timed out after ${timeoutMs}ms`,
            timeoutCode,
          ))
        }, timeoutMs)
        // Not unref'd: the caller is awaiting this promise, and a pending promise
        // is not a handle. With nothing else ref'd, an unref'd timer lets the
        // process exit before the timeout fires.
      }

      if (signal) {
        entry.onAbort = () => {
          if (!pendingServerRequests.has(id)) return
          pendingServerRequests.delete(id)
          if (entry.timer) clearTimeout(entry.timer)
          reject(makeAbortError(signal.reason))
        }
        signal.addEventListener('abort', entry.onAbort, { once: true })
      }

      pendingServerRequests.set(id, entry)

      const ok = send({
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      })
      if (!ok) {
        if (pendingServerRequests.has(id)) {
          pendingServerRequests.delete(id)
          if (entry.timer) clearTimeout(entry.timer)
          if (signal && entry.onAbort) signal.removeEventListener('abort', entry.onAbort)
          reject(makeTaggedError('Failed to write MCP request to closed output', 'ERR_TRANSPORT_CLOSED'))
        }
      }
    })
  }

  const decodeChunk = chunk => {
    if (typeof chunk === 'string') return chunk
    if (Buffer.isBuffer(chunk)) return decoder.write(chunk)
    if (ArrayBuffer.isView(chunk)) {
      return decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
    }
    return String(chunk)
  }

  const processBufferLines = () => {
    let nl = buffer.indexOf('\n')
    while (nl !== -1) {
      const line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      handleLine(line)
      nl = buffer.indexOf('\n')
    }
  }

  const drainAndClose = (reason = 'eof') => {
    if (closed || eofDrainPromise) return eofDrainPromise ?? Promise.resolve()
    if (inFlightIncoming.size === 0 || graceMs === 0) {
      close(reason)
      return Promise.resolve()
    }
    const drainPromise = Promise.allSettled([...inFlightIncoming])
    const timeoutPromise = new Promise(resolve => {
      const finish = () => {
        if (eofTimer) {
          clearTimeout(eofTimer)
          eofTimer = null
        }
        cancelEofTimer = null
        resolve()
      }
      cancelEofTimer = finish
      eofTimer = setTimeout(finish, graceMs)
      eofTimer.unref?.()
    })
    eofDrainPromise = Promise.race([drainPromise, timeoutPromise]).then(() => {
      cancelEofTimer?.()
      if (!closed) {
        close(reason)
      }
    })
    return eofDrainPromise
  }

  const onInputData = chunk => {
    if (closed) return
    buffer += decodeChunk(chunk)
    processBufferLines()
  }

  const onInputEnd = () => {
    if (closed) return
    inputEnded = true
    const tailDecoded = decoder.end()
    if (tailDecoded) {
      buffer += tailDecoded
      processBufferLines()
    }
    if (buffer.trim()) {
      const tail = buffer
      buffer = ''
      handleLine(tail)
    } else {
      buffer = ''
    }
    rejectAllPendingServerRequests(
      makeTaggedError('MCP stdin reached EOF before server request completed', 'ERR_TRANSPORT_CLOSED'),
    )
    void drainAndClose('eof')
  }

  const onInputClose = () => {
    if (closed) return
    inputEnded = true
    buffer = ''
    rejectAllPendingServerRequests(
      makeTaggedError('MCP stdin closed before server request completed', 'ERR_TRANSPORT_CLOSED'),
    )
    void drainAndClose('eof')
  }

  const onInputError = err => {
    onError?.(err)
  }

  const onOutputError = err => {
    if (err?.code === 'EPIPE') {
      close('epipe')
      return
    }
    onError?.(err)
  }

  const close = (reason = 'close') => {
    if (closed) return
    closed = true
    inputEnded = true
    buffer = ''
    cancelEofTimer?.()
    if (input) {
      input.off?.('data', onInputData)
      input.off?.('end', onInputEnd)
      input.off?.('close', onInputClose)
      input.off?.('error', onInputError)
    }
    if (output) {
      output.off?.('error', onOutputError)
    }
    rejectAllPendingServerRequests(
      makeTaggedError('MCP transport closed (' + reason + ')', 'ERR_TRANSPORT_CLOSED'),
    )
    onClose?.(reason)
  }

  if (input) {
    input.setEncoding?.('utf8')
    input.on?.('data', onInputData)
    input.on?.('end', onInputEnd)
    input.on?.('close', onInputClose)
    input.on?.('error', onInputError)
    if (input.readableEnded) {
      queueMicrotask(onInputEnd)
    }
  }
  if (output) {
    output.on?.('error', onOutputError)
  }

  return {
    send,
    sendRequest,
    close,
    get closed() { return closed },
  }
}
