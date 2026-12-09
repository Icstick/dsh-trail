import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import moduleApi from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as api from '../src/api.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

test('package.json types and exports point at declarations that exist', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.types, './types/index.d.ts')
  assert.deepEqual(pkg.exports, {
    '.': {
      types: './types/index.d.ts',
      import: './dist/api.mjs',
    },
    './core': {
      types: './types/core.d.ts',
      import: './dist/core.mjs',
    },
  })
  // Types are source files and must exist in the tree. Bundle targets only exist after
  // `npm run build`, so they are required only when dist/ is present — CI runs the unit
  // suite before building, and prod-dist covers the built case separately.
  const distBuilt = fs.existsSync(path.join(ROOT, 'dist'))
  for (const [subpath, entry] of Object.entries(pkg.exports)) {
    const typesTarget = path.join(ROOT, entry.types)
    assert.ok(fs.existsSync(typesTarget), `exports["${subpath}"].types points at a missing file: ${entry.types}`)
    if (distBuilt) {
      const importTarget = path.join(ROOT, entry.import)
      assert.ok(fs.existsSync(importTarget), `exports["${subpath}"].import points at a missing file: ${entry.import}`)
    }
  }
})

test('types/index.d.ts has valid TypeScript syntax and zero any type leaks', () => {
  const dtsPath = path.join(ROOT, 'types', 'index.d.ts')
  const dtsText = fs.readFileSync(dtsPath, 'utf8')

  assert.equal(/:\s*any\b|<any>|\bany\[\]|\bas\s+any\b/.test(dtsText), false, 'unexpected any type in types/index.d.ts')

  if (typeof moduleApi.stripTypeScriptTypes === 'function') {
    const stripped = moduleApi.stripTypeScriptTypes(dtsText, { mode: 'strip' })
    assert.equal(typeof stripped, 'string')
  }
})

test('types/index.d.ts maintains 100% export and TrailClient method parity with src/api.mjs', () => {
  const dtsText = fs.readFileSync(path.join(ROOT, 'types', 'index.d.ts'), 'utf8')

  const runtimeExports = Object.keys(api).sort()
  assert.equal(runtimeExports.length, 30)
  for (const sym of runtimeExports) {
    const fnRe = new RegExp(`export\\s+(?:declare\\s+)?(?:function|const)\\s+${sym}\\b`)
    assert.match(dtsText, fnRe, `types/index.d.ts missing export declaration for ${sym}`)
  }

  // Verify both createRpc overloads exist
  const rpcOverloads = dtsText.match(/export\s+function\s+createRpc\s*\(/g) ?? []
  assert.equal(rpcOverloads.length, 2, 'createRpc should declare both signature overloads')

  // Verify M1 types and interfaces exist
  for (const typeSym of [
    'McpPermission',
    'ArtPackName',
    'ContrastLevel',
    'StatusBarLayout',
    'ProcessStyle',
    'LocaleName',
    'TrailConfig',
    'CreateClientOptions',
    'TrailClient',
    'WatchSessionOptions',
    'SessionWatchEvent',
    'PendingRequest',
    'ListPendingOptions',
    'PendingResponseInput',
    'RespondPendingOptions',
    'RespondPendingResult',
    'PromptAndWaitOptions',
    'PromptAndWaitResult',
    'ExportMarkdownOptions',
  ]) {
    const typeRe = new RegExp(`export\\s+(?:interface|type)\\s+${typeSym}\\b`)
    assert.match(dtsText, typeRe, `types/index.d.ts missing type ${typeSym}`)
  }

  // Verify TrailConfig declares mcpPermission and every key returned by parseConfigText('')
  const trailConfigMatch = dtsText.match(/export interface TrailConfig\s*\{([\s\S]*?)\n\}/)
  assert.ok(trailConfigMatch, 'TrailConfig interface block not found')
  const trailConfigBody = trailConfigMatch[1]
  assert.match(trailConfigBody, /\bmcpPermission\??:\s*McpPermission\b/, 'TrailConfig missing mcpPermission?: McpPermission')
  const defaultConfigKeys = Object.keys(api.parseConfigText(''))
  assert.equal(defaultConfigKeys.length, 24)
  for (const key of defaultConfigKeys) {
    assert.match(
      trailConfigBody,
      new RegExp(`\\b${key}\\b`),
      `TrailConfig missing config key: ${key}`,
    )
  }

  // Verify TrailClient declares every method/property returned by createClient()
  const client = api.createClient({
    connectionManager: {
      base: 'http://127.0.0.1:3080',
      authority: null,
      async init() {},
      async checkStatus() { return { state: 'connected' } },
      async rpc() { return {} },
      async *followSession() {},
    },
  })
  const trailClientMatch = dtsText.match(/export interface TrailClient\s*\{([\s\S]*?)\n\}/)
  assert.ok(trailClientMatch, 'TrailClient interface block not found')
  const trailClientBody = trailClientMatch[1]
  for (const key of Object.keys(client)) {
    assert.match(
      trailClientBody,
      new RegExp(`\\b${key}\\b`),
      `TrailClient missing runtime member: ${key}`,
    )
  }
  client.close()
})
