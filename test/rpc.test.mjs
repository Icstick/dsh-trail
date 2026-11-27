// A Host that accepts the request and then never answers used to leave the
// composer waiting forever. Every call now has a deadline.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRpc } from '../src/connect/rpc.mjs'

test('a Host that never answers times out instead of hanging', async () => {
  const server = http.createServer(() => { /* deliberately never responds */ })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const rpc = createRpc({ base: 'http://127.0.0.1:' + port, cookie: 'dsh=x', timeoutMs: 80 })
    await assert.rejects(() => rpc('session/list', { _request: {} }), /80ms 内没有回应/)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})
