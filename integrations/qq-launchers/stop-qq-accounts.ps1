[CmdletBinding(SupportsShouldProcess)]
param()
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'read-private-json.ps1')
$taskRoot=Split-Path -Parent $PSScriptRoot
$bridgeRoot=Join-Path $taskRoot 'dsh-qq-bridge'
$primaryFile=Join-Path $bridgeRoot 'config.json'
$primary=Read-QQPrivateJson -LiteralPath $primaryFile
$configFiles=@($primaryFile)
if($primary.bridgeInstances){foreach($entry in $primary.bridgeInstances.PSObject.Properties){$configFiles+=Join-Path $bridgeRoot $entry.Value.configFile}}
foreach($configFile in $configFiles){
    $config=Read-QQPrivateJson -LiteralPath $configFile
    $stateName=if($config.stateDir){$config.stateDir}else{'state'}
    $stateDirectory=[IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $configFile) $stateName))
    if(-not $stateDirectory.StartsWith([IO.Path]::GetFullPath($bridgeRoot)+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'State directory escaped the bridge project.'}
    $lockPath=Join-Path $stateDirectory 'bridge.lock'
    if(-not(Test-Path -LiteralPath $lockPath)){continue}
    $bridgeProcessId=0
    if(-not[int]::TryParse((Get-Content -LiteralPath $lockPath -Raw).Trim(),[ref]$bridgeProcessId)){throw 'Invalid bridge lock; no process stopped.'}
    $bridgeProcess=Get-CimInstance Win32_Process -Filter "ProcessId=$bridgeProcessId"
    if(-not $bridgeProcess){continue}
    $lockTime=(Get-Item -LiteralPath $lockPath).LastWriteTimeUtc
    if($bridgeProcess.Name -ne 'node.exe' -or $bridgeProcess.CommandLine -notmatch '(^|[\\/\s"])src[\\/]bridge\.js(["\s]|$)' -or $bridgeProcess.CreationDate.ToUniversalTime() -gt $lockTime.AddSeconds(1)){throw 'PID does not match this bridge; no process stopped.'}
    if($PSCmdlet.ShouldProcess("$($config.instanceId) bridge PID $bridgeProcessId",'Stop verified bridge instance')){
        Stop-Process -Id $bridgeProcessId
        Write-Host "Stopped $($config.instanceId) bridge (PID $bridgeProcessId)."
    }
}
