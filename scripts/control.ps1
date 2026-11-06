param([Parameter(Mandatory=$true)][string]$Action,[string]$Service)
$ErrorActionPreference='Stop'
$repoRoot=Split-Path -Parent $PSScriptRoot
$mapping=Get-Content -LiteralPath (Join-Path $repoRoot '.local\installations.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$nodePath=Join-Path $mapping.wechatRoot 'runtime\node\node.exe'
$env:PYTHONUTF8='1'
$env:PYTHONIOENCODING='utf-8'
& $nodePath (Join-Path $PSScriptRoot 'service-control.mjs') $Action $Service
exit $LASTEXITCODE
