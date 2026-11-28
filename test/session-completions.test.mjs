import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCompletions, trailingFileToken } from '../src/ui/session-completions.mjs'
import { extractAtMention, formatFileMention, buildCompletionItemsFromCandidates } from '../src/ui/file-reference.mjs'

const withTempDir = fn => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trail-comp-'))
  try { return fn(dir) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

const ui = () => ({ input: '', completions: [], completionIndex: 0, })

test('a slash prefix lists commands', () => {
  const state = ui()
  const completions = createCompletions(state)
  state.input = '/det'
  completions.refresh()
  assert.equal(state.completions[0].text, '/details')
})

test('an at-sign switches to file completion', () => withTempDir(dir => {
  fs.writeFileSync(path.join(dir, 'alpha.txt'), '')
  fs.mkdirSync(path.join(dir, 'beta'))
  const state = ui()
  const completions = createCompletions(state)
  state.input = '@' + dir + path.sep
  completions.refresh()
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
  assert.ok(state.completions.every(row => row.replace.startsWith('@')), 'file rows carry the @ they replace')
  state.input = '/'
  completions.refresh()
  assert.ok(state.completions.some(row => row.text === '/details'), 'back to command rows')
}))

test('an @ token in the middle of a sentence completes in place', () => withTempDir(dir => {
  fs.writeFileSync(path.join(dir, 'main.mjs'), '')
  const state = ui()
  const completions = createCompletions(state)
  state.input = '看一下 @' + dir + path.sep + 'ma'
  completions.refresh()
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

test('file completion strips control sequences from entry names and shown paths', t => withTempDir(dir => {
  t.mock.method(fs, 'readdirSync', () => [
    { name: 'note\x1b[31m\x1b]0;title\x07\r.txt', isDirectory: () => false },
  ])
  const state = ui()
  const completions = createCompletions(state)
  state.input = '@' + dir + path.sep + 'note'
  completions.refresh()
  assert.equal(state.completions.length, 1)
  assert.equal(state.completions[0].text, 'note.txt')
  assert.equal(state.completions[0].replace.includes('\x1b'), false)
  assert.equal(state.completions[0].replace.includes('\x07'), false)
  assert.equal(state.completions[0].replace.includes('\r'), false)
}))

test('multiline @ prefix preserves leading newlines in replace', () => withTempDir(dir => {
  fs.writeFileSync(path.join(dir, 'data.json'), '')
  const state = ui()
  const completions = createCompletions(state)
  state.input = '第一行\n第二行 @' + dir + path.sep + 'da'
  completions.refresh()
  assert.equal(state.completions.length, 1)
  assert.ok(state.completions[0].replace.startsWith('第一行\n第二行 @'))
}))

test('invalid or negative completionIndex clamps cleanly to 0', () => {
  const state = ui()
  const completions = createCompletions(state)
  state.input = '/det'
  state.completionIndex = -3
  completions.refresh()
  assert.equal(state.completionIndex, 0)
  state.completionIndex = NaN
  completions.refresh()
  assert.equal(state.completionIndex, 0)
})

test('/details system completions list category and levels', () => {
  const state = ui()
  const completions = createCompletions(state)
  state.input = '/details sys'
  completions.refresh()
  assert.equal(state.completions[0].text, 'system')
  state.input = '/details system '
  completions.refresh()
  assert.deepEqual(state.completions.map(c => c.text), ['hidden', 'collapsed', 'full'])
})

test('extractAtMention and formatFileMention support quoted spaces, open dirs, and cursor positions', () => {
  assert.deepEqual(extractAtMention('看看 @"my dir/sub', 15), {
    prefix: '看看 ',
    suffix: '',
    raw: 'my dir/sub',
    quoted: true,
    tokenStart: 3,
  })
  const mid = extractAtMention('先看 @src/ma 再改', 10)
  assert.equal(mid.prefix, '先看 ')
  assert.equal(mid.raw, 'src/ma')
  assert.equal(mid.suffix, ' 再改')
  assert.equal(extractAtMention('发给 foo@bar.com', 14), null)

  assert.equal(formatFileMention('my dir', 'directory', { preserveQuote: false }), '@"my dir/')
  assert.equal(formatFileMention('my dir/a.txt', 'file', { preserveQuote: false }), '@"my dir/a.txt" ')
  assert.equal(formatFileMention('my dir', 'directory-self', { preserveQuote: true }), '@"my dir/" ')
})

test('relative @ completion queries Host RPC fileReferences/list with getCwd fallback and ./ directory-self entry', async () => {
  await withTempDir(async dir => {
    fs.mkdirSync(path.join(dir, 'src'))
    fs.writeFileSync(path.join(dir, 'src', 'index.mjs'), '')
    const rpcCalls = []
    let redraws = 0
    const state = { input: '检查 @src/', cursor: 8, completions: [], completionIndex: 0 }
    const completions = createCompletions(state, {
      rpc: async (method, args) => {
        rpcCalls.push({ method, args })
        return [
          { path: 'src/nested', kind: 'directory' },
          { path: 'src/remote.mjs', kind: 'file' },
        ]
      },
      getSessionId: () => 'session-42',
      getCwd: () => dir,
      onUpdate: () => { redraws += 1 },
    })

    completions.refresh()
    // Immediate local workspace fallback already offers ./（引用此目录） and index.mjs
    assert.equal(state.completions[0].kind, 'directory-self')
    assert.equal(state.completions[0].replace, '检查 @src/ ')
    assert.ok(state.completions.some(c => c.text === 'index.mjs'))

    await new Promise(resolve => setImmediate(resolve))
    assert.equal(rpcCalls.length, 1)
    assert.equal(rpcCalls[0].method, 'fileReferences/list')
    assert.deepEqual(rpcCalls[0].args, { agentId: 'session-42', query: 'src/' })
    assert.equal(redraws, 1)
    assert.equal(state.completions[0].kind, 'directory-self')
    assert.equal(state.completions[1].text, 'src/nested/')
    assert.equal(state.completions[1].replace, '检查 @src/nested/')
    assert.equal(state.completions[2].text, 'src/remote.mjs')
    assert.equal(state.completions[2].replace, '检查 @src/remote.mjs ')
  })
})

test('/new completes registered workspaces by index or title', () => {
  const state = ui()
  const completions = createCompletions(state, {
    getWorkspaces: () => [
      { workspaceId: 'w1', title: 'Alpha', path: '/a' },
      { workspaceId: 'w2', title: 'Beta', path: '/b' },
    ],
  })
  state.input = '/new be'
  completions.refresh()
  assert.equal(state.completions.length, 1)
  assert.equal(state.completions[0].replace, '/new 2')

  const items = buildCompletionItemsFromCandidates([{ path: 'src', kind: 'directory' }], { prefix: '', suffix: '', raw: '', quoted: false, tokenStart: 0 })
  assert.equal(items[0].replace, '@src/')
})
