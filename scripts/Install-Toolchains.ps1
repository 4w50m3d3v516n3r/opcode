<#
.SYNOPSIS
  Opcode toolchain setup: MSYS2, GCC/GAS/GDB/CMake/Ninja, NASM, clangd (vcpkg optional).
.DESCRIPTION
  Run by the setup wizard (with -Json, one event per stdout line) or by hand.
  Idempotent and resumable: rerunning after a failure continues where it
  stopped; installed packages are never reinstalled (pacman --needed).
  Writes a full log to %LOCALAPPDATA%\Opcode\logs\setup-*.log.
  Invoke as: powershell -NoProfile -ExecutionPolicy Bypass -File Install-Toolchains.ps1 ...
.EXAMPLE
  .\Install-Toolchains.ps1 -Components msys2,gcc,nasm,clangd
.EXAMPLE
  .\Install-Toolchains.ps1 -Msys2Root F:\tools\msys64 -Arch x64,x86 -DryRun
#>
[CmdletBinding()]
param(
    [string[]]$Components = @('msys2', 'gcc', 'cmake', 'nasm', 'clangd'),
    [string]$Msys2Root,
    [string[]]$Arch = @('x64'),
    [ValidateSet('msys2', 'winget')][string]$NasmMethod = 'msys2',
    [string[]]$Packages = @(),
    [string]$OfflineDir,
    [switch]$SkipUpdate,
    # Update all MSYS2 packages first (fixes tools that are too old, e.g. GDB < 14).
    # MSYS2 does not support partial upgrades, so this is a full -Syuu.
    [switch]$Upgrade,
    [switch]$Json,
    [switch]$DryRun,
    [string]$LogPath
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'setup\OpcodeSetup.psm1')
$log = Initialize-Setup -Json:$Json -LogPath $LogPath -DryRun:$DryRun
try {
    $Components = Split-ListParameter $Components @('msys2', 'gcc', 'cmake', 'nasm', 'clangd', 'vcpkg') 'Components'
    $Arch = Split-ListParameter $Arch @('x64', 'x86') 'Arch'
    $Packages = Split-ListParameter $Packages $null 'Packages'
} catch {
    Write-SetupEvent error @{ message = $_.Exception.Message; log = $log }
    Write-SetupEvent done @{ ok = $false; log = $log }
    exit 2
}
$root = Resolve-Msys2InstallRoot -Requested $Msys2Root

$plan = @()
if ($Components -contains 'msys2' -or -not (Test-Msys2Root $root)) { $plan += 'msys2' }
if ($Components -contains 'gcc' -or $Components -contains 'cmake' -or $Packages.Count) { $plan += 'gcc' }
if ($Components -contains 'nasm') { $plan += 'nasm' }
if ($Components -contains 'clangd') { $plan += 'clangd' }
if ($Components -contains 'vcpkg') { $plan += 'vcpkg' }
Write-SetupEvent plan @{ steps = $plan; msys2Root = $root; arch = $Arch; log = $log }

$common = @{ Json = $Json; DryRun = $DryRun; LogPath = $log }
try {
    if ($plan -contains 'msys2') {
        & (Join-Path $PSScriptRoot 'Install-MSYS2.ps1') -Root $root -OfflineDir $OfflineDir -SkipUpdate:$SkipUpdate @common
    }
    if ($Upgrade -and -not $OfflineDir) {
        Write-SetupEvent step @{ id = 'upgrade'; title = 'Update MSYS2 packages'; status = 'start' }
        Set-Msys2Path $root
        $pacman = Join-Path $root 'usr\bin\pacman.exe'
        foreach ($pass in 1, 2) {
            $code = Invoke-Logged -FilePath $pacman -Arguments @('-Syuu', '--noconfirm') -Step 'upgrade'
            if ($code -ne 0) { throw "pacman -Syuu failed in pass $pass (exit $code)" }
        }
        Write-SetupEvent step @{ id = 'upgrade'; title = 'Update MSYS2 packages'; status = 'done' }
    }
    if ($plan -contains 'gcc') {
        $onlyExtra = -not ($Components -contains 'gcc' -or $Components -contains 'cmake')
        if ($onlyExtra) {
            Write-SetupEvent step @{ id = 'packages'; title = 'Packages'; status = 'start'; message = ($Packages -join ' ') }
            Install-Msys2Packages -Root $root -Packages $Packages -Step 'packages' -OfflineDir $OfflineDir
            Write-SetupEvent step @{ id = 'packages'; title = 'Packages'; status = 'done' }
        } else {
            & (Join-Path $PSScriptRoot 'Install-GccToolchain.ps1') -Root $root -Arch $Arch -NoCMake:(-not ($Components -contains 'cmake')) -ExtraPackages $Packages -OfflineDir $OfflineDir @common
        }
    }
    if ($plan -contains 'nasm') {
        & (Join-Path $PSScriptRoot 'Install-NASM.ps1') -Root $root -Method $NasmMethod -Arch $Arch -OfflineDir $OfflineDir @common
    }
    if ($plan -contains 'clangd') {
        & (Join-Path $PSScriptRoot 'Install-Clangd.ps1') -Root $root -OfflineDir $OfflineDir @common
    }
    if ($plan -contains 'vcpkg') {
        & (Join-Path $PSScriptRoot 'Install-Vcpkg.ps1') @common
    }
    Write-SetupEvent done @{ ok = $true; msys2Root = $root; log = $log }
} catch {
    Write-SetupEvent error @{ message = $_.Exception.Message; log = $log }
    Write-SetupEvent done @{ ok = $false; msys2Root = $root; log = $log }
    exit 1
}
