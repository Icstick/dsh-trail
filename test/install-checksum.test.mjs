import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Both installers download a release archive and end with an executable on
// PATH. Until now neither looked at the SHA256SUMS.txt the release job already
// publishes, so a hijacked or corrupted download was indistinguishable from a
// good one. These tests pin the four ways a checksum file can answer - found,
// not listed, missing, unparseable - plus the refusal itself, without
// downloading anything: the parsers are lifted out of the scripts and called
// directly, and the install bodies run with the downloader stubbed out.
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const INSTALL_SH = path.join(ROOT, 'install.sh')
const INSTALL_PS1 = path.join(ROOT, 'install.ps1')
// install.ps1 ships for Windows PowerShell 5.1, so on Windows that is the
// interpreter used here. Nothing these tests drive is Windows-specific: the
// parsers are lifted out and called with plain strings and plain files, and the
// one test that runs the install body stubs the downloader out. pwsh 7 answers
// the same, so the shards without Windows PowerShell run these too instead of
// skipping install.ps1 outright.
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

// -ExecutionPolicy is Windows PowerShell's; pwsh does not take it.
const powershellArgs = (exe, args) => ['-NoProfile', ...(/powershell\.exe$/iu.test(exe) ? ['-ExecutionPolicy', 'Bypass'] : []), ...args]

const SH_CANDIDATES = process.platform === 'win32'
  ? ['C:\\Program Files\\Git\\bin\\sh.exe', 'C:\\Program Files\\Git\\usr\\bin\\sh.exe', 'sh']
  : ['sh', '/bin/sh']

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex')
const HASH = sha256('dsh-trail release archive\n')
const OTHER = 'b'.repeat(64)

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(ROOT, 'test', '.tmp-install-checksum-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function findSh() {
  for (const exe of SH_CANDIDATES) {
    const probe = spawnSync(exe, ['-c', 'echo ok'], { encoding: 'utf8', timeout: 15000 })
    if (probe.status === 0 && String(probe.stdout).trim() === 'ok') return exe
  }
  return null
}

// The script's own text, minus everything the download would touch: functions
// are cut out by their column-zero closing brace, which install.sh keeps for
// exactly this reason.
function shFunction(source, name) {
  const at = source.indexOf(name + '() {')
  assert.notEqual(at, -1, 'install.sh no longer defines ' + name)
  const body = []
  for (const line of source.slice(at).split('\n')) {
    if (body.length > 0 && line === '}') {
      body.push(line)
      return body.join('\n')
    }
    body.push(line)
  }
  throw new Error('install.sh: unterminated function ' + name)
}

function shDriverSource() {
  const source = fs.readFileSync(INSTALL_SH, 'utf8')
  return ['sums_lookup', 'sha256_of', 'check_archive'].map(name => shFunction(source, name)).join('\n\n')
}

function writeFixtures(dir) {
  const archive = path.join(dir, 'dsh-trail-linux-x64.tar.gz')
  fs.writeFileSync(archive, 'dsh-trail release archive\n')
  const sums = (name, body) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, body)
    return file
  }
  sums('ok.txt', HASH + '  dsh-trail-linux-x64.tar.gz\n' + '1'.repeat(64) + ' *other.tgz\n')
  sums('binary.txt', HASH + ' *dsh-trail-linux-x64.tar.gz\n')
  sums('upper.txt', HASH.toUpperCase() + '  dsh-trail-linux-x64.tar.gz\n')
  sums('dup.txt', HASH + '  dsh-trail-linux-x64.tar.gz\n' + OTHER + '  dsh-trail-linux-x64.tar.gz\n')
  sums('bad.txt', 'not-a-digest  dsh-trail-linux-x64.tar.gz\n' + HASH + '  dsh-trail-linux-x64.tar.gz\n')
  sums('sums-good.txt', HASH + '  dsh-trail-linux-x64.tar.gz\n')
  sums('sums-wrong.txt', OTHER + '  dsh-trail-linux-x64.tar.gz\n')
  sums('sums-other.txt', HASH + '  dsh-trail-darwin-arm64.tar.gz\n')
  return { dir, archive }
}

test('install.sh sums_lookup separates a hit from a miss, a missing file, and a broken one', t => {
  const sh = findSh()
  if (!sh) {
    t.skip('no POSIX sh on this machine')
    return
  }
  withTmp(dir => {
    const fix = writeFixtures(dir).dir
    const driver = [
      shDriverSource(),
      'p() { printf "%s\t%s\t%s\n" "$1" "$2" "$3"; }',
      'out="$(sums_lookup "$FIX/ok.txt" dsh-trail-linux-x64.tar.gz)"; p hit "$?" "$out"',
      'out="$(sums_lookup "$FIX/binary.txt" dsh-trail-linux-x64.tar.gz)"; p binary "$?" "$out"',
      'out="$(sums_lookup "$FIX/upper.txt" dsh-trail-linux-x64.tar.gz)"; p upper "$?" "$out"',
      'out="$(sums_lookup "$FIX/ok.txt" dsh-trail-win32-x64.zip)"; p miss "$?" "$out"',
      'out="$(sums_lookup "$FIX/absent.txt" dsh-trail-linux-x64.tar.gz)"; p absent "$?" "$out"',
      'out="$(sums_lookup "$FIX/bad.txt" dsh-trail-linux-x64.tar.gz)"; p bad "$?" "$out"',
      'out="$(sums_lookup "$FIX/dup.txt" dsh-trail-linux-x64.tar.gz)"; p dup "$?" "$out"',
    ].join('\n')
    const script = path.join(dir, 'driver.sh')
    fs.writeFileSync(script, driver)
    const res = spawnSync(sh, [script], { encoding: 'utf8', timeout: 60000, env: { ...process.env, FIX: fix.replace(/\\/g, '/') } })
    assert.equal(res.status, 0, res.stderr)
    const rows = new Map()
    for (const line of String(res.stdout).split('\n')) {
      if (line.trim() === '') continue
      const parts = line.split('\t')
      rows.set(parts[0], { status: Number(parts[1]), out: String(parts[2] ?? '').trim() })
    }
    assert.deepEqual(rows.get('hit'), { status: 0, out: HASH }, 'a listed archive has to come back with its digest')
    assert.deepEqual(rows.get('binary'), { status: 0, out: HASH }, 'sha256sum writes " *name" in binary mode')
    assert.deepEqual(rows.get('upper'), { status: 0, out: HASH }, 'an uppercase digest is the same digest')
    assert.deepEqual(rows.get('miss'), { status: 1, out: '' }, 'an archive the file does not list is a miss, not an error')
    assert.deepEqual(rows.get('absent'), { status: 2, out: '' }, 'a missing checksum file is its own answer')
    assert.deepEqual(rows.get('bad'), { status: 2, out: '' }, 'a line that is not a digest makes the file unusable')
    assert.deepEqual(rows.get('dup'), { status: 2, out: '' }, 'the same name twice with two digests cannot be trusted')
    assert.match(String(res.stderr), /checksum file not found/u)
    assert.match(String(res.stderr), /lists 'dsh-trail-linux-x64\.tar\.gz' twice with different digests/u)
  })
})

test('install.sh check_archive refuses a mismatched archive with both digests', t => {
  const sh = findSh()
  if (!sh) {
    t.skip('no POSIX sh on this machine')
    return
  }
  const hasher = spawnSync(sh, ['-c', 'command -v sha256sum || command -v shasum || command -v openssl'], { encoding: 'utf8' })
  if (hasher.status !== 0 || String(hasher.stdout).trim() === '') {
    t.skip('no SHA256 tool inside sh (sha256sum / shasum / openssl)')
    return
  }
  withTmp(dir => {
    const fix = writeFixtures(dir)
    const driver = [
      shDriverSource(),
      'check_archive "$FIX/sums-good.txt" "$FIX/dsh-trail-linux-x64.tar.gz" dsh-trail-linux-x64.tar.gz; echo "good=$?"',
      'check_archive "$FIX/sums-wrong.txt" "$FIX/dsh-trail-linux-x64.tar.gz" dsh-trail-linux-x64.tar.gz; echo "wrong=$?"',
      'check_archive "$FIX/sums-other.txt" "$FIX/dsh-trail-linux-x64.tar.gz" dsh-trail-linux-x64.tar.gz; echo "unlisted=$?"',
    ].join('\n')
    const script = path.join(dir, 'driver.sh')
    fs.writeFileSync(script, driver)
    const res = spawnSync(sh, [script], { encoding: 'utf8', timeout: 60000, env: { ...process.env, FIX: fix.dir.replace(/\\/g, '/') } })
    assert.equal(res.status, 0, res.stderr)
    assert.match(String(res.stdout), /good=0/u, 'a matching archive has to pass')
    assert.match(String(res.stdout), /wrong=1/u, 'a mismatch has to come back non-zero so the installer stops')
    assert.match(String(res.stdout), /unlisted=1/u)
    assert.match(String(res.stderr), new RegExp('expected: ' + OTHER, 'u'), 'the refusal names what the sums file expected')
    assert.match(String(res.stderr), new RegExp('actual:   ' + HASH, 'u'), 'and what the download actually hashed to')
    assert.match(String(res.stderr), /has no entry for dsh-trail-linux-x64\.tar\.gz/u)
  })
})

const SH_INSTALL_DRIVER = [
  'curl() {',
  '  _url=""; _out=""',
  '  while [ $# -gt 0 ]; do',
  '    case "$1" in -o) _out="$2"; shift 2 ;; -*) shift ;; *) _url="$1"; shift ;; esac',
  '  done',
  '  case "$_url" in',
  '    */SHA256SUMS.txt) [ "$SUMS_STATE" = present ] || return 22; cp "$SUMS_SRC" "$_out" ;;',
  '    *) printf "not an archive" > "$_out" ;;',
  '  esac',
  '  return 0',
  '}',
  'uname() { case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac }',
  '. "$INSTALL_SH" "$@"',
  'echo REACHED-END',
].join('\n')

test('install.sh stops on a checksum mismatch without creating the prefix directory', t => {
  const sh = findSh()
  if (!sh) {
    t.skip('no POSIX sh on this machine')
    return
  }
  withTmp(dir => {
    const wrong = path.join(dir, 'wrong.txt')
    fs.writeFileSync(wrong, OTHER + '  dsh-trail-linux-x64.tar.gz\n')
    const script = path.join(dir, 'driver.sh')
    fs.writeFileSync(script, SH_INSTALL_DRIVER)
    const prefix = path.join(dir, 'prefix')
    const res = spawnSync(sh, [script, '0.5.4', '--prefix', prefix], {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, INSTALL_SH, SUMS_STATE: 'present', SUMS_SRC: wrong },
    })
    assert.equal(res.status, 1, 'a mismatch has to end the install with a non-zero status')
    assert.match(String(res.stderr), /SHA256 mismatch for dsh-trail-linux-x64\.tar\.gz/u)
    assert.match(String(res.stderr), new RegExp('expected: ' + OTHER, 'u'))
    assert.match(String(res.stderr), new RegExp('actual:   ' + sha256('not an archive'), 'u'))
    assert.equal(fs.existsSync(prefix), false, 'a refused install must not leave a prefix directory behind')
    assert.doesNotMatch(String(res.stdout), /REACHED-END/u, 'the script must not carry on after a mismatch')
  })
})

test('install.sh refuses a release with no SHA256SUMS.txt unless --allow-unverified is given', t => {
  const sh = findSh()
  if (!sh) {
    t.skip('no POSIX sh on this machine')
    return
  }
  withTmp(dir => {
    const script = path.join(dir, 'driver.sh')
    fs.writeFileSync(script, SH_INSTALL_DRIVER)
    const env = { ...process.env, INSTALL_SH, SUMS_STATE: 'missing', SUMS_SRC: '' }
    const prefix = path.join(dir, 'prefix')
    const strict = spawnSync(sh, [script, '0.5.4', '--prefix', prefix], { encoding: 'utf8', timeout: 60000, env })
    assert.equal(strict.status, 1, 'a missing checksum file is a refusal, not a warning')
    assert.match(String(strict.stderr), /does not publish SHA256SUMS\.txt/u)
    assert.match(String(strict.stderr), /nothing was unpacked/u)
    assert.equal(fs.existsSync(prefix), false)

    const optIn = spawnSync(sh, [script, '0.5.4', '--prefix', path.join(dir, 'prefix2'), '--allow-unverified'], { encoding: 'utf8', timeout: 60000, env })
    assert.match(String(optIn.stderr), /warning: --allow-unverified was given, so the archive is taken on trust/u)
    assert.doesNotMatch(String(optIn.stderr), /refusing to install an unverified archive/u, 'the opt-in has to open the gate')
    assert.match(String(optIn.stdout), /Extracting dsh-trail-linux-x64\.tar\.gz/u, 'the run continues past the checksum gate')
  })
})

test('install.ps1 Resolve-SumsHash reads a hit, a miss, a missing file, and a malformed one apart', t => {
  const ps = findPowershell()
  if (!ps) {
    t.skip('no PowerShell on this machine (neither Windows PowerShell 5.1 nor pwsh)')
    return
  }
  withTmp(dir => {
    const put = (name, body) => {
      const file = path.join(dir, name)
      fs.writeFileSync(file, body)
      return file
    }
    put('ok.txt', HASH + '  dsh-trail-win32-x64.zip\n' + '3'.repeat(64) + ' *other.tgz\n')
    put('binary.txt', HASH + ' *dsh-trail-win32-x64.zip\n')
    put('dup.txt', HASH + '  dsh-trail-win32-x64.zip\n' + OTHER + '  dsh-trail-win32-x64.zip\n')
    put('bad.txt', 'deadbeef  dsh-trail-win32-x64.zip\n')
    put('arc.zip', 'dsh-trail release archive\n')
    put('sums-good.txt', HASH + '  dsh-trail-win32-x64.zip\n')
    put('sums-wrong.txt', OTHER + '  dsh-trail-win32-x64.zip\n')
    put('sums-other.txt', HASH + '  dsh-trail-darwin-arm64.tar.gz\n')
    const driver = [
      "$ErrorActionPreference = 'Stop'",
      '$errs = $null',
      '$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:INSTALL_PS1, [ref]$null, [ref]$errs)',
      'if (@($errs).Count -gt 0) { throw ("install.ps1 does not parse: " + $errs[0].Message) }',
      '$fns = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)',
      'Invoke-Expression (($fns | ForEach-Object { $_.Extent.Text }) -join [string][char]10)',
      'function Try-Call { param([scriptblock] $Body) try { return @{ ok = $true; value = (& $Body) } } catch { return @{ ok = $false; value = $_.Exception.Message } } }',
      '$r = [ordered]@{}',
      '$r.names = @($fns | ForEach-Object { $_.Name })',
      '$r.hit = (Resolve-SumsHash -Path (Join-Path $env:FIX "ok.txt") -Name "dsh-trail-win32-x64.zip")',
      '$r.binary = (Resolve-SumsHash -Path (Join-Path $env:FIX "binary.txt") -Name "dsh-trail-win32-x64.zip")',
      '$r.miss = $null -eq (Resolve-SumsHash -Path (Join-Path $env:FIX "ok.txt") -Name "dsh-trail-darwin-arm64.tar.gz")',
      '$r.absent = Try-Call { Resolve-SumsHash -Path (Join-Path $env:FIX "absent.txt") -Name "x" }',
      '$r.bad = Try-Call { Resolve-SumsHash -Path (Join-Path $env:FIX "bad.txt") -Name "x" }',
      '$r.dup = Try-Call { Resolve-SumsHash -Path (Join-Path $env:FIX "dup.txt") -Name "dsh-trail-win32-x64.zip" }',
      '$r.sha = Get-Sha256 -Path (Join-Path $env:FIX "arc.zip")',
      '$r.good = Try-Call { Assert-ArchiveChecksum -SumsPath (Join-Path $env:FIX "sums-good.txt") -ArchivePath (Join-Path $env:FIX "arc.zip") -Asset "dsh-trail-win32-x64.zip" }',
      '$r.mismatch = Try-Call { Assert-ArchiveChecksum -SumsPath (Join-Path $env:FIX "sums-wrong.txt") -ArchivePath (Join-Path $env:FIX "arc.zip") -Asset "dsh-trail-win32-x64.zip" }',
      '$r.unlisted = Try-Call { Assert-ArchiveChecksum -SumsPath (Join-Path $env:FIX "sums-other.txt") -ArchivePath (Join-Path $env:FIX "arc.zip") -Asset "dsh-trail-win32-x64.zip" }',
      '$r | ConvertTo-Json -Compress -Depth 5',
    ].join('\n')
    const driverPath = path.join(dir, 'probe.ps1')
    fs.writeFileSync(driverPath, driver)
    const res = spawnSync(ps, powershellArgs(ps, ['-File', driverPath]), {
      encoding: 'utf8',
      timeout: 120000,
      // Runs from inside the throwaway directory: a shell started without the
      // usual Windows variables drops a per-user cache tree next to its working
      // directory, and that tree has to land somewhere this test cleans up.
      cwd: dir,
      // The architecture is pinned: these cases are about the checksum parser,
      // and the runner's own PROCESSOR_ARCHITECTURE is not part of the question.
      env: { ...process.env, INSTALL_PS1, FIX: dir, PROCESSOR_ARCHITECTURE: 'AMD64' },
    })
    assert.equal(res.status, 0, res.stderr)
    const out = JSON.parse(String(res.stdout).trim().split('\n').pop())

    for (const fn of ['Resolve-SumsHash', 'Get-Sha256', 'Assert-ArchiveChecksum']) {
      assert.ok(out.names.includes(fn), 'install.ps1 no longer defines ' + fn)
    }
    assert.equal(out.hit, HASH)
    assert.equal(out.binary, HASH, 'sha256sum writes " *name" in binary mode')
    assert.equal(out.miss, true, 'an unlisted asset is $null, not an error')
    assert.equal(out.absent.ok, false)
    assert.match(String(out.absent.value), /checksum file not found/u)
    assert.equal(out.bad.ok, false)
    assert.match(String(out.bad.value), /malformed/u)
    assert.equal(out.dup.ok, false)
    assert.match(String(out.dup.value), /twice with different digests/u)
    assert.equal(out.sha, HASH, 'Get-Sha256 has to hash the file the same way the release job did')
    assert.equal(out.good.ok, true, 'a matching archive has to pass')
    assert.equal(out.mismatch.ok, false, 'a mismatch has to throw so the installer stops')
    assert.match(String(out.mismatch.value), new RegExp('expected: ' + OTHER, 'u'))
    assert.match(String(out.mismatch.value), new RegExp('actual:   ' + HASH, 'u'))
    assert.equal(out.unlisted.ok, false)
    assert.match(String(out.unlisted.value), /is not listed in/u)
  })
})

test('install.ps1 stops on a checksum mismatch without creating the install directory', t => {
  const ps = findPowershell()
  if (!ps) {
    t.skip('no PowerShell on this machine (neither Windows PowerShell 5.1 nor pwsh)')
    return
  }
  withTmp(dir => {
    // Which asset name the script derives depends on the runner's real
    // PROCESSOR_ARCHITECTURE — Windows re-sets it when the child starts, so the
    // AMD64 below does not reach arm64. List both names instead of guessing: the
    // branch this test guards is the mismatch, not which zip happened to be picked.
    const sumsWrong = path.join(dir, 'wrong.txt')
    fs.writeFileSync(sumsWrong, OTHER + '  dsh-trail-win32-x64.zip\n' + OTHER + '  dsh-trail-win32-arm64.zip\n')
    const driver = [
      "$ErrorActionPreference = 'Stop'",
      'function Invoke-WebRequest {',
      '  param([string] $Uri, [string] $OutFile, [switch] $UseBasicParsing)',
      '  if ($Uri -like "*SHA256SUMS.txt") {',
      '    if ($env:SUMS_STATE -eq "missing") {',
      '      $ex = New-Object System.Exception "The remote server returned an error: (404) Not Found."',
      '      $ex | Add-Member -NotePropertyName Response -NotePropertyValue ([pscustomobject]@{ StatusCode = 404 }) -Force',
      '      throw $ex',
      '    }',
      '    Copy-Item $env:SUMS_SRC $OutFile -Force',
      '    return',
      '  }',
      '  [IO.File]::WriteAllBytes($OutFile, [Text.Encoding]::UTF8.GetBytes("not an archive"))',
      '}',
      '$r = [ordered]@{ error = $null; dirExists = $false }',
      '$opt = @{}',
      'if ($env:ALLOW -eq "1") { $opt["AllowUnverified"] = $true }',
      'try {',
      '  . $env:INSTALL_PS1 -Version 0.5.4 -InstallDir $env:APPDIR -NoPath @opt',
      '} catch {',
      '  $r.error = $_.Exception.Message',
      '}',
      '$r.dirExists = (Test-Path -LiteralPath $env:APPDIR)',
      '$r | ConvertTo-Json -Compress -Depth 5',
    ].join('\n')
    const driverPath = path.join(dir, 'probe.ps1')
    fs.writeFileSync(driverPath, driver)

    const run = (sumsState, allow = false) => {
      const appDir = path.join(dir, 'app-' + sumsState + (allow ? '-optin' : ''))
      const res = spawnSync(ps, powershellArgs(ps, ['-File', driverPath]), {
        encoding: 'utf8',
        timeout: 120000,
        cwd: dir,
        env: { ...process.env, INSTALL_PS1, APPDIR: appDir, SUMS_SRC: sumsWrong, SUMS_STATE: sumsState, ALLOW: allow ? '1' : '0', PROCESSOR_ARCHITECTURE: 'AMD64' },
      })
      assert.equal(res.status, 0, res.stderr)
      const plain = String(res.stdout)
      return { out: JSON.parse(plain.trim().split('\n').pop()), text: plain + String(res.stderr) }
    }

    const mismatch = run('present').out
    assert.ok(mismatch.error, 'a mismatch has to throw so the install never reaches the extract step')
    assert.match(mismatch.error, /SHA256 mismatch for dsh-trail-win32-(x64|arm64)\.zip/u)
    assert.match(mismatch.error, new RegExp('expected: ' + OTHER, 'u'))
    assert.match(mismatch.error, new RegExp('actual:   ' + sha256('not an archive'), 'u'))
    assert.equal(mismatch.dirExists, false, 'a refused install must not leave an install directory behind')

    const missing = run('missing').out
    assert.ok(missing.error, 'a release without SHA256SUMS.txt has to stop the install')
    assert.match(missing.error, /does not publish SHA256SUMS\.txt/u)
    assert.match(missing.error, /-AllowUnverified/u, 'the refusal has to name the way out')
    assert.equal(missing.dirExists, false)

    const optIn = run('missing', true)
    assert.doesNotMatch(String(optIn.out.error ?? ''), /cannot be verified|does not publish/u, 'the opt-in has to open the gate')
    assert.match(optIn.text, /could not use SHA256SUMS\.txt/u, 'the opt-in run has to warn instead of stopping')
    assert.match(optIn.text, /Extracting dsh-trail-win32-(x64|arm64)\.zip/u, 'the run continues past the checksum gate')
  })
})

test('both installers verify before they unpack, and the pinned-version path goes through it too', () => {
  const sh = fs.readFileSync(INSTALL_SH, 'utf8')
  const ps = fs.readFileSync(INSTALL_PS1, 'utf8')
  assert.match(sh, /SHA256SUMS\.txt/u)
  assert.match(ps, /SHA256SUMS\.txt/u)
  // Ordering is the point: the check has to land before the archive is unpacked,
  // and before anything is created under the install destination.
  const shCheck = sh.indexOf('check_archive "$SUMS" "$TMP/$ASSET"')
  const shUnpack = sh.indexOf('tar -xzf')
  const shMkdir = sh.indexOf('mkdir -p "$BIN_DIR"')
  assert.ok(shCheck > 0 && shCheck < shUnpack, 'install.sh checks the archive before tar runs')
  assert.ok(shCheck < shMkdir, 'install.sh has not created the prefix directory when it refuses')
  const psCheck = ps.indexOf('Assert-ArchiveChecksum -SumsPath')
  const psUnpack = ps.indexOf('Expand-Archive')
  const psMkdir = ps.indexOf('New-Item -ItemType Directory -Path $InstallDir')
  assert.ok(psCheck > 0 && psCheck < psUnpack, 'install.ps1 checks the archive before Expand-Archive runs')
  assert.ok(psCheck < psMkdir, 'install.ps1 has not created the install directory when it refuses')
  // Verification must not live inside the "latest" resolution branch: a pinned
  // -Version / positional version has to be checked exactly the same way.
  const shLatest = sh.indexOf('[ "$VERSION" = "latest" ]')
  const shSums = sh.indexOf('SUMS_URL=')
  assert.ok(shLatest > 0 && shSums > shLatest, 'install.sh verifies after the version is known, not only for latest')
  const psLatest = ps.indexOf("if ($Version -eq 'latest')")
  const psSums = ps.indexOf('$sumsUrl =')
  assert.ok(psLatest > 0 && psSums > psLatest, 'install.ps1 verifies after the version is known, not only for latest')
})
