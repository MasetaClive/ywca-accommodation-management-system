# Parser only: never executes installation/task/operational scripts.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference='Stop'
$files=Get-ChildItem -LiteralPath $Root -Filter '*.ps1' -Recurse -File | Where-Object {$_.FullName -notmatch '[\\/](node_modules|before|\.git)[\\/]'}
foreach($f in $files){$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName,[ref]$tokens,[ref]$errors);if($errors.Count){throw ('PowerShell syntax failure: '+$f.Name)}}
Write-Output ('Parsed '+$files.Count+' scripts without execution.')
