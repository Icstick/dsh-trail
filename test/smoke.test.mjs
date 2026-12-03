// Process-level smoke test: the CLI has to come up from a cold start on a
// machine with no Host, no credentials, and no TTY. Every case spawns
// src/main.mjs, so it covers argument parsing, config loading, and the
// early-exit routes the way a user reaches them.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'smol-toml'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const MAIN = path.join(ROOT, 'src', 'main.mjs')
// Nothing listens on port 9 (discard), so this base always refuses.
const DEAD_HOST = 'http://127.0.0.1:9'
const COOKIE_TEXT = 'dsh-auth-dGVzdA==.v1.e30.c2ln'

const sandbox = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-smoke-'))

const withSandbox = async fn => {
  const dir = sandbox()
  try {
    return await fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Drop the DSH_* variables a real shell may carry, then point every path at one temp dir. */
const envFor = (dir, overrides = {}) => {
  const env = { ...process.env }
  for (const key of [
    'DSH_TRAIL_BASE',
    'DSH_TUI_BASE',
    'DSH_TRAIL_CONFIG',
    'DSH_TUI_CONFIG',
    'DSH_TRAIL_CACHE',
    'DSH_TRAIL_COOKIE_FILE',
    'DSH_TUI_COOKIE_FILE',
    'DSH_TRAIL_DSH',
  ]) delete env[key]
  return {
    ...env,
    DSH_HOME: path.join(dir, 'dsh-home'),
    DSH_TRAIL_CONFIG: path.join(dir, 'config.toml'),
    DSH_TRAIL_CACHE: path.join(dir, 'cache'),
    DSH_TRAIL_BASE: DEAD_HOST,
    ...overrides,
  }
}

/** Run the real entry point with stdout/stderr as pipes (never a TTY). */
const run = (args, dir, overrides = {}) => spawnSync(process.execPath, [MAIN, ...args], {
  cwd: ROOT,
  timeout: 20000,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: envFor(dir, overrides),
})

/** A cookie file keeps the credential lookup away from the real ~/.dsh. */
const cookieFile = dir => {
  const file = path.join(dir, 'cookie')
  fs.writeFileSync(file, COOKIE_TEXT)
  return file
}

const noStack = text => assert.equal(/\n\s+at /.test(String(text)), false, 'a Node stack leaked:\n' + text)
const noEscapes = text => assert.equal(String(text).includes('\u001b'), false, 'terminal escapes leaked: ' + text)

test('version reports package.json version from a source run', async () => {
  await withSandbox(async dir => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u)
    const result = run(['--version'], dir)
    assert.equal(result.status, 0, result.stderr)
    // Source runtime prints the bare line; a bundle or SEA build appends "(<commit>, mode)".
    assert.equal(result.stdout.trim(), 'dsh-trail ' + pkg.version)
    assert.equal(result.stdout.includes('('), false, 'a build suffix means this was not a source run: ' + result.stdout)
    noStack(result.stderr)
  })
})

test('help lists the subcommands', async () => {
  await withSandbox(async dir => {
    const result = run(['--help'], dir)
    assert.equal(result.status, 0, result.stderr)
    for (const command of ['list', 'tail', 'copy', 'open', 'resume', 'serve', 'cache', 'where', 'init', 'doctor']) {
      assert.match(result.stdout, new RegExp('dsh-trail ' + command + '\\b'), 'help omits the ' + command + ' subcommand')
    }
    assert.match(result.stdout, /--version/)
    assert.match(result.stdout, /--help/)
    noStack(result.stderr)
  })
})

test('where answers with parsable JSON and runtime=source', async () => {
  await withSandbox(async dir => {
    const result = run(['where'], dir)
    assert.equal(result.status, 0, result.stderr)
    const info = JSON.parse(result.stdout)
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    assert.equal(info.runtime, 'source')
    assert.equal(info.version, pkg.version)
    assert.equal(info.host, DEAD_HOST)
    assert.equal(info.configFile, path.join(dir, 'config.toml'))
    assert.equal(info.cacheDir, path.join(dir, 'cache'))
    assert.equal(info.home, path.join(dir, 'dsh-home'))
    assert.equal(info.configError, null)
    assert.deepEqual(info.hosts, [])
    noStack(result.stderr)
  })
})

test('init writes a config.toml with the default base', async () => {
  await withSandbox(async dir => {
    const configPath = path.join(dir, 'sub', 'config.toml')
    const result = run(['init'], dir, { DSH_TRAIL_CONFIG: configPath })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /^wrote /)
    assert.equal(result.stdout.includes(configPath), true, 'init does not say where it wrote: ' + result.stdout)
    assert.ok(fs.existsSync(configPath), 'init did not write the config file')
    const config = parse(fs.readFileSync(configPath, 'utf8'))
    assert.equal(config.base, 'http://127.0.0.1:3080')
    assert.equal(config.hosts[0].base, 'http://127.0.0.1:3080')

    // init only creates; the next call refuses instead of overwriting the file.
    const again = run(['init'], dir, { DSH_TRAIL_CONFIG: configPath })
    assert.equal(again.status, 1)
    assert.match(again.stderr, /config exists/)
    noStack(again.stderr)
  })
})

test('cache describes an empty cache directory', async () => {
  await withSandbox(async dir => {
    const cacheDir = path.join(dir, 'empty-cache')
    fs.mkdirSync(cacheDir, { recursive: true })
    const result = run(['cache'], dir, { DSH_TRAIL_CACHE: cacheDir })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /缓存目录是空的/)
    assert.equal(result.stdout.includes(cacheDir), true, 'cache does not name the directory it read')
    assert.match(result.stdout, /serve --session/)
    noStack(result.stderr)
  })
})

test('doctor --json reports a dead Host as JSON', async () => {
  await withSandbox(async dir => {
    const result = run(['doctor', '--json', '--cookie-file', cookieFile(dir)], dir)
    assert.ok(result.status === 1 || result.status === 2, 'doctor exited ' + result.status + ':\n' + result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.targetHost.base, DEAD_HOST)
    assert.equal(typeof report.summary.fail, 'number')
    assert.ok(Array.isArray(report.checks) && report.checks.length > 0, 'the report carries no checks')
    assert.ok(
      report.checks.some(check => check.id === 'host.probe' && check.status === 'fail'),
      'the dead Host is not reported as a failed probe',
    )
    noStack(result.stderr)
  })
})

test('an unknown subcommand fails with a readable error', async () => {
  await withSandbox(async dir => {
    const result = run(['no-such-command'], dir)
    // A typo has to be distinguishable from success in a pipeline.
    assert.equal(result.status, 1, 'an unknown subcommand must not look like success')
    assert.match(result.stderr, /不认识这个命令：no-such-command/)
    assert.match(result.stderr, /dsh-trail --help/)
    assert.match(result.stdout, /dsh-trail list/, 'the usage listing the real subcommands still goes to stdout')
    assert.equal(result.stderr.includes('连不上 Host'), false, 'an unknown subcommand tried to reach the Host')
    noStack(result.stdout + result.stderr)
    noEscapes(result.stdout + result.stderr)
  })
})

test('piped list and the bare entry point both fail with a readable error', async () => {
  await withSandbox(async dir => {
    const cookie = cookieFile(dir)
    for (const args of [['--cookie-file', cookie, 'list'], ['--cookie-file', cookie]]) {
      const label = args.length === 3 ? 'list' : 'no subcommand'
      const result = run(args, dir)
      assert.equal(result.status, 1, label + ' exited ' + result.status)
      assert.match(result.stderr, /连不上 Host/, label + ' did not name the Host: ' + result.stderr)
      assert.equal(result.stdout, '', label + ' wrote to stdout: ' + result.stdout)
      noStack(result.stderr)
      noEscapes(result.stdout + result.stderr)
    }
  })
})
