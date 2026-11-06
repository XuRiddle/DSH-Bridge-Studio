param([int]$Port = 3190,[switch]$NoBrowser)
$ErrorActionPreference='Stop'
$repoRoot=Split-Path -Parent $PSScriptRoot
$mappingFile=Join-Path $repoRoot '.local\installations.json'
if(-not(Test-Path -LiteralPath $mappingFile)){throw 'Run scripts/initialize-local.ps1 first.'}
$mapping=Get-Content -LiteralPath $mappingFile -Raw -Encoding UTF8 | ConvertFrom-Json
$nodePath=Join-Path $mapping.wechatRoot 'runtime\node\node.exe'
if(-not(Test-Path -LiteralPath $nodePath)){$nodePath=Join-Path $mapping.dshRoot 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'}
if(-not(Test-Path -LiteralPath $nodePath)){$nodePath=(Get-Command node.exe -ErrorAction Stop).Source}
$appRoot=Join-Path $repoRoot 'apps\control-center'
if(-not(Test-Path -LiteralPath (Join-Path $appRoot 'node_modules\js-yaml'))){
  $npmCli=Join-Path $mapping.wechatRoot 'runtime\npm\package\bin\npm-cli.js'
  if(Test-Path -LiteralPath $npmCli){& $nodePath $npmCli ci --prefix $appRoot --ignore-scripts --no-audit --no-fund}
  else{& (Get-Command npm.cmd -ErrorAction Stop).Source ci --prefix $appRoot --ignore-scripts --no-audit --no-fund}
  if($LASTEXITCODE -ne 0){throw 'Control center dependency installation failed.'}
}
$url="http://127.0.0.1:$Port"
$ready=$false
try{$health=Invoke-RestMethod -Uri "$url/health" -TimeoutSec 2; if($health.app -eq 'dsh-bridge-control-center' -and -not $health.demo){$ready=$true}else{throw 'Port belongs to another application.'}}catch{}
if(-not $ready){
  $logRoot=Join-Path $repoRoot '.local\logs'; New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
  $entry=Join-Path $appRoot 'server\index.mjs'
  $child=Start-Process -FilePath $nodePath -ArgumentList @(('"'+$entry+'"'),("--port=$Port")) -WorkingDirectory $appRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logRoot 'control-center.out.log') -RedirectStandardError (Join-Path $logRoot 'control-center.err.log')
  $deadline=(Get-Date).AddSeconds(18)
  while((Get-Date) -lt $deadline){Start-Sleep -Milliseconds 400; try{$health=Invoke-RestMethod -Uri "$url/health" -TimeoutSec 1; if($health.app -eq 'dsh-bridge-control-center' -and -not $health.demo){$ready=$true;break}}catch{}}
  if(-not $ready){throw 'Control center did not become ready. Check .local/logs.'}
}
Write-Host "Bridge Studio: $url"
if(-not $NoBrowser){Start-Process $url}
