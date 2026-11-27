import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCompletions } from '../src/ui/session-completions.mjs'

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
