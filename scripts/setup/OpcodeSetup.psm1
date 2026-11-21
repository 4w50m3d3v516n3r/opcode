<#
  Shared helpers for the Opcode toolchain installers (spec section 5, ADR-009).
  Windows PowerShell 5.1 compatible. No machine-wide changes: no execution
  policy changes, no elevation unless a step truly needs it.
#>
Set-StrictMode -Version Latest

$script:JsonMode = $false
$script:LogFile = $null
$script:DryRun = $false

function Initialize-Setup {
    param([switch]$Json, [string]$LogPath, [switch]$DryRun)
    $script:JsonMode = [bool]$Json
    $script:DryRun = [bool]$DryRun
    if (-not $LogPath) {
        $base = if ($env:OPCODE_HOME) { Join-Path $env:OPCODE_HOME 'logs' } else { Join-Path $env:LOCALAPPDATA 'Opcode\logs' }
        $LogPath = Join-Path $base ('setup-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    }
    New-Item -ItemType Directory -Force (Split-Path $LogPath) | Out-Null
    $script:LogFile = $LogPath
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Write-SetupLog "setup started (PowerShell $($PSVersionTable.PSVersion), dry run: $DryRun)"
    return $LogPath
}

<# Initialize unless an orchestrating script already did (per-tool scripts also run standalone). #>
function Initialize-SetupOnce {
    param([switch]$Json, [string]$LogPath, [switch]$DryRun)
    if ($script:LogFile) { return $script:LogFile }
    return Initialize-Setup -Json:$Json -LogPath $LogPath -DryRun:$DryRun
}

function Write-SetupLog([string]$Message) {
    if ($script:LogFile) {
        Add-Content -Path $script:LogFile -Value ('{0:HH:mm:ss.fff} {1}' -f (Get-Date), $Message) -Encoding UTF8
    }
}

<# One structured event per stdout line (Json mode) or readable text. #>
function Write-SetupEvent {
    param(
        [Parameter(Mandatory)][ValidateSet('step', 'progress', 'log', 'error', 'done', 'plan')][string]$Type,
        [hashtable]$Data = @{}
    )
    $evt = [ordered]@{ type = $Type }
    foreach ($k in $Data.Keys) { $evt[$k] = $Data[$k] }
    $json = $evt | ConvertTo-Json -Compress -Depth 6
    Write-SetupLog $json
    if ($script:JsonMode) { [Console]::Out.WriteLine($json) }
    else {
        switch ($Type) {
            'step' { Write-Host ('[{0}] {1}{2}' -f $Data.status, $Data.title, $(if ($Data.message) { " - $($Data.message)" } else { '' })) }
            'progress' { Write-Host ('  {0}%' -f $Data.percent) }
            'log' { Write-Host "  $($Data.message)" }
            'error' { Write-Host "ERROR: $($Data.message)" -ForegroundColor Red }
            'done' { Write-Host ('done (ok: {0})' -f $Data.ok) }
            'plan' { Write-Host ('plan: {0}' -f ($Data.steps -join ', ')) }
        }
    }
}

function Test-DryRun { return $script:DryRun }

<#
  `powershell -File script.ps1 -Components a,b` passes "a,b" as ONE string, so
  list parameters are split here and validated against the allowed values.
#>
function Split-ListParameter {
    param([string[]]$Value, [string[]]$Allowed, [string]$Name)
    $items = @($Value | ForEach-Object { "$_" -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($Allowed) {
        $bad = @($items | Where-Object { $Allowed -notcontains $_ })
        if ($bad.Count) { throw "-$Name accepts $($Allowed -join ', '); got: $($bad -join ', ')" }
    }
    return , $items
}

<# --- Checksums ------------------------------------------------------------- #>

function Test-FileSha256 {
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Expected)
    $want = ($Expected -replace '^sha256:', '').Trim().ToLowerInvariant()
    $have = (Get-FileHash -Algorithm SHA256 -Path $Path).Hash.ToLowerInvariant()
    Write-SetupLog "sha256 $Path = $have (expected $want)"
    return $have -eq $want
}

<# --- MSYS2 location ---------------------------------------------------------- #>

function Test-Msys2Root([string]$Root) {
    return [bool]$Root -and (Test-Path (Join-Path $Root 'usr\bin\msys-2.0.dll'))
}

<#
  Where to install MSYS2 when none exists: C:\msys64 if we can create it
  without elevation (the MSYS2 default), otherwise a per-user folder.
#>
function Resolve-Msys2InstallRoot {
    param([string]$Requested)
    if ($Requested) { return $Requested }
    if (Test-Msys2Root 'C:\msys64') { return 'C:\msys64' }
    try {
        $probe = 'C:\msys64'
        $existed = Test-Path $probe
        New-Item -ItemType Directory -Force $probe -ErrorAction Stop | Out-Null
        $t = Join-Path $probe ('.opcode-write-test-{0}' -f [guid]::NewGuid())
        Set-Content -Path $t -Value '' -ErrorAction Stop
        Remove-Item $t -Force
        if (-not $existed -and (Test-DryRun)) { Remove-Item $probe -Force -ErrorAction SilentlyContinue }
        return $probe
    } catch {
        return (Join-Path $env:LOCALAPPDATA 'msys64')
    }
}

<# --- winget ------------------------------------------------------------------ #>

<#
  Resolve a winget package id at runtime (spec: don't hardcode ids) from
  `winget search` table output. A row matches when its id's first segment
  equals $Publisher and its name contains $Name (so "AzaharEmu.Azahar.MSYS2"
  does not match MSYS2).
#>
function Select-WingetId {
    param([Parameter(Mandatory)][string[]]$SearchOutput, [Parameter(Mandatory)][string]$Publisher, [Parameter(Mandatory)][string]$Name)
    $header = $SearchOutput | Where-Object { $_ -match '^\s*Name\s+Id\s+' } | Select-Object -First 1
    if (-not $header) { return $null }
    $idCol = $header.IndexOf('Id')
    foreach ($line in $SearchOutput) {
        if ($line.Length -le $idCol -or $line -match '^-+' -or $line -eq $header) { continue }
        $id = ($line.Substring($idCol) -split '\s+')[0]
        $rowName = $line.Substring(0, $idCol).Trim()
        if ($id -and ($id.Split('.')[0] -eq $Publisher) -and ($rowName -like "*$Name*")) { return $id }
    }
    return $null
}

function Resolve-WingetId {
    param([string]$Query, [string]$Publisher, [string]$Name)
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { return $null }
    $out = & winget search --query $Query --source winget --accept-source-agreements --disable-interactivity 2>$null
    return Select-WingetId -SearchOutput $out -Publisher $Publisher -Name $Name
}

<# --- GitHub release selection ------------------------------------------------ #>

<#
  From the msys2-installer release list, pick the newest dated, non-prerelease
  release and its base sfx asset. Returns @{ Url; Sha256; Name; Tag } or $null.
#>
function Select-Msys2Release {
    param([Parameter(Mandatory)]$Releases)
    $dated = @($Releases | Where-Object { $_.tag_name -match '^\d{4}-\d{2}-\d{2}$' -and -not $_.prerelease -and -not $_.draft } |
        Sort-Object { $_.tag_name } -Descending)
    foreach ($r in $dated) {
        $asset = $r.assets | Where-Object { $_.name -match '^msys2-base-x86_64-\d{8}\.sfx\.exe$' } | Select-Object -First 1
        if ($asset -and $asset.digest -match '^sha256:[0-9a-f]{64}$') {
            return @{ Url = $asset.browser_download_url; Sha256 = $asset.digest; Name = $asset.name; Tag = $r.tag_name }
        }
    }
    return $null
}

<# --- Processes ----------------------------------------------------------------- #>

<# Run a program, stream its output into the log as `log` events, return the exit code. #>
function Invoke-Logged {
    param([Parameter(Mandatory)][string]$FilePath, [string[]]$Arguments = @(), [string]$Step)
    $cmdline = ('"{0}" {1}' -f $FilePath, ($Arguments -join ' '))
    Write-SetupLog "run: $cmdline"
    if (Test-DryRun) {
        Write-SetupEvent log @{ step = $Step; message = "[dry run] $cmdline" }
        return 0
    }
    # Native programs write ordinary progress to stderr. In Windows PowerShell
    # 5.1, merged stderr lines become ErrorRecords that terminate the script
    # when ErrorActionPreference is Stop, so relax it for the native call only.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $FilePath @Arguments 2>&1 | ForEach-Object {
            $text = if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
            # pacman redraws progress bars with CR; keep the final state of each line.
            $line = ($text.TrimEnd() -split "`r")[-1]
            # Drop ANSI colour codes (MSYS2 colours its first-start messages).
            $line = $line -replace '\x1b\[[0-9;]*m', ''
            if ($line) { Write-SetupEvent log @{ step = $Step; message = $line } }
        }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    Write-SetupLog "exit ${code}: $cmdline"
    return $code
}

<# --- MSYS2 packages -------------------------------------------------------------- #>

function Get-PackagePrefix([string]$Arch) {
    if ($Arch -eq 'x86') { return 'mingw-w64-i686' } else { return 'mingw-w64-ucrt-x86_64' }
}

<# Package names per component (spec section 5). #>
function Get-ComponentPackages {
    param([Parameter(Mandatory)][string]$Component, [ValidateSet('x64', 'x86')][string]$Arch = 'x64')
    $p = Get-PackagePrefix $Arch
    switch ($Component) {
        'gcc' { @("$p-toolchain", "$p-gdb") }
        'cmake' { @("$p-cmake", "$p-ninja") }
        'nasm' { @("$p-nasm") }
        'clangd' { if ($Arch -eq 'x64') { @("$p-clang-tools-extra") } else { @() } }
        default { @() }
    }
}

function Set-Msys2Path([string]$Root) {
    # pacman's hooks run MSYS2 tools; give this process the MSYS2 runtime first.
    $env:PATH = (Join-Path $Root 'usr\bin') + ';' + $env:PATH
    $env:MSYSTEM = 'MSYS'
    $env:CHERE_INVOKING = '1'
}

function Install-Msys2Packages {
    param([Parameter(Mandatory)][string]$Root, [Parameter(Mandatory)][string[]]$Packages, [string]$Step = 'packages', [string]$OfflineDir)
    $pacman = Join-Path $Root 'usr\bin\pacman.exe'
    if (-not (Test-DryRun) -and -not (Test-Path $pacman)) { throw "pacman not found at $pacman" }
    Set-Msys2Path $Root
    if ($OfflineDir) {
        $files = @(Get-ChildItem (Join-Path $OfflineDir 'packages') -Filter '*.pkg.tar.*' -ErrorAction SilentlyContinue |
            Where-Object { $n = $_.Name; @($Packages | Where-Object { $n -like "$_-*" }).Count -gt 0 } | ForEach-Object FullName)
        if (-not $files) { throw "offline folder has no packages for: $($Packages -join ', ')" }
        $code = Invoke-Logged -FilePath $pacman -Arguments (@('-U', '--needed', '--noconfirm') + $files) -Step $Step
    } else {
        # --needed: already installed packages are left alone, so reruns are no-ops.
        $code = Invoke-Logged -FilePath $pacman -Arguments (@('-S', '--needed', '--noconfirm') + $Packages) -Step $Step
        if ($code -ne 0) {
            # A stale package database is the usual cause; sync and try once more.
            Write-SetupEvent log @{ step = $Step; message = 'retrying after refreshing the package database' }
            $null = Invoke-Logged -FilePath $pacman -Arguments @('-Sy', '--noconfirm') -Step $Step
            $code = Invoke-Logged -FilePath $pacman -Arguments (@('-S', '--needed', '--noconfirm') + $Packages) -Step $Step
        }
    }
    if ($code -ne 0) { throw "pacman failed (exit $code) installing $($Packages -join ', ')" }
}

<# --- Resumable step state ------------------------------------------------------- #>

function Get-StatePath {
    $base = if ($env:OPCODE_HOME) { $env:OPCODE_HOME } else { Join-Path $env:LOCALAPPDATA 'Opcode' }
    return Join-Path $base 'setup-state.json'
}

function Test-StepDone([string]$Key) {
    $p = Get-StatePath
    if (-not (Test-Path $p)) { return $false }
    $state = Get-Content $p -Raw | ConvertFrom-Json
    return [bool]($state.PSObject.Properties.Name -contains $Key)
}

function Set-StepDone([string]$Key) {
    if (Test-DryRun) { return }
    $p = Get-StatePath
    $state = @{}
    if (Test-Path $p) {
        $obj = Get-Content $p -Raw | ConvertFrom-Json
        foreach ($prop in $obj.PSObject.Properties) { $state[$prop.Name] = $prop.Value }
    }
    $state[$Key] = (Get-Date).ToString('o')
    New-Item -ItemType Directory -Force (Split-Path $p) | Out-Null
    $state | ConvertTo-Json | Set-Content -Path $p -Encoding UTF8
}

Export-ModuleMember -Function *
