import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isSea,
  isBundle,
  runtimeMode,
  getVersion,
  getBuildInfo,
  getBundledConfigExample,
} from '../src/runtime.mjs'

test('source mode reports isSea=false, isBundle=false, runtimeMode=source, and reads package.json version', () => {
  assert.equal(isSea({ seaImpl: { isSea: () => false } }), false)
  assert.equal(isBundle({ bundled: false, seaImpl: { isSea: () => false } }), false)
  assert.equal(runtimeMode({ bundled: false, seaImpl: { isSea: () => false } }), 'source')
  const ver = getVersion()
  assert.match(ver, /^\d+\.\d+\.\d+/)
})

test('isSea safely returns false when node:sea throws or is missing', () => {
  assert.equal(isSea({ seaImpl: { isSea() { throw new Error('ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION') } } }), false)
  assert.equal(isSea({ seaImpl: null }), false)
  assert.equal(isSea(), false)
})

test('SEA mode takes precedence over bundle and reads asset via getAsset', () => {
  const seaImpl = {
    isSea: () => true,
    getAsset: (key, enc) => {
      assert.equal(key, 'config.example.toml')
      assert.equal(enc, 'utf8')
      return 'base = "http://127.0.0.1:2830"\n'
    },
  }
  assert.equal(isSea({ seaImpl }), true)
  assert.equal(isBundle({ seaImpl, bundled: true }), false)
  assert.equal(runtimeMode({ seaImpl, bundled: true }), 'sea')
  assert.equal(
    getBundledConfigExample(() => 'fallback', { seaImpl, metaUrl: null }),
    'base = "http://127.0.0.1:2830"\n',
  )
})

test('getBundledConfigExample falls back cleanly when SEA getAsset throws or outside SEA', () => {
  const throwingSea = {
    isSea: () => true,
    getAsset: () => { throw new Error('missing asset') },
  }
  const res = getBundledConfigExample(() => 'from-fallback', { seaImpl: throwingSea, metaUrl: null })
  assert.equal(res, 'from-fallback')

  const fsError = { readFileSync: () => { throw new Error('ENOENT') } }
  assert.equal(
    getBundledConfigExample(() => 'from-fallback', {
      seaImpl: { isSea: () => false },
      fsImpl: fsError,
      metaUrl: 'file:///fake/dist/dsh-trail.mjs',
    }),
    'from-fallback',
  )
})

test('getVersion and getBuildInfo handle CJS bundle (null metaUrl), compile-time globals, and unreadable package.json', () => {
  assert.equal(
    getVersion({
      metaUrl: null,
      fsImpl: { readFileSync: () => { throw new Error('ENOENT') } },
    }),
    '0.0.0',
  )

  assert.equal(
    getVersion({
      metaUrl: 'file:///fake/dist/dsh-trail.cjs',
      fsImpl: { readFileSync: () => { throw new Error('ENOENT') } },
    }),
    '0.0.0',
  )

  const info = getBuildInfo({
    bundled: true,
    seaImpl: { isSea: () => false },
    version: '0.2.0',
    commit: 'abc1234',
    buildTime: '2026-11-28T00:00:00Z',
  })
  assert.equal(info.mode, 'bundle')
  assert.equal(info.version, '0.2.0')
  assert.equal(info.commit, 'abc1234')
  assert.equal(info.buildTime, '2026-11-28T00:00:00Z')
  assert.equal(info.node, process.versions.node)
  assert.equal(info.platform, process.platform)
  assert.equal(info.arch, process.arch)
})
