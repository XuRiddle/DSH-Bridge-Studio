[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('bridge', 'snowluma', 'qce-viewer')]
    [string]$Target,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$NodeArguments
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'resolve-node.ps1')
. (Join-Path $PSScriptRoot 'read-private-json.ps1')
$taskRoot = Split-Path -Parent $PSScriptRoot
$nodePath = Resolve-QQAssistantNode
if ($Target -eq 'qce-viewer') {
    $workingDirectory = Join-Path $taskRoot 'QQChatExporter-v6.3.2\NapCat-QCE-Windows-x64'
    $entry = Join-Path $workingDirectory 'qce-standalone.mjs'
    $env:QCE_CONFIG_DIR = Join-Path $workingDirectory 'local-config'
    $env:QCE_LOG_DIR = Join-Path $taskRoot 'runtime-logs\qce'
} elseif ($Target -eq 'snowluma') {
    $workingDirectory = Join-Path $taskRoot 'SnowLuma-v2.0.2-win-x64'
    $entry = Join-Path $workingDirectory 'index.mjs'
    # Reuse this installation instead of starting a second WebUI/runtime.
    $taskEntry = $entry.Replace('\', '/')
    $taskSnowProcesses = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq 'node.exe' -and $_.CommandLine -and
        $_.CommandLine.Replace('\', '/').IndexOf($taskEntry, [StringComparison]::OrdinalIgnoreCase) -ge 0
    })
    if ($taskSnowProcesses.Count) {
        $taskListeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.OwningProcess -in $taskSnowProcesses.ProcessId })
        $taskPrimaryConfig = Read-QQPrivateJson -LiteralPath (Join-Path $taskRoot 'dsh-qq-bridge\config.json')
        $taskHttpPort = ([uri]$taskPrimaryConfig.snowluma.httpUrl).Port
        $taskActiveOwner = @($taskListeners | Where-Object { $_.LocalPort -eq $taskHttpPort } | Select-Object -ExpandProperty OwningProcess -Unique)
        $taskUiListeners = @($taskListeners | Where-Object { $_.LocalAddress -eq '127.0.0.1' -and $_.LocalPort -ge 5099 })
        if ($taskActiveOwner.Count) { $taskUiListeners = @($taskUiListeners | Where-Object { $_.OwningProcess -in $taskActiveOwner }) }
        $taskUiPort = $taskUiListeners | Sort-Object LocalPort | Select-Object -First 1 -ExpandProperty LocalPort
        if (-not $taskUiPort) { throw 'This SnowLuma installation is running, but no WebUI listener was found; no duplicate was started.' }
        $taskUiUrl = "http://127.0.0.1:$taskUiPort"
        Write-Host "SnowLuma is already running: $taskUiUrl"
        if ($NodeArguments -notcontains '--check') { Start-Process $taskUiUrl }
        exit 0
    }
} else {
    $workingDirectory = $taskRoot
    $entry = Join-Path $PSScriptRoot 'start-qq-assistant.mjs'
}
Push-Location -LiteralPath $workingDirectory
try {
    & $nodePath $entry @NodeArguments
    $taskExitCode = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $taskExitCode
