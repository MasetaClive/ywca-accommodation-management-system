# Prepared installation only. Run elevated after local installation approval.
[CmdletBinding(SupportsShouldProcess=$true,ConfirmImpact='High')]
param(
 [Parameter(Mandatory=$true)][string]$BackendDirectory,
 [Parameter(Mandatory=$true)][string]$NodePath,
 [Parameter(Mandatory=$true)][string]$Config,
 [Parameter(Mandatory=$true)][string]$Policy,
 [Parameter(Mandatory=$true)][string]$RunAs,
 [string]$TaskPrefix='YWCA Accommodation',
 [string]$BackupTime='02:00'
)
. (Join-Path $PSScriptRoot 'Ywca-Common.ps1')
Assert-YwcaAdministrator
$backend=(Resolve-Path -LiteralPath $BackendDirectory).Path
$node=Resolve-YwcaFile $NodePath;$configPath=Resolve-YwcaFile $Config;$policyPath=Resolve-YwcaFile $Policy
if($TaskPrefix -notmatch '^[A-Za-z0-9 _-]{3,80}$' -or $RunAs -match '[\r\n]'){throw 'Invalid task identity.'}
$time=[DateTime]::ParseExact($BackupTime,'HH:mm',[Globalization.CultureInfo]::InvariantCulture)
Assert-YwcaRuntime $node
& $node (Join-Path $PSScriptRoot 'operations.mjs') verify-config --backend $backend --config $configPath --policy $policyPath
if($LASTEXITCODE -ne 0){throw 'Protected operations configuration verification failed.'}
$plans=@(
 @{Name=$TaskPrefix+' Backend';Command='start';Trigger=(New-ScheduledTaskTrigger -AtStartup);Retry=3},
 @{Name=$TaskPrefix+' Verified Backup';Command='backup';Trigger=(New-ScheduledTaskTrigger -Daily -At $time);Retry=2},
 @{Name=$TaskPrefix+' Monitor';Command='monitor';Trigger=(New-ScheduledTaskTrigger -Once -At ([DateTime]::Now.AddMinutes(2)) -RepetitionInterval (New-TimeSpan -Minutes 5));Retry=0},
 @{Name=$TaskPrefix+' Log Retention';Command='prune-logs';Trigger=(New-ScheduledTaskTrigger -Daily -At $time.AddMinutes(30));Retry=0}
)
foreach($plan in $plans){if(Get-ScheduledTask -TaskName $plan.Name -ErrorAction SilentlyContinue){throw 'An installation task already exists. Review it; no task is overwritten.'}}
$principal=New-ScheduledTaskPrincipal -UserId $RunAs -LogonType S4U -RunLevel Limited
if($PSCmdlet.ShouldProcess($TaskPrefix,'Register four unattended tasks; do not launch them now')){
 $created=@();$stage='registration'
 $evidence=Join-Path ([IO.Path]::GetDirectoryName($configPath)) ('task-registration-'+[Guid]::NewGuid().ToString('N')+'.json')
 try {
 foreach($plan in $plans){
  $arguments=Get-YwcaActionArguments $plan.Command $backend $configPath $policyPath
  $action=New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $backend
  if($plan.Retry -gt 0){$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount $plan.Retry -RestartInterval (New-TimeSpan -Minutes 2) -StartWhenAvailable}
  else{$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable}
  $settings.Enabled=$false
  Register-ScheduledTask -TaskName $plan.Name -Action $action -Trigger $plan.Trigger -Principal $principal -Settings $settings | Out-Null
  $created += $plan.Name
 }
 $stage='enable'
 foreach($plan in $plans){Enable-ScheduledTask -TaskName $plan.Name | Out-Null}
 @{status='registered';created=$created;timeUtc=[DateTime]::UtcNow.ToString('o');manuallyStarted=$false}|ConvertTo-Json -Depth 4|Out-File -LiteralPath $evidence -Encoding utf8 -NoClobber
 Write-Output 'Registered task definitions. Tasks were not manually launched. Verify account logon rights and cold boot before production acceptance.'
 } catch {
  foreach($name in $created){try{Disable-ScheduledTask -TaskName $name -ErrorAction Stop | Out-Null}catch{}}
  @{status='partial-registration-blocked';stage=$stage;created=$created;timeUtc=[DateTime]::UtcNow.ToString('o');action='Review retained owned task definitions; no process was terminated.'}|ConvertTo-Json -Depth 4|Out-File -LiteralPath $evidence -Encoding utf8 -NoClobber
  throw 'Registration stopped; created task definitions were retained and disabling was attempted. Review protected registration evidence before further action.'
 }
}
