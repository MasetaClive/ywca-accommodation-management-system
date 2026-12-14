# No console signaling or forceful termination. Protected marker only.
[CmdletBinding(SupportsShouldProcess=$true,ConfirmImpact='High')]
param([Parameter(Mandatory=$true)][string]$BackendDirectory,[Parameter(Mandatory=$true)][string]$NodePath,[Parameter(Mandatory=$true)][string]$Config,[Parameter(Mandatory=$true)][string]$Policy,[string]$TaskName='YWCA Accommodation Backend')
. (Join-Path $PSScriptRoot 'Ywca-Common.ps1')
Assert-YwcaAdministrator
$backend=(Resolve-Path -LiteralPath $BackendDirectory).Path;$node=Resolve-YwcaFile $NodePath;$configPath=Resolve-YwcaFile $Config;$policyPath=Resolve-YwcaFile $Policy
Assert-YwcaRuntime $node
$arguments=Get-YwcaActionArguments 'supervise' $backend $configPath $policyPath
$task=Assert-YwcaTask $TaskName $node $arguments $backend
if($task.State -ne 'Running'){throw 'Expected startup task is not running. Preserve state and investigate.'}
if($PSCmdlet.ShouldProcess($TaskName,'Disable automatic relaunch and request protected graceful maintenance shutdown')){
 Disable-ScheduledTask -TaskName $TaskName | Out-Null
 $disabled=Get-ScheduledTask -TaskName $TaskName
 if($disabled.Settings.Enabled){throw 'Could not confirm task disabled. No marker was requested.'}
 & $node (Join-Path $PSScriptRoot 'operations.mjs') maintenance --backend $backend --config $configPath --policy $policyPath --confirm maintenance
 if($LASTEXITCODE -ne 0){throw 'Graceful maintenance was not confirmed. Leave task disabled and marker/evidence intact. Do not force terminate.'}
 Write-Output 'Backend drained and shutdown-complete was observed. Startup task remains disabled; marker remains for maintenance. Do not restore an older database automatically.'
}
