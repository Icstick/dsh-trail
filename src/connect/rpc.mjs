// Unary Remote RPC over node:http. Host stays a real header so an SSH tunnel
// to a peer's loopback works without rewriting the request.
import http from 'node:http'
import https from 'node:https'
import { randomUUID } from 'node:crypto'

export function createRpc({ base, cookie, authority: claimed, timeoutMs = 15_000 }) {
  const url = new URL(base)
  const secure = url.protocol === 'https:'
  const client = secure ? https : http
  // Behind a tunnel the Host sees the peer's authority; origin and Host must both say so.
  const authority = claimed ?? url.host
  const originScheme = claimed ? 'http://' : url.protocol + '//'
  return function call(method, args, signal) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        type: 'client-request', rpcId: randomUUID(), method, payload: { args },
      })
      const request = client.request({
        host: url.hostname,
        port: Number(url.port || (secure ? 443 : 80)),
        path: '/api/' + method,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          host: authority,
          cookie,
          origin: originScheme + authority,
        },
        // A Host that stops answering must not freeze the composer; every call
        // gets a deadline unless the caller brought its own signal.
        signal: signal ?? AbortSignal.timeout(timeoutMs),
      }, response => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { text += chunk })
        response.on('end', () => {
          let envelope
          try { envelope = JSON.parse(text) } catch {
            reject(new Error(method + ': HTTP ' + response.statusCode + ' ' + text.slice(0, 200)))
            return
          }
          if (envelope.type !== 'server-response') {
            reject(new Error(method + ': unexpected envelope'))
            return
          }
          const result = envelope.result
          if (!result.ok) {
            const error = new Error(method + ': ' + result.error.code + ' — ' + result.error.message)
            error.code = result.error.code
            error.details = result.error.details
            reject(error)
            return
          }
          resolve(result.value)
        })
      })
      request.on('error', error => {
        if (error?.name === 'AbortError') reject(new Error(method + ': ' + timeoutMs + 'ms 内没有回应'))
        else reject(error)
      })
      request.end(body)
    })
  }
}
