import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { restoreLayout, workspaceState } from '../src/cli/workspace-state.mjs'
import { validateConfig } from '../src/config.mjs'

test('workspace persistence is opt-in, scoped to host/config/cwd, and tolerates broken files', t => {
  assert.ok(!validateConfig({}).restoreWorkspace)
  assert.throws(() => validateConfig({ restoreWorkspace: 'true' }), /boolean/)
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trail-workspace-'))
  t.after(() => fs.rmSync(cacheRoot, { recursive: true, force: true }))
  const opts = { cacheRoot, configPath: 'a.toml', cwd: 'alpha', base: 'http://localhost:1234' }
  const store = workspaceState(opts)
  assert.equal(store.read(), null)
  store.save({ ids: ['a'], active: 'a', draft: 'hello' })
  assert.equal(workspaceState(opts).read().draft, 'hello')
  for (const other of [{ cwd: 'beta' }, { configPath: 'b.toml' }, { base: 'http://localhost:5678' }]) {
    assert.equal(workspaceState({ ...opts, ...other }).read(), null)
  }
  const dir = path.join(cacheRoot, 'workspaces')
  const file = path.join(dir, fs.readdirSync(dir)[0])
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  fs.writeFileSync(file, '{')
  assert.equal(store.read(), null)
})

test('workspace never moves a draft to a different surviving session', () => {
  const saved = { ids: ['a', 'b'], active: 'b', draft: 'one\n\x1b[31mtwo', tab: 'monitor',
    split: false, orientation: 'horizontal', ratio: 0.65 }
  assert.equal(restoreLayout(saved, new Set()), null)
  assert.equal(restoreLayout(saved, new Set(['a'])).draft, '')
  assert.deepEqual(restoreLayout(saved, new Set(['b'])), {
    ids: ['b'], focus: 0, draft: 'one\ntwo', tab: 'monitor',
    split: false, orientation: 'horizontal', ratio: 0.65,
  })
})
