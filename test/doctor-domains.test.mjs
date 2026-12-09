// Direct per-domain unit tests for src/cli/doctor/{runtime,config-daemon,auth,tools,hosts}.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkNodeVersion, checkRuntimeDomain } from '../src/cli/doctor/runtime.mjs'
import { checkConfigDaemonDomain } from '../src/cli/doctor/config-daemon.mjs'
import { checkAuthDomain } from '../src/cli/doctor/auth.mjs'
import {
  defaultWhich,
  isValidSshHost,
  isValidPort,
  checkToolsDomain,
} from '../src/cli/doctor/tools.mjs'
import { resolveTargetHosts, checkHostsDomain } from '../src/cli/doctor/hosts.mjs'
import { DEFAULT_CONFIG } from '../src/config.mjs'

function makeCheckCollector() {
  const checks = []
  const addCheck = (domain, id, status, summary, hint = null, detail = null) => {
    checks.push({ domain, id, status, summary, hint, detail })
  }
  return { checks, addCheck, byId: id => checks.find(c => c.id === id) }
}

function makeFakeFs(entries = {}) {
  const map = new Map(Object.entries(entries))
  return {
    existsSync(p) { return map.has(p) },
    statSync(p) {
      const entry = map.get(p)
      if (!entry) throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' })
      return {
        isDirectory: () => entry.type === 'dir',
        isFile: () => entry.type === 'file',
        mode: entry.mode ?? (entry.type === 'dir' ? 0o700 : 0o600),
      }
    },
    accessSync(p, mode) {
      const entry = map.get(p)
      if (!entry) throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' })
      if (entry.writable === false && (mode & fs.constants.W_OK)) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      if (entry.executable === false && fs.constants?.X_OK !== undefined && (mode & fs.constants.X_OK)) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
    },
    readFileSync(p) {
      const entry = map.get(p)
      if (!entry || entry.type !== 'file') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      if (entry.readError) throw entry.readError
      return entry.content ?? ''
    },
  }
}

test('doctor/runtime: checkNodeVersion and checkRuntimeDomain cover TTY, width, and POSIX locale', () => {
  assert.equal(checkNodeVersion('v22.19.0'), true)
  assert.equal(checkNodeVersion('24.0.1'), true)
  assert.equal(checkNodeVersion('v22.18.9'), false)
  assert.equal(checkNodeVersion('v20.11.0'), false)
  assert.equal(checkNodeVersion(''), false)

  // Healthy TTY + old Node fail
  const c1 = makeCheckCollector()
  checkRuntimeDomain({
    nodeVersion: 'v22.18.0',
    runtimeInfo: { node: 'v22.18.0', mode: 'source' },
    env: { COLORTERM: 'truecolor', LANG: 'C' },
    stdout: { isTTY: true, columns: 120, rows: 40 },
    platform: 'win32',
    config: DEFAULT_CONFIG,
    addCheck: c1.addCheck,
  })
  assert.equal(c1.byId('runtime.node').status, 'fail')
  assert.equal(c1.byId('runtime.terminal').status, 'ok')

  // Non-TTY warns
  const c2 = makeCheckCollector()
  checkRuntimeDomain({
    nodeVersion: 'v24.0.0',
    runtimeInfo: { node: 'v24.0.0', mode: 'bundle' },
    env: { TERM: 'xterm-256color' },
    stdout: { isTTY: false },
    platform: 'linux',
    config: DEFAULT_CONFIG,
    addCheck: c2.addCheck,
  })
  assert.equal(c2.byId('runtime.node').status, 'ok')
  assert.equal(c2.byId('runtime.terminal').status, 'warn')
  assert.match(c2.byId('runtime.terminal').summary, /非 TTY/)

  // Narrow TTY warns
  const c3 = makeCheckCollector()
  checkRuntimeDomain({
    nodeVersion: 'v24.0.0',
    runtimeInfo: { node: 'v24.0.0', mode: 'sea' },
    env: {},
    stdout: { isTTY: true, columns: 50, rows: 24 },
    platform: 'linux',
    config: DEFAULT_CONFIG,
    addCheck: c3.addCheck,
  })
  assert.equal(c3.byId('runtime.terminal').status, 'warn')
  assert.match(c3.byId('runtime.terminal').summary, /终端较窄/)

  // Non-UTF-8 POSIX locale warns
  const c4 = makeCheckCollector()
  checkRuntimeDomain({
    nodeVersion: 'v24.0.0',
    runtimeInfo: { node: 'v24.0.0', mode: 'source' },
    env: { LC_ALL: 'POSIX' },
    stdout: { isTTY: true, columns: 100, rows: 30 },
    platform: 'darwin',
    config: DEFAULT_CONFIG,
    addCheck: c4.addCheck,
  })
  assert.equal(c4.byId('runtime.terminal').status, 'warn')
  assert.match(c4.byId('runtime.terminal').summary, /非 UTF-8/)
})

test('doctor/config-daemon: validates config states, cacheDir permissions, and daemon pid/IPC', async () => {
  const root = path.resolve('/fake-root')
  const cacheDir = path.join(root, 'cache')
  const pidPath = path.join(cacheDir, 'serve.pid')

  // 1. Missing config, missing cacheDir with writable parent, no pid
  const c1 = makeCheckCollector()
  await checkConfigDaemonDomain({
    env: { DSH_TRAIL_CONFIG: '/x/cfg.toml' },
    configExists: false,
    configError: null,
    configFile: '/x/cfg.toml',
    config: DEFAULT_CONFIG,
    cacheDir,
    platform: 'linux',
    fsImpl: makeFakeFs({ [root]: { type: 'dir', writable: true } }),
    secretBag: new Set(),
    queryControlImpl: async () => null,
    looksLikeServeImpl: () => false,
    run: null,
    addCheck: c1.addCheck,
  })
  assert.equal(c1.byId('config.file').status, 'ok')
  assert.equal(c1.byId('config.file').detail, 'source=DSH_TRAIL_CONFIG')
  assert.equal(c1.byId('config.cacheDir').status, 'ok')
  assert.equal(c1.byId('daemon.pid').status, 'ok')

  // 2. Broken config, POSIX permissive cacheDir (0o755), live IPC serve.pid
  const c2 = makeCheckCollector()
  const secrets = new Set()
  await checkConfigDaemonDomain({
    env: {},
    configExists: true,
    configError: 'unexpected token',
    configFile: '/y/cfg.toml',
    config: DEFAULT_CONFIG,
    cacheDir,
    platform: 'linux',
    fsImpl: makeFakeFs({
      [cacheDir]: { type: 'dir', writable: true, mode: 0o755 },
      [pidPath]: { type: 'file', content: JSON.stringify({ pid: 4321, nonce: 'sec-nonce', sessions: ['s1'] }) },
    }),
    secretBag: secrets,
    queryControlImpl: async () => ({ ok: true, status: { sessions: ['s1', 's2'] } }),
    looksLikeServeImpl: () => false,
    run: null,
    addCheck: c2.addCheck,
  })
  assert.equal(c2.byId('config.file').status, 'fail')
  assert.equal(c2.byId('config.cacheDir').status, 'warn')
  assert.equal(c2.byId('daemon.pid').status, 'ok')
  assert.match(c2.byId('daemon.pid').summary, /2 个会话/)
  assert.equal(secrets.has('sec-nonce'), true)

  // 3. Cache path is a file -> fail; legacy pid without nonce on win32 -> warn
  const c3 = makeCheckCollector()
  await checkConfigDaemonDomain({
    env: {},
    configExists: true,
    configError: null,
    configFile: '/z/cfg.toml',
    config: { ...DEFAULT_CONFIG, hosts: [{ name: 'h1', base: 'http://127.0.0.1:3080' }] },
    cacheDir,
    platform: 'win32',
    fsImpl: makeFakeFs({
      [cacheDir]: { type: 'file' },
      [pidPath]: { type: 'file', content: '9999' },
    }),
    secretBag: new Set(),
    queryControlImpl: async () => null,
    looksLikeServeImpl: () => true,
    run: null,
    addCheck: c3.addCheck,
  })
  assert.equal(c3.byId('config.file').status, 'ok')
  assert.equal(c3.byId('config.cacheDir').status, 'fail')
  assert.equal(c3.byId('daemon.pid').status, 'warn')
  assert.match(c3.byId('daemon.pid').summary, /无 nonce/)
})

test('doctor/auth: validates cookie_file, .credentials.yaml, dedup, ~ expansion, and POSIX modes', () => {
  const home = path.resolve('/home/alice')
  const cfgDir = path.join(home, '.dsh-trail')
  const dshHome = path.join(home, '.dsh')
  const cookiePath = path.join(home, 'cookies', 'host.cookie')
  const credsPath = path.join(dshHome, '.credentials.yaml')
  const validSecret = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64url')

  // 1. Valid cookie_file (~ expansion) + valid .credentials.yaml with POSIX permissive mode
  const c1 = makeCheckCollector()
  const secrets1 = new Set()
  const info1 = checkAuthDomain({
    targetHosts: [
      { name: 'remote', cookie_file: '~/cookies/host.cookie' },
      { name: 'local', base: 'http://127.0.0.1:3080' },
      { name: 'local2', base: 'http://127.0.0.1:3080' }, // deduped with local
    ],
    baseFromEnv: undefined,
    config: DEFAULT_CONFIG,
    cookieFromEnv: undefined,
    configDir: cfgDir,
    home,
    dshHome,
    platform: 'linux',
    fsImpl: makeFakeFs({
      [path.dirname(cookiePath)]: { type: 'dir', mode: 0o700 },
      [cookiePath]: { type: 'file', mode: 0o600, content: 'dsh-auth-abc=sig.payload\n' },
      [dshHome]: { type: 'dir', mode: 0o755 },
      [credsPath]: { type: 'file', mode: 0o644, content: `browser-session:\n  secret: "${validSecret}"\n` },
    }),
    secretBag: secrets1,
    addCheck: c1.addCheck,
  })
  assert.equal(info1.get('remote').ready, true)
  assert.equal(info1.get('local').ready, true)
  assert.equal(info1.get('local2'), info1.get('local'))
  assert.equal(secrets1.has('dsh-auth-abc=sig.payload'), true)
  assert.equal(secrets1.has(validSecret), true)
  assert.equal(c1.byId('auth.permissions (remote)').status, 'ok')
  assert.equal(c1.byId('auth.permissions (local)').status, 'warn')

  // 2. Malformed cookie_file (multiline / invalid format) & short secret
  const c2 = makeCheckCollector()
  const badCookie = path.join(cfgDir, 'rel.cookie')
  const info2 = checkAuthDomain({
    targetHosts: [{ name: 'bad', cookie_file: 'rel.cookie' }],
    baseFromEnv: undefined,
    config: DEFAULT_CONFIG,
    cookieFromEnv: undefined,
    configDir: cfgDir,
    home,
    dshHome,
    platform: 'win32',
    fsImpl: makeFakeFs({
      [badCookie]: { type: 'file', content: 'not-a-valid-cookie' },
    }),
    secretBag: new Set(),
    addCheck: c2.addCheck,
  })
  assert.equal(info2.get('bad').ready, false)
  assert.equal(c2.byId('auth.source').status, 'ok')
  assert.equal(c2.byId('auth.format').status, 'fail')
  assert.equal(c2.byId('auth.permissions').status, 'ok')

  const c3 = makeCheckCollector()
  const shortSecret = Buffer.from('short').toString('base64url')
  checkAuthDomain({
    targetHosts: [],
    baseFromEnv: undefined,
    config: DEFAULT_CONFIG,
    cookieFromEnv: undefined,
    configDir: cfgDir,
    home,
    dshHome,
    platform: 'win32',
    fsImpl: makeFakeFs({
      [credsPath]: { type: 'file', content: `browser-session:\n  secret: "${shortSecret}"\n` },
    }),
    secretBag: new Set(),
    addCheck: c3.addCheck,
  })
  assert.equal(c3.byId('auth.format').status, 'fail')
  assert.match(c3.byId('auth.format').summary, /不足 16 字节/)
})

test('doctor/tools: validates defaultWhich, SSH/port guards, and per-OS probe checks', () => {
  assert.equal(isValidSshHost('devbox'), true)
  assert.equal(isValidSshHost('-oProxyCommand=id'), false)
  assert.equal(isValidSshHost('host name'), false)
  assert.equal(isValidSshHost(''), false)
  assert.equal(isValidPort(22), true)
  assert.equal(isValidPort(65535), true)
  assert.equal(isValidPort(0), false)
  assert.equal(isValidPort(65536), false)
  assert.equal(isValidPort(1.5), false)

  // defaultWhich on win32 & posix
  const winFs = makeFakeFs({
    'C:\\tools\\dsh.CMD': { type: 'file' },
  })
  assert.equal(
    defaultWhich('dsh', { PATH: 'C:\\missing;C:\\tools', PATHEXT: '.EXE;.CMD' }, 'win32', winFs),
    'C:\\tools\\dsh.CMD',
  )
  const nixFs = makeFakeFs({
    '/usr/bin/ss': { type: 'file', executable: true },
    '/usr/bin/noexec': { type: 'file', executable: false },
  })
  assert.equal(defaultWhich('ss', { PATH: '/usr/bin' }, 'linux', nixFs), '/usr/bin/ss')
  assert.equal(defaultWhich('noexec', { PATH: '/usr/bin' }, 'linux', nixFs), null)
  assert.equal(defaultWhich('/usr/bin/ss', {}, 'linux', nixFs), '/usr/bin/ss')

  // Invalid SSH param -> fail
  const cBadSsh = makeCheckCollector()
  checkToolsDomain({
    targetHosts: [{ name: 'evil', ssh: '-bad', ssh_local_port: 2830 }],
    env: {},
    platform: 'linux',
    fsImpl: makeFakeFs({ '/proc': { type: 'dir' } }),
    whichImpl: cmd => (cmd === 'ss' || cmd === 'dsh' ? `/usr/bin/${cmd}` : null),
    run: () => 'OpenSSH_9.0',
    addCheck: cBadSsh.addCheck,
  })
  assert.equal(cBadSsh.byId('tools.ssh').status, 'fail')
  assert.equal(cBadSsh.byId('tools.dsh').status, 'ok')
  assert.equal(cBadSsh.byId('tools.probe').status, 'ok')

  // Valid SSH with mocked runner + darwin missing lsof -> warn
  const cDarwin = makeCheckCollector()
  checkToolsDomain({
    targetHosts: [{ name: 'mac-box', ssh: 'mac@host', ssh_local_port: 13080, ssh_remote_port: 3080 }],
    env: {},
    platform: 'darwin',
    fsImpl: makeFakeFs({}),
    whichImpl: cmd => (cmd === 'ps' ? '/bin/ps' : null),
    run: () => 'OpenSSH_9.6p1',
    addCheck: cDarwin.addCheck,
  })
  assert.equal(cDarwin.byId('tools.ssh').status, 'ok')
  assert.equal(cDarwin.byId('tools.ssh').summary, 'OpenSSH_9.6p1')
  assert.equal(cDarwin.byId('tools.dsh').status, 'warn')
  assert.equal(cDarwin.byId('tools.probe').status, 'warn')
  assert.match(cDarwin.byId('tools.probe').summary, /lsof/)
})

test('doctor/hosts: validates resolveTargetHosts, transport policy, probe kinds, and RPC', async () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    base: 'http://127.0.0.1:2830',
    hosts: [
      { name: 'local', base: 'http://127.0.0.1:2830' },
      { name: 'lan-blocked', base: 'http://192.168.1.50:3080', allow_insecure: false },
    ],
  }

  const rMissing = resolveTargetHosts({
    parsedArgs: { hostName: 'nonexistent', allHosts: false, argError: null },
    config: cfg,
    baseFromEnv: undefined,
  })
  assert.match(rMissing.hostResolveError, /nonexistent/)

  const rAll = resolveTargetHosts({
    parsedArgs: { allHosts: true, argError: null },
    config: cfg,
    baseFromEnv: undefined,
  })
  assert.equal(rAll.hostResolveError, null)
  assert.equal(rAll.targetHosts.length, 2)

  // Non-loopback blocked + loopback probe redirect + auth ok + RPC ok
  const secret = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64url')
  const c1 = makeCheckCollector()
  const secretBag = new Set()
  await checkHostsDomain({
    parsedArgs: { argError: null },
    targetHosts: [
      { name: 'lan-blocked', base: 'http://192.168.1.50:3080', allow_insecure: false },
      { name: 'local', base: 'http://127.0.0.1:2830', allow_insecure: false },
    ],
    hostResolveError: null,
    config: cfg,
    hostAuthInfo: new Map([
      ['local', { ready: true, isCookieFile: false, tokenOrCookie: secret }],
    ]),
    fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    looksLikeHostImpl: async () => true,
    createRpcImpl: () => async () => ({ items: [{ id: 's1' }, { id: 's2' }] }),
    secretBag,
    addCheck: c1.addCheck,
  })
  assert.equal(c1.byId('host.url (lan-blocked)').status, 'fail')
  assert.equal(c1.byId('host.url (local)').status, 'ok')
  assert.equal(c1.byId('host.probe (local)').status, 'ok')
  assert.equal(c1.byId('host.rpc (local)').status, 'ok')
  assert.match(c1.byId('host.rpc (local)').summary, /2 个会话/)
  assert.equal(secretBag.size, 1)

  // Probe occupied (200) vs RPC 401
  const c2 = makeCheckCollector()
  await checkHostsDomain({
    parsedArgs: { argError: '--unknown' },
    targetHosts: [{ name: 'local', base: 'http://127.0.0.1:2830', allow_insecure: false }],
    hostResolveError: null,
    config: cfg,
    hostAuthInfo: new Map([['local', { ready: true, isCookieFile: true, tokenOrCookie: 'dsh-auth-a=b' }]]),
    fetchImpl: async () => new Response('hello', { status: 200 }),
    looksLikeHostImpl: undefined,
    createRpcImpl: () => async () => ({}),
    secretBag: new Set(),
    addCheck: c2.addCheck,
  })
  assert.equal(c2.byId('cli.args').status, 'fail')
  assert.equal(c2.byId('host.probe').status, 'fail')
  assert.match(c2.byId('host.probe').summary, /占用/)
})
