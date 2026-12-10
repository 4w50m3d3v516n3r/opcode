<#
.SYNOPSIS
  Installs MSYS2 (if missing), initialises it and brings the core packages up to date.
.DESCRIPTION
  Idempotent: an existing, valid MSYS2 at -Root is kept. Sources, in order:
  -OfflineDir (a msys2-base-x86_64-*.sfx.exe with a matching .sha256 file),
  winget (id resolved at runtime, only for the default C:\msys64), then the
  newest dated GitHub release of msys2/msys2-installer verified against the
  SHA-256 digest GitHub publishes for the asset. No elevation is needed.
#>
[CmdletBinding()]
param(
    [string]$Root,
    [string]$OfflineDir,
    [ValidateSet('auto', 'winget', 'github')][string]$Method = 'auto',
    [switch]$SkipUpdate,
    [switch]$Json,
    [switch]$DryRun,
    [string]$LogPath
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'setup\OpcodeSetup.psm1')
$null = Initialize-SetupOnce -Json:$Json -LogPath $LogPath -DryRun:$DryRun
$Root = Resolve-Msys2InstallRoot -Requested $Root
$step = 'msys2'

function Expand-Msys2Sfx([string]$Sfx, [string]$Target) {
    # The archive contains a top-level "msys64" folder.
    $staging = Join-Path (Split-Path $Target) ('.msys2-staging-{0}' -f [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Force $staging | Out-Null
    $code = Invoke-Logged -FilePath $Sfx -Arguments @('-y', "-o$staging") -Step $step
    if ($code -ne 0) { throw "extracting $Sfx failed (exit $code)" }
    if (Test-DryRun) { return }
    if (Test-Path $Target) {
        if (@(Get-ChildItem $Target -Force).Count -gt 0) { throw "$Target exists and is not empty" }
        Remove-Item $Target -Force
    }
    Move-Item (Join-Path $staging 'msys64') $Target
    Remove-Item $staging -Recurse -Force
}

if (Test-Msys2Root $Root) {
    Write-SetupEvent step @{ id = $step; title = 'MSYS2'; status = 'skip'; message = "already installed at $Root" }
} else {
    Write-SetupEvent step @{ id = $step; title = 'MSYS2'; status = 'start'; message = "installing to $Root" }
    $installed = $false
    if ($OfflineDir) {
        $sfx = Get-ChildItem $OfflineDir -Filter 'msys2-base-x86_64-*.sfx.exe' | Sort-Object Name -Descending | Select-Object -First 1
        if (-not $sfx) { throw "no msys2-base-x86_64-*.sfx.exe in $OfflineDir" }
        $shaFile = "$($sfx.FullName).sha256"
        if (-not (Test-Path $shaFile)) { throw "missing checksum file $shaFile (offline installs must be verifiable)" }
        $expected = ((Get-Content $shaFile -Raw).Trim() -split '\s+')[0]
        if (-not (Test-FileSha256 -Path $sfx.FullName -Expected $expected)) { throw "checksum mismatch for $($sfx.Name)" }
        Expand-Msys2Sfx $sfx.FullName $Root
        $installed = $true
    }
    if (-not $installed -and $Method -ne 'github' -and $Root -eq 'C:\msys64') {
        $id = Resolve-WingetId -Query 'MSYS2' -Publisher 'MSYS2' -Name 'MSYS2'
        if ($id) {
            Write-SetupEvent log @{ step = $step; message = "winget package: $id" }
            $code = Invoke-Logged -FilePath 'winget' -Arguments @('install', '--id', $id, '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity') -Step $step
            $installed = ($code -eq 0) -and ((Test-DryRun) -or (Test-Msys2Root $Root))
            if (-not $installed) { Write-SetupEvent log @{ step = $step; message = "winget did not install MSYS2 (exit $code); falling back to the GitHub release" } }
        }
    }
    $releases = $null
    if (-not $installed) {
        try {
            $releases = Invoke-RestMethod -UseBasicParsing -Headers @{ 'User-Agent' = 'opcode-setup' } 'https://api.github.com/repos/msys2/msys2-installer/releases?per_page=15'
        } catch {
            if (-not (Test-DryRun)) { throw }
            # A dry run only says what would happen: a refused lookup (GitHub
            # limits unauthenticated requests per address, as on CI runners)
            # is reported, not an error.
            Write-SetupEvent log @{ step = $step; message = "[dry run] the MSYS2 release list could not be read ($($_.Exception.Message)); a real run downloads the newest release to $Root" }
            $installed = $true
        }
    }
    if (-not $installed) {
        $rel = Select-Msys2Release -Releases $releases
        if (-not $rel) { throw 'no dated MSYS2 release with a SHA-256 digest found on GitHub' }
        $dl = if ($env:OPCODE_HOME) { Join-Path $env:OPCODE_HOME 'downloads' } else { Join-Path $env:LOCALAPPDATA 'Opcode\downloads' }
        New-Item -ItemType Directory -Force $dl | Out-Null
        $file = Join-Path $dl $rel.Name
        if ((Test-Path $file) -and (Test-FileSha256 -Path $file -Expected $rel.Sha256)) {
            Write-SetupEvent log @{ step = $step; message = "using downloaded $($rel.Name)" }
        } elseif (Test-DryRun) {
            Write-SetupEvent log @{ step = $step; message = "[dry run] download $($rel.Url)" }
        } else {
            Write-SetupEvent log @{ step = $step; message = "downloading $($rel.Name) ($($rel.Tag))" }
            Invoke-WebRequest -UseBasicParsing -Uri $rel.Url -OutFile "$file.part"
            Move-Item "$file.part" $file -Force
            if (-not (Test-FileSha256 -Path $file -Expected $rel.Sha256)) {
                Remove-Item $file -Force
                throw "checksum mismatch for $($rel.Name); the download was deleted"
            }
        }
        Expand-Msys2Sfx $file $Root
    }
    Write-SetupEvent step @{ id = $step; title = 'MSYS2'; status = 'done'; message = $Root }
}

# First start (keyring, profile) and core update. MSYS2 may update its own
# runtime first and stop; the second pass then updates everything else.
$initKey = "msys2-init:$Root"
if ($SkipUpdate -or $OfflineDir) {
    Write-SetupEvent step @{ id = 'msys2-update'; title = 'MSYS2 update'; status = 'skip'; message = $(if ($OfflineDir) { 'offline mode' } else { 'skipped' }) }
} elseif (Test-StepDone $initKey) {
    Write-SetupEvent step @{ id = 'msys2-update'; title = 'MSYS2 update'; status = 'skip'; message = 'already initialised by Opcode setup' }
} else {
    Write-SetupEvent step @{ id = 'msys2-update'; title = 'MSYS2 update'; status = 'start' }
    Set-Msys2Path $Root
    $bash = Join-Path $Root 'usr\bin\bash.exe'
    $null = Invoke-Logged -FilePath $bash -Arguments @('-lc', 'true') -Step 'msys2-update'
    $pacman = Join-Path $Root 'usr\bin\pacman.exe'
    foreach ($pass in 1, 2) {
        $code = Invoke-Logged -FilePath $pacman -Arguments @('-Syuu', '--noconfirm') -Step 'msys2-update'
        if ($code -ne 0) { throw "pacman -Syuu failed in pass $pass (exit $code)" }
    }
    Set-StepDone $initKey
    Write-SetupEvent step @{ id = 'msys2-update'; title = 'MSYS2 update'; status = 'done' }
}
