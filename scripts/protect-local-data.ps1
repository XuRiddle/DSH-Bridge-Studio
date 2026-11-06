param([Parameter(Mandatory=$true)][string]$RepoRoot)
$ErrorActionPreference='Stop'
if($PSVersionTable.PSVersion.Major -ne 5){throw 'Use Windows PowerShell (powershell.exe).'}
$repo=[IO.Path]::GetFullPath($RepoRoot)
$package=Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw -Encoding UTF8|ConvertFrom-Json
if($package.name -ne 'dsh-bridge-studio'){throw 'Unexpected project directory.'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$principals=@($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'),[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
# Preserve ownership/ACLs of relocated plugins and historical data. Protect only
# the control directories and the inheritance used by newly created runtime files.
foreach($relative in @('runtime','.local','apps\control-center\data')){
  $target=Join-Path $repo $relative
  if(-not(Test-Path -LiteralPath $target)){continue}
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true,$false)
  foreach($principal in $principals){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($principal,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))}
  [IO.Directory]::SetAccessControl($target,$acl)
}
Write-Output 'Control state protected; historical installation permissions preserved.'
