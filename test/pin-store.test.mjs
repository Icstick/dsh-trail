import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPinStore, MAX_PINS } from '../src/ui/pin-store.mjs'

test('createPinStore honors DSH_TRAIL_PINS, DSH_TRAIL_CONFIG, and storagePath: null isolation', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pin-env-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

  const explicitPins = path.join(dir, 'custom-pins.json')
  const configFile = path.join(dir, 'nested', 'config.toml')

  const s1 = createPinStore({ env: { DSH_TRAIL_PINS: explicitPins, DSH_TRAIL_CONFIG: configFile } })
  assert.equal(s1.storagePath, explicitPins)

  const s2 = createPinStore({ env: { DSH_TRAIL_CONFIG: configFile } })
  assert.equal(s2.storagePath, path.join(path.dirname(configFile), 'pins.json'))

  const mem = createPinStore({ storagePath: null, env: { DSH_TRAIL_PINS: explicitPins } })
  assert.equal(mem.storagePath, null)
  assert.equal(mem.pin('s1').ok, true)
  assert.equal(fs.existsSync(explicitPins), false, 'storagePath: null must perform zero disk I/O')
})

test('createPinStore enforces maxPins = 8, toggle/next/prev/clear, and corrupt JSON fallback', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pin-ops-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

  const storagePath = path.join(dir, 'pins.json')
  fs.writeFileSync(storagePath, '{corrupt json!!!', 'utf8')

  const store = createPinStore({ storagePath })
  assert.equal(MAX_PINS, 8)
  assert.deepEqual(store.list(), [], 'corrupt JSON falls back cleanly to []')

  // Non-array JSON fallback
  fs.writeFileSync(storagePath, '{"bad": true}', 'utf8')
  assert.deepEqual(createPinStore({ storagePath }).list(), [])

  // Empty next/prev returns null
  assert.equal(store.next('s1'), null)
  assert.equal(store.prev('s1'), null)

  // Pin up to maxPins = 8
  for (let i = 1; i <= 8; i += 1) {
    const r = store.pin(`s-${i}`)
    assert.equal(r.ok, true)
    assert.equal(r.pinned, true)
  }
  assert.equal(store.count, 8)
  const over = store.pin('s-9')
  assert.equal(over.ok, false)
  assert.equal(over.reason, 'limit')

  // Control characters in session id are stripped
  store.unpin('s-8')
  assert.equal(store.toggle('s-8\x1b[31m').pinned, true)
  assert.equal(store.has('s-8'), true)
  assert.equal(store.toggle('s-8').pinned, false)

  // next/prev wrap-around cycling
  assert.equal(store.next('s-1'), 's-2')
  assert.equal(store.next('s-7'), 's-1')
  assert.equal(store.next('unpinned'), 's-1')
  assert.equal(store.prev('s-1'), 's-7')
  assert.equal(store.prev('unpinned'), 's-7')

  // Reload from disk verifies persistence
  const reloaded = createPinStore({ storagePath })
  assert.deepEqual(reloaded.list(), ['s-1', 's-2', 's-3', 's-4', 's-5', 's-6', 's-7'])

  reloaded.clear()
  assert.equal(reloaded.count, 0)
  assert.deepEqual(createPinStore({ storagePath }).list(), [])
})

test('createPinStore performs atomic temp-file write with 0o600 mode', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pin-atomic-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const storagePath = path.join(dir, 'pins.json')

  const calls = []
  const spyFs = {
    readFileSync: (...a) => fs.readFileSync(...a),
    mkdirSync: (...a) => fs.mkdirSync(...a),
    writeFileSync(p, data, opts) {
      calls.push({ op: 'write', path: p, mode: opts?.mode })
      return fs.writeFileSync(p, data, opts)
    },
    renameSync(from, to) {
      calls.push({ op: 'rename', from, to })
      return fs.renameSync(from, to)
    },
    unlinkSync: p => fs.unlinkSync(p),
  }

  const store = createPinStore({ storagePath, fsImpl: spyFs })
  store.pin('session-a')

  assert.equal(calls.length, 2)
  assert.equal(calls[0].op, 'write')
  assert.notEqual(calls[0].path, storagePath)
  assert.equal(calls[0].mode, 0o600)
  assert.equal(calls[1].op, 'rename')
  assert.equal(calls[1].from, calls[0].path)
  assert.equal(calls[1].to, storagePath)
})
