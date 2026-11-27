// The pid file is how a terminal-less process is found again. Getting this wrong
// means either losing the daemon or killing a stranger whose pid got reused.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pidFile, readPid, writePid, clearPid, looksLikeServe, describeProcess } from '../src/daemon/service.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trail-serve-pid-'))

test('a pid record round-trips', () => {
  const file = pidFile(tmp())
  writePid(file, { pid: 4321, at: 100, sessions: ['session-a'] })
  assert.deepEqual(readPid(file), { pid: 4321, at: 100, sessions: ['session-a'] })
})

test('a bare number from an older version still reads', () => {
  const file = pidFile(tmp())
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '9876\n')
  assert.deepEqual(readPid(file), { pid: 9876, sessions: [] })
})

test('a missing or garbled pid file reads as nothing', () => {
  const dir = tmp()
  assert.equal(readPid(pidFile(dir)), null)
  const file = pidFile(dir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'not a pid')
  assert.equal(readPid(file), null)
})

test('clearing twice is not an error', () => {
  const dir = tmp()
  const file = pidFile(dir)
  writePid(file, { pid: 1, sessions: [] })
  clearPid(file)
  clearPid(file)
  assert.equal(readPid(file), null)
})

test('only a node process counts as ours', () => {
  const onWindows = { platform: 'win32', run: () => '"node.exe","1234","Console","1","100,000 K"' }
  assert.equal(looksLikeServe(1234, onWindows), true)
  const stranger = { platform: 'win32', run: () => '"explorer.exe","1234","Console","1","100,000 K"' }
  assert.equal(looksLikeServe(1234, stranger), false)
})

test('a pid that the OS no longer has is not ours', () => {
  assert.equal(looksLikeServe(999999, { platform: 'win32', run: () => '"No tasks are running which match the specified criteria."' }), false)
  assert.equal(looksLikeServe(999999, { platform: 'linux', run: () => '' }), false)
})

test('describeProcess returns nothing when the lookup throws', () => {
  assert.equal(describeProcess(1, { platform: 'win32', run: () => { throw new Error('nope') } }), '')
})
test('a command line with serve in it is ours, another dsh-trail verb is not', () => {
  const linux = text => ({ platform: 'linux', run: () => text })
  const serve = '/usr/bin/node /home/ubuntu/dsh-trail/src/main.mjs serve --session abc'
  assert.equal(looksLikeServe(1234, linux(serve)), true)
  const list = '/usr/bin/node /home/ubuntu/dsh-trail/src/main.mjs list'
  assert.equal(looksLikeServe(1234, linux(list)), false)
})
