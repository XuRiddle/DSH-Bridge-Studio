function Resolve-QQAssistantNode {
    [CmdletBinding()]
    param()

    $candidates = [System.Collections.Generic.List[string]]::new()
    if ($env:QQ_ASSISTANT_NODE) {
        $candidates.Add($env:QQ_ASSISTANT_NODE)
    }

    # The DSH CLI moves with the desktop installation, unlike the old fixed path.
    $dshCommand = Get-Command dsh.cmd -ErrorAction SilentlyContinue
    if ($dshCommand) {
        $runtimeRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $dshCommand.Source))
        $candidates.Add((Join-Path $runtimeRoot 'primary-runtime\dependencies\node\bin\node.exe'))
    }
    foreach ($desktop in @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)) {
        if ($desktop.Path) {
            $candidates.Add((Join-Path (Split-Path -Parent $desktop.Path) 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'))
        }
    }
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($nodeCommand) {
        $candidates.Add($nodeCommand.Source)
    }

    foreach ($candidate in @($candidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        $versionText = & $candidate -p 'process.versions.node' 2>$null
        if ($LASTEXITCODE -ne 0) { continue }
        $nodeVersion = $null
        if ([version]::TryParse(([string]$versionText).Trim(), [ref]$nodeVersion) -and $nodeVersion.Major -ge 24) {
            return (Get-Item -LiteralPath $candidate).FullName
        }
    }
    throw 'No working Node.js 24+ runtime was found. Start DSH, repair its CLI installation, or set QQ_ASSISTANT_NODE to a Node.js executable.'
}
