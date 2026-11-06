param([Parameter(Mandatory=$true)][string]$WeChatRoot)
$ErrorActionPreference='Stop'
$ops=Join-Path $WeChatRoot 'ops'
$launcher=Join-Path $ops 'run_personal_bot.py'
if(-not(Test-Path -LiteralPath $launcher)){throw 'The existing personal bridge launcher was not found.'}
$current=Get-Content -LiteralPath $launcher -Raw -Encoding UTF8
if(-not $current.Contains('install_chat_only_gateway')){
  if(-not $current.Contains('from wechat_agent.main import main') -or -not $current.Contains('raise SystemExit(main())')){throw 'The existing launcher has custom changes. Merge the chat-only adapter manually before enabling it.'}
  $backupRoot=Join-Path $WeChatRoot ('backups\chat-only-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
  New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
  Copy-Item -LiteralPath $launcher -Destination (Join-Path $backupRoot 'run_personal_bot.py')
  $updated=$current.Replace('from wechat_agent.main import main',"from wechat_agent import main as bot_main`nfrom chat_only_gateway import install_chat_only_gateway`ninstall_chat_only_gateway(bot_main)").Replace('raise SystemExit(main())','raise SystemExit(bot_main.main())')
  [IO.File]::WriteAllText($launcher,$updated,(New-Object Text.UTF8Encoding($false)))
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'chat_only_gateway.py') -Destination (Join-Path $ops 'chat_only_gateway.py') -Force
Write-Host 'Chat-only adapter installed. No account configuration was changed and no bridge was started.'
