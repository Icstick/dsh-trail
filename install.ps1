<#
.SYNOPSIS
  Install dsh-trail on Windows without a package manager.

.DESCRIPTION
  Downloads the release archive for this machine, checks it against the
  SHA256SUMS.txt published with the same release, unpacks it next to your user
  profile, puts it on PATH, and checks that the result runs. No administrator
  rights, no Node.js, no package manager.

  A release that does not publish SHA256SUMS.txt is refused rather than waved
  through: this script ends with an executable on PATH, and a missing checksum
  file is the shape an attacker who controls the download would give a broken
  one. -AllowUnverified accepts that risk on purpose.

  One line:
    irm https://raw.githubusercontent.com/Icstick/dsh-trail/master/install.ps1 | iex

  Pinned version, custom location, or removal:
    & ([scriptblock]::Create((irm .../install.ps1))) -Version 0.4.0
    & ([scriptblock]::Create((irm .../install.ps1))) -InstallDir D:\tools\dsh-trail -NoPath
    & ([scriptblock]::Create((irm .../install.ps1))) -Uninstall

.PARAMETER Version
  Release tag to install without the leading "v" (default: the latest release).

.PARAMETER InstallDir
  Where the executable lands (default: %LOCALAPPDATA%\Programs\dsh-trail).

.PARAMETER NoPath
  Extract and verify, but leave PATH alone.

.PARAMETER AllowUnverified
  Install even when the release has no SHA256SUMS.txt to check the archive
  against. Without this switch that case is an error, not a warning.

.PARAMETER Uninstall
  Remove the directory this script would have created and take it off PATH.
#>
[CmdletBinding()]
param(
  [string] $Version = 'latest',
  [string] $InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\dsh-trail'),
  [switch] $NoPath,
  [switch] $Uninstall,
  [switch] $AllowUnverified
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repo = 'Icstick/dsh-trail'
$exeName = 'dsh-trail.exe'

if ($PSVersionTable.PSVersion.Major -lt 5) { throw 'PowerShell 5.1 or newer is required.' }
# Windows PowerShell 5.1 negotiates TLS 1.0 by default; GitHub requires 1.2+.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

function Get-Target {
  switch ($env:PROCESSOR_ARCHITECTURE) {
    'ARM64' { return 'win32-arm64' }
    'AMD64' { return 'win32-x64' }
    default { throw "Unsupported architecture: $env:PROCESSOR_ARCHITECTURE" }
  }
}

# --- user PATH ---------------------------------------------------------------
#
# HKCU\Environment\Path is normally REG_EXPAND_SZ and refers to variables such as
# %LOCALAPPDATA% and %PNPM_HOME%. Get-ItemProperty hands that value back already
# expanded, and Set-ItemProperty writes it out as REG_SZ - so one round trip turns
# every %VAR% entry into a literal path that no longer resolves. Those tools drop
# off PATH for good, and an uninstall can no longer put them back. Read and write
# therefore go through Microsoft.Win32.RegistryKey, which can return the raw text
# (DoNotExpandEnvironmentNames) and write it back with its original value type.
#
# Split-PathList, Join-PathList, Test-PathEntry, Remove-PathEntry and
# Resolve-UserPathKind are pure string and enum logic; test/prod-dist.test.mjs
# lifts exactly those out of this file and calls them without going near a real
# registry - under Windows PowerShell on Windows, under pwsh everywhere else -
# so the rule is checked on every CI shard, not only the Windows one.

function Split-PathList {
  param([string] $Raw)
  if ([string]::IsNullOrEmpty($Raw)) { return @() }
  return @($Raw -split ';' | Where-Object { $_ -ne '' })
}

function Join-PathList {
  param([string[]] $Parts)
  return (@($Parts) -join ';')
}

function Test-PathEntry {
  param([string[]] $Parts, [string] $Directory)
  $want = $Directory.TrimEnd('\')
  foreach ($part in @($Parts)) { if ($part.TrimEnd('\') -eq $want) { return $true } }
  return $false
}

function Remove-PathEntry {
  param([string[]] $Parts, [string] $Directory)
  $want = $Directory.TrimEnd('\')
  return @(@($Parts) | Where-Object { $_.TrimEnd('\') -ne $want })
}

function Resolve-UserPathKind {
  # Registry type PATH has to be written back with. $null means "do not touch it":
  # only REG_SZ and REG_EXPAND_SZ can be rewritten without changing what the value
  # means. A Path that does not exist yet is created as REG_EXPAND_SZ, the type
  # Windows' own environment editor uses.
  param($Kind)
  if ($null -eq $Kind) { return [Microsoft.Win32.RegistryValueKind]::ExpandString }
  if ($Kind -eq [Microsoft.Win32.RegistryValueKind]::String) { return [Microsoft.Win32.RegistryValueKind]::String }
  if ($Kind -eq [Microsoft.Win32.RegistryValueKind]::ExpandString) { return [Microsoft.Win32.RegistryValueKind]::ExpandString }
  return $null
}

function Get-UserPathState {
  # Raw, unexpanded PATH text and the registry type it is stored with.
  # Kind is $null when HKCU\Environment\Path does not exist.
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $false)
  if ($null -eq $key) { return [pscustomobject]@{ Value = ''; Kind = $null } }
  try {
    $name = @($key.GetValueNames() | Where-Object { $_ -eq 'Path' })[0]
    if (-not $name) { return [pscustomobject]@{ Value = ''; Kind = $null } }
    $raw = [string] $key.GetValue($name, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    return [pscustomobject]@{ Value = $raw; Kind = $key.GetValueKind($name) }
  } finally {
    $key.Close()
  }
}

function Set-UserPathState {
  param([string] $Value, $Kind)
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
  try { $key.SetValue('Path', $Value, $Kind) } finally { $key.Close() }
}

function Remove-UserPathVariable {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  if ($null -eq $key) { return }
  try { $key.DeleteValue('Path', $false) } finally { $key.Close() }
}

function Restore-UserPathState {
  param($State)
  if ($null -eq $State.Kind) { Remove-UserPathVariable; return }
  Set-UserPathState -Value $State.Value -Kind $State.Kind
}

function Remove-FromUserPath([string] $dir) {
  try {
    $state = Get-UserPathState
    if ($null -eq $state.Kind) { return }
    $kind = Resolve-UserPathKind $state.Kind
    if ($null -eq $kind) {
      Write-Warning "HKCU\Environment\Path is stored as $($state.Kind), which cannot be rewritten safely; PATH was left alone. Remove '$dir' yourself."
      return
    }
    $parts = @(Split-PathList $state.Value)
    $kept = @(Remove-PathEntry -Parts $parts -Directory $dir)
    if ((Join-PathList $kept) -eq (Join-PathList $parts)) { return }
    if ($kept.Count -eq 0) {
      Remove-UserPathVariable
    } else {
      Set-UserPathState -Value (Join-PathList $kept) -Kind $kind
      if ((Get-UserPathState).Kind -ne $kind) {
        Restore-UserPathState -State $state
        Write-Warning "Writing PATH did not keep its registry type ($($state.Kind)); the previous value was restored. Remove '$dir' yourself."
      }
    }
  } catch {
    Write-Warning "Could not update PATH: $($_.Exception.Message)"
  }
}

function Add-ToUserPath([string] $dir) {
  try {
    $state = Get-UserPathState
    $kind = Resolve-UserPathKind $state.Kind
    if ($null -eq $kind) {
      Write-Warning "HKCU\Environment\Path is stored as $($state.Kind), which cannot be rewritten safely; PATH was left alone. Add '$dir' yourself."
      return
    }
    $parts = @(Split-PathList $state.Value)
    if (Test-PathEntry -Parts $parts -Directory $dir) {
      Write-Host "  PATH  already contains $dir"
      return
    }
    Set-UserPathState -Value (Join-PathList (@($parts) + $dir)) -Kind $kind
    if ((Get-UserPathState).Kind -ne $kind) {
      Restore-UserPathState -State $state
      Write-Warning "Writing PATH did not keep its registry type ($($state.Kind)); the previous value was restored. Add '$dir' yourself."
      return
    }
    Write-Host "  PATH  + $dir"
  } catch {
    Write-Warning "Could not update PATH: $($_.Exception.Message)"
  }
}

# --- checksums ---------------------------------------------------------------
#
# The release job runs "sha256sum dsh-trail*" over the built assets and publishes
# the result as SHA256SUMS.txt next to them: one "<digest>  <file name>" line per
# asset, or "<digest> *<file name>" for sha256sum's binary mode.
#
# Resolve-SumsHash and Assert-ArchiveChecksum stay clear of the network and the
# registry on purpose: test/install-checksum.test.mjs lifts them out of this
# file's AST and calls them with plain strings and plain files, so the four ways
# a checksum file can go wrong are covered without downloading anything.

function Resolve-SumsHash {
  # The digest SHA256SUMS-style text records for $Name, or $null when it records
  # none. Throws when the file is missing or a line cannot be read: a file that
  # cannot be parsed is not the same accident as one that simply omits the asset.
  param([string] $Path, [string] $Name)
  if ([string]::IsNullOrEmpty($Path)) { throw 'checksum file path is empty' }
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "checksum file not found: $Path" }
  $hit = $null
  $lineNumber = 0
  foreach ($line in @(Get-Content -LiteralPath $Path)) {
    $lineNumber++
    $text = ([string] $line).Trim()
    if ($text -eq '') { continue }
    if ($text -notmatch '^(?<digest>[0-9A-Fa-f]{64})[ \t]+\*?(?<name>.+)$') {
      throw "checksum file is malformed at line $lineNumber : $text"
    }
    if ($Matches['name'] -ne $Name) { continue }
    $digest = $Matches['digest'].ToLowerInvariant()
    if ($null -ne $hit -and $hit -ne $digest) {
      throw "checksum file lists '$Name' twice with different digests ($hit, $digest)"
    }
    $hit = $digest
  }
  return $hit
}

function Get-Sha256 {
  # The SHA256 of a file as lowercase hex. This goes through the framework
  # instead of Get-FileHash: that cmdlet lives in Microsoft.PowerShell.Utility and
  # has to be found through PSModulePath, which is set by whatever shell launched
  # this one (a PowerShell 7 parent leaves a path 5.1 will not autoload from). The
  # rest of this script already depends on .NET types, so this adds no new
  # requirement and no new way to fail before the check has even run.
  param([string] $Path)
  $stream = [IO.File]::OpenRead($Path)
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $bytes = $sha.ComputeHash($stream) } finally { $sha.Dispose() }
  } finally {
    $stream.Dispose()
  }
  return ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Assert-ArchiveChecksum {
  # Throws unless $ArchivePath hashes to what $SumsPath records for $Asset. The
  # message carries both digests: "it did not match" is not something a user can
  # act on, and the pair usually says whether the file or the sums is the odd one.
  param([string] $SumsPath, [string] $ArchivePath, [string] $Asset)
  $expected = Resolve-SumsHash -Path $SumsPath -Name $Asset
  if ($null -eq $expected) {
    throw "$Asset is not listed in $(Split-Path -Leaf $SumsPath); refusing to install it"
  }
  if (-not (Test-Path -LiteralPath $ArchivePath -PathType Leaf)) { throw "downloaded archive is missing: $ArchivePath" }
  $actual = Get-Sha256 -Path $ArchivePath
  if ($actual -ne $expected) {
    throw ("SHA256 mismatch for $Asset`n" +
      "  expected: $expected  (SHA256SUMS.txt)`n" +
      "  actual:   $actual`n" +
      "  nothing was extracted. Do not install this download: check the release page" +
      " and your proxy, and whether a stale copy is being served.")
  }
}

if ($Uninstall) {
  Write-Host "Removing $InstallDir"
  Remove-FromUserPath $InstallDir
  if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
  Write-Host 'Done. Open a new terminal for PATH to take effect.'
  return
}

$target = Get-Target
if ($Version -eq 'latest') {
  Write-Host 'Resolving the latest release...'
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers @{ 'User-Agent' = 'dsh-trail-install' }
  $Version = ($release.tag_name -replace '^v', '')
}
# "v0.5.4" and "0.5.4" name the same tag; the download URL adds the v itself, so a
# caller who passes either must not end up requesting vv0.5.4.
$Version = ($Version -replace '^v', '')
$asset = "dsh-trail-$target.zip"
$url = "https://github.com/$repo/releases/download/v$Version/$asset"
$sumsName = 'SHA256SUMS.txt'
$sumsUrl = "https://github.com/$repo/releases/download/v$Version/$sumsName"

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("dsh-trail-install-" + [Guid]::NewGuid().ToString('n').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
try {
  Write-Host "Downloading $asset ($Version)..."
  $zip = Join-Path $tmp $asset
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing

  # Verify before $InstallDir is touched: a failure here has to leave the machine
  # exactly as it was, with no directory and no half-written binary in it.
  Write-Host "Checking $asset against $sumsName ($Version)..."
  $sums = Join-Path $tmp $sumsName
  $sumsState = 'ok'
  $sumsCode = $null
  try {
    Invoke-WebRequest -Uri $sumsUrl -OutFile $sums -UseBasicParsing
  } catch {
    $response = $_.Exception.Response
    if ($null -ne $response) { try { $sumsCode = [int] $response.StatusCode } catch { $sumsCode = $null } }
    $sumsState = if ($sumsCode -eq 404) { 'not-published' } else { 'download-failed' }
  }
  if ($sumsState -eq 'ok') {
    Assert-ArchiveChecksum -SumsPath $sums -ArchivePath $zip -Asset $asset
  } elseif ($AllowUnverified) {
    Write-Warning "could not use $sumsName for v${Version} (HTTP $sumsCode); installing an unverified download because -AllowUnverified was given"
  } else {
    $why = if ($sumsState -eq 'not-published') { "release v$Version does not publish $sumsName (HTTP $sumsCode)" } else { "could not download $sumsUrl (HTTP $sumsCode)" }
    throw ("$why, so $asset cannot be verified.`n" +
      "  Refusing to install an unverified archive; nothing was extracted.`n" +
      "  If this release predates the checksum file and you accept the risk, re-run with -AllowUnverified.")
  }

  Write-Host "Extracting $asset"
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  # The archive names the binary after its target; the command should not change
  # name with the platform it came from.
  $built = Get-ChildItem -Path $tmp -Filter 'dsh-trail-*.exe' | Select-Object -First 1
  if (-not $built) { throw "No dsh-trail executable inside $asset" }

  # The destination is created only once there is something to put in it: a
  # failure above leaves no directory behind, the same way install.sh does it.
  Write-Host "Installing to $InstallDir"
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  Copy-Item $built.FullName (Join-Path $InstallDir $exeName) -Force
  foreach ($extra in 'config.example.toml', 'LICENSE') {
    $src = Join-Path $tmp $extra
    if (Test-Path $src) { Copy-Item $src (Join-Path $InstallDir $extra) -Force }
  }

  $exe = Join-Path $InstallDir $exeName
  $reported = & $exe --version
  if ($LASTEXITCODE -ne 0) { throw "$exe --version failed with exit code $LASTEXITCODE" }
  Write-Host "  `$ dsh-trail --version"
  Write-Host "  $reported"

  if (-not $NoPath) { Add-ToUserPath $InstallDir }

  Write-Host ''
  Write-Host "dsh-trail $Version installed."
  if (-not $NoPath) { Write-Host 'Open a new terminal, then run: dsh-trail doctor' }
  else { Write-Host "Run it with: $exe" }
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
