$ErrorActionPreference = 'Stop'
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'Install Git for Windows, then reopen PowerShell.' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Install Node.js 24, then reopen PowerShell.' }
& node (Join-Path $PSScriptRoot 'import-sites-baseline.mjs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
