import test from 'node:test'
import assert from 'node:assert/strict'
import { COMMANDS, completionFor, applyCompletion } from '../src/ui/commands.mjs'
import { CATEGORIES, LEVELS } from '../src/ui/detail.mjs'

const texts = list => list.map(item => item.text)

test('a non-slash input completes to nothing', () => {
  assert.deepEqual(completionFor('hello'), [])
  assert.deepEqual(completionFor(''), [])
})

test('a bare slash lists every command', () => {
  assert.equal(completionFor('/').length, COMMANDS.length)
})

test('a prefix narrows the command list', () => {
  assert.deepEqual(texts(completionFor('/det')), ['/details'])
  assert.deepEqual(texts(completionFor('/s')), ['/steer', '/sessions'])
})

test('an unknown prefix completes to nothing', () => {
  assert.deepEqual(completionFor('/zzz'), [])
})

test('every command has a description', () => {
  for (const command of COMMANDS) {
    assert.ok(command.name.startsWith('/'), command.name)
    assert.ok(command.description.length > 0, command.name + ' has no description')
  }
})

test('/details with a trailing space lists the six categories', () => {
  assert.deepEqual(texts(completionFor('/details ')), CATEGORIES)
})

test('/details with a prefix narrows the categories', () => {
  assert.deepEqual(texts(completionFor('/details tool')), ['toolCall', 'toolResult'])
})

test('/details <category> lists that category levels', () => {
  const out = texts(completionFor('/details toolResult '))
  assert.deepEqual(out, LEVELS.toolResult)
})

test('/details <category> <prefix> narrows the levels', () => {
  assert.deepEqual(texts(completionFor('/details toolResult co')), ['collapsed'])
})

test('a completion carries a replace string that applyCompletion returns', () => {
  const [first] = completionFor('/det')
  assert.equal(applyCompletion('/det', first), '/details ')
})

test('a level completion replaces the whole line', () => {
  const [level] = completionFor('/details toolResult ')
  assert.equal(applyCompletion('/details toolResult ', level), '/details toolResult collapsed')
})
