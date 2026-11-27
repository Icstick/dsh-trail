import test from 'node:test'
import assert from 'node:assert/strict'
import { CATEGORIES, LEVELS, DEFAULTS, createDetails } from '../src/ui/detail.mjs'

test('every category has a default that is one of its levels', () => {
  for (const category of CATEGORIES) {
    assert.ok(LEVELS[category].includes(DEFAULTS[category]), category + ' default is not a level')
  }
})

test('values starts from the defaults', () => {
  const details = createDetails()
  assert.deepEqual(details.values, DEFAULTS)
})

test('overrides win over defaults', () => {
  const details = createDetails({ reasoning: 'full' })
  assert.equal(details.get('reasoning'), 'full')
  assert.equal(details.get('toolCall'), DEFAULTS.toolCall)
})

test('set accepts a valid level and reports null', () => {
  const details = createDetails()
  assert.equal(details.set('reasoning', 'hidden'), null)
  assert.equal(details.get('reasoning'), 'hidden')
})

test('set rejects an unknown category', () => {
  const details = createDetails()
  const error = details.set('nope', 'full')
  assert.match(error, /unknown category/)
  assert.equal(details.get('nope'), undefined)
})

test('set rejects a level the category does not have', () => {
  const details = createDetails()
  const error = details.set('reasoning', 'collapsed')
  assert.match(error, /reasoning expects/)
  assert.equal(details.get('reasoning'), DEFAULTS.reasoning)
})

test('values is a copy, so callers cannot mutate the store', () => {
  const details = createDetails()
  const snapshot = details.values
  snapshot.reasoning = 'hidden'
  assert.equal(details.get('reasoning'), DEFAULTS.reasoning)
})

test('describe lists every category', () => {
  const details = createDetails()
  const text = details.describe()
  for (const category of CATEGORIES) assert.ok(text.includes(category + '='), category)
})
