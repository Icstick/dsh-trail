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

// The direct-import check above only sees one hop. This walks the whole graph:
// whatever src/core/client.mjs imports, and whatever those import, and so on.
// Without it, a helper one level down can quietly pull the renderer back in.
const IMPORT_RE = /^\s*(?:import|export)[^'"]*from\s*'([^']+)'/gmu
const BARE_IMPORT_RE = /^\s*import\s*'([^']+)'/gmu

const resolveLocal = (fromFile, spec) => {
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(fromFile), spec)
  for (const candidate of [base, base + '.mjs', path.join(base, 'index.mjs')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

const closureOf = entry => {
  const seen = new Set()
  const walk = file => {
    if (seen.has(file)) return
    seen.add(file)
    const text = fs.readFileSync(file, 'utf8')
    const specs = []
    for (const match of text.matchAll(IMPORT_RE)) specs.push(match[1])
    for (const match of text.matchAll(BARE_IMPORT_RE)) specs.push(match[1])
    for (const spec of specs) {
      const target = resolveLocal(file, spec)
      if (target) walk(target)
    }
  }
  walk(path.join(ROOT, entry))
  return [...seen].map(file => path.relative(path.join(ROOT, 'src'), file).replace(/\\/g, '/'))
}

test('the core entry closure stays inside the library', () => {
  const files = closureOf('src/core/client.mjs')
  assert.ok(files.length > 10, 'the core entry really does have a closure')
  const leaks = files.filter(file =>
    /^(?:cli|daemon|mcp)\//u.test(file) || (/^ui\//u.test(file) && file !== 'ui/export-md.mjs'))
  // A ratchet, not a finish line. 7 was what the graph looked like on 2026-12-08
  // after moving classification, workspaces and the session index out of ui/.
  // It is 0 now: the Host lookups left config.mjs for connect/host.mjs (which is
  // what dragged ui/theme, ui/art-pack, ui/detail and ui/keymap in), and the frame
  // cache and replay reader left daemon/ for src/. Never raise this.
  const CEILING = 0
  assert.ok(
    leaks.length <= CEILING,
    'core closure grew to ' + leaks.length + ' out-of-layer files (ceiling ' + CEILING + '): ' + leaks.join(', '),
  )
})
