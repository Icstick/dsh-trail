// Defensive ssh argument, port validation, pre-spawn port check, and child
// cleanup tests for tunnel.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { EventEmitter } from 'node:events'
import { createTunnel } from '../src/connect/tunnel.mjs'

function fakeChild() {
  const child = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stderr.setEncoding = () => {}
  child.kills = []
  child.kill = signal => {
    child.kills.push(signal ?? 'SIGTERM')
  }
  return child
}

test('UT-SEC-01: createTunnel rejects invalid ssh hostnames and invalid ports before spawning', () => {
  for (const badSsh of ['-oBatchMode=yes', '-v', 'host name', 'host\nline', 'host\t', '', 'a'.repeat(257), null, 123]) {
    let spawned = false
    assert.throws(
      () => createTunnel({ ssh: badSsh, localPort: 13080, remotePort: 3080 }, { spawnImpl: () => { spawned = true } }),
      /ssh/,
      JSON.stringify(badSsh),
    )
    assert.equal(spawned, false)
  }

  for (const badPort of [0, -1, 65536, 1.5, NaN, '13080', undefined]) {
    assert.throws(() => createTunnel({ ssh: 'box', localPort: badPort, remotePort: 3080 }))
    assert.throws(() => createTunnel({ ssh: 'box', localPort: 13080, remotePort: badPort }))
  }
})

test('UT-SEC-01: createTunnel inserts -- before ssh host and verifies port before spawn', async () => {
  let spawnedArgs = null
  const tunnel = createTunnel(
    { ssh: 'my-box', localPort: 13080, remotePort: 3080 },
    {
      portInUseImpl: async () => false,
      spawnImpl: (_cmd, args) => {
        spawnedArgs = args
        return fakeChild()
      },
      waitForPortImpl: async () => {},
    },
  )
  await tunnel.ready
  const dashDashIdx = spawnedArgs.indexOf('--')
  assert.ok(dashDashIdx >= 0)
  assert.equal(spawnedArgs[dashDashIdx + 1], 'my-box')
  assert.match(tunnel.describe(), /-- my-box$/)
})

test('UT-SEC-01: createTunnel rejects occupied localPort without spawning ssh', async () => {
  const blocker = net.createServer()
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
  const { port } = blocker.address()
  let spawned = false
  try {
    const tunnel = createTunnel(
      { ssh: 'my-box', localPort: port, remotePort: 3080 },
      { spawnImpl: () => { spawned = true; return fakeChild() } },
    )
    await assert.rejects(() => tunnel.ready, /已被占用/)
    assert.equal(spawned, false)
  } finally {
    await new Promise(resolve => blocker.close(resolve))
  }
})

test('UT-SEC-01: createTunnel cleans up child on waitForPort failure with SIGTERM then SIGKILL', async () => {
  const child = fakeChild()
  const tunnel = createTunnel(
    { ssh: 'my-box', localPort: 13080, remotePort: 3080 },
    {
      portInUseImpl: async () => false,
      spawnImpl: () => child,
      waitForPortImpl: async () => { throw new Error('tunnel did not open 127.0.0.1:13080 in time') },
      killGraceMs: 30,
    },
  )
  await assert.rejects(() => tunnel.ready, /did not open/)
  assert.deepEqual(child.kills, ['SIGTERM'])
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL'])
})

test('UT-SEC-01: createTunnel fails fast on early ssh exit and cancels spawn if stopped before port check finishes', async () => {
  const child = fakeChild()
  const tunnel = createTunnel(
    { ssh: 'my-box', localPort: 13080, remotePort: 3080 },
    {
      portInUseImpl: async () => false,
      spawnImpl: () => {
        setTimeout(() => {
          child.stderr.emit('data', 'Permission denied')
          child.emit('exit', 255)
        }, 15)
        return child
      },
      timeoutMs: 1000,
    },
  )
  await assert.rejects(() => tunnel.ready, /ssh 连接失败/)

  let resolvePortCheck
  let spawnedAfterStop = false
  const tunnel2 = createTunnel(
    { ssh: 'my-box', localPort: 13080, remotePort: 3080 },
    {
      portInUseImpl: () => new Promise(resolve => { resolvePortCheck = resolve }),
      spawnImpl: () => { spawnedAfterStop = true; return fakeChild() },
    },
  )
  tunnel2.stop()
  resolvePortCheck(false)
  await assert.rejects(() => tunnel2.ready, /stopped before start/)
  assert.equal(spawnedAfterStop, false)
})
