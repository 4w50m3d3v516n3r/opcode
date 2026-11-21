<#
.SYNOPSIS
  Installs GCC, G++, binutils (GAS, ld, windres, objdump) and GDB (+ CMake and
  Ninja) into an MSYS2 environment. x64 = UCRT64; x86 = MINGW32 (on demand).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [string[]]$Arch = @('x64'),
    [switch]$NoCMake,
    [string[]]$ExtraPackages = @(),
    [string]$OfflineDir,
    [switch]$Json,
    [switch]$DryRun,
    [string]$LogPath
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'setup\OpcodeSetup.psm1')
$null = Initialize-SetupOnce -Json:$Json -LogPath $LogPath -DryRun:$DryRun
$Arch = Split-ListParameter $Arch @('x64', 'x86') 'Arch'
$ExtraPackages = Split-ListParameter $ExtraPackages $null 'ExtraPackages'

foreach ($a in $Arch) {
    $packages = @(Get-ComponentPackages gcc $a)
    if (-not $NoCMake) { $packages += Get-ComponentPackages cmake $a }
    $packages += $ExtraPackages
    $id = "gcc-$a"
    Write-SetupEvent step @{ id = $id; title = "GCC toolchain ($a)"; status = 'start'; message = ($packages -join ' ') }
    Install-Msys2Packages -Root $Root -Packages $packages -Step $id -OfflineDir $OfflineDir
    Write-SetupEvent step @{ id = $id; title = "GCC toolchain ($a)"; status = 'done' }
}
