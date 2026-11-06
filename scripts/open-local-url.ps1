param([Parameter(Mandatory=$true)][string]$Url)
$ErrorActionPreference='Stop'
$uri=[Uri]$Url
if($uri.Scheme -ne 'http' -or $uri.Host -ne '127.0.0.1' -or $uri.Port -notin @(40652,40653)){throw 'Only the local QCE application can be opened.'}
Start-Process -FilePath $Url
