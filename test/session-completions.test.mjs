import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCompletions, trailingFileToken } from '../src/ui/session-completions.mjs'

const withTempDir = fn => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trail-comp-'))
  try { return fn(dir) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

const ui = () => ({ input: '', completions: [], completionIndex: 0, completionsKind: 'command' })

test('a slash prefix lists commands', () => {
  const state = ui()
  const completions = createCompletions(state)
  state.input = '/det'
  completions.refresh()
  assert.equal(state.completionsKind, 'command')
  assert.equal(state.completions[0].text, '/details')
})

test('an at-sign switches to file completion', () => withTempDir(dir => {
  fs.writeFileSync(path.join(dir, 'alpha.txt'), '')
  fs.mkdirSync(path.join(dir, 'beta'))
  const state = ui()
  const completions = createCompletions(state)
  state.input = '@' + dir + path.sep
  completions.refresh()
  assert.equal(state.completionsKind, 'file')
  const names = state.completions.map(item => item.text)
  assert.ok(names.includes('alpha.txt'), names.join(','))
  assert.ok(names.includes('beta' + path.sep) || names.includes('beta/'), names.join(','))
}))

test('file completion marks directories with a trailing slash', () => withTempDir(dir => {
  fs.mkdirSync(path.join(dir, 'sub'))
  const state = ui()
  const completions = createCompletions(state)
  state.input = '@' + dir + path.sep + 'su'
  completions.refresh()
  assert.equal(state.completions[0].text, 'sub/')
  assert.equal(state.completions[0].description, '目录')
}))

test('file completion narrows by the typed stem', () => withTempDir(dir => {
  fs.writeFileSync(path.join(dir, 'one.txt'), '')
  fs.writeFileSync(path.join(dir, 'two.txt'), '')
  const state = ui()
  const completions = createCompletions(state)
  state.input = '@' + dir + path.sep + 'tw'
  completions.refresh()
  assert.deepEqual(state.completions.map(item => item.text), ['two.txt'])
}))

test('a directory that does not exist yields no completions, not a throw', () => {
  const state = ui()
  const completions = createCompletions(state)
  state.input = '@/definitely/not/here/'
  assert.doesNotThrow(() => completions.refresh())
  assert.deepEqual(state.completions, [])
})

test('the index resets when the list shrinks under it', () => {
  const state = ui()
  const completions = createCompletions(state)
  state.input = '/'
  completions.refresh()
  state.completionIndex = state.completions.length - 1
  state.input = '/det'
  completions.refresh()
  assert.equal(state.completionIndex, 0)
})

test('switching away from at-sign returns to command completion', () => withTempDir(dir => {
  const state = ui()
  const completions = createCompletions(state)
  state.input = '@' + dir + path.sep
  completions.refresh()
  assert.equal(state.completionsKind, 'file')
  state.input = '/'
  completions.refresh()
  assert.equal(state.completionsKind, 'command')
}))

test('an @ token in the middle of a sentence completes in place', () => withTempDir(dir => {
  fs.writeFileSync(path.join(dir, 'main.mjs'), '')
  const state = ui()
  const completions = createCompletions(state)
  state.input = '看一下 @' + dir + path.sep + 'ma'
  completions.refresh()
  assert.equal(state.completionsKind, 'file')
  assert.equal(state.completions[0].text, 'main.mjs')
  // The shown path may be tilde-collapsed when it lives under the home directory,
  // so assert the shape rather than one exact string.
  assert.ok(state.completions[0].replace.startsWith('看一下 @'), state.completions[0].replace)
  assert.ok(state.completions[0].replace.endsWith('main.mjs '), state.completions[0].replace)
}))

test('the token is the run of non-space text right after the last @', () => {
  assert.deepEqual(trailingFileToken('看一下 @sr'), { prefix: '看一下 ', raw: 'sr' })
  assert.deepEqual(trailingFileToken('@'), { prefix: '', raw: '' })
  assert.equal(trailingFileToken('no at sign here'), null)
  assert.equal(trailingFileToken('done @src/main.mjs then text'), null, 'the token has to be at the end')
})

test('an email address is not treated as a file token', () => {
  // The @ has to start a word: completing inside "akari@spacesteampunk" would be
  // surprising, and that shape is far more common than "@" glued to a word.
  assert.equal(trailingFileToken('发给 akari@spacesteampunk'), null)
  assert.deepEqual(trailingFileToken('发给 @spacesteampunk'), { prefix: '发给 ', raw: 'spacesteampunk' })
})
