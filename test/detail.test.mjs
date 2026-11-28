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

test('CATEGORIES appends system, job, and approval at indices 6..8 while preserving error at index 3', () => {
  assert.deepEqual(CATEGORIES, [
    'reasoning', 'toolCall', 'toolResult', 'error', 'attachment', 'subagent',
    'system', 'job', 'approval',
  ])
  assert.equal(CATEGORIES[3], 'error')
  assert.deepEqual(LEVELS.system, ['hidden', 'collapsed', 'full'])
  assert.equal(DEFAULTS.system, 'collapsed')
  assert.deepEqual(LEVELS.job, ['hidden', 'line', 'full'])
  assert.equal(DEFAULTS.job, 'line')
  assert.deepEqual(LEVELS.approval, ['hidden', 'line', 'full'])
  assert.equal(DEFAULTS.approval, 'line')
})

test('createDetails applies valid overrides for system, job, and approval and falls back on invalid initial', () => {
  const custom = createDetails({ system: 'hidden', job: 'full', approval: 'hidden' })
  assert.equal(custom.get('system'), 'hidden')
  assert.equal(custom.get('job'), 'full')
  assert.equal(custom.get('approval'), 'hidden')
  assert.equal(custom.get('reasoning'), DEFAULTS.reasoning)

  const invalid = createDetails({ system: 'bogus', job: undefined, approval: null, extra: 'ignored' })
  assert.deepEqual(invalid.values, DEFAULTS)
  assert.equal(invalid.get('extra'), undefined)
  assert.equal(invalid.get('constructor'), undefined)

  assert.deepEqual(createDetails(null).values, DEFAULTS)
})

test('set validates transitions for system, job, and approval and describe includes them', () => {
  const details = createDetails()
  assert.equal(details.set('system', 'hidden'), null)
  assert.equal(details.get('system'), 'hidden')
  assert.equal(details.set('system', 'full'), null)
  assert.equal(details.get('system'), 'full')
  assert.match(details.set('system', 'line'), /system expects/)
  assert.equal(details.get('system'), 'full')

  assert.equal(details.set('job', 'hidden'), null)
  assert.equal(details.set('job', 'full'), null)
  assert.match(details.set('job', 'collapsed'), /job expects/)
  assert.equal(details.get('job'), 'full')

  assert.equal(details.set('approval', 'hidden'), null)
  assert.equal(details.set('approval', 'full'), null)
  assert.match(details.set('approval', 'summary'), /approval expects/)
  assert.equal(details.get('approval'), 'full')

  const defaultsText = createDetails().describe()
  assert.ok(defaultsText.includes('system=collapsed'))
  assert.ok(defaultsText.includes('job=line'))
  assert.ok(defaultsText.includes('approval=line'))
})
