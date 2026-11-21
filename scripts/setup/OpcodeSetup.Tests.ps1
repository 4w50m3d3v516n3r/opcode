# Pester 3.4 (ships with Windows PowerShell 5.1):
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-Pester scripts\setup -EnableExit"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Import-Module (Join-Path $here 'OpcodeSetup.psm1') -Force

Describe 'Installer scripts' {
    # Windows PowerShell 5.1 reads BOM-less files as ANSI: a non-ASCII character
    # such as an em dash can turn into a quote and break parsing.
    $files = Get-ChildItem (Split-Path $here) -Recurse -Include *.ps1, *.psm1
    foreach ($f in $files) {
        It "$($f.Name) is ASCII-only and parses as Windows PowerShell 5.1 reads it" {
            $text = [IO.File]::ReadAllText($f.FullName)
            [regex]::Matches($text, '[^\x00-\x7F]').Count | Should Be 0
            $errs = $null; $tokens = $null
            [System.Management.Automation.Language.Parser]::ParseInput([IO.File]::ReadAllText($f.FullName, [Text.Encoding]::Default), [ref]$tokens, [ref]$errs) | Out-Null
            @($errs).Count | Should Be 0
        }
    }
}

Describe 'Invoke-Logged' {
    It 'does not stop on native stderr output even with ErrorActionPreference Stop' {
        $ErrorActionPreference = 'Stop'
        Initialize-Setup -LogPath (Join-Path $env:TEMP "opcode-il-$PID.log") | Out-Null
        $code = Invoke-Logged -FilePath 'cmd.exe' -Arguments @('/c', 'echo to-stderr 1>&2 & exit /b 0') -Step 't'
        $code | Should Be 0
        (Get-Content (Join-Path $env:TEMP "opcode-il-$PID.log") -Raw) | Should Match 'to-stderr'
        Remove-Item (Join-Path $env:TEMP "opcode-il-$PID.log")
    }
}

Describe 'Select-WingetId' {
    # Real `winget search MSYS2` output: an unrelated package also matches the query.
    $output = @(
        'Name            Id                     Version  Source',
        '-------------------------------------------------------',
        'Azahar          AzaharEmu.Azahar.MSYS2 2126.2   winget',
        'MSYS2 Installer MSYS2.MSYS2            20260927 winget'
    )
    It 'matches the publisher segment exactly, not a substring of the id' {
        Select-WingetId -SearchOutput $output -Publisher 'MSYS2' -Name 'MSYS2' | Should Be 'MSYS2.MSYS2'
    }
    It 'returns null when nothing matches' {
        Select-WingetId -SearchOutput $output -Publisher 'NASM' -Name 'NASM' | Should BeNullOrEmpty
    }
    It 'handles NASM output' {
        $nasm = @('Name     Id                   Version Source', '---------------------------------------------', 'texpaste jonasmusall.texpaste 1.2.0   winget', 'NASM     NASM.NASM            3.02    winget')
        Select-WingetId -SearchOutput $nasm -Publisher 'NASM' -Name 'NASM' | Should Be 'NASM.NASM'
    }
}

Describe 'Select-Msys2Release' {
    $digest = 'sha256:' + ('a' * 64)
    $releases = @(
        [pscustomobject]@{ tag_name = 'nightly-x86_64'; prerelease = $false; draft = $false; assets = @([pscustomobject]@{ name = 'msys2-base-x86_64-latest.sfx.exe'; digest = $digest; browser_download_url = 'nightly' }) },
        [pscustomobject]@{ tag_name = '2026-09-27'; prerelease = $false; draft = $false; assets = @([pscustomobject]@{ name = 'msys2-base-x86_64-20260927.sfx.exe'; digest = $digest; browser_download_url = 'old' }) },
        [pscustomobject]@{ tag_name = '2026-11-20'; prerelease = $false; draft = $false; assets = @([pscustomobject]@{ name = 'msys2-base-x86_64-20261120.sfx.exe'; digest = $digest; browser_download_url = 'new' }) },
        [pscustomobject]@{ tag_name = '2026-12-01'; prerelease = $true; draft = $false; assets = @([pscustomobject]@{ name = 'msys2-base-x86_64-20261201.sfx.exe'; digest = $digest; browser_download_url = 'pre' }) }
    )
    It 'picks the newest dated stable release, never nightly or prerelease' {
        $r = Select-Msys2Release -Releases $releases
        $r.Url | Should Be 'new'
        $r.Tag | Should Be '2026-11-20'
    }
    It 'refuses assets without a SHA-256 digest' {
        $nodigest = @([pscustomobject]@{ tag_name = '2026-11-20'; prerelease = $false; draft = $false; assets = @([pscustomobject]@{ name = 'msys2-base-x86_64-20261120.sfx.exe'; digest = $null; browser_download_url = 'x' }) })
        Select-Msys2Release -Releases $nodigest | Should BeNullOrEmpty
    }
}

Describe 'Test-FileSha256' {
    $f = Join-Path $env:TEMP "opcode-sha-$PID.txt"
    Set-Content -Path $f -Value 'abc' -NoNewline -Encoding Ascii
    It 'accepts the right digest, with or without the sha256: prefix' {
        Test-FileSha256 -Path $f -Expected 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' | Should Be $true
        Test-FileSha256 -Path $f -Expected 'sha256:BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD' | Should Be $true
    }
    It 'rejects a wrong digest' {
        Test-FileSha256 -Path $f -Expected ('0' * 64) | Should Be $false
    }
    Remove-Item $f
}

Describe 'Get-ComponentPackages' {
    It 'maps components to UCRT64 packages' {
        (Get-ComponentPackages gcc x64) -join ' ' | Should Be 'mingw-w64-ucrt-x86_64-toolchain mingw-w64-ucrt-x86_64-gdb'
        (Get-ComponentPackages cmake x64) -join ' ' | Should Be 'mingw-w64-ucrt-x86_64-cmake mingw-w64-ucrt-x86_64-ninja'
        (Get-ComponentPackages clangd x64) | Should Be 'mingw-w64-ucrt-x86_64-clang-tools-extra'
    }
    It 'uses MINGW32 packages for x86, and has no 32-bit clangd' {
        (Get-ComponentPackages nasm x86) | Should Be 'mingw-w64-i686-nasm'
        @(Get-ComponentPackages clangd x86).Count | Should Be 0
    }
}

Describe 'Resumable step state' {
    $old = $env:OPCODE_HOME
    $env:OPCODE_HOME = Join-Path $env:TEMP "opcode-state-$PID"
    Initialize-Setup -LogPath (Join-Path $env:OPCODE_HOME 'logs\t.log') | Out-Null
    It 'remembers completed steps' {
        Test-StepDone 'msys2-init:X' | Should Be $false
        Set-StepDone 'msys2-init:X'
        Test-StepDone 'msys2-init:X' | Should Be $true
        Test-StepDone 'msys2-init:Y' | Should Be $false
    }
    Remove-Item $env:OPCODE_HOME -Recurse -Force
    $env:OPCODE_HOME = $old
}

Describe 'Install-Toolchains.ps1 dry run' {
    $script = Join-Path (Split-Path $here) 'Install-Toolchains.ps1'
    $tmpHome = Join-Path $env:TEMP "opcode-dry-$PID"
    $fakeRoot = Join-Path $tmpHome 'msys64'
    New-Item -ItemType Directory -Force (Join-Path $fakeRoot 'usr\bin') | Out-Null
    Set-Content (Join-Path $fakeRoot 'usr\bin\msys-2.0.dll') ''
    $env:OPCODE_HOME = $tmpHome
    # One comma-joined token, exactly as the app passes it through -File.
    $lines = & powershell -NoProfile -ExecutionPolicy Bypass -File $script -Json -DryRun -SkipUpdate -Msys2Root $fakeRoot -Components 'msys2,gcc,cmake,nasm,clangd'
    $events = @($lines | Where-Object { $_ -like '{*' } | ForEach-Object { $_ | ConvertFrom-Json })
    Remove-Item Env:\OPCODE_HOME

    It 'emits a plan, per-step events and a final done' {
        $events[0].type | Should Be 'plan'
        ($events | Where-Object { $_.type -eq 'done' }).ok | Should Be $true
    }
    It 'keeps an existing MSYS2 instead of reinstalling it' {
        ($events | Where-Object { $_.type -eq 'step' -and $_.id -eq 'msys2' }).status | Should Be 'skip'
    }
    It 'installs packages with pacman --needed (no reinstall)' {
        $pacman = @($events | Where-Object { $_.type -eq 'log' -and $_.message -like '*pacman.exe*' })
        $pacman.Count | Should Be 3
        ($pacman | Where-Object { $_.message -notlike '* -S --needed --noconfirm *' }).Count | Should Be 0
        ($pacman.message -join ' ') | Should Match 'mingw-w64-ucrt-x86_64-cmake'
        ($pacman.message -join ' ') | Should Match 'mingw-w64-ucrt-x86_64-clang-tools-extra'
    }
    Remove-Item $tmpHome -Recurse -Force
}
