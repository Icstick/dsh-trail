#!/usr/bin/env node
// `node --check` takes a single file, so the old `npm run check` only ever
// looked at src/main.mjs -- a syntax error anywhere else reached CI as a
// runtime failure instead of a syntax one. This walks every source module.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = path.join(ROOT, 'src')

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const full = path.join(dir, entry.name)
  if (entry.isDirectory()) return walk(full)
  return entry.name.endsWith('.mjs') ? [full] : []
})

const files = walk(SRC).sort()
let failed = 0
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
  } catch (error) {
    failed += 1
    const detail = String(error.stderr ?? error.message).trim()
    console.error(path.relative(ROOT, file) + ': ' + detail)
  }
}
console.log('checked ' + files.length + ' file(s), ' + failed + ' with syntax errors')
process.exit(failed === 0 ? 0 : 1)
