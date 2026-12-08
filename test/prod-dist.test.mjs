import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'
import { WebSocketServer } from 'ws'
import { parseConfigText, sampleConfig } from '../src/config.mjs'
import { buildBundles } from '../scripts/build-bundle.mjs'
import {
  SEA_FUSE,
  binaryNameFor,
  findWindowsSigntool,
  parseSeaCliArgs,
  postjectArgsFor,
  resolvePostjectCli,
} from '../scripts/build-sea.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const escapeRe = text => String(text).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

function listFilesExceptLocal(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const rel = path.relative(ROOT, full).replace(/\\/g, '/')
    if (rel === 'deploy/local' || rel.startsWith('deploy/local/')) continue
    if (entry.isDirectory()) {
      results.push(...listFilesExceptLocal(full))
    } else if (entry.isFile()) {
      results.push(full)
    }
  }
  return results
}

test('package.json satisfies standalone product distribution manifest contract', () => {
  const pkg = MANIFEST
  // A published version is a plain semver triple; pinning the exact number here
  // only meant every release had to edit this test too.
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u, 'version is a semver release or pre-release: ' + pkg.version)
  assert.equal(Object.hasOwn(pkg, 'private'), false)
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.types, './types/index.d.ts')
  assert.deepEqual(pkg.exports, {
    '.': {
      types: './types/index.d.ts',
      import: './dist/api.mjs',
    },
    // The headless client on its own: importing this must not drag the TUI in.
    './core': {
      types: './types/core.d.ts',
      import: './dist/core.mjs',
    },
  })
  assert.deepEqual(pkg.bin, { 'dsh-trail': './dist/dsh-trail.mjs' })
  assert.deepEqual(pkg.files, [
    'dist/dsh-trail.mjs',
    'dist/api.mjs',
    'dist/core.mjs',
    'types/index.d.ts',
    'types/core.d.ts',
    'deploy/config.example.toml',
    'README.md',
    'LICENSE',
  ])
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0)
  for (const dep of ['smol-toml', 'ws', 'esbuild', 'postject']) {
    assert.ok(pkg.devDependencies?.[dep], `missing devDependency: ${dep}`)
  }
  assert.equal(pkg.scripts?.build, 'node scripts/build-bundle.mjs')
  assert.equal(pkg.scripts?.['build:sea'], 'node scripts/build-sea.mjs')
  assert.equal(pkg.scripts?.prepack, 'npm run build')
  assert.equal(pkg.scripts?.test, 'node --test test/*.test.mjs')
  assert.equal(pkg.scripts?.['test:live'], 'node --test test/integration/*.test.mjs')
  assert.ok(fs.existsSync(path.join(ROOT, 'LICENSE')))
  assert.ok(fs.existsSync(path.join(ROOT, 'types', 'index.d.ts')))
})

test('.gitignore ignores local backups, bundle outputs, executables, and SEA blobs', () => {
  const lines = fs
    .readFileSync(path.join(ROOT, '.gitignore'), 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  for (const pattern of ['node_modules/', '*.tgz', '*.bak-*', 'deploy/local/', 'dist/', '*.exe', '*.blob']) {
    assert.ok(lines.includes(pattern), `missing .gitignore rule: ${pattern}`)
  }
})

test('deploy/ is de-personalized and preserves deploy/local/ backups when present', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'deploy', 'cloud-server.toml')), false)

  const trackedDeployFiles = listFilesExceptLocal(path.join(ROOT, 'deploy'))
  assert.ok(trackedDeployFiles.length >= 6)
  for (const file of trackedDeployFiles) {
    const content = fs.readFileSync(file, 'utf8')
    assert.equal(/dsh-kokonoe|cloud-server|DSH_workspace/i.test(content), false, `personal trace in ${file}`)
  }

  const localDir = path.join(ROOT, 'deploy', 'local')
  if (fs.existsSync(localDir)) {
    const backupToml = path.join(localDir, 'cloud-server.toml')
    const backupSh = path.join(localDir, 'dsh-trail.sh')
    assert.ok(fs.existsSync(backupToml), 'deploy/local/cloud-server.toml backup exists')
    assert.ok(fs.existsSync(backupSh), 'deploy/local/dsh-trail.sh backup exists')
    if (fs.existsSync(path.join(ROOT, '.git'))) {
      execFileSync('git', ['check-ignore', '-q', 'deploy/local/cloud-server.toml'], { cwd: ROOT })
      execFileSync('git', ['check-ignore', '-q', 'deploy/local/dsh-trail.sh'], { cwd: ROOT })
    }
  }
})

test('deploy/config.example.toml matches sampleConfig() and parses cleanly', () => {
  const examplePath = path.join(ROOT, 'deploy', 'config.example.toml')
  const raw = fs.readFileSync(examplePath, 'utf8')
  assert.equal(raw.includes('\r\n'), false, 'config.example.toml must use LF line endings')
  assert.equal(raw, sampleConfig())
  const parsed = parseToml(raw)
  assert.equal(parsed.base, 'http://127.0.0.1:3080')
  const validated = parseConfigText(raw, examplePath)
  assert.equal(validated.base, 'http://127.0.0.1:3080')
})

test('deploy launcher and cross-platform foreground service templates match contract', () => {
  const sh = fs.readFileSync(path.join(ROOT, 'deploy', 'dsh-trail.sh'), 'utf8')
  assert.equal(sh.includes('\r\n'), false, 'dsh-trail.sh must use LF')
  assert.match(sh, /^#!\/usr\/bin\/env bash\n/)
  assert.match(sh, /DSH_HOME="\$\{DSH_HOME:-\$HOME\/\.dsh\}"/)
  assert.equal(/DSH_TRAIL_CONFIG=/.test(sh), false)
  for (const probe of ['dist/dsh-trail', 'dist/dsh-trail.mjs', 'src/main.mjs', 'command -v dsh-trail']) {
    assert.ok(sh.includes(probe), `dsh-trail.sh missing ${probe}`)
  }

  const systemd = fs.readFileSync(path.join(ROOT, 'deploy', 'systemd', 'dsh-trail-serve.service'), 'utf8')
  assert.match(systemd, /Type=simple/)
  assert.match(systemd, /serve --recent 5/)
  assert.equal(/--detach/.test(systemd), false)
  assert.match(systemd, /UMask=0077/)

  const launchd = fs.readFileSync(path.join(ROOT, 'deploy', 'launchd', 'com.dsh-trail.serve.plist'), 'utf8')
  assert.match(launchd, /com\.dsh-trail\.serve/)
  assert.match(launchd, /<string>serve<\/string>/)
  assert.match(launchd, /<string>--recent<\/string>/)
  assert.match(launchd, /<string>5<\/string>/)
  assert.equal(/--detach/.test(launchd), false)
  assert.match(launchd, /\/Users\/__USER__\/Library\/Logs\/dsh-trail\//)

  const psReg = fs.readFileSync(path.join(ROOT, 'deploy', 'windows', 'register-serve-task.ps1'), 'utf8')
  assert.match(psReg, /'serve', '--recent'/)
  assert.match(psReg, /-RunLevel Limited/)
  assert.equal(/--detach/.test(psReg), false)

  const psUnreg = fs.readFileSync(path.join(ROOT, 'deploy', 'windows', 'unregister-serve-task.ps1'), 'utf8')
  assert.match(psUnreg, /Unregister-ScheduledTask/)
})

test('deploy/launchd/com.dsh-trail.serve.plist satisfies XML 1.0 comment and plist structure rules', () => {
  const plistPath = path.join(ROOT, 'deploy', 'launchd', 'com.dsh-trail.serve.plist')
  const raw = fs.readFileSync(plistPath, 'utf8')
  assert.equal(raw.includes('\r\n'), false, 'plist must use LF line endings')
  assert.match(raw, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n/)
  assert.match(raw, /<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN"/)
  assert.match(raw, /<plist version="1\.0">[\s\S]*<\/plist>\s*$/)

  const comments = [...raw.matchAll(/<!--([\s\S]*?)-->/g)]
  assert.ok(comments.length >= 2, 'expected explanatory XML comments in plist')
  for (const [, body] of comments) {
    assert.equal(body.includes('--'), false, `XML comment must not contain "--": ${body}`)
    assert.equal(body.endsWith('-'), false, `XML comment must not end with "-" before "-->": ${body}`)
  }

  for (const tag of ['dict', 'array', 'key', 'string', 'integer']) {
    const opens = raw.match(new RegExp(`<${tag}>`, 'g'))?.length ?? 0
    const closes = raw.match(new RegExp(`</${tag}>`, 'g'))?.length ?? 0
    assert.equal(opens, closes, `unbalanced <${tag}> tags in plist (${opens} vs ${closes})`)
  }

  if (process.platform === 'win32') {
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const parsed = spawnSync(
      psExe,
      ['-NoProfile', '-Command', '$doc = [xml](Get-Content -LiteralPath $env:PLIST_PATH -Raw); Write-Output $doc.DocumentElement.Name'],
      { encoding: 'utf8', env: { ...process.env, PLIST_PATH: plistPath }, timeout: 15000 },
    )
    assert.equal(parsed.status, 0, parsed.stderr)
    assert.equal(parsed.stdout.trim(), 'plist')
  }
})

test('deploy/windows/register-serve-task.ps1 quotes spaced args and rejects embedded quotes or newlines', t => {
  const psPath = path.join(ROOT, 'deploy', 'windows', 'register-serve-task.ps1')
  const raw = fs.readFileSync(psPath, 'utf8')
  assert.equal(raw.includes('\r\n'), false, 'register-serve-task.ps1 must use LF line endings')
  assert.match(raw, /Format-TaskArgument/)
  assert.match(raw, /'ExecutablePath'[\s\S]*'HostName'[\s\S]*'CacheDir'/)
  assert.match(raw, /\[\\"\\r\\n\]|\["\\r\\n\]/)

  if (process.platform === 'win32') {
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    // -ExecutionPolicy Bypass only outranks the LocalMachine scope. A domain
    // policy (MachinePolicy/UserPolicy) outranks the command line, and these
    // cases would then fail for a reason that is not the script's fault.
    const policy = spawnSync(psExe, ['-NoProfile', '-Command',
      '(Get-ExecutionPolicy -List | Where-Object { $_.Scope -in @("MachinePolicy","UserPolicy") -and $_.ExecutionPolicy -ne "Undefined" }).Count',
    ], { encoding: 'utf8', timeout: 10000 })
    if (Number(String(policy.stdout ?? '').trim() || 0) > 0) {
      t.skip('a MachinePolicy/UserPolicy execution policy outranks -ExecutionPolicy Bypass')
      return
    }
    const mockPrelude = [
      '$ErrorActionPreference = "Stop"',
      'function New-ScheduledTaskAction { param($Execute, $Argument, $WorkingDirectory) [pscustomobject]@{ Execute = $Execute; Argument = $Argument; WorkingDirectory = $WorkingDirectory } }',
      'function New-ScheduledTaskTrigger { param([switch]$AtLogOn, $User) @{} }',
      'function New-ScheduledTaskPrincipal { param($UserId, $LogonType, $RunLevel) @{} }',
      'function New-ScheduledTaskSettingsSet { param([switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, $RestartCount, $RestartInterval, $ExecutionTimeLimit, $MultipleInstances) @{} }',
      'function Register-ScheduledTask { param($TaskName, $Action, $Trigger, $Principal, $Settings, [switch]$Force) $global:capturedAction = $Action }',
    ].join('; ')

    const quoteRes = spawnSync(
      psExe,
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `${mockPrelude}; & $env:PS_PATH -ExecutablePath $env:TEST_EXEC -HostName $env:TEST_HOST -CacheDir $env:TEST_CACHE | Out-Null; $global:capturedAction | ConvertTo-Json -Compress`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PS_PATH: psPath,
          TEST_EXEC: 'C:\\Program Files\\dsh-trail\\dsh-trail.exe',
          TEST_HOST: 'my host',
          TEST_CACHE: 'C:\\Users\\Jane Doe\\my cache dir',
        },
        timeout: 15000,
      },
    )
    assert.equal(quoteRes.status, 0, quoteRes.stderr)
    const captured = JSON.parse(quoteRes.stdout.trim())
    assert.equal(captured.Execute, 'C:\\Program Files\\dsh-trail\\dsh-trail.exe')
    assert.equal(captured.Argument, 'serve --recent 5 --host "my host" --cache-dir "C:\\Users\\Jane Doe\\my cache dir"')

    const trailingSlashRes = spawnSync(
      psExe,
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `${mockPrelude}; & $env:PS_PATH -ExecutablePath $env:TEST_EXEC -CacheDir $env:TEST_CACHE | Out-Null; Write-Output $global:capturedAction.Argument`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PS_PATH: psPath,
          TEST_EXEC: 'C:\\Tools\\dsh-trail.exe',
          TEST_CACHE: 'C:\\Users\\Jane Doe\\my cache dir\\',
        },
        timeout: 15000,
      },
    )
    assert.equal(trailingSlashRes.status, 0, trailingSlashRes.stderr)
    assert.equal(trailingSlashRes.stdout.trim(), 'serve --recent 5 --cache-dir "C:\\Users\\Jane Doe\\my cache dir\\\\"')

    for (const [field, badVal] of [
      ['TEST_HOST', 'bad"host'],
      ['TEST_CACHE', 'C:\\bad\ndir'],
      ['TEST_EXEC', 'C:\\bad\rpath.exe'],
    ]) {
      const badEnv = {
        ...process.env,
        PS_PATH: psPath,
        TEST_EXEC: 'C:\\Tools\\dsh-trail.exe',
        TEST_HOST: 'safe-host',
        TEST_CACHE: 'C:\\Tools\\cache',
        [field]: badVal,
      }
      const badRes = spawnSync(
        psExe,
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `${mockPrelude}; & $env:PS_PATH -ExecutablePath $env:TEST_EXEC -HostName $env:TEST_HOST -CacheDir $env:TEST_CACHE | Out-Null`,
        ],
        { encoding: 'utf8', env: badEnv, timeout: 15000 },
      )
      assert.notEqual(badRes.status, 0, `expected failure for ${field}`)
      assert.match(badRes.stderr, /must not contain double quotes or CR\/LF/)
    }
  }
})

test('sea-config.json, build-sea helpers, and 6-platform release workflow are valid', () => {
  const seaCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'sea-config.json'), 'utf8'))
  assert.equal(seaCfg.main, 'dist/dsh-trail.cjs')
  assert.equal(seaCfg.output, 'dist/sea-prep.blob')
  assert.equal(seaCfg.disableExperimentalSEAWarning, true)
  assert.equal(seaCfg.useSnapshot, false)
  assert.equal(seaCfg.useCodeCache, true)
  assert.equal(seaCfg.assets?.['config.example.toml'], 'deploy/config.example.toml')

  assert.equal(binaryNameFor('win32'), 'dsh-trail.exe')
  assert.equal(binaryNameFor('linux'), 'dsh-trail')
  assert.equal(binaryNameFor('darwin', 'darwin-arm64'), 'dsh-trail-darwin-arm64')
  assert.equal(binaryNameFor('win32', 'win32-arm64'), 'dsh-trail-win32-arm64.exe')

  const macArgs = postjectArgsFor({ outPath: 'dist/dsh-trail', platform: 'darwin' })
  assert.ok(macArgs.includes(SEA_FUSE))
  assert.ok(macArgs.includes('--macho-segment-name'))
  assert.ok(macArgs.includes('NODE_SEA'))

  const linuxArgs = postjectArgsFor({ outPath: 'dist/dsh-trail', platform: 'linux' })
  assert.equal(linuxArgs.includes('--macho-segment-name'), false)

  assert.deepEqual(parseSeaCliArgs(['--out', 'dist/custom', '--rebuild']), { out: 'dist/custom', rebuild: true })
  assert.ok(fs.existsSync(resolvePostjectCli(ROOT)))

  const mockKits = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-kits-'))
  try {
    for (const rel of [
      '10/bin/10.0.19041.0/arm/signtool.exe',
      '10/bin/10.0.19041.0/x64/signtool.exe',
      '10/bin/10.0.22621.0/arm/signtool.exe',
      '10/bin/10.0.22621.0/arm64/signtool.exe',
      '10/bin/10.0.22621.0/x64/signtool.exe',
    ]) {
      const target = path.join(mockKits, rel)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, 'stub')
    }
    assert.equal(
      findWindowsSigntool(mockKits, 'x64', { skipWhere: true }),
      path.join(mockKits, '10/bin/10.0.22621.0/x64/signtool.exe'),
    )
    assert.equal(
      findWindowsSigntool(mockKits, 'arm64', { skipWhere: true }),
      path.join(mockKits, '10/bin/10.0.22621.0/arm64/signtool.exe'),
    )
  } finally {
    fs.rmSync(mockKits, { recursive: true, force: true })
  }

  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8')
  for (const target of ['win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64']) {
    assert.ok(workflow.includes(target), `workflow missing target ${target}`)
  }
  assert.ok(workflow.includes('macos-15'))
  assert.ok(workflow.includes('macos-15-intel'))
  assert.equal(/macos-13|macos-14/.test(workflow), false)
  assert.ok(workflow.includes('SHA256SUMS.txt'))
  assert.ok(workflow.includes('dist/dsh-trail.mjs'))
})

test('buildBundles produces standalone ESM/CJS bundles with licenses and runs in isolated sandbox', async () => {
  // esbuild cannot write into the OS temp dir on this host: its Go process gets
  // "Access is denied" there while Node's own fs writes succeed, so this scratch
  // dir stays inside the repo. .gitignore covers test/.tmp-* if a run is killed.
  const tmpRoot = fs.mkdtempSync(path.join(ROOT, 'test', '.tmp-bundle-'))
  try {
    const outdir = path.join(tmpRoot, 'out')
    const built = await buildBundles({ root: ROOT, outdir, quiet: true })
    assert.ok(fs.existsSync(built.esmPath))
    assert.ok(fs.existsSync(built.cjsPath))
    assert.ok(fs.existsSync(built.apiPath))
  assert.ok(fs.existsSync(built.corePath))
    assert.ok(built.esmBytes > 100_000)
    assert.ok(built.cjsBytes > 100_000)
    assert.ok(built.apiBytes > 100_000)

    const esmText = fs.readFileSync(built.esmPath, 'utf8')
    const cjsText = fs.readFileSync(built.cjsPath, 'utf8')
    const apiText = fs.readFileSync(built.apiPath, 'utf8')
    const [line1 = '', line2 = ''] = esmText.split(/\r?\n/, 2)
    assert.ok(line1.startsWith('#!/usr/bin/env node'))
    assert.equal(line2.startsWith('#!'), false)
    assert.equal(apiText.startsWith('#!'), false, 'dist/api.mjs must not have a CLI shebang')

    for (const [label, content] of [['esm', esmText], ['cjs', cjsText], ['api', apiText]]) {
      assert.match(content, /Squirrel Chat|BSD-3-Clause/, `${label} missing smol-toml license`)
      assert.match(content, /Einar Otto Stangvik|MIT License/, `${label} missing ws license`)
    }

    // Copy ESM bundle alone into an empty sandbox directory (no src/, no node_modules/, no package.json)
    const sandboxBin = path.join(tmpRoot, 'sandbox', 'dsh-trail.mjs')
    fs.mkdirSync(path.dirname(sandboxBin), { recursive: true })
    fs.copyFileSync(built.esmPath, sandboxBin)

    const env = {
      ...process.env,
      DSH_HOME: path.join(tmpRoot, 'dsh-home'),
      DSH_TRAIL_CONFIG: path.join(tmpRoot, 'cfg', 'config.toml'),
      DSH_TRAIL_CACHE: path.join(tmpRoot, 'cache'),
    }
    const runBundle = args => spawnSync(process.execPath, [sandboxBin, ...args], {
      cwd: path.dirname(sandboxBin),
      encoding: 'utf8',
      timeout: 20000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })

    const ver = runBundle(['--version'])
    assert.equal(ver.status, 0, ver.stderr)
    // Compare against the manifest instead of a literal: pinning the number here
    // made every release edit this file, and forgetting to is exactly how the tag
    // got published with red CI.
    assert.match(ver.stdout, new RegExp(escapeRe(MANIFEST.version)))
    assert.match(ver.stdout, /bundle/)

    const help = runBundle(['--help'])
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, new RegExp('dsh-trail ' + escapeRe(MANIFEST.version)))

    const where = runBundle(['where'])
    assert.equal(where.status, 0, where.stderr)
    const whereJson = JSON.parse(where.stdout)
    assert.equal(whereJson.runtime, 'bundle')
    assert.equal(whereJson.version, MANIFEST.version)

    const init = runBundle(['init'])
    assert.equal(init.status, 0, init.stderr)
    const cfgRaw = fs.readFileSync(env.DSH_TRAIL_CONFIG, 'utf8')
    assert.equal(parseToml(cfgRaw).base, 'http://127.0.0.1:3080')

    const doc = runBundle(['doctor', '--json'])
    assert.equal(doc.status, 1, doc.stderr)
    const docJson = JSON.parse(doc.stdout)
    assert.equal(docJson.runtime?.mode, 'bundle')
    assert.ok(Array.isArray(docJson.checks) && docJson.checks.length >= 8)

    // Verify bundled ws masks >48-byte WebSocket frames without hitting broken bufferutil stub
    const cFile = path.join(tmpRoot, 'cookie')
    fs.writeFileSync(cFile, 'dsh-auth-dGVzdA==.v1.e30.c2ln')
    const server = http.createServer((req, res) => {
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
              value: {
                type: 'snapshot',
                sessionId: 's-ws-bundle',
                cursor: 1,
                records: [{ seq: 1, type: 'assistant/message', data: { content: [{ type: 'text', text: 'hello bundle ws' }] } }],
              },
            }))
            ws.send(JSON.stringify({ type: 'end', streamId: msg.streamId }))
          }
        } catch {}
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    try {
      const wsRes = await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [sandboxBin, '--cookie-file', cFile, 'tail', 's-ws-bundle', '1'],
          {
            cwd: path.dirname(sandboxBin),
            env: { ...env, DSH_TRAIL_BASE: `http://127.0.0.1:${port}` },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', d => { stdout += d })
        child.stderr.on('data', d => { stderr += d })
        const timer = setTimeout(() => {
          try { child.kill() } catch {}
          reject(new Error('bundle ws tail timed out'))
        }, 15000)
        child.once('error', err => { clearTimeout(timer); reject(err) })
        child.once('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr }) })
      })
      assert.equal(wsRes.status, 0, wsRes.stderr)
      assert.match(wsRes.stdout, /hello bundle ws/)

      // Verify isolated npm pack tarball + consumer `import { ... } from 'dsh-trail'` with zero runtime dependencies
      const stageDir = path.join(tmpRoot, 'pkg-stage')
      fs.mkdirSync(path.join(stageDir, 'dist'), { recursive: true })
      fs.mkdirSync(path.join(stageDir, 'types'), { recursive: true })
      fs.mkdirSync(path.join(stageDir, 'deploy'), { recursive: true })
      fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(stageDir, 'package.json'))
      fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(stageDir, 'README.md'))
      fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(stageDir, 'LICENSE'))
      fs.copyFileSync(path.join(ROOT, 'types', 'index.d.ts'), path.join(stageDir, 'types', 'index.d.ts'))
      fs.copyFileSync(path.join(ROOT, 'types', 'core.d.ts'), path.join(stageDir, 'types', 'core.d.ts'))
      fs.copyFileSync(path.join(ROOT, 'deploy', 'config.example.toml'), path.join(stageDir, 'deploy', 'config.example.toml'))
      fs.copyFileSync(built.esmPath, path.join(stageDir, 'dist', 'dsh-trail.mjs'))
      fs.copyFileSync(built.apiPath, path.join(stageDir, 'dist', 'api.mjs'))
      fs.copyFileSync(built.corePath, path.join(stageDir, 'dist', 'core.mjs'))

      const packRes = process.platform === 'win32'
        ? spawnSync(
            process.env.ComSpec || 'cmd.exe',
            ['/d', '/s', '/c', 'npm', 'pack', '--ignore-scripts', '--json'],
            { cwd: stageDir, encoding: 'utf8', timeout: 30000 },
          )
        : spawnSync(
            'npm',
            ['pack', '--ignore-scripts', '--json'],
            { cwd: stageDir, encoding: 'utf8', timeout: 30000 },
          )
      assert.equal(packRes.status, 0, packRes.stderr)
      const packRaw = JSON.parse(packRes.stdout)
      // npm 10 answers with an array; npm 12 and later answer with an object
      // keyed by package name. Both describe exactly one tarball.
      const packJson = Array.isArray(packRaw) ? packRaw : Object.values(packRaw)
      assert.equal(packJson.length, 1)
      const packedFiles = new Set((packJson[0].files ?? []).map(f => f.path))
      for (const expected of [
        'dist/dsh-trail.mjs',
        'dist/api.mjs',
        'dist/core.mjs',
        'types/index.d.ts',
        'types/core.d.ts',
        'deploy/config.example.toml',
        'README.md',
        'LICENSE',
        'package.json',
      ]) {
        assert.ok(packedFiles.has(expected), `tarball missing ${expected}`)
      }
      const tgzPath = path.join(stageDir, packJson[0].filename)
      assert.ok(fs.existsSync(tgzPath))

      const consumerDir = path.join(tmpRoot, 'consumer')
      const pkgInstallDir = path.join(consumerDir, 'node_modules', 'dsh-trail')
      fs.mkdirSync(pkgInstallDir, { recursive: true })
      fs.writeFileSync(
        path.join(consumerDir, 'package.json'),
        JSON.stringify({ name: 'consumer-test', private: true, type: 'module' }),
      )

      const tarRes = spawnSync(
        'tar',
        ['-xzf', tgzPath, '-C', pkgInstallDir, '--strip-components=1'],
        { encoding: 'utf8', timeout: 20000 },
      )
      assert.equal(tarRes.status, 0, tarRes.stderr)
      assert.equal(fs.existsSync(path.join(consumerDir, 'node_modules', 'ws')), false)
      assert.equal(fs.existsSync(path.join(consumerDir, 'node_modules', 'smol-toml')), false)

      // Spin up a local mock HTTP + WS Host for end-to-end consumer SDK test
      const apiServer = http.createServer((req, res) => {
        if (req.method === 'GET' && req.url === '/api/health') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        const chunks = []
        req.on('data', c => chunks.push(c))
        req.on('end', () => {
          const method = req.url?.replace(/^\/api\//, '') ?? ''
          let value = {}
          if (method === 'session/list') {
            value = { items: [{ sessionId: 's-pack', origin: 'user' }] }
          } else if (method === 'session/state') {
            value = { cursor: 1, active: true, running: false, queue: [], pendingInput: [] }
          } else if (method === 'session/prompt') {
            value = { accepted: true }
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ type: 'server-response', result: { ok: true, value } }))
        })
      })
      const apiWss = new WebSocketServer({ server: apiServer, path: '/api/remote.mux' })
      apiWss.on('connection', ws => {
        ws.on('message', raw => {
          try {
            const msg = JSON.parse(String(raw))
            if (msg.type === 'open' && msg.endpoint === 'session/follow') {
              ws.send(JSON.stringify({
                type: 'item',
                streamId: msg.streamId,
                value: {
                  type: 'snapshot',
                  header: { id: 's-pack', cwd: 'D:/pack' },
                  projections: { values: { title: 'Packed SDK' } },
                  cursor: 1,
                  hasMore: false,
                  records: [{ event: { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } }],
                },
              }))
              setTimeout(() => {
                ws.send(JSON.stringify({
                  type: 'item',
                  streamId: msg.streamId,
                  value: {
                    type: 'event',
                    seq: 2,
                    event: { seq: 2, type: 'assistant/message', data: { content: [{ type: 'text', text: 'packed reply' }] } },
                  },
                }))
                ws.send(JSON.stringify({
                  type: 'item',
                  streamId: msg.streamId,
                  value: {
                    type: 'event',
                    seq: 3,
                    event: { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
                  },
                }))
              }, 20)
            }
          } catch {}
        })
      })
      await new Promise(resolve => apiServer.listen(0, '127.0.0.1', resolve))
      const apiPort = apiServer.address().port
      try {
        const consumerScript = [
          "import assert from 'node:assert/strict'",
          "import { createClient, parseConfigText, createSessionState, formatSessionMarkdown, runDoctor } from 'dsh-trail'",
          "assert.equal(typeof createSessionState, 'function')",
          "assert.equal(typeof formatSessionMarkdown, 'function')",
          "assert.equal(typeof runDoctor, 'function')",
          "const cfg = parseConfigText('base = \"http://127.0.0.1:3080\"\\n')",
          "assert.equal(cfg.base, 'http://127.0.0.1:3080')",
          `const client = createClient({ base: 'http://127.0.0.1:${apiPort}', allowUnauthenticated: true })`,
          'await client.connect()',
          'const sessions = await client.listSessions()',
          "assert.deepEqual(sessions.map(s => s.sessionId), ['s-pack'])",
          "const turn = await client.promptAndWait('s-pack', 'hello')",
          "assert.equal(turn.status, 'completed')",
          "assert.equal(turn.text, 'packed reply')",
          "const events = []",
          "for await (const ev of client.watchSession('s-pack')) { events.push(ev.kind); if (ev.type === 'turn/end') break }",
          "assert.ok(events.includes('snapshot'))",
          "const md = await client.exportMarkdown('s-pack', { exportedAt: new Date('2026-01-01T00:00:00Z') })",
          "assert.match(md, /# Packed SDK/)",
          'await client.close()',
          "process.stdout.write('CONSUMER_OK\\n')",
        ].join('\n')
        const consumerScriptPath = path.join(consumerDir, 'smoke.mjs')
        fs.writeFileSync(consumerScriptPath, consumerScript)

        const consumerRes = await new Promise((resolve, reject) => {
          const child = spawn(
            process.execPath,
            [consumerScriptPath],
            { cwd: consumerDir, env, stdio: ['ignore', 'pipe', 'pipe'] },
          )
          let stdout = ''
          let stderr = ''
          child.stdout.setEncoding('utf8')
          child.stderr.setEncoding('utf8')
          child.stdout.on('data', d => { stdout += d })
          child.stderr.on('data', d => { stderr += d })
          const timer = setTimeout(() => {
            try { child.kill() } catch {}
            reject(new Error('consumer smoke script timed out'))
          }, 15000)
          child.once('error', err => { clearTimeout(timer); reject(err) })
          child.once('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr }) })
        })
        assert.equal(consumerRes.status, 0, consumerRes.stderr)
        assert.equal(consumerRes.stdout.trim(), 'CONSUMER_OK')
        assert.equal(consumerRes.stderr, '')
      } finally {
        for (const client of apiWss.clients) { try { client.terminate() } catch {} }
        apiWss.close()
        await new Promise(resolve => apiServer.close(resolve))
      }
    } finally {
      for (const client of wss.clients) { try { client.terminate() } catch {} }
      wss.close()
      await new Promise(resolve => server.close(resolve))
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

// The Windows installers rewrite HKCU\Environment\Path, which is normally
// REG_EXPAND_SZ and holds references such as %LOCALAPPDATA%\agy\bin. Both of them
// used to read that value through an API that expands it and write it back as a
// plain string, which turns every %VAR% entry into a dead literal path and takes
// those tools off PATH for good. These two tests pin the rule down: the first on
// the source of both installers, the second on install.ps1's pure string/type
// helpers - pulled out of the script's AST and evaluated, so the download-and-
// install body never runs and no registry key is ever opened.
//
// The second one used to skip anywhere but Windows, so ubuntu and macos ran
// install.ps1 exactly zero times. Nothing it touches is Windows-only: four of the
// five helpers are string logic, the fifth only compares registry enum values, and
// Microsoft.Win32.RegistryValueKind ships in Microsoft.Win32.Registry.dll with the
// .NET runtime on every platform - it is the registry itself, not the type, that
// Windows owns. So the probe runs under pwsh 7 wherever Windows PowerShell 5.1 is
// not there to be used.
test('installers write HKCU\\Environment\\Path back with the registry type it already has', () => {
  const psRaw = fs.readFileSync(path.join(ROOT, 'install.ps1'), 'utf8')
  assert.equal(psRaw.includes('\r\n'), false, 'install.ps1 must use LF line endings')
  const psCode = psRaw
    .split('\n')
    .filter(line => { const t = line.trim(); return t !== '' && t.startsWith('#') === false })
    .join('\n')
  // The PowerShell registry provider expands REG_EXPAND_SZ on read and writes
  // String on write: one round trip through it is exactly the bug.
  assert.equal(/Get-ItemProperty|Set-ItemProperty/u.test(psCode), false, 'install.ps1 must not rewrite PATH through the registry provider')
  assert.match(psCode, /DoNotExpandEnvironmentNames/u)
  assert.match(psCode, /GetValueKind\(/u)
  assert.match(psCode, /SetValue\('Path', \$Value, \$Kind\)/u)
  for (const fn of ['Split-PathList', 'Join-PathList', 'Test-PathEntry', 'Remove-PathEntry', 'Resolve-UserPathKind']) {
    assert.match(psCode, new RegExp('function\\s+' + fn + '\\b', 'u'), 'install.ps1 lost ' + fn)
  }

  const nsiRaw = fs.readFileSync(path.join(ROOT, 'deploy', 'windows', 'dsh-trail.nsi'), 'utf8')
  assert.equal(nsiRaw.includes('\r\n'), false, 'dsh-trail.nsi must use LF line endings')
  const nsiLines = nsiRaw
    .split('\n')
    .filter(line => { const t = line.trim(); return t !== '' && t.startsWith(';') === false })
  const nsi = nsiLines.join('\n')
  // ReadRegStr hands the stored text back as it is; ReadRegExpandStr is the one
  // that expands, and expanding before writing bakes the variables in for good.
  assert.equal(/ReadRegExpandStr/u.test(nsi), false, 'ReadRegExpandStr would write an expanded PATH back')
  // The value type has to be asked of advapi32 directly — NSIS has no
  // instruction that reports it. Either shape counts: RegGetValueW answers
  // type and data in one call, RegQueryValueExW does it through an opened key.
  assert.match(
    nsi,
    /System::Call 'ADVAPI32::(RegGetValueW|RegQueryValueExW)\(/u,
    'NSIS has no instruction for the value type; advapi32 has to be asked directly',
  )
  assert.match(nsi, /\$\{If\} \$R9 == \$\{DSHTRAIL_REG_EXPAND_SZ\}\n\s+WriteRegExpandStr HKCU "Environment" "Path"/u, 'install must keep REG_EXPAND_SZ')
  assert.match(nsi, /\$\{If\} \$R6 == \$\{DSHTRAIL_REG_EXPAND_SZ\}\n\s+WriteRegExpandStr HKCU "Environment" "Path"/u, 'uninstall must keep REG_EXPAND_SZ')
  nsiLines.forEach((line, i) => {
    if (line.includes('WriteRegStr HKCU "Environment" "Path"') === false) return
    const before = nsiLines[i - 1] ?? ''
    assert.ok(
      /\$\{Else\}$/u.test(before) || /\$\{ElseIf\} \$R6 == \$\{DSHTRAIL_REG_SZ\}$/u.test(before),
      'nsi line ' + (i + 1) + ': a REG_SZ write of PATH must sit in a branch that proved the value is REG_SZ',
    )
  })
})

// install.ps1 ships for Windows PowerShell 5.1, so on Windows that is the
// interpreter the probe is given. What it calls is string and enum logic only -
// split a ';' list, join it back, compare entries with a trailing backslash
// trimmed, pick the registry value type a PATH may be written back with - so
// pwsh 7 answers the same, and shards without Windows PowerShell run this probe
// instead of skipping it.
const PS_CANDIDATES = process.platform === 'win32'
  ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), 'pwsh.exe', 'pwsh']
  : ['pwsh']

function findPowershell() {
  for (const exe of PS_CANDIDATES) {
    const probe = spawnSync(exe, ['-NoProfile', '-Command', "'ok'"], { encoding: 'utf8', timeout: 20000 })
    if (probe.status === 0 && String(probe.stdout).trim() === 'ok') return exe
  }
  return null
}

const isWindowsPowershell = exe => /powershell\.exe$/iu.test(exe)

// -ExecutionPolicy is Windows PowerShell's; pwsh does not take it.
const powershellArgs = (exe, args) => ['-NoProfile', ...(isWindowsPowershell(exe) ? ['-ExecutionPolicy', 'Bypass'] : []), ...args]

// -ExecutionPolicy Bypass only outranks the LocalMachine scope; a MachinePolicy or
// UserPolicy outranking it would make the probe fail for a reason that is not ours.
function executionPolicyOutranksBypass(exe) {
  if (!isWindowsPowershell(exe)) return false
  const policy = spawnSync(exe, ['-NoProfile', '-Command',
    '(Get-ExecutionPolicy -List | Where-Object { $_.Scope -in @("MachinePolicy","UserPolicy") -and $_.ExecutionPolicy -ne "Undefined" }).Count',
  ], { encoding: 'utf8', timeout: 10000 })
  return Number(String(policy.stdout ?? '').trim() || 0) > 0
}

const PATH_DRIVER = [
  "$ErrorActionPreference = 'Stop'",
  "$errs = $null",
  "$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:INSTALL_PS1, [ref]$null, [ref]$errs)",
  "if (@($errs).Count -gt 0) { throw (\"install.ps1 does not parse: \" + $errs[0].Message) }",
  "$fns = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)",
  "Invoke-Expression (($fns | ForEach-Object { $_.Extent.Text }) -join [string][char]10)",
  "$raw = '%LOCALAPPDATA%\\agy\\bin;%PNPM_HOME%\\bin;C:\\Tools\\'",
  "$parts = @(Split-PathList $raw)",
  "$dir = 'C:\\Users\\me\\AppData\\Local\\Programs\\dsh-trail'",
  "$slash = [string][char]92",
  "$r = [ordered]@{}",
  "$r.names = @($fns | ForEach-Object { $_.Name })",
  "$r.parts = $parts",
  "$r.joined = (Join-PathList (@($parts) + $dir))",
  "$r.hasDir = (Test-PathEntry -Parts (@($parts) + $dir) -Directory $dir)",
  "$r.hasDirWithSlash = (Test-PathEntry -Parts @($dir + $slash) -Directory $dir)",
  "$r.hasMissing = (Test-PathEntry -Parts $parts -Directory $dir)",
  "$r.trimmed = (Join-PathList @(Remove-PathEntry -Parts (@($parts + $dir)) -Directory $dir))",
  "$r.removedAll = (Join-PathList @(Remove-PathEntry -Parts @($dir) -Directory $dir))",
  "$r.emptyInput = (Join-PathList @(Split-PathList ''))",
  "$r.emptyEntries = @(Split-PathList 'a;;b')",
  "$r.kindString = (Resolve-UserPathKind ([Microsoft.Win32.RegistryValueKind]::String)).ToString()",
  "$r.kindExpand = (Resolve-UserPathKind ([Microsoft.Win32.RegistryValueKind]::ExpandString)).ToString()",
  "$r.kindAbsent = (Resolve-UserPathKind $null).ToString()",
  "$r.kindMultiRefused = ($null -eq (Resolve-UserPathKind ([Microsoft.Win32.RegistryValueKind]::MultiString)))",
  "$r.kindDwordRefused = ($null -eq (Resolve-UserPathKind ([Microsoft.Win32.RegistryValueKind]::DWord)))",
  "$r | ConvertTo-Json -Compress -Depth 5"
]
  .join('\n')

// Writes the probe into a throwaway directory, runs it with whatever interpreter
// this platform has, and returns the JSON it printed last.
function runPathProbe(exe, driver) {
  const tmpRoot = fs.mkdtempSync(path.join(ROOT, 'test', '.tmp-path-kind-'))
  try {
    const driverPath = path.join(tmpRoot, 'probe.ps1')
    fs.writeFileSync(driverPath, driver)
    const res = spawnSync(exe, powershellArgs(exe, ['-File', driverPath]), {
      encoding: 'utf8',
      env: { ...process.env, INSTALL_PS1: path.join(ROOT, 'install.ps1') },
      timeout: 60000,
    })
    assert.equal(res.status, 0, res.stderr)
    return JSON.parse(String(res.stdout).trim().split('\n').pop())
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

test('install.ps1 PATH helpers keep %VAR% entries verbatim and never re-type the value', t => {
  const psExe = findPowershell()
  if (!psExe) {
    t.skip('no PowerShell on this machine (neither Windows PowerShell 5.1 nor pwsh)')
    return
  }
  if (executionPolicyOutranksBypass(psExe)) {
    t.skip('a MachinePolicy/UserPolicy execution policy outranks -ExecutionPolicy Bypass')
    return
  }

  const out = runPathProbe(psExe, PATH_DRIVER)
  for (const fn of ['Split-PathList', 'Join-PathList', 'Test-PathEntry', 'Remove-PathEntry', 'Resolve-UserPathKind']) {
    assert.ok(out.names.includes(fn), 'install.ps1 no longer defines ' + fn)
  }
  assert.deepEqual(out.parts, ['%LOCALAPPDATA%\\agy\\bin', '%PNPM_HOME%\\bin', 'C:\\Tools\\'])
  assert.equal(out.joined, '%LOCALAPPDATA%\\agy\\bin;%PNPM_HOME%\\bin;C:\\Tools\\;C:\\Users\\me\\AppData\\Local\\Programs\\dsh-trail')
  // Nothing was expanded on the way through: the %VAR% references are still text.
  assert.equal(out.joined.includes('%LOCALAPPDATA%'), true)
  assert.equal(/AppData\\Local\\agy/u.test(out.joined), false, 'an entry was expanded')
  assert.equal(out.hasDir, true)
  assert.equal(out.hasDirWithSlash, true, 'a trailing backslash must not defeat the comparison')
  assert.equal(out.hasMissing, false)
  assert.equal(out.trimmed, '%LOCALAPPDATA%\\agy\\bin;%PNPM_HOME%\\bin;C:\\Tools\\', 'uninstall removes only its own entry')
  assert.equal(out.removedAll, '')
  assert.equal(out.emptyInput, '')
  assert.deepEqual(out.emptyEntries, ['a', 'b'], 'empty PATH entries are dropped, not kept as separators')
  assert.equal(out.kindString, 'String')
  assert.equal(out.kindExpand, 'ExpandString', 'REG_EXPAND_SZ has to stay REG_EXPAND_SZ')
  assert.equal(out.kindAbsent, 'ExpandString', 'a new PATH is created the way Windows creates it')
  assert.equal(out.kindMultiRefused, true)
  assert.equal(out.kindDwordRefused, true)
})
