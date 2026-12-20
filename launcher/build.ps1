$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'BridgeScoreLauncher.cs'
$target = Join-Path $root 'BridgeScoreLauncher.exe'
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$runtime = Join-Path $root 'runtime'
if (!(Test-Path -LiteralPath $compiler)) { throw '64-bit .NET Framework compiler required.' }
if (!(Test-Path -LiteralPath $node)) { throw 'Install Node.js 24 first.' }
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
Copy-Item -LiteralPath $node -Destination (Join-Path $runtime 'node.exe') -Force
& $compiler /nologo /target:winexe /codepage:65001 /platform:x64 `
    /reference:System.Drawing.dll /reference:System.Windows.Forms.dll `
    /reference:System.Net.Http.dll /reference:System.Web.Extensions.dll `
    ("/out:" + $target) $source
if ($LASTEXITCODE -ne 0) { throw "Build failed: $LASTEXITCODE" }
Write-Host "Built $target (uses the local network when started)."
