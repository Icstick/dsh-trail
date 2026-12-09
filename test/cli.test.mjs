// The CLI entry points are the thinnest code in the tree and the place where the
// worst bugs lived: an undefined identifier, a swallowed config error, and a raw
// Node stack for a typo'd host. These tests spawn the real binary, so they catch
// what unit tests on the modules cannot.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'smol-toml'
import { WebSocketServer } from 'ws'
import { controlEndpointFor, lockFile, pidFile, readPid, startControlServer, writePid } from '../src/daemon/service.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const MAIN = path.join(ROOT, 'src', 'main.mjs')
const SERVE_CMD = path.join(ROOT, 'src', 'cli', 'serve-cmd.mjs')
const DEAD_HOST = 'http://127.0.0.1:9'

const sandbox = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-cli-'))

/** A cookie file lets every case skip reading the real ~/.dsh credentials. */
const cookieFile = dir => {
  const file = path.join(dir, 'cookie')
  fs.writeFileSync(file, 'dsh-auth-dGVzdA==.v1.e30.c2ln')
  return file
}

/** Run the CLI with stdout as a pipe (never a TTY) and isolated config/home/cache paths. */
const run = (args, env = {}) => {
  const iso = sandbox()
  return spawnSync(process.execPath, [MAIN, ...args], {
    cwd: ROOT,
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      DSH_HOME: path.join(iso, 'dsh-home'),
      DSH_TRAIL_CONFIG: path.join(iso, 'none.toml'),
      DSH_TRAIL_CACHE: path.join(iso, 'cache'),
      ...env,
    },
  })
}

/** Async child-process runner for tests whose own event loop hosts a mock server. */
const runAsync = (args, env = {}) => {
  const iso = sandbox()
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN, ...args], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        DSH_HOME: path.join(iso, 'dsh-home'),
        DSH_TRAIL_CONFIG: path.join(iso, 'none.toml'),
        DSH_TRAIL_CACHE: path.join(iso, 'cache'),
        ...env,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error('runAsync timed out: ' + args.join(' ')))
    }, 20000)
    timer.unref?.()
    child.once('error', err => { clearTimeout(timer); reject(err) })
    child.once('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr }) })
  })
}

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
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.match(out, new RegExp(`dsh-trail ${pkg.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'the version comes from the manifest')
  assert.match(out, /dsh-trail open <id>/)
  assert.match(out, /dsh-trail doctor/)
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
  const result = run(['--cookie-file', cookieFile(dir), '--boot', 'no-such-profile', '--boot-command', process.execPath, '--boot-timeout', '5', 'list'], {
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

test('--version / -v and early --help flags skip host resolution and credentials', () => {
  const vRes = run(['--version'])
  assert.equal(vRes.status, 0)
  assert.match(String(vRes.stdout), /dsh-trail \d+\.\d+\.\d+/)

  const hRes = run(['--host', 'nope', '--probe', '--help'])
  assert.equal(hRes.status, 0)
  assert.match(String(hRes.stdout), /dsh-trail open <id>/)

  const badFlag = run(['--host', '--probe'])
  assert.equal(badFlag.status, 1)
  assert.match(String(badFlag.stderr), /缺少值/)
})

test('init, cache, and doctor run offline without credentials or Host', () => {
  const dir = sandbox()
  const cfgPath = path.join(dir, 'sub', 'config.toml')
  const cacheDir = path.join(dir, 'cache')

  const initRes = run(['init'], { DSH_TRAIL_CONFIG: cfgPath, DSH_TRAIL_CACHE: cacheDir })
  assert.equal(initRes.status, 0)
  assert.ok(fs.existsSync(cfgPath))
  const parsed = parse(fs.readFileSync(cfgPath, 'utf8'))
  assert.equal(parsed.base, 'http://127.0.0.1:3080')

  const initAgain = run(['init'], { DSH_TRAIL_CONFIG: cfgPath })
  assert.equal(initAgain.status, 1)
  assert.match(String(initAgain.stderr), /config exists/)

  const initForce = run(['init', '--force'], { DSH_TRAIL_CONFIG: cfgPath })
  assert.equal(initForce.status, 0)

  const cacheRes = run(['cache'], { DSH_TRAIL_CACHE: cacheDir })
  assert.equal(cacheRes.status, 0)
  assert.match(String(cacheRes.stdout), /还没有缓存目录/)

  // doctor runs even with broken config and missing credentials
  fs.writeFileSync(cfgPath, 'base = = broken\n')
  const docRes = run(['doctor', '--json'], { DSH_TRAIL_CONFIG: cfgPath, DSH_TRAIL_CACHE: cacheDir })
  assert.equal(docRes.status, 1)
  const report = JSON.parse(String(docRes.stdout))
  assert.equal(report.summary.status, 'fail')
  assert.equal(report.checks.find(c => c.id === 'config.file')?.status, 'fail')
})

test('non-loopback cleartext base is blocked before connecting unless allow_insecure = true', async () => {
  const dir = sandbox()
  const cFile = cookieFile(dir)
  const blocked = run(['--cookie-file', cFile, 'list'], { DSH_TRAIL_BASE: 'http://192.168.1.10:3080' })
  assert.equal(blocked.status, 1)
  assert.match(String(blocked.stderr), /allow_insecure = true/)

  // With allow_insecure = true on a loopback-free check, verify config loads without blocking before rpc
  const cfgPath = path.join(dir, 'cfg.toml')
  fs.writeFileSync(cfgPath, '[[hosts]]\nname = "lan"\nbase = "http://192.168.1.10:3080"\nallow_insecure = true\n')
  const whereRes = run(['where', '--host', 'lan'], { DSH_TRAIL_CONFIG: cfgPath, DSH_TRAIL_COOKIE_FILE: cFile })
  assert.equal(whereRes.status, 0)
  const whereJson = JSON.parse(String(whereRes.stdout))
  assert.equal(whereJson.allowInsecure, true)
})

test('serve --status and --stop communicate via control endpoint nonce without blind kills', async () => {
  const dir = sandbox()
  const cacheDir = path.join(dir, 'cache')
  fs.mkdirSync(cacheDir, { recursive: true })
  const logPath = path.join(cacheDir, 'serve.log')
  fs.writeFileSync(logPath, '2026-11-28 relay started\n2026-11-28 reconnected\n')

  const endpoint = controlEndpointFor(cacheDir)
  const nonce = 'test-nonce-123456'
  let stopped = false
  const server = await startControlServer({
    endpoint,
    nonce,
    getStatus: () => ({ pid: process.pid, at: Date.now(), sessions: ['s1', 's2'], endpoint }),
    onStop: () => { stopped = true },
  })
  writePid(pidFile(cacheDir), { pid: process.pid, nonce, endpoint, at: Date.now(), sessions: ['s1', 's2'] })

  try {
    const statusRes = await runAsync(['--status', 'serve'], { DSH_TRAIL_CACHE: cacheDir })
    assert.equal(statusRes.status, 0)
    assert.match(statusRes.stdout, /serve 在跑/)
    assert.match(statusRes.stdout, /s1, s2/)
    assert.match(statusRes.stdout, /reconnected/)

    const stopRes = await runAsync(['serve', '--stop'], { DSH_TRAIL_CACHE: cacheDir })
    assert.equal(stopRes.status, 0)
    assert.equal(stopped, true)
    assert.match(stopRes.stdout, /已让 pid/)
  } finally {
    await server.close()
  }

  // Stale PID without lock should be cleaned safely without killing anything
  const stalePid = pidFile(cacheDir)
  writePid(stalePid, { pid: 999999, nonce: 'dead', endpoint, at: Date.now(), sessions: ['s1'] })
  assert.equal(fs.existsSync(lockFile(cacheDir)), false)
  const cleanRes = run(['serve', '--stop'], { DSH_TRAIL_CACHE: cacheDir })
  assert.equal(cleanRes.status, 0)
  assert.equal(readPid(stalePid), null)
})

test('open rejects unknown session against a local mock loopback Host', async () => {
  const dir = sandbox()
  const cFile = cookieFile(dir)
  const server = http.createServer((req, res) => {
    if (req.url === '/api/session/list' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value: { items: [{ sessionId: 's-real' }] } } }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const res = await runAsync(['--cookie-file', cFile, 'open', 's-missing'], {
      DSH_TRAIL_BASE: `http://127.0.0.1:${port}`,
    })
    assert.equal(res.status, 1)
    assert.match(res.stderr, /没有这个会话：s-missing/)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('serve --detach spawns child with serve.log, serve.lock, nonce control endpoint, and stops cleanly via --stop', async () => {
  const dir = sandbox()
  const cacheDir = path.join(dir, 'cache')
  const cFile = cookieFile(dir)
  const server = http.createServer((req, res) => {
    if (req.url === '/api/session/list' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value: { items: [{ sessionId: 's-live' }] } } }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  const wss = new WebSocketServer({ server, path: '/api/remote.mux' })
  wss.on('connection', ws => {
    ws.on('message', raw => {
      try {
        const msg = JSON.parse(String(raw))
        if (msg.type === 'open') {
          ws.send(JSON.stringify({
            type: 'item',
            streamId: msg.streamId,
            value: { type: 'snapshot', sessionId: 's-live', cursor: 1, events: [] },
          }))
        }
      } catch {}
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const env = { DSH_TRAIL_BASE: `http://127.0.0.1:${port}`, DSH_TRAIL_CACHE: cacheDir }

  try {
    const detachRes = await runAsync(['--cookie-file', cFile, 'serve', '--detach', '--session', 's-live'], env)
    assert.equal(detachRes.status, 0, detachRes.stderr)
    assert.match(detachRes.stdout, /serve 已在后台起来/)

    const rec = readPid(pidFile(cacheDir))
    assert.ok(rec && Number.isInteger(rec.pid))
    assert.ok(typeof rec.nonce === 'string' && rec.nonce.length > 0)
    assert.ok(fs.existsSync(path.join(cacheDir, 'serve.log')))

    const statusRes = await runAsync(['serve', '--status'], env)
    assert.equal(statusRes.status, 0)
    assert.match(statusRes.stdout, /serve 在跑/)
    assert.match(statusRes.stdout, /s-live/)

    const stopRes = await runAsync(['serve', '--stop'], env)
    assert.equal(stopRes.status, 0)
    assert.match(stopRes.stdout, /已让 pid/)
    assert.equal(readPid(pidFile(cacheDir)), null)
  } finally {
    // Ensure cleanup even if an assertion fails
    await runAsync(['serve', '--stop'], env).catch(() => {})
    for (const client of wss.clients) { try { client.terminate() } catch {} }
    wss.close()
    await new Promise(resolve => server.close(resolve))
  }
})

// P0-4 regression: with an SSH host the parent's tunnel owns ssh_local_port, so a
// detached child that opens its own tunnel failed 100% of the time. Reproducing that
// end to end needs a real sshd, so this asserts the ordering in the source instead:
// the parent's tunnel must be torn down and awaited before the child is spawned.
test('serve --detach tears its own tunnel down before spawning the child', () => {
  const source = fs.readFileSync(SERVE_CMD, 'utf8')
  const start = source.indexOf("if (hasFlag('--detach')) {")
  assert.ok(start > 0, 'detach branch not found in src/cli/serve-cmd.mjs')
  const end = source.indexOf('const endpoint = controlEndpointFor(', start)
  assert.ok(end > start, 'detach branch end not found in src/cli/serve-cmd.mjs')
  const branch = source.slice(start, end)

  const cleanupAt = branch.indexOf('conn.cleanup()')
  const releaseAt = branch.indexOf('await releaseTunnels()')
  const spawnAt = branch.indexOf('spawnDetachedServe(')
  assert.ok(cleanupAt >= 0, 'detach branch must call conn.cleanup(): ' + branch)
  assert.ok(releaseAt > cleanupAt, 'detach branch must await the tunnel teardown: ' + branch)
  assert.ok(spawnAt > releaseAt, 'detach branch must release the port before spawning: ' + branch)

  // The child inherits the resolved session list; re-deriving --recent through its
  // own tunnel would put a second tunnel in the same startup.
  assert.ok(branch.includes("childArgv.push('--session', id)"), 'child must inherit the resolved session ids: ' + branch)
})

test('the Home-launched serve dials its own tunnel instead of borrowing ours', () => {
  const source = fs.readFileSync(SERVE_CMD, 'utf8')
  const start = source.indexOf('start: async ({ recent = 5 } = {}) => {')
  assert.ok(start > 0, 'daemon.start not found in src/cli/serve-cmd.mjs')
  const end = source.indexOf('const childPid = await spawnDetachedServe', start)
  assert.ok(end > start, 'daemon.start end not found')
  const branch = source.slice(start, end)

  // Inheriting our base only works while this process is alive: it names a loopback
  // port our own ssh owns. The child has to dial the host itself, on a port we do
  // not hold, or the cache stops following anything once the TUI exits.
  assert.ok(branch.includes('DSH_TRAIL_SSH_LOCAL_PORT'), 'child must be given its own tunnel port: ' + branch)
  assert.ok(branch.includes("extraEnv.DSH_TRAIL_BASE = ''"), 'our base must not leak into the child: ' + branch)
  assert.ok(branch.includes('--host'), 'child follows the host by name: ' + branch)
})

test('--host=value syntax, --boot-timeout validation, and obsolete dsh-attach.mjs removal', () => {
  const dir = sandbox()
  const cFile = cookieFile(dir)
  const cfgPath = path.join(dir, 'cfg.toml')
  fs.writeFileSync(cfgPath, '[[hosts]]\nname = "alpha"\nbase = "http://127.0.0.1:9"\n')

  const eqWhere = run(['--host=alpha', `--cookie-file=${cFile}`, 'where'], { DSH_TRAIL_CONFIG: cfgPath })
  assert.equal(eqWhere.status, 0)
  const whereJson = JSON.parse(String(eqWhere.stdout))
  assert.equal(whereJson.host, 'http://127.0.0.1:9')
  assert.equal(whereJson.credentials, cFile)

  const badTimeout = run(['--cookie-file', cFile, '--boot', 'p', '--boot-timeout', '-1', 'list'], { DSH_TRAIL_BASE: DEAD_HOST })
  assert.equal(badTimeout.status, 1)
  assert.match(String(badTimeout.stderr), /--boot-timeout/)

  const mainSource = fs.readFileSync(MAIN, 'utf8')
  assert.equal(mainSource.includes('dsh-attach.mjs'), false, 'obsolete dsh-attach.mjs hint must be removed')
})

test('broken config does not block cache, serve --status, or serve --stop (while list still fails)', () => {
  const dir = sandbox()
  const cfgPath = path.join(dir, 'broken.toml')
  const cacheDir = path.join(dir, 'cache')
  fs.writeFileSync(cfgPath, 'base = = broken\n')

  const listRes = run(['--cookie-file', cookieFile(dir), 'list'], { DSH_TRAIL_CONFIG: cfgPath, DSH_TRAIL_CACHE: cacheDir })
  assert.equal(listRes.status, 1)
  assert.match(String(listRes.stderr), /配置文件读不出来/)

  const cacheRes = run(['cache'], { DSH_TRAIL_CONFIG: cfgPath, DSH_TRAIL_CACHE: cacheDir })
  assert.equal(cacheRes.status, 0, String(cacheRes.stderr))
  assert.match(String(cacheRes.stdout), /还没有缓存目录/)

  const statusRes = run(['serve', '--status'], { DSH_TRAIL_CONFIG: cfgPath, DSH_TRAIL_CACHE: cacheDir })
  assert.equal(statusRes.status, 0, String(statusRes.stderr))
  assert.match(String(statusRes.stdout), /没有在跑的 serve/)

  const stopRes = run(['serve', '--stop'], { DSH_TRAIL_CONFIG: cfgPath, DSH_TRAIL_CACHE: cacheDir })
  assert.equal(stopRes.status, 0, String(stopRes.stderr))
  assert.match(String(stopRes.stdout), /没有在跑的 serve/)
})

test('empty DSH_TRAIL_BASE falls back to config.base and --host control chars are stripped from stderr', () => {
  const dir = sandbox()
  const cfgPath = path.join(dir, 'cfg.toml')
  fs.writeFileSync(cfgPath, 'base = "http://127.0.0.1:2830"\n[[hosts]]\nname = "local"\n')

  const whereRes = run(['where'], { DSH_TRAIL_CONFIG: cfgPath, DSH_TRAIL_BASE: '' })
  assert.equal(whereRes.status, 0, String(whereRes.stderr))
  const whereJson = JSON.parse(String(whereRes.stdout))
  assert.equal(whereJson.host, 'http://127.0.0.1:2830')

  const badHostRes = run(['--cookie-file', cookieFile(dir), '--host', 'bad\u001b]2;title\u0007host', 'list'], {
    DSH_TRAIL_CONFIG: cfgPath,
  })
  assert.equal(badHostRes.status, 1)
  const stderr = String(badHostRes.stderr)
  assert.equal(stderr.includes('\x1b'), false, 'stderr must not contain raw ESC')
  assert.equal(stderr.includes('\x07'), false, 'stderr must not contain raw BEL')
  assert.match(stderr, /no host named/)
})
