#!/usr/bin/env node
// Unified E2E test runner for dsh-trail.
// Supports --tier 1|2|3|4|all, --tier=..., --self, --help.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { stripAnsi } from './harness/assertions.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..')
const SELF_TEST_FILE = path.join(HERE, 'harness', 'harness.self.test.mjs')
const SRC_DIR = path.join(REPO_ROOT, 'src')
const DIST_DIR = path.join(REPO_ROOT, 'dist')

/**
 * Newest regular file (recursively) under `dir`, or null when the directory is absent.
 */
function findNewestFile(dir) {
  let newest = null
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(abs)
      } else if (entry.isFile()) {
        const mtimeMs = fs.statSync(abs).mtimeMs
        if (newest === null || mtimeMs > newest.mtimeMs) newest = { path: abs, mtimeMs }
      }
    }
  }
  walk(dir)
  return newest
}

/**
 * Oldest `dist/*.mjs` bundle: the last time every bundle was produced. Null when
 * dist/ is missing or holds no .mjs bundles.
 */
function findOldestDistBundle() {
  if (!fs.existsSync(DIST_DIR)) return null
  const bundles = fs.readdirSync(DIST_DIR, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.mjs'))
    .map(entry => {
      const abs = path.join(DIST_DIR, entry.name)
      return { path: abs, mtimeMs: fs.statSync(abs).mtimeMs }
    })
  if (bundles.length === 0) return null
  return bundles.reduce((oldest, next) => (next.mtimeMs < oldest.mtimeMs ? next : oldest), bundles[0])
}

/**
 * dist/ is gitignored and produced by `npm run build`. Several e2e suites import
 * dist/*.mjs directly (SDK/bin contracts), so running them against bundles older
 * than src/ silently asserts the previous build. Refuse to run instead.
 *
 * Returns a human-readable failure message, or null when dist/ is fresh.
 */
function describeStaleDist() {
  const rel = abs => path.relative(REPO_ROOT, abs).replace(/\\/g, '/')
  const oldestBundle = findOldestDistBundle()
  if (oldestBundle === null) {
    return [
      'run.mjs: dist/ has no built bundles.',
      'e2e suites import dist/*.mjs, so run `npm run build` before the e2e tiers.',
      '',
    ].join('\n')
  }
  if (!fs.existsSync(SRC_DIR)) return null
  const newestSrc = findNewestFile(SRC_DIR)
  if (newestSrc === null || newestSrc.mtimeMs <= oldestBundle.mtimeMs) return null
  return [
    'run.mjs: dist/ is stale — src/ changed after the last build.',
    `  newest src:  ${rel(newestSrc.path)} (${new Date(newestSrc.mtimeMs).toISOString()})`,
    `  oldest dist: ${rel(oldestBundle.path)} (${new Date(oldestBundle.mtimeMs).toISOString()})`,
    'e2e suites import dist/*.mjs, so this run would test stale code.',
    'Run `npm run build` first (dist/ is gitignored and not shared with CI).',
    '',
  ].join('\n')
}

function printUsage() {
  process.stdout.write([
    'Usage: node test/e2e/run.mjs [options]',
    '',
    'Options:',
    '  --tier <1|2|3|4|all>   Select E2E tier(s) to run (repeatable or comma-separated)',
    '  --tier=<1|2|3|4|all>   Same as --tier',
    '  --self                 Run harness self-tests (test/e2e/harness/harness.self.test.mjs)',
    '  -h, --help             Show this help',
    '',
    'If neither --tier nor --self is given, defaults to --tier all.',
    '',
  ].join('\n'))
}

function parseArgs(argv) {
  const tiers = new Set()
  let runSelf = false
  let tierExplicit = false
  let help = false

  const addTierToken = raw => {
    tierExplicit = true
    const tokens = String(raw).split(',').map(s => s.trim()).filter(Boolean)
    if (tokens.length === 0) {
      throw new Error(`Invalid tier value: ${raw} (expected 1, 2, 3, 4, or all)`)
    }
    for (const token of tokens) {
      if (token === 'all') {
        tiers.add(1)
        tiers.add(2)
        tiers.add(3)
        tiers.add(4)
      } else if (token === '1' || token === '2' || token === '3' || token === '4') {
        tiers.add(Number(token))
      } else {
        throw new Error(`Invalid tier value: ${token} (expected 1, 2, 3, 4, or all)`)
      }
    }
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      help = true
    } else if (arg === '--self') {
      runSelf = true
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length)
      if (!val) throw new Error('Missing value for --tier=')
      addTierToken(val)
    } else if (arg === '--tier') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) throw new Error('Missing value for --tier')
      addTierToken(next)
      i += 1
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  if (!help && !tierExplicit && !runSelf) {
    tiers.add(1)
    tiers.add(2)
    tiers.add(3)
    tiers.add(4)
  }

  return {
    help,
    runSelf,
    tiers: [...tiers].sort((a, b) => a - b),
  }
}

function discoverTierFiles(tier) {
  const prefix = `tier${tier}-`
  const entries = fs.readdirSync(HERE, { withFileTypes: true })
  return entries
    .filter(e => e.isFile() && e.name.startsWith(prefix) && e.name.endsWith('.test.mjs'))
    .map(e => path.join(HERE, e.name))
    .sort((a, b) => a.localeCompare(b))
}

function parseNodeTestTotals(plainStdout) {
  const pick = key => {
    const matches = [...plainStdout.matchAll(new RegExp(`^ℹ\\s+${key}\\s+([\\d.]+)\\s*$`, 'gm'))]
    if (matches.length === 0) return null
    return Number(matches[matches.length - 1][1])
  }
  return {
    total: pick('tests') ?? 0,
    passed: pick('pass') ?? 0,
    failed: pick('fail') ?? 0,
    skipped: pick('skipped') ?? 0,
    cancelled: pick('cancelled') ?? 0,
    durationMs: pick('duration_ms'),
  }
}

async function runTestGroup(label, files) {
  if (files.length === 0) {
    return {
      label,
      files: 0,
      total: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      cancelled: 0,
      durationMs: 0,
      ok: true,
    }
  }

  process.stdout.write(`\n=== ${label} (${files.length} file${files.length === 1 ? '' : 's'}) ===\n`)
  const startedAt = Date.now()

  const relFiles = files.map(f => path.relative(REPO_ROOT, f))
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...relFiles], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdoutBuf = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')

    child.stdout.on('data', chunk => {
      stdoutBuf += chunk
      process.stdout.write(chunk)
    })
    child.stderr.on('data', chunk => {
      process.stderr.write(chunk)
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve({ code, signal, stdout: stdoutBuf })
    })
  })

  const wallMs = Date.now() - startedAt
  const parsed = parseNodeTestTotals(stripAnsi(result.stdout))
  const ok = result.code === 0 && parsed.failed === 0 && parsed.cancelled === 0

  return {
    label,
    files: files.length,
    total: parsed.total,
    passed: parsed.passed,
    failed: parsed.failed > 0 ? parsed.failed : (ok ? 0 : 1),
    skipped: parsed.skipped,
    cancelled: parsed.cancelled,
    durationMs: parsed.durationMs ?? wallMs,
    ok,
  }
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    process.stderr.write(`run.mjs: ${err.message}\n`)
    printUsage()
    process.exitCode = 2
    return
  }

  if (opts.help) {
    printUsage()
    return
  }

  if (opts.tiers.length > 0) {
    const staleDist = describeStaleDist()
    if (staleDist) {
      process.stderr.write(staleDist)
      process.exitCode = 1
      return
    }
  }

  const summaries = []

  if (opts.runSelf) {
    const selfFiles = fs.existsSync(SELF_TEST_FILE) ? [SELF_TEST_FILE] : []
    summaries.push(await runTestGroup('Self-Tests', selfFiles))
  }

  for (const tier of opts.tiers) {
    const files = discoverTierFiles(tier)
    summaries.push(await runTestGroup(`Tier ${tier}`, files))
  }

  process.stdout.write('\n=== E2E Summary ===\n')
  let grandTotal = 0
  let grandPassed = 0
  let grandFailed = 0
  let grandSkipped = 0
  let grandDurationMs = 0
  let allOk = true

  for (const s of summaries) {
    grandTotal += s.total
    grandPassed += s.passed
    grandFailed += s.failed
    grandSkipped += s.skipped
    grandDurationMs += s.durationMs
    if (!s.ok) allOk = false
    const status = s.ok ? 'PASS' : 'FAIL'
    process.stdout.write(
      `[${status}] ${s.label.padEnd(11)} files=${s.files} total=${s.total} passed=${s.passed} failed=${s.failed} skipped=${s.skipped} duration=${Math.round(s.durationMs)}ms\n`,
    )
  }

  process.stdout.write(
    `Total: total=${grandTotal} passed=${grandPassed} failed=${grandFailed} skipped=${grandSkipped} duration=${Math.round(grandDurationMs)}ms\n`,
  )

  process.exitCode = allOk ? 0 : 1
}

main().catch(err => {
  process.stderr.write(`run.mjs fatal error: ${err?.stack ?? err}\n`)
  process.exitCode = 1
})
