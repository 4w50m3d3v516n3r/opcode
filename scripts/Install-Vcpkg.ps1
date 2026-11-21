<#
.SYNOPSIS
  Optional: clones and bootstraps vcpkg for libraries MSYS2 does not package
  (used with the x64-mingw-static/x64-mingw-dynamic triplets in M5).
#>
[CmdletBinding()]
param(
    [string]$Destination = (Join-Path $env:LOCALAPPDATA 'Opcode\vcpkg'),
    [switch]$Json,
    [switch]$DryRun,
    [string]$LogPath
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'setup\OpcodeSetup.psm1')
$null = Initialize-SetupOnce -Json:$Json -LogPath $LogPath -DryRun:$DryRun

Write-SetupEvent step @{ id = 'vcpkg'; title = 'vcpkg'; status = 'start'; message = $Destination }
if (Test-Path (Join-Path $Destination 'vcpkg.exe')) {
    Write-SetupEvent step @{ id = 'vcpkg'; title = 'vcpkg'; status = 'skip'; message = 'already bootstrapped' }
    return
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'git is required to install vcpkg' }
if (-not (Test-Path (Join-Path $Destination '.git'))) {
    $code = Invoke-Logged -FilePath 'git' -Arguments @('clone', '--depth', '1', 'https://github.com/microsoft/vcpkg', $Destination) -Step 'vcpkg'
    if ($code -ne 0) { throw "git clone failed (exit $code)" }
}
$code = Invoke-Logged -FilePath (Join-Path $Destination 'bootstrap-vcpkg.bat') -Arguments @('-disableMetrics') -Step 'vcpkg'
if ($code -ne 0) { throw "bootstrap-vcpkg failed (exit $code)" }
Write-SetupEvent step @{ id = 'vcpkg'; title = 'vcpkg'; status = 'done' }
