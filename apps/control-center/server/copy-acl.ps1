param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$Target)
$ErrorActionPreference = 'Stop'
if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Source)) -ne [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Target))) { throw 'ACL copy requires the same configuration directory.' }
[IO.File]::SetAccessControl($Target, [IO.File]::GetAccessControl($Source))
