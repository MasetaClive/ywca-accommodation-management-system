Set-StrictMode -Version 2.0
$ErrorActionPreference='Stop'
function Assert-YwcaAdministrator {
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
 $principal=New-Object Security.Principal.WindowsPrincipal($identity)
 if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Administrator elevation is required for task installation/control. No action was performed.'}
}
function Resolve-YwcaFile([string]$Value){
 if(-not [IO.Path]::IsPathRooted($Value) -or $Value.StartsWith('\\') -or $Value -match '["\r\n]'){throw 'An explicit local file path without quotes or line breaks is required.'}
 $item=Get-Item -LiteralPath $Value -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'A regular local file is required.'}
 return $item.FullName
}
function Quote-YwcaArgument([string]$Value){if($Value -match '["\r\n]' -or $Value.EndsWith('\')){throw 'Unsafe scheduled-action argument.'};return '"'+$Value+'"'}
function Get-YwcaActionArguments([string]$Command,[string]$Backend,[string]$Config,[string]$Policy){
 $helper=Join-Path $PSScriptRoot 'operations.mjs'
 return (Quote-YwcaArgument $helper)+' '+$Command+' --backend '+(Quote-YwcaArgument $Backend)+' --config '+(Quote-YwcaArgument $Config)+' --policy '+(Quote-YwcaArgument $Policy)
}
function Assert-YwcaRuntime([string]$Node){
 $probe=& $Node --disable-warning=ExperimentalWarning (Join-Path $PSScriptRoot 'verify-runtime.mjs') 2>$null
 if($LASTEXITCODE -ne 0){throw 'Use the qualified Node.js 22.23.5 x64 / SQLite 3.54.1 runtime.'}
}
function Assert-YwcaTask([string]$Name,[string]$Node,[string]$Arguments,[string]$Backend){
 $task=Get-ScheduledTask -TaskName $Name -ErrorAction Stop
 $actions=@($task.Actions)
 if($actions.Count -ne 1 -or $actions[0].Execute -ine $Node -or $actions[0].Arguments -cne $Arguments -or $actions[0].WorkingDirectory -ine $Backend){throw 'Task identity differs from the approved installation. No task was changed.'}
 return $task
}

function New-YwcaTaskSettings {
 param([Parameter(Mandatory=$true)][ValidateSet('start','backup','monitor','prune-logs')][string]$Command)
 $options=@{
  MultipleInstances='IgnoreNew'
  ExecutionTimeLimit=[TimeSpan]::Zero
  StartWhenAvailable=$true
  DontStopIfGoingOnBatteries=$true
 }
 if($Command -in 'start','monitor'){$options.AllowStartIfOnBatteries=$true}
 if($Command -in 'start','backup'){
  $options.RestartCount=if($Command -eq 'start'){3}else{2}
  $options.RestartInterval=New-TimeSpan -Minutes 2
 }
 New-ScheduledTaskSettingsSet @options
}
