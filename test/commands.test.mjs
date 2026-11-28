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

test('/details with a trailing space lists the nine categories', () => {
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

test('/details description reflects nine categories and all 9 categories have non-empty hints', () => {
  const detailsCmd = COMMANDS.find(c => c.name === '/details')
  assert.ok(detailsCmd.description.includes('九类'))
  assert.ok(!detailsCmd.description.includes('六类'))

  const items = completionFor('/details ')
  assert.equal(items.length, 9)
  for (const item of items) {
    assert.ok(item.description.length > 0, item.text + ' hint missing')
    assert.equal(item.replace, '/details ' + item.text + ' ')
  }
})

test('/details completes system, job, and approval prefixes and levels', () => {
  const [sysItem] = completionFor('/details sys')
  assert.equal(sysItem.text, 'system')
  assert.equal(applyCompletion('/details sys', sysItem), '/details system ')

  assert.deepEqual(texts(completionFor('/details a')), ['attachment', 'approval'])
  assert.deepEqual(texts(completionFor('/details ap')), ['approval'])
  assert.deepEqual(texts(completionFor('/details j')), ['job'])

  assert.deepEqual(texts(completionFor('/details system ')), ['hidden', 'collapsed', 'full'])
  const [sysCollapsed] = completionFor('/details system co')
  assert.equal(sysCollapsed.text, 'collapsed')
  assert.equal(applyCompletion('/details system co', sysCollapsed), '/details system collapsed')

  assert.deepEqual(texts(completionFor('/details job ')), ['hidden', 'line', 'full'])
  assert.deepEqual(texts(completionFor('/details approval ')), ['hidden', 'line', 'full'])
  assert.deepEqual(texts(completionFor('/details approval f')), ['full'])
})

test('/details handles unknown, prototype-name, and extra-arg inputs safely', () => {
  assert.deepEqual(completionFor('/details unknown '), [])
  assert.deepEqual(completionFor('/details constructor '), [])
  assert.deepEqual(completionFor('/details toString '), [])
  assert.deepEqual(completionFor('/details system full extra'), [])
})
