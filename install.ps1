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

function Remove-FromUserPath([string] $dir) {
  $key = 'HKCU:\Environment'
  $current = (Get-ItemProperty -Path $key -Name Path -ErrorAction SilentlyContinue).Path
  if (-not $current) { return }
  $parts = $current -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $dir.TrimEnd('\') }
  Set-ItemProperty -Path $key -Name Path -Value ($parts -join ';')
}

function Add-ToUserPath([string] $dir) {
  $key = 'HKCU:\Environment'
  $current = (Get-ItemProperty -Path $key -Name Path -ErrorAction SilentlyContinue).Path
  $parts = @()
  if ($current) { $parts = @($current -split ';' | Where-Object { $_ }) }
  if ($parts -notcontains $dir) {
    Set-ItemProperty -Path $key -Name Path -Value (($parts + $dir) -join ';')
    Write-Host "  PATH  + $dir"
  } else {
    Write-Host "  PATH  already contains $dir"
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
