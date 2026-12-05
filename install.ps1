<#
.SYNOPSIS
  Install dsh-trail on Windows without a package manager.

.DESCRIPTION
  Downloads the release archive for this machine, unpacks it next to your user
  profile, puts it on PATH, and checks that the result runs. No administrator
  rights, no Node.js, no package manager.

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

.PARAMETER Uninstall
  Remove the directory this script would have created and take it off PATH.
#>
[CmdletBinding()]
param(
  [string] $Version = 'latest',
  [string] $InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\dsh-trail'),
  [switch] $NoPath,
  [switch] $Uninstall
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
# Resolve-UserPathKind are pure string/type logic; test/prod-dist.test.mjs
# exercises exactly those, without going near a real registry.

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
$asset = "dsh-trail-$target.zip"
$url = "https://github.com/$repo/releases/download/v$Version/$asset"

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("dsh-trail-install-" + [Guid]::NewGuid().ToString('n').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
try {
  Write-Host "Downloading $asset ($Version)..."
  $zip = Join-Path $tmp $asset
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing

  Write-Host "Extracting to $InstallDir"
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  # The archive names the binary after its target; the command should not change
  # name with the platform it came from.
  $built = Get-ChildItem -Path $tmp -Filter 'dsh-trail-*.exe' | Select-Object -First 1
  if (-not $built) { throw "No dsh-trail executable inside $asset" }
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
