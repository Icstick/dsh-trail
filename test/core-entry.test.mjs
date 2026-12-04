// The whole point of the ./core subpath is that importing it does not drag the
// rest of the product in. That is a structural promise, so it is asserted
// structurally rather than by measuring the bundle.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

const specifiers = text => [...text.matchAll(/from '([^']+)'/g)].map(match => match[1])

// `ui/export-md.mjs` is a pure formatter — it renders a transcript to Markdown
// with no terminal in it, so the client may use it. Everything else under ui/,
// and all of cli/ daemon/ mcp/, is the application.
const APP_LAYER = /^\.\.\/(?:cli|daemon|mcp)\//u
const RENDERER = /^\.\.\/ui\/(?!export-md\.mjs)/u

test('the core entry never reaches into the renderer or the app layers', () => {
  const core = specifiers(read('src/core/client.mjs'))
  assert.ok(core.length > 0, 'the core entry has imports')
  for (const spec of core) {
    assert.equal(APP_LAYER.test(spec), false, 'core must not import ' + spec)
    assert.equal(RENDERER.test(spec), false, 'core must not pull in the renderer via ' + spec)
  }
})

test('the core entry exports the client and nothing else', () => {
  const text = read('src/core/client.mjs')
  const exported = [...text.matchAll(/^export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)/gmu)].map(m => m[1])
  assert.deepEqual(exported, ['createClient'])
})

test('the full entry re-exports the client from the core entry', () => {
  const api = read('src/api.mjs')
  assert.match(api, /export \{ createClient \} from '\.\/core\/client\.mjs'/u)
})

test('the package exposes both entries and the core one is not the same file', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.exports['.'].import, './dist/api.mjs')
  assert.equal(pkg.exports['./core'].import, './dist/core.mjs')
  assert.notEqual(pkg.exports['.'].import, pkg.exports['./core'].import)
})
