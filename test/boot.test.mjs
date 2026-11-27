// Profile and port validation for --boot. Spawning a Host is the one place this
// client starts a process, so the two inputs that reach the command line are
// checked before they get there.
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootHost } from '../src/connect/boot.mjs'

test('a profile name that could reach the shell is refused', () => {
  for (const bad of ['a b', 'x; rm -rf /', 'p|q', '', '../x']) {
    assert.throws(() => bootHost({ profile: bad }), /profile 名字/, JSON.stringify(bad))
  }
})

test('an out-of-range port is refused before anything is spawned', () => {
  for (const bad of ['0', '70000', 'abc', '28.5']) {
    assert.throws(() => bootHost({ profile: 'ok', port: bad }), /1-65535/, String(bad))
  }
})
