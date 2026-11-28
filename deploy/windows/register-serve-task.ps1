[CmdletBinding()]
param(
  [string]$TaskName = 'dsh-trail-serve',
  [string]$ExecutablePath = '',
  [int]$Recent = 5,
  [string]$HostName = '',
  [string]$CacheDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($Recent -lt 1) {
  throw "Recent must be >= 1 (got $Recent)"
}

foreach ($entry in @(
  @{ Name = 'ExecutablePath'; Value = $ExecutablePath },
  @{ Name = 'HostName'; Value = $HostName },
  @{ Name = 'CacheDir'; Value = $CacheDir }
)) {
  if ($entry.Value -match '["\r\n]') {
    throw "$($entry.Name) must not contain double quotes or CR/LF characters."
  }
}

function Format-TaskArgument {
  param(
    [string]$Value,
    [switch]$AlwaysQuote
  )
  if ($Value -match '["\r\n]') {
    throw "Task argument must not contain double quotes or CR/LF characters."
  }
  if ($AlwaysQuote -or $Value -match '\s' -or $Value -eq '') {
    $escaped = $Value -replace '(\\+)$', '$1$1'
    return "`"$escaped`""
  }
  return $Value
}

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$seaBin = Join-Path $repoRoot 'dist\dsh-trail.exe'
$bundlePath = Join-Path $repoRoot 'dist\dsh-trail.mjs'
$sourcePath = Join-Path $repoRoot 'src\main.mjs'

$serveArgs = @('serve', '--recent', (Format-TaskArgument "$Recent"))
if ($HostName) { $serveArgs += @('--host', (Format-TaskArgument $HostName -AlwaysQuote)) }
if ($CacheDir) { $serveArgs += @('--cache-dir', (Format-TaskArgument $CacheDir -AlwaysQuote)) }
$serveArgString = $serveArgs -join ' '

if ($ExecutablePath) {
  $exec = $ExecutablePath
  $argString = $serveArgString
} elseif (Test-Path $seaBin) {
  $exec = $seaBin
  $argString = $serveArgString
} elseif (Test-Path $bundlePath) {
  $exec = (Get-Command node -ErrorAction Stop).Source
  $argString = "$(Format-TaskArgument $bundlePath -AlwaysQuote) $serveArgString"
} elseif (Test-Path $sourcePath) {
  $exec = (Get-Command node -ErrorAction Stop).Source
  $argString = "$(Format-TaskArgument $sourcePath -AlwaysQuote) $serveArgString"
} else {
  $exec = (Get-Command dsh-trail -ErrorAction Stop).Source
  $argString = $serveArgString
}

$action = New-ScheduledTaskAction -Execute $exec -Argument $argString -WorkingDirectory $env:USERPROFILE
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Force | Out-Null

Write-Output "Registered scheduled task '$TaskName': $exec $argString"
