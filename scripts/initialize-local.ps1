param([string]$QQRoot,[string]$WeChatRoot,[string]$DSHRoot)
$ErrorActionPreference='Stop'
$repoRoot=Split-Path -Parent $PSScriptRoot
$parent=Split-Path -Parent $repoRoot
if(-not $QQRoot){$QQRoot=Join-Path $parent 'DSH-QQ'}
if(-not $WeChatRoot){$WeChatRoot=Join-Path $parent 'DSH-WeChat'}
if(-not $DSHRoot){$dsh=(Get-Command dsh.cmd -ErrorAction SilentlyContinue);if($dsh){$DSHRoot=[IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $dsh.Source) '..\..\..\..'))}}
if(-not $DSHRoot){throw 'Specify -DSHRoot with the existing DeepSeek Harness installation.'}
foreach($target in @($QQRoot,$WeChatRoot,$DSHRoot)){if(-not(Test-Path -LiteralPath $target -PathType Container)){throw 'An installation directory does not exist.'}}
$local=Join-Path $repoRoot '.local'; New-Item -ItemType Directory -Path $local -Force | Out-Null
$file=Join-Path $local 'installations.json'
if(Test-Path -LiteralPath $file){Copy-Item -LiteralPath $file -Destination ($file+'.previous') -Force}
@{qqRoot=[IO.Path]::GetFullPath($QQRoot);wechatRoot=[IO.Path]::GetFullPath($WeChatRoot);dshRoot=[IO.Path]::GetFullPath($DSHRoot)} | ConvertTo-Json | Set-Content -LiteralPath $file -Encoding UTF8
Write-Host 'Local installation mapping saved. No account data was copied.'
