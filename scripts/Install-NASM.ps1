<#
.SYNOPSIS
  Installs NASM: from MSYS2 (default, same environment as GCC) or winget
  (id resolved at runtime; the NASM installer installs per user when not elevated).
#>
[CmdletBinding()]
param(
    [string]$Root,
    [ValidateSet('msys2', 'winget')][string]$Method = 'msys2',
    [string[]]$Arch = @('x64'),
    [string]$OfflineDir,
    [switch]$Json,
    [switch]$DryRun,
    [string]$LogPath
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'setup\OpcodeSetup.psm1')
$null = Initialize-SetupOnce -Json:$Json -LogPath $LogPath -DryRun:$DryRun
$Arch = Split-ListParameter $Arch @('x64', 'x86') 'Arch'

Write-SetupEvent step @{ id = 'nasm'; title = 'NASM'; status = 'start'; message = "via $Method" }
if ($Method -eq 'winget') {
    $id = Resolve-WingetId -Query 'NASM' -Publisher 'NASM' -Name 'NASM'
    if (-not $id) { throw 'winget has no NASM package (or winget is unavailable); use -Method msys2' }
    $code = Invoke-Logged -FilePath 'winget' -Arguments @('install', '--id', $id, '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity') -Step 'nasm'
    # winget returns a non-zero "already installed" code on reruns; treat that as success.
    if ($code -ne 0 -and $code -ne -1978335189) { throw "winget install $id failed (exit $code)" }
} else {
    if (-not $Root) { throw '-Root (MSYS2) is required for -Method msys2' }
    $packages = @($Arch | ForEach-Object { Get-ComponentPackages nasm $_ })
    Install-Msys2Packages -Root $Root -Packages $packages -Step 'nasm' -OfflineDir $OfflineDir
}
Write-SetupEvent step @{ id = 'nasm'; title = 'NASM'; status = 'done' }
