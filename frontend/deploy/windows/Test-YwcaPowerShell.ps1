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
foreach($pattern in @('LogonType S4U','RunLevel Limited','New-ScheduledTaskTrigger -AtStartup','An installation task already exists')){if($registration -notmatch $pattern){throw 'Required task safeguard missing.'};$count++}
if($registration -notmatch 'New-YwcaTaskSettings -Command \$plan\.Command'){throw 'Registration must use the tested task settings.'}
foreach($command in 'start','backup','monitor','prune-logs'){
 $settings=New-YwcaTaskSettings -Command $command
 $acOnly=$command -in 'backup','prune-logs'
 $retry=switch($command){start{3} backup{2} default{0}}
 if($settings.DisallowStartIfOnBatteries -ne $acOnly -or $settings.StopIfGoingOnBatteries -or
    -not $settings.StartWhenAvailable -or $settings.ExecutionTimeLimit -ne 'PT0S' -or
    [int]$settings.MultipleInstances -ne 2 -or $settings.RestartCount -ne $retry -or
    ($retry -gt 0 -and $settings.RestartInterval -ne 'PT2M')){
  throw ('Invalid scheduler settings: '+$command)
 }
 $count++
}
$all=(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1' | Where-Object {$_.Name -ne 'Test-YwcaPowerShell.ps1'} | ForEach-Object {Get-Content -LiteralPath $_.FullName -Raw}) -join "`n"
foreach($forbidden in @('Stop-Process','taskkill','ExecutionPolicy Bypass','Set-ExecutionPolicy','Remove-Item')){if($all.Contains($forbidden)){throw 'Unsafe process/policy/destructive command present.'};$count++}
@{status='PASS';powerShell=$PSVersionTable.PSVersion.ToString();assertions=$count;taskRegistrationExecuted=$false;operationalAccess=$false}|ConvertTo-Json -Compress
