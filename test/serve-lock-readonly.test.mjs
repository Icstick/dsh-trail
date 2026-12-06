// Asking "is serve running?" used to mean acquiring the lock and releasing it --
// which creates and deletes serve.lock. A serve starting in that same window can
// lose the file to the probe. The answer has to come from reading, not taking.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isServeLockHeld } from '../src/daemon/control.mjs'

const sandbox = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lock-probe-'))

test('isServeLockHeld reads a live lock without creating, rewriting or deleting it', () => {
  const dir = sandbox()
  try {
    const lockPath = path.join(dir, 'serve.lock')
    const payload = JSON.stringify({ pid: process.pid, token: 'test-token', at: Date.now() })
    fs.writeFileSync(lockPath, payload)
    const before = fs.statSync(lockPath, { bigint: true })
    const bytesBefore = fs.readFileSync(lockPath, 'utf8')

    assert.equal(isServeLockHeld(lockPath), true, 'a lock held by a live pid is held')

    const after = fs.statSync(lockPath, { bigint: true })
    assert.equal(fs.readFileSync(lockPath, 'utf8'), bytesBefore, 'the probe must not rewrite the lock')
    assert.equal(after.ino, before.ino, 'the probe must not replace the lock file')
    assert.equal(after.mtimeNs, before.mtimeNs, 'the probe must not touch the lock file')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('isServeLockHeld reports a missing lock and a stale one as not held', () => {
  const dir = sandbox()
  try {
    const lockPath = path.join(dir, 'serve.lock')
    assert.equal(isServeLockHeld(lockPath), false, 'no lock file means nothing is held')

    // A pid that cannot be alive: the file is left over from a crashed serve.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 2147483646, token: 'gone', at: Date.now() - 60000 }))
    assert.equal(isServeLockHeld(lockPath), false, 'a stale lock is not held')
    assert.equal(fs.existsSync(lockPath), true, 'a stale lock is left for acquire to reclaim, not deleted here')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
