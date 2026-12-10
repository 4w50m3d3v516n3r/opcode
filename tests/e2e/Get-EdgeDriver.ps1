<#
.SYNOPSIS
  Downloads the msedgedriver that exactly matches the installed WebView2
  runtime (tauri-driver requires an exact match) into tests/e2e/.drivers.
  Idempotent: does nothing if the matching driver is already there.
#>
[CmdletBinding()]
param([string]$Dest)
$ErrorActionPreference = 'Stop'
if (-not $Dest) { $Dest = Join-Path $PSScriptRoot '.drivers' }

# The version apps actually start: the newest installed runtime folder with
# msedgewebview2.exe in it. The registry's pv can name an update that is
# staged but not in use yet (seen on CI runners), so it is only a fallback.
$roots = @(
  (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\EdgeWebView\Application'),
  (Join-Path $env:LOCALAPPDATA 'Microsoft\EdgeWebView\Application')
)
$version = $roots | Where-Object { Test-Path $_ } |
  ForEach-Object { Get-ChildItem $_ -Directory } |
  Where-Object { $_.Name -match '^\d+(\.\d+){3}$' -and (Test-Path (Join-Path $_.FullName 'msedgewebview2.exe')) } |
  Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1 -ExpandProperty Name
if (-not $version) {
  $keys = @(
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
  )
  $version = $keys | ForEach-Object { (Get-ItemProperty $_ -ErrorAction SilentlyContinue).pv } | Where-Object { $_ } | Select-Object -First 1
}
if (-not $version) { throw 'WebView2 runtime not found.' }

$exe = Join-Path $Dest 'msedgedriver.exe'
$stamp = Join-Path $Dest 'version.txt'
if ((Test-Path $exe) -and (Test-Path $stamp) -and ((Get-Content $stamp -Raw).Trim() -eq $version)) {
  Write-Host "msedgedriver $version already present"
  return $exe
}

New-Item -ItemType Directory -Force $Dest | Out-Null
$zip = Join-Path $Dest 'edgedriver.zip'
$url = "https://msedgedriver.microsoft.com/$version/edgedriver_win64.zip"
Write-Host "Downloading $url"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
# Not Expand-Archive: started from PowerShell 7 (as in CI), Windows
# PowerShell inherits PSModulePath and loads 7's Archive module, which calls
# a .NET overload 5.1 does not have.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$unzip = Join-Path $Dest 'unzip'
if (Test-Path $unzip) { Remove-Item -Recurse -Force $unzip }
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $unzip)
Copy-Item (Join-Path $unzip '*') $Dest -Recurse -Force
Remove-Item -Recurse -Force $unzip
Remove-Item $zip
Set-Content -Path $stamp -Value $version -Encoding ascii
Write-Host "msedgedriver $version -> $exe"
return $exe
