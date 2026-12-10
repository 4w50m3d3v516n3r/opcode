<#
.SYNOPSIS
  Saves a screenshot of the whole desktop every few seconds into a folder,
  until stopped or until -Max pictures (CI runs it beside the E2E tests, so
  a hang shows what was on screen).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Dest,
  [int]$Seconds = 10,
  [int]$Max = 180
)
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
New-Item -ItemType Directory -Force $Dest | Out-Null
for ($i = 1; $i -le $Max; $i++) {
  try {
    $b = [Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
    $g = [Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
    $bmp.Save((Join-Path $Dest ('screen-{0:D3}-{1:HHmmss}.jpg' -f $i, (Get-Date))), [Drawing.Imaging.ImageFormat]::Jpeg)
    $g.Dispose(); $bmp.Dispose()
  } catch {
    Write-Host "capture $i failed: $_"
  }
  Start-Sleep -Seconds $Seconds
}
