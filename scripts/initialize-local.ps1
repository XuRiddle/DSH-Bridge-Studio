param([string]$QQRoot,[string]$WeChatRoot,[string]$DSHRoot)
$ErrorActionPreference='Stop'
$repoRoot=Split-Path -Parent $PSScriptRoot
$parent=Split-Path -Parent $repoRoot
$previous=@{}
$existing=Join-Path $repoRoot '.local\installations.json'
if(Test-Path -LiteralPath $existing){$previous=Get-Content -LiteralPath $existing -Raw -Encoding UTF8 | ConvertFrom-Json}
if(-not $QQRoot){if(Test-Path -LiteralPath (Join-Path $repoRoot 'runtime\qq')){$QQRoot=Join-Path $repoRoot 'runtime\qq'}else{$QQRoot=Join-Path $parent 'DSH-QQ'}}
if(-not $WeChatRoot){if(Test-Path -LiteralPath (Join-Path $repoRoot 'runtime\wechat')){$WeChatRoot=Join-Path $repoRoot 'runtime\wechat'}else{$WeChatRoot=Join-Path $parent 'DSH-WeChat'}}
if(-not $DSHRoot){$DSHRoot=$previous.dshRoot}
if(-not $DSHRoot){throw 'Specify -DSHRoot with the existing DeepSeek Harness installation.'}
foreach($target in @($QQRoot,$WeChatRoot,$DSHRoot)){if(-not(Test-Path -LiteralPath $target -PathType Container)){throw 'An installation directory does not exist.'}}
$local=Join-Path $repoRoot '.local'; New-Item -ItemType Directory -Path $local -Force | Out-Null
$file=Join-Path $local 'installations.json'
if(Test-Path -LiteralPath $file){Copy-Item -LiteralPath $file -Destination ($file+'.previous') -Force}
@{schemaVersion=2;studioRoot=$repoRoot;qqRoot=[IO.Path]::GetFullPath($QQRoot);wechatRoot=[IO.Path]::GetFullPath($WeChatRoot);dshRoot=[IO.Path]::GetFullPath($DSHRoot);qceRoot=(Join-Path $repoRoot 'runtime\qq-chat-exporter');wechatMediaRoot=(Join-Path $repoRoot 'runtime\wechat-media');pythonBase=(Join-Path $repoRoot 'runtime\python312\python.exe')} | ConvertTo-Json | Set-Content -LiteralPath $file -Encoding UTF8
Write-Host 'Local installation mapping saved. No account data was copied.'
