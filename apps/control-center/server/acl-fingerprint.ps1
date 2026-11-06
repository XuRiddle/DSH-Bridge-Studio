param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference='Stop'
([IO.File]::GetAccessControl($Path)).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All)
