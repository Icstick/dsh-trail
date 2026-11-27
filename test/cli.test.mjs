// The CLI entry points are the thinnest code in the tree and the place where the
// worst bugs lived: an undefined identifier, a swallowed config error, and a raw
// Node stack for a typo'd host. These tests spawn the real binary, so they catch
// what unit tests on the modules cannot.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const MAIN = path.join(ROOT, 'src', 'main.mjs')
const DEAD_HOST = 'http://127.0.0.1:9'

const sandbox = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-cli-'))

/** A cookie file lets every case skip reading the real ~/.dsh credentials. */
const cookieFile = dir => {
  const file = path.join(dir, 'cookie')
  fs.writeFileSync(file, 'dsh-auth-dGVzdA==.v1.e30.c2ln')
  return file
}

/** Run the CLI with stdout as a pipe (never a TTY) and an isolated config path. */
const run = (args, env = {}) => spawnSync(process.execPath, [MAIN, ...args], {
  cwd: ROOT,
  timeout: 20000,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    DSH_TRAIL_CONFIG: path.join(sandbox(), 'none.toml'),
    ...env,
  },
})

test('piped output prints the list instead of crashing on an undefined helper', () => {
  const result = run(['--cookie-file', cookieFile(sandbox())], { DSH_TRAIL_BASE: DEAD_HOST })
  const stderr = String(result.stderr)
  assert.equal(stderr.includes('is not defined'), false, stderr)
  // The Host is deliberately absent here; reaching the Host error at all proves
  // the non-TTY branch ran `list` instead of throwing a ReferenceError.
  assert.match(stderr, /连不上 Host/)
  assert.equal(result.status, 1)
})

test('a config file that will not parse is named, not blamed on the Host', () => {
  const dir = sandbox()
  const config = path.join(dir, 'config.toml')
  fs.writeFileSync(config, "base = = 'oops'\n")
  const result = run(['--cookie-file', cookieFile(dir), 'list'], { DSH_TRAIL_CONFIG: config, DSH_TRAIL_BASE: DEAD_HOST })
  const stderr = String(result.stderr)
  assert.equal(result.status, 1)
  assert.match(stderr, /配置文件读不出来/)
  assert.equal(stderr.includes('连不上 Host'), false, stderr)
})

test('where still reports the config path when the config is broken', () => {
  const dir = sandbox()
  const config = path.join(dir, 'config.toml')
  fs.writeFileSync(config, "base = = 'oops'\n")
  const result = run(['--cookie-file', cookieFile(dir), 'where'], { DSH_TRAIL_CONFIG: config })
  assert.equal(result.status, 0)
  const out = JSON.parse(String(result.stdout))
  assert.equal(out.configFile, config)
  assert.ok(out.configError, 'configError is reported by where')
})

test('--help prints the usage and exits cleanly, even when piped', () => {
  const result = run(['--help'])
  assert.equal(result.status, 0)
  const out = String(result.stdout)
  assert.match(out, /dsh-trail 0\.1\.0/, 'the version comes from the manifest')
  assert.match(out, /dsh-trail open <id>/)
})

test('an unknown --host names the hosts it knows and prints no stack', () => {
  const dir = sandbox()
  const config = path.join(dir, 'config.toml')
  fs.writeFileSync(config, '[[hosts]]\nname = "local"\nbase = "http://127.0.0.1:9"\n')
  const result = run(['--cookie-file', cookieFile(dir), '--host', 'nope', 'list'], { DSH_TRAIL_CONFIG: config })
  const stderr = String(result.stderr)
  assert.equal(result.status, 1)
  assert.match(stderr, /no host named "nope"/)
  assert.match(stderr, /known: local/)
  assert.equal(/\n\s+at /.test(stderr), false, 'no Node stack: ' + stderr)
})
test('a machine where dsh never ran gets a setup message, not a stack', () => {
  const dir = sandbox()
  const result = run(['list'], { DSH_HOME: path.join(dir, 'never-ran'), DSH_TRAIL_BASE: DEAD_HOST })
  const stderr = String(result.stderr)
  assert.equal(result.status, 1)
  assert.match(stderr, /读不到 dsh 的凭据/)
  assert.ok(stderr.includes(path.join('never-ran', '.credentials.yaml')), 'it names the file it looked for')
  assert.equal(/\n\s+at /.test(stderr), false, 'no Node stack: ' + stderr)
})

test('--boot relays why the Host it started did not come up', () => {
  const dir = sandbox()
  const started = Date.now()
  const result = run(['--cookie-file', cookieFile(dir), '--boot', 'no-such-profile', '--boot-timeout', '5', 'list'], {
    DSH_TRAIL_BASE: DEAD_HOST,
  })
  assert.equal(result.status, 1)
  assert.match(String(result.stderr), /dsh 退出了|Host 还没在/)
  assert.ok(Date.now() - started < 30000, 'it gives up instead of waiting forever')
})

test('--help works on a machine that never ran DSH', () => {
  // This is what failed on the cloud server: help was checked after the
  // credential read, so a machine without ~/.dsh got "cannot read the credential"
  // instead of the usage.
  const dir = sandbox()
  const result = run(['--help'], { DSH_HOME: path.join(dir, 'never-ran') })
  assert.equal(result.status, 0)
  assert.match(String(result.stdout), /dsh-trail \d/)
  assert.equal(String(result.stderr).includes('凭据'), false, String(result.stderr))
})

test('the usage names serve, and what it needs', () => {
  const result = run(['--help'])
  assert.equal(result.status, 0)
  const stdout = String(result.stdout)
  assert.match(stdout, /dsh-trail serve --session <id>/)
  assert.match(stdout, /--cache-dir <path>/)
})

test('serve without a session says what to pass, and does not call the Host', () => {
  const dir = sandbox()
  const result = run(['--cookie-file', cookieFile(dir), 'serve'], { DSH_TRAIL_BASE: DEAD_HOST })
  const stderr = String(result.stderr)
  assert.equal(result.status, 1)
  assert.match(stderr, /serve 需要至少一个 --session/)
  // The argument check runs before the listing, so a dead Host is never reached.
  assert.equal(stderr.includes('连不上 Host'), false, stderr)
})

test('serve with a session checks it against the Host before staying up', () => {
  const dir = sandbox()
  const result = run(['--cookie-file', cookieFile(dir), 'serve', '--session', 'session-nope'], { DSH_TRAIL_BASE: DEAD_HOST })
  const stderr = String(result.stderr)
  assert.equal(result.status, 1)
  assert.match(stderr, /连不上 Host/)
})
