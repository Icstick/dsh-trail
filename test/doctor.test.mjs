import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHmac, createHash } from 'node:crypto'
import { runDoctor } from '../src/cli/doctor.mjs'
import { checkRuntimeDomain } from '../src/cli/doctor/runtime.mjs'
import { checkConfigDaemonDomain } from '../src/cli/doctor/config-daemon.mjs'
import { checkAuthDomain } from '../src/cli/doctor/auth.mjs'
import { checkToolsDomain } from '../src/cli/doctor/tools.mjs'
import { checkHostsDomain, resolveTargetHosts } from '../src/cli/doctor/hosts.mjs'
import { DEFAULT_CONFIG } from '../src/config.mjs'
import { mintCookieFromSecret } from '../src/connect/credentials.mjs'
import { controlEndpointFor, startControlServer, writePid, pidFile } from '../src/daemon/service.mjs'

const sandbox = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-doc-'))
const b64url = input => Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function createMemoryWriter() {
  let buf = ''
  return {
    stream: {
      isTTY: true,
      columns: 120,
      rows: 36,
      write(chunk) { buf += String(chunk) },
    },
    text: () => buf,
  }
}

function writeCreds(dshHome, secretRaw = Buffer.from('0123456789abcdef0123456789abcdef')) {
  fs.mkdirSync(dshHome, { recursive: true })
  const token = b64url(secretRaw)
  const file = path.join(dshHome, '.credentials.yaml')
  fs.writeFileSync(file, `browser-session:\n  secret: "${token}"\n`, { mode: 0o600 })
  return { file, token }
}

function makeHealthyDeps(dir, overrides = {}) {
  const dshHome = path.join(dir, 'dsh')
  const cfgDir = path.join(dir, 'trail')
  const cacheDir = path.join(cfgDir, 'cache')
  fs.mkdirSync(cfgDir, { recursive: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const cfgFile = path.join(cfgDir, 'config.toml')
  fs.writeFileSync(cfgFile, 'base = "http://127.0.0.1:2830"\n[[hosts]]\nname = "local"\nbase = "http://127.0.0.1:2830"\n')
  const { file: credsPath, token } = writeCreds(dshHome)
  const out = createMemoryWriter()
  return {
    out,
    credsPath,
    token,
    cfgDir,
    cacheDir,
    cfgFile,
    dshHome,
    deps: {
      env: { DSH_HOME: dshHome, DSH_TRAIL_CONFIG: cfgFile, DSH_TRAIL_CACHE: cacheDir, COLORTERM: 'truecolor' },
      platform: 'win32',
      arch: 'x64',
      nodeVersion: '24.22.1',
      runtime: { mode: 'source', version: '0.1.0', isSea: false },
      stdout: out.stream,
      homeDir: () => dir,
      configDir: cfgDir,
      configFile: cfgFile,
      cacheDir,
      dshHome: () => dshHome,
      which: cmd => `C:\\bin\\${cmd}.exe`,
      fetch: async () => new Response('unauthorized', { status: 401 }),
      createRpc: () => async () => ({ items: [{ sessionId: 's1' }] }),
      ...overrides,
    },
  }
}

test('doctor returns exitCode 0 on fully healthy environment', async () => {
  const dir = sandbox()
  const { out, deps } = makeHealthyDeps(dir)
  const res = await runDoctor(['--verbose'], deps)
  assert.equal(res.exitCode, 0)
  assert.equal(res.report.summary.status, 'ok')
  assert.equal(res.report.summary.fail, 0)
  assert.equal(res.report.summary.warn, 0)
  assert.match(out.text(), /摘要：.*0 告警 · 0 致命错误/)
})

test('doctor returns exitCode 2 on warn-only conditions (non-TTY, allow_insecure=true, permissive POSIX mode, stale pid)', async () => {
  const dir = sandbox()
  const { out, cfgFile, deps } = makeHealthyDeps(dir)
  fs.writeFileSync(
    cfgFile,
    '[[hosts]]\nname = "lan"\nbase = "http://192.168.1.20:3080"\nallow_insecure = true\n',
  )
  out.stream.isTTY = false
  const res = await runDoctor(['--json'], deps)
  assert.equal(res.exitCode, 2)
  assert.equal(res.report.summary.status, 'warn')
  assert.equal(res.report.summary.fail, 0)
  assert.ok(res.report.summary.warn >= 2)
  const parsed = JSON.parse(out.text())
  assert.equal(parsed.summary.status, 'warn')
  assert.equal(parsed.checks.find(c => c.id === 'host.url')?.status, 'warn')
})

test('doctor flags POSIX permissive permissions on credential file and cacheDir as warn', async () => {
  const dir = sandbox()
  const { credsPath, cacheDir, deps } = makeHealthyDeps(dir, {
    platform: 'linux',
    which: cmd => `/usr/bin/${cmd}`,
  })
  const realStat = fs.statSync
  const mockFs = {
    existsSync: p => p === '/proc' || fs.existsSync(p),
    readFileSync: (...a) => fs.readFileSync(...a),
    accessSync: (...a) => fs.accessSync(...a),
    statSync: p => {
      if (p === credsPath) return { isFile: () => true, isDirectory: () => false, size: 100, mode: 0o100644 }
      if (p === cacheDir) return { isFile: () => false, isDirectory: () => true, size: 0, mode: 0o040755 }
      if (p === path.dirname(credsPath)) return { isFile: () => false, isDirectory: () => true, size: 0, mode: 0o040700 }
      return realStat(p)
    },
  }
  const res = await runDoctor([], { ...deps, fs: mockFs })
  assert.equal(res.exitCode, 2)
  assert.equal(res.report.checks.find(c => c.id === 'auth.permissions')?.status, 'warn')
  assert.equal(res.report.checks.find(c => c.id === 'config.cacheDir')?.status, 'warn')
})

test('doctor returns exitCode 1 on fatal failures without aborting remaining checks', async () => {
  const dir = sandbox()
  const { cfgFile, deps } = makeHealthyDeps(dir, {
    nodeVersion: '20.10.0',
    fetch: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) },
  })
  fs.writeFileSync(cfgFile, 'base = = invalid\n')

  const res = await runDoctor([], deps)
  assert.equal(res.exitCode, 1)
  assert.equal(res.report.checks.find(c => c.id === 'runtime.node')?.status, 'fail')
  assert.equal(res.report.checks.find(c => c.id === 'config.file')?.status, 'fail')
  assert.equal(res.report.checks.find(c => c.id === 'host.probe')?.status, 'fail')
  // All 5 domains ran even though config.file failed
  assert.ok(res.report.checks.some(c => c.category === 'tools'))
  assert.ok(res.report.checks.some(c => c.category === 'auth'))
})

test('doctor blocks non-loopback cleartext without allow_insecure and distinguishes probe/rpc failures', async () => {
  const dir = sandbox()
  const { cfgFile, deps } = makeHealthyDeps(dir)
  fs.writeFileSync(cfgFile, '[[hosts]]\nname = "lan"\nbase = "http://192.168.1.50:3080"\n')

  let fetched = false
  const blocked = await runDoctor([], {
    ...deps,
    fetch: async () => { fetched = true; return new Response('', { status: 401 }) },
  })
  assert.equal(blocked.exitCode, 1)
  assert.equal(fetched, false, 'host.probe must NOT connect when host.url fails transport policy')
  const urlCheck = blocked.report.checks.find(c => c.id === 'host.url')
  assert.equal(urlCheck.status, 'fail')
  assert.match(urlCheck.message, /allow_insecure = true/)

  // Occupied port (HTTP 200)
  fs.writeFileSync(cfgFile, 'base = "http://127.0.0.1:2830"\n')
  const occupied = await runDoctor([], {
    ...deps,
    fetch: async () => new Response('hello', { status: 200 }),
  })
  assert.equal(occupied.exitCode, 1)
  assert.match(occupied.report.checks.find(c => c.id === 'host.probe').message, /被其他程序占用/)

  // 401 on RPC
  const rpc401 = await runDoctor([], {
    ...deps,
    createRpc: () => async () => { throw new Error('HTTP 401 unauthorized') },
  })
  assert.equal(rpc401.exitCode, 1)
  assert.match(rpc401.report.checks.find(c => c.id === 'host.rpc').message, /鉴权被拒/)
})

test('doctor supports --all-hosts, rejects bad ssh params, and never leaks secrets, cookies, nonce, or ANSI controls', async () => {
  const dir = sandbox()
  const { out, cfgFile, token, cacheDir, deps } = makeHealthyDeps(dir)
  const rawCookie = 'dsh-auth-dGVzdA==.v1.eyJhdXRob3JpdHkiOiIxMjcuMC4wLjEifQ.c2lnbmF0dXJl'
  const cookieFile = path.join(dir, 'remote.cookie')
  fs.writeFileSync(cookieFile, rawCookie + '\n')

  const nonce = 'supersecret-nonce-value-987654'
  const endpoint = controlEndpointFor(cacheDir)
  const server = await startControlServer({
    endpoint,
    nonce,
    getStatus: () => ({ pid: process.pid, at: Date.now(), sessions: ['s1'] }),
  })
  writePid(pidFile(cacheDir), { pid: process.pid, nonce, endpoint, at: Date.now(), sessions: ['s1'] })

  fs.writeFileSync(cfgFile, [
    '[[hosts]]',
    'name = "local"',
    'base = "http://127.0.0.1:2830"',
    '',
    '[[hosts]]',
    'name = "remote-ssh"',
    'base = "http://127.0.0.1:13080"',
    `cookie_file = ${JSON.stringify(cookieFile)}`,
    'ssh = "cloud-box"',
  ].join('\n'))

  try {
    const res = await runDoctor(['--all-hosts', '--json'], {
      ...deps,
      run: () => { throw new Error('spawn ssh ENOENT') },
      createRpc: () => async () => {
        throw new Error(`RPC failed \x1b]2;evil-title\x07 cookie=${rawCookie} secret=${token} nonce=${nonce}`)
      },
    })
    assert.equal(res.exitCode, 1)
    const jsonOut = out.text()
    assert.equal(jsonOut.includes(token), false, 'raw secret must never appear')
    assert.equal(jsonOut.includes(rawCookie), false, 'raw cookie must never appear')
    assert.equal(jsonOut.includes(nonce), false, 'raw nonce must never appear')
    assert.equal(jsonOut.includes('\x1b]'), false, 'OSC escape must be stripped')
    assert.equal(res.report.checks.find(c => c.id === 'daemon.pid')?.status, 'ok')
    assert.equal(res.report.checks.find(c => c.id === 'tools.ssh')?.status, 'fail')
    assert.ok(res.report.checks.some(c => c.id === 'host.url (remote-ssh)'))
  } finally {
    await server.close()
  }

  // Also verify tools.ssh directly rejects leading-dash ssh if passed via deps.config
  const badSshRes = await runDoctor(['--json'], {
    ...deps,
    config: {
      hosts: [{ name: 'bad', base: 'http://127.0.0.1:13080', ssh: '-oProxyCommand=evil' }],
      base: 'http://127.0.0.1:2830',
      colorMode: 'auto',
    },
    configError: null,
  })
  assert.equal(badSshRes.exitCode, 1)
  assert.equal(badSshRes.report.checks.find(c => c.id === 'tools.ssh')?.status, 'fail')
})

test('doctor sanitizes control chars in targetHost and --host, handles trailing --host, and treats empty DSH_TRAIL_BASE as unset', async () => {
  const dir = sandbox()
  const { out, deps } = makeHealthyDeps(dir)

  // 1. Mocked host name/base containing terminal controls must be stripped from both text and --json targetHost
  const ctrlRes = await runDoctor(['--json'], {
    ...deps,
    config: {
      hosts: [{ name: 'bad\u001b]2;title\u0007host', base: 'http://127.0.0.1:2830' }],
      base: 'http://127.0.0.1:2830',
      colorMode: 'auto',
    },
    configError: null,
  })
  const ctrlJson = out.text()
  assert.equal(ctrlJson.includes('\x1b'), false, 'JSON output must not contain ESC')
  assert.equal(ctrlJson.includes('\x07'), false, 'JSON output must not contain BEL')
  assert.equal(ctrlRes.report.targetHost.name.includes('\x1b'), false)
  assert.equal(ctrlRes.report.targetHost.name.includes('\x07'), false)

  const textWriter = createMemoryWriter()
  await runDoctor([], {
    ...deps,
    stdout: textWriter.stream,
    config: {
      hosts: [{ name: 'bad\u001b]2;title\u0007host', base: 'http://127.0.0.1:2830' }],
      base: 'http://127.0.0.1:2830',
      colorMode: 'auto',
    },
    configError: null,
  })
  assert.equal(textWriter.text().includes('\x1b'), false, 'text output must not contain ESC')
  assert.equal(textWriter.text().includes('\x07'), false, 'text output must not contain BEL')

  // 2. Unknown --host with control sequences must also be stripped
  const argCtrlWriter = createMemoryWriter()
  const argCtrlRes = await runDoctor(['--host', 'nope\u001b]2;title\u0007', '--json'], {
    ...deps,
    stdout: argCtrlWriter.stream,
  })
  assert.equal(argCtrlRes.exitCode, 1)
  assert.equal(argCtrlWriter.text().includes('\x1b'), false)
  assert.equal(argCtrlWriter.text().includes('\x07'), false)

  // 3. Trailing --host or --host --json without value records a fail diagnostic cleanly
  const missingHostRes = await runDoctor(['--host'], {
    ...deps,
    stdout: createMemoryWriter().stream,
  })
  assert.equal(missingHostRes.exitCode, 1)
  assert.equal(missingHostRes.report.summary.status, 'fail')
  assert.ok(missingHostRes.report.checks.some(c => c.status === 'fail' && /--host/.test(c.message)))

  const missingHostJsonWriter = createMemoryWriter()
  const missingHostJsonRes = await runDoctor(['--host', '--json'], {
    ...deps,
    stdout: missingHostJsonWriter.stream,
  })
  assert.equal(missingHostJsonRes.exitCode, 1)
  const parsedMissing = JSON.parse(missingHostJsonWriter.text())
  assert.equal(parsedMissing.summary.status, 'fail')
  assert.ok(parsedMissing.checks.some(c => c.status === 'fail' && /--host/.test(c.message)))

  // 4. Empty DSH_TRAIL_BASE="" falls back to config.base instead of failing URL validation
  const emptyBaseRes = await runDoctor([], {
    ...deps,
    stdout: createMemoryWriter().stream,
    env: { ...deps.env, DSH_TRAIL_BASE: '' },
  })
  assert.equal(emptyBaseRes.exitCode, 0)
  assert.equal(emptyBaseRes.report.targetHost.base, 'http://127.0.0.1:2830')
})

test('doctor --all-hosts shares canonical auth readiness across hosts sharing .credentials.yaml or cookie_file', async () => {
  // Case 1: Multiple [[hosts]] sharing default .credentials.yaml (h1 loopback ok, h2 allow_insecure warn)
  const dir1 = sandbox()
  const { out: out1, cfgFile: cfgFile1, deps: deps1 } = makeHealthyDeps(dir1)
  fs.writeFileSync(cfgFile1, [
    '[[hosts]]',
    'name = "h1"',
    'base = "http://127.0.0.1:2830"',
    '',
    '[[hosts]]',
    'name = "h2"',
    'base = "http://192.168.1.50:2830"',
    'allow_insecure = true',
  ].join('\n'))

  const resSharedCreds = await runDoctor(['--all-hosts', '--json'], deps1)
  assert.equal(resSharedCreds.exitCode, 2, 'only warn from allow_insecure=true, no false rpc failure on h2')
  const parsed1 = JSON.parse(out1.text())
  assert.equal(parsed1.summary.fail, 0)
  assert.equal(parsed1.checks.find(c => c.id === 'host.rpc (h1)')?.status, 'ok')
  assert.equal(parsed1.checks.find(c => c.id === 'host.rpc (h2)')?.status, 'ok')
  assert.equal(parsed1.checks.find(c => c.id === 'host.url (h2)')?.status, 'warn')

  // Case 2: Multiple [[hosts]] sharing the same cookie_file
  const dir2 = sandbox()
  const { out: out2, cfgFile: cfgFile2, deps: deps2 } = makeHealthyDeps(dir2)
  const sharedCookie = path.join(dir2, 'shared.cookie')
  const rawCookie = 'dsh-auth-dGVzdA==.v1.eyJhdXRob3JpdHkiOiIxMjcuMC4wLjEifQ.c2lnbmF0dXJl'
  fs.writeFileSync(sharedCookie, rawCookie + '\n', { mode: 0o600 })
  fs.writeFileSync(cfgFile2, [
    '[[hosts]]',
    'name = "c1"',
    'base = "http://127.0.0.1:2830"',
    `cookie_file = ${JSON.stringify(sharedCookie)}`,
    '',
    '[[hosts]]',
    'name = "c2"',
    'base = "http://127.0.0.1:2831"',
    `cookie_file = ${JSON.stringify(sharedCookie)}`,
  ].join('\n'))

  const resSharedCookie = await runDoctor(['--all-hosts', '--json'], deps2)
  assert.equal(resSharedCookie.exitCode, 0)
  const parsed2 = JSON.parse(out2.text())
  assert.equal(parsed2.summary.fail, 0)
  assert.equal(parsed2.checks.find(c => c.id === 'host.rpc (c1)')?.status, 'ok')
  assert.equal(parsed2.checks.find(c => c.id === 'host.rpc (c2)')?.status, 'ok')
  assert.equal(out2.text().includes(rawCookie), false, 'shared cookie must remain redacted')
})

test('doctor uses aligned DEFAULT_CONFIG cleanly when config file does not exist', async () => {
  const dir = sandbox()
  const { cfgFile, deps } = makeHealthyDeps(dir)
  fs.rmSync(cfgFile)
  const missingPortRes = await runDoctor(['--json'], {
    ...deps,
    fetch: async () => new Response('unauthorized', { status: 401 }),
  })
  assert.equal(missingPortRes.exitCode, 0)
  const cfgCheck = missingPortRes.report.checks.find(c => c.id === 'config.file')
  assert.equal(cfgCheck?.status, 'ok')
  assert.match(cfgCheck?.message ?? '', /未创建（使用默认）/)
})

test('doctor 5 domain modules run independently with injected deps and reuse mintCookieFromSecret', async () => {
  const dir = sandbox()
  const { cfgDir, cacheDir, cfgFile, dshHome, token } = makeHealthyDeps(dir)
  const checks = []
  const secretBag = new Set()
  const addCheck = (category, id, status, message, hint = null, detail = null) => {
    const entry = { category, id, status, message, ...(hint ? { hint } : {}), ...(detail ? { detail } : {}) }
    checks.push(entry)
    return entry
  }

  checkRuntimeDomain({
    nodeVersion: '24.22.1',
    runtimeInfo: { mode: 'source', node: 'v24.22.1', platform: 'win32', arch: 'x64' },
    env: { COLORTERM: 'truecolor' },
    stdout: { isTTY: true, columns: 120, rows: 36 },
    platform: 'win32',
    config: DEFAULT_CONFIG,
    addCheck,
  })
  assert.equal(checks.find(c => c.id === 'runtime.node')?.status, 'ok')

  await checkConfigDaemonDomain({
    env: {},
    configExists: true,
    configError: null,
    configFile: cfgFile,
    config: { ...DEFAULT_CONFIG, hosts: [{ name: 'local', base: 'http://127.0.0.1:2830' }] },
    cacheDir,
    platform: 'win32',
    fsImpl: fs,
    secretBag,
    queryControlImpl: async () => null,
    looksLikeServeImpl: () => false,
    addCheck,
  })
  assert.equal(checks.find(c => c.id === 'daemon.pid')?.status, 'ok')

  const { targetHosts, hostResolveError } = resolveTargetHosts({
    parsedArgs: { allHosts: false, hostName: undefined, argError: null },
    config: { ...DEFAULT_CONFIG, hosts: [{ name: 'local', base: 'http://127.0.0.1:2830' }] },
    baseFromEnv: undefined,
  })
  assert.equal(hostResolveError, null)

  const hostAuthInfo = checkAuthDomain({
    targetHosts,
    baseFromEnv: undefined,
    config: DEFAULT_CONFIG,
    cookieFromEnv: undefined,
    configDir: cfgDir,
    home: dir,
    dshHome,
    platform: 'win32',
    fsImpl: fs,
    secretBag,
    addCheck,
  })
  assert.equal(hostAuthInfo.get('local')?.ready, true)

  checkToolsDomain({
    targetHosts,
    env: {},
    platform: 'win32',
    fsImpl: fs,
    whichImpl: cmd => `C:\\bin\\${cmd}.exe`,
    addCheck,
  })
  assert.equal(checks.find(c => c.id === 'tools.probe')?.status, 'ok')

  let seenCookie = null
  await checkHostsDomain({
    parsedArgs: { argError: null },
    targetHosts,
    hostResolveError,
    config: DEFAULT_CONFIG,
    hostAuthInfo,
    fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    createRpcImpl: ({ cookie }) => {
      seenCookie = cookie
      return async () => ({ items: [] })
    },
    secretBag,
    addCheck,
  })
  assert.equal(checks.find(c => c.id === 'host.rpc')?.status, 'ok')
  assert.ok(seenCookie && seenCookie.startsWith('dsh-auth-'))
  assert.equal(seenCookie.split('=')[0], mintCookieFromSecret(token, '127.0.0.1:2830').split('=')[0])
})
