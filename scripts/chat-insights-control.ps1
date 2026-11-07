param([ValidateSet('start','stop')][string]$Action='start',[int]$Port=3190)
$ErrorActionPreference='Stop'
$base="http://127.0.0.1:$Port"
if($Action -eq 'start'){& (Join-Path $PSScriptRoot 'start-control-center.ps1') -Port $Port -NoBrowser}
$health=Invoke-RestMethod -Uri "$base/health" -TimeoutSec 4
if($health.app -ne 'dsh-bridge-control-center' -or $health.demo){throw 'This port is not the live Bridge Studio control center.'}
$null=Invoke-WebRequest -Uri $base -UseBasicParsing -SessionVariable studioInsightSession -TimeoutSec 4
$body=@{enabled=($Action -eq 'start')} | ConvertTo-Json
$null=Invoke-RestMethod -Uri "$base/api/insights/control" -Method Post -ContentType 'application/json' -Headers @{'x-control-request'='1'} -WebSession $studioInsightSession -Body $body -TimeoutSec 8
if($Action -eq 'start'){Start-Process "$base/#insights"; Write-Host 'Chat insights enabled.'}
else {Write-Host 'Analysis and automatic analysis paused; reports and bridge services remain available.'}
