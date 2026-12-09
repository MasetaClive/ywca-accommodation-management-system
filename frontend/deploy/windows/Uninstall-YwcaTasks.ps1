[CmdletBinding(SupportsShouldProcess=$true,ConfirmImpact='High')]
param([Parameter(Mandatory=$true)][string]$BackendDirectory,[Parameter(Mandatory=$true)][string]$NodePath,[Parameter(Mandatory=$true)][string]$Config,[Parameter(Mandatory=$true)][string]$Policy,[string]$TaskPrefix='YWCA Accommodation')
. (Join-Path $PSScriptRoot 'Ywca-Common.ps1')
Assert-YwcaAdministrator
$backend=(Resolve-Path -LiteralPath $BackendDirectory).Path;$node=Resolve-YwcaFile $NodePath;$configPath=Resolve-YwcaFile $Config;$policyPath=Resolve-YwcaFile $Policy
$plans=@(@{Suffix='Backend';Command='supervise'},@{Suffix='Verified Backup';Command='backup'},@{Suffix='Monitor';Command='monitor'},@{Suffix='Log Retention';Command='prune-logs'})
foreach($plan in $plans){$task=Assert-YwcaTask ($TaskPrefix+' '+$plan.Suffix) $node (Get-YwcaActionArguments $plan.Command $backend $configPath $policyPath) $backend;if($task.State -eq 'Running'){throw 'An installation task is running. Complete approved maintenance and wait; nothing is unregistered.'}}
if($PSCmdlet.ShouldProcess($TaskPrefix,'Unregister four identity-verified tasks; retain application, data, backups, keys, logs and configuration')){
 foreach($plan in $plans){Disable-ScheduledTask -TaskName ($TaskPrefix+' '+$plan.Suffix) | Out-Null}
 foreach($plan in $plans){$task=Assert-YwcaTask ($TaskPrefix+' '+$plan.Suffix) $node (Get-YwcaActionArguments $plan.Command $backend $configPath $policyPath) $backend;if($task.Settings.Enabled -or $task.State -eq 'Running'){throw 'Task became active; cleanup stopped with tasks disabled. No process was terminated.'}}
 foreach($plan in $plans){Unregister-ScheduledTask -TaskName ($TaskPrefix+' '+$plan.Suffix) -Confirm:$false}
 Write-Output 'Unregistered only the verified installation tasks. All files and business data retained. No Firewall or certificate-store rules changed.'
}
