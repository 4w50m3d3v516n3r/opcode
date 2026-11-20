<#
.SYNOPSIS
  Measures Opcode cold start (process launch -> first interactive frame) and
  fails if the median exceeds the budget.

.DESCRIPTION
  Launches `opcode.exe --bench-startup <file>` N times. The app writes its
  internal main()->ready time and exits as soon as the UI reports ready. We
  measure wall time from Start-Process to exit, which also includes process
  creation and shutdown, so it is a conservative upper bound.

  Each run uses a fresh OPCODE_HOME so no user state leaks in. The first run
  is reported separately: it pays WebView2 cold-cache costs.

.EXAMPLE
  ./scripts/Measure-Startup.ps1 -Runs 10 -BudgetMs 800
#>
[CmdletBinding()]
param(
  [string]$Exe,
  [int]$Runs = 10,
  [int]$BudgetMs = 800,
  [string]$ReportPath
)
$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 does not populate $PSScriptRoot in param() defaults.
if (-not $Exe) { $Exe = Join-Path $PSScriptRoot '..\target\release\opcode.exe' }

if (-not (Test-Path $Exe)) {
  throw "Executable not found: $Exe. Build it first: npm run build:nobundle"
}
$Exe = (Resolve-Path $Exe).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ("opcode-bench-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $work | Out-Null

$wall = @(); $internal = @()
try {
  for ($i = 1; $i -le $Runs; $i++) {
    $out = Join-Path $work "run$i.json"
    $env:OPCODE_HOME = Join-Path $work "home$i"
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $Exe -ArgumentList @('--bench-startup', "`"$out`"") -PassThru
    if (-not $p.WaitForExit(15000)) {
      $p.Kill()
      throw "Run ${i}: app did not report ready within 15 s"
    }
    $sw.Stop()
    if (-not (Test-Path $out)) { throw "Run ${i}: no timing file written (exit code $($p.ExitCode))" }
    $t = Get-Content $out -Raw | ConvertFrom-Json
    $wall += $sw.Elapsed.TotalMilliseconds
    $internal += [double]$t.mainToReadyMs
    Write-Host ("run {0,2}: wall {1,6:N0} ms   main->ready {2,6:N0} ms" -f $i, $sw.Elapsed.TotalMilliseconds, $t.mainToReadyMs)
  }
} finally {
  Remove-Item Env:\OPCODE_HOME -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

function Get-Pct([double[]]$xs, [double]$q) {
  $s = $xs | Sort-Object
  $s[[Math]::Min($s.Count - 1, [Math]::Floor($q * ($s.Count - 1) + 0.5))]
}
$warm = if ($wall.Count -gt 1) { $wall[1..($wall.Count - 1)] } else { $wall }
$report = [ordered]@{
  runs          = $Runs
  firstRunMs    = [Math]::Round($wall[0])
  warmMedianMs  = [Math]::Round((Get-Pct $warm 0.5))
  warmP95Ms     = [Math]::Round((Get-Pct $warm 0.95))
  internalMedianMs = [Math]::Round((Get-Pct $internal 0.5))
  budgetMs      = $BudgetMs
}
$report.pass = $report.warmMedianMs -le $BudgetMs
$json = $report | ConvertTo-Json
Write-Host $json
if ($ReportPath) { Set-Content -Path $ReportPath -Value $json -Encoding utf8 }
if (-not $report.pass) {
  Write-Error "Cold start median $($report.warmMedianMs) ms exceeds budget $BudgetMs ms"
  exit 1
}
