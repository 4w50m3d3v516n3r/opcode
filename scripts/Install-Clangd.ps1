<#
.SYNOPSIS
  Installs clangd (clang-tools-extra) into MSYS2 UCRT64. Used only for C/C++
  language features; Opcode never compiles with Clang (spec section 4).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [string]$OfflineDir,
    [switch]$Json,
    [switch]$DryRun,
    [string]$LogPath
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'setup\OpcodeSetup.psm1')
$null = Initialize-SetupOnce -Json:$Json -LogPath $LogPath -DryRun:$DryRun

Write-SetupEvent step @{ id = 'clangd'; title = 'clangd'; status = 'start' }
Install-Msys2Packages -Root $Root -Packages (Get-ComponentPackages clangd x64) -Step 'clangd' -OfflineDir $OfflineDir
Write-SetupEvent step @{ id = 'clangd'; title = 'clangd'; status = 'done' }
