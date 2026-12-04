[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$NodePath)
$ErrorActionPreference='Stop'
$count=0
foreach($file in Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1'){
 $tokens=$null;$errors=$null
 [Management.Automation.Language.Parser]::ParseFile($file.FullName,[ref]$tokens,[ref]$errors) | Out-Null
 if($errors.Count -ne 0){throw ('PowerShell syntax failure: '+$file.Name)}
 $count++
}
. (Join-Path $PSScriptRoot 'Ywca-Common.ps1')
if((Quote-YwcaArgument 'C:\Program Files\YWCA\node.exe') -cne '"C:\Program Files\YWCA\node.exe"'){throw 'Argument quoting failed.'};$count++
$rejected=$false;try{Quote-YwcaArgument 'C:\unsafe"argument' | Out-Null}catch{$rejected=$true};if(-not $rejected){throw 'Quote validation failed.'};$count++
$rejected=$false;try{Quote-YwcaArgument "unsafe`nargument" | Out-Null}catch{$rejected=$true};if(-not $rejected){throw 'Line break validation failed.'};$count++
Assert-YwcaRuntime (Resolve-YwcaFile $NodePath);$count++
$registration=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'Register-YwcaTasks.ps1') -Raw
foreach($pattern in @('LogonType S4U','RunLevel Limited','MultipleInstances IgnoreNew','RestartInterval \(New-TimeSpan -Minutes 2\)','New-ScheduledTaskTrigger -AtStartup','An installation task already exists')){if($registration -notmatch $pattern){throw 'Required task safeguard missing.'};$count++}
$all=(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1' | Where-Object {$_.Name -ne 'Test-YwcaPowerShell.ps1'} | ForEach-Object {Get-Content -LiteralPath $_.FullName -Raw}) -join "`n"
foreach($forbidden in @('Stop-Process','taskkill','ExecutionPolicy Bypass','Set-ExecutionPolicy','Remove-Item')){if($all.Contains($forbidden)){throw 'Unsafe process/policy/destructive command present.'};$count++}
@{status='PASS';powerShell=$PSVersionTable.PSVersion.ToString();assertions=$count;taskRegistrationExecuted=$false;operationalAccess=$false}|ConvertTo-Json -Compress
