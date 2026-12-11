import test from 'node:test'
import assert from 'node:assert/strict'
import { COMMANDS, NO_ARG_COMMANDS, completionFor, applyCompletion, longestCommonPrefix } from '../src/ui/commands.mjs'
import { CATEGORIES, LEVELS } from '../src/ui/detail.mjs'
import { shouldFoldGroup } from '../src/ui/cmd-session.mjs'

const texts = list => list.map(item => item.text)

test('a folded group re-opens when the search matched one of its entries', () => {
  // 2026-12-04（unresolved #18）：折叠组会吞掉搜索结果。没查询时折叠照旧；
  // 有查询且组内有命中时必须展开，否则用户搜到了却看不见。
  const group = { cwd: 'D:/ws', entries: [{ id: 's1' }, { id: 's2' }] }
  const hits = new Map([['s2', 'title']])
  const folded = new Set(['D:/ws'])
  assert.equal(shouldFoldGroup(group, hits, '', folded), true, 'no query -> user fold wins')
  assert.equal(shouldFoldGroup(group, hits, 'needle', folded), false, 'hit inside -> force open')
  assert.equal(shouldFoldGroup({ cwd: 'D:/other', entries: [{ id: 's3' }] }, hits, 'needle', folded), false, 'unfolded group stays open')
  assert.equal(shouldFoldGroup({ cwd: 'D:/ws', entries: [{ id: 's9' }] }, hits, 'needle', folded), true, 'query without hit -> fold stays')
})

test('folding only ever applies to groups the user actually folded', () => {
  const folded = new Set(['D:/a'])
  assert.equal(shouldFoldGroup({ cwd: 'D:/b', entries: [] }, new Map(), '', folded), false)
  assert.equal(shouldFoldGroup({ cwd: 'D:/a', entries: [] }, new Map(), '', folded), true)
})

test('a non-slash input completes to nothing', () => {
  assert.deepEqual(completionFor('hello'), [])
  assert.deepEqual(completionFor(''), [])
})

test('a bare slash lists every command', () => {
  assert.equal(completionFor('/').length, COMMANDS.length)
})

test('a prefix narrows the command list', () => {
  assert.deepEqual(texts(completionFor('/det')), ['/details'])
  assert.deepEqual(texts(completionFor('/s')), ['/steer', '/sessions', '/split', '/sidebar', '/style'])
  assert.deepEqual(texts(completionFor('/lay')), ['/layout'])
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

test('/home completes cleanly and appears in COMMANDS before /quit', () => {
  assert.deepEqual(texts(completionFor('/ho')), ['/home'])
  const homeIdx = COMMANDS.findIndex(c => c.name === '/home')
  const quitIdx = COMMANDS.findIndex(c => c.name === '/quit')
  assert.ok(homeIdx >= 0 && homeIdx < quitIdx)
})

test('NO_ARG_COMMANDS omit trailing space while arg commands keep trailing space, and longestCommonPrefix works', () => {
  const [homeItem] = completionFor('/ho')
  assert.equal(homeItem.replace, '/home')
  assert.ok(NO_ARG_COMMANDS.has('/home'))
  const [themeItem] = completionFor('/th')
  assert.equal(themeItem.replace, '/theme ')
  assert.equal(longestCommonPrefix(['/workspace ', '/workspace new']), '/workspace ')
  assert.equal(longestCommonPrefix(['abc', 'xyz']), '')
})

test('subcommand and argument completions work for /theme, /border, /split, /workspace, /queue, /copy, /model, /export', () => {
  assert.equal(completionFor('/theme ').length, 6)
  assert.deepEqual(texts(completionFor('/theme n')), ['nord-mist'])
  assert.equal(completionFor('/theme n')[0].replace, '/theme nord-mist')

  assert.deepEqual(texts(completionFor('/border ')), ['on', 'off'])
  assert.deepEqual(texts(completionFor('/split ')), ['monitor', 'files', 'git', 'new', 'vertical', 'horizontal'])
  assert.deepEqual(texts(completionFor('/split v')), ['vertical'])
  assert.deepEqual(texts(completionFor('/split f')), ['files'])
  assert.equal(applyCompletion('/split ', completionFor('/split ')[1]), '/split files ')
  assert.deepEqual(texts(completionFor('/split g')), ['git'])
  assert.equal(applyCompletion('/split ', completionFor('/split ')[2]), '/split git')
  assert.ok(COMMANDS.some(c => c.name === '/files'))
  assert.ok(COMMANDS.some(c => c.name === '/git'))
  assert.ok(NO_ARG_COMMANDS.has('/git'))
  assert.equal(NO_ARG_COMMANDS.has('/files'), false)
  assert.equal(applyCompletion('/gi', completionFor('/gi')[0]), '/git')

  const wsItems = completionFor('/workspace ', { workspaces: [{ title: 'Alpha', path: 'D:/alpha' }] })
  assert.ok(wsItems.some(i => i.text === 'new') && wsItems.some(i => i.text === '1. Alpha'))

  assert.deepEqual(texts(completionFor('/queue ')), ['rm', 'steer', 'edit'])
  assert.deepEqual(texts(completionFor('/copy ')), ['code'])

  const modItems = completionFor('/model ', { modelChoices: [{ provider: 'openai', model: 'gpt-5', name: 'GPT-5' }] })
  assert.deepEqual(texts(modItems), ['global', '1. openai/gpt-5'])

  const expItems = completionFor('/export ', { sessionId: 'session-12345678' })
  assert.ok(expItems.some(i => i.text === 'dsh-session-12345678.md'))
  assert.ok(expItems.some(i => i.text === 'dsh-session-12345678.html'))
  assert.ok(expItems.some(i => i.text === 'dsh-session-12345678.json'))
  assert.ok(expItems.some(i => i.text === '--format'))
  assert.ok(expItems.some(i => i.text === '--tools'))
  assert.deepEqual(texts(completionFor('/export --format ')), ['md', 'html', 'json'])
  assert.deepEqual(texts(completionFor('/export --format h')), ['html'])

  assert.deepEqual(texts(completionFor('/mascot ')), ['auto', 'idle', 'slacking', 'working', 'duo', 'list', 'preview'])
  assert.deepEqual(texts(completionFor('/mascot s')), ['slacking'])
  assert.deepEqual(texts(completionFor('/find --')), ['--next', '--prev'])
  assert.deepEqual(texts(completionFor('/rec')), ['/recent'])

  assert.deepEqual(texts(completionFor('/layout ')), ['C', 'B', 'id', 'branch', 'spark'])
  assert.deepEqual(texts(completionFor('/layout b')), ['B', 'branch'])
  assert.equal(applyCompletion('/layout ', completionFor('/layout ')[0]), '/layout C')
  assert.equal(applyCompletion('/layout id', completionFor('/layout id')[0]), '/layout id ')
  assert.deepEqual(texts(completionFor('/layout id ')), ['on', 'off'])
  assert.deepEqual(texts(completionFor('/layout branch o')), ['on', 'off'])
  assert.deepEqual(texts(completionFor('/layout spark off')), ['off'])
  assert.equal(applyCompletion('/layout spark ', completionFor('/layout spark ')[1]), '/layout spark off')

  assert.deepEqual(texts(completionFor('/style ')), ['2', '1', '3'])
  assert.deepEqual(texts(completionFor('/style 1')), ['1'])
  assert.deepEqual(texts(completionFor('/style p')), ['3'])
  assert.equal(applyCompletion('/style ', completionFor('/style ')[1]), '/style 1')
  assert.deepEqual(texts(completionFor('/events ')), ['2', '1', '3'])
  assert.equal(applyCompletion('/events ', completionFor('/events ')[2]), '/events 3')

  assert.deepEqual(texts(completionFor('/con')), ['/contrast'])
  assert.equal(applyCompletion('/con', completionFor('/con')[0]), '/contrast ')
  assert.deepEqual(texts(completionFor('/contrast ')), ['0.9', '1.0', '1.15'])
  assert.deepEqual(texts(completionFor('/contrast 1')), ['1.0', '1.15'])
  assert.deepEqual(texts(completionFor('/contrast 0')), ['0.9'])
  assert.equal(applyCompletion('/contrast ', completionFor('/contrast ')[2]), '/contrast 1.15')

  assert.deepEqual(texts(completionFor('/sidebar ')), ['status', 'monitor', 'files', 'git', 'next', 'focus', 'close'])
  assert.deepEqual(texts(completionFor('/sidebar f')), ['files', 'focus'])
  assert.equal(applyCompletion('/sidebar ', completionFor('/sidebar ')[2]), '/sidebar files')
  assert.deepEqual(texts(completionFor('/drawer ')), ['status', 'monitor', 'files', 'git', 'next', 'focus', 'close'])
  assert.equal(applyCompletion('/drawer ', completionFor('/drawer ')[3]), '/drawer git')
})
