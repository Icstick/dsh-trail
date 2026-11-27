// Unary Remote RPC over node:http. Host stays a real header so an SSH tunnel
// to a peer's loopback works without rewriting the request.
import http from 'node:http'
import { randomUUID } from 'node:crypto'

export function createRpc({ base, cookie, authority: claimed }) {
  const url = new URL(base)
  // Behind a tunnel the Host sees the peer's authority; origin and Host must both say so.
  const authority = claimed ?? url.host
  return function call(method, args, signal) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        type: 'client-request', rpcId: randomUUID(), method, payload: { args },
      })
      const request = http.request({
        host: url.hostname,
        port: Number(url.port || 80),
        path: '/api/' + method,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          host: authority,
          cookie,
          origin: 'http://' + authority,
        },
        signal,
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
      request.on('error', reject)
      request.end(body)
    })
  }
}
