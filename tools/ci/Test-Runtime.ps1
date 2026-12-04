# Executes only the in-memory/process runtime guard, never a server or disk database.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$NodePath)
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($NodePath) -or -not (Test-Path -LiteralPath $NodePath -PathType Leaf)){throw 'Explicit qualified Node executable required.'}
& $NodePath (Join-Path $PSScriptRoot 'verify-runtime.mjs')
if($LASTEXITCODE -ne 0){throw 'Qualified runtime check failed.'}
