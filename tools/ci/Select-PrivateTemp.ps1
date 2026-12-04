# CI process/job-only TEMP selection. Never changes application, filesystem or Windows policy.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$NodePath,[switch]$DryRun,[string]$CandidateRoot)
$ErrorActionPreference='Stop'
function Get-YwcaFilesystem([string]$Value){
 try{if(-not $Value -or -not [IO.Path]::IsPathRooted($Value) -or $Value.StartsWith('\\')){return 'UNSUPPORTED'};$d=New-Object IO.DriveInfo([IO.Path]::GetPathRoot([IO.Path]::GetFullPath($Value)));if($d.DriveType -ne 'Fixed'){return 'UNSUPPORTED'};$format=$d.DriveFormat.ToUpperInvariant();if($format -notmatch '^[A-Z0-9]+$'){return 'UNKNOWN'};return $format}catch{return 'UNKNOWN'}
}
$report=@{originalTempFilesystem=(Get-YwcaFilesystem ([IO.Path]::GetTempPath()));chosenTempFilesystem='NONE';candidateFilesystem='NONE';guardChecks=@();guard='FAIL'}
$chosen=$null
$warmupAttempted=$false
$abortSelection=$false
try{
 if(-not $DryRun -and ($env:GITHUB_ACTIONS -ne 'true' -or -not $env:GITHUB_ENV)){throw 'Hosted CI required.'}
 if($CandidateRoot -and -not $DryRun){throw 'Test-only root override refused.'}
 if(-not [IO.Path]::IsPathRooted($NodePath) -or -not (Test-Path -LiteralPath $NodePath -PathType Leaf)){throw 'Explicit runtime required.'}
 $roots=if($CandidateRoot){@($CandidateRoot)}else{@([Environment]::GetFolderPath('LocalApplicationData'),[Environment]::GetFolderPath('UserProfile'))}
 foreach($root in ($roots | Select-Object -Unique)){
  if((Get-YwcaFilesystem $root) -ne 'NTFS' -or -not [IO.Directory]::Exists($root)){continue}
  $directory=Join-Path $root ('YWCA-CI-Temp-'+[Guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($directory)
  try{
   $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
   $acl=New-Object Security.AccessControl.DirectorySecurity
   $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
   foreach($id in @($sid.Value,'S-1-5-18','S-1-5-32-544')){
    $identity=New-Object Security.Principal.SecurityIdentifier($id)
    $rule=New-Object Security.AccessControl.FileSystemAccessRule($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
    [void]$acl.AddAccessRule($rule)
   }
   [IO.Directory]::SetAccessControl($directory,$acl)
   $report.candidateFilesystem=Get-YwcaFilesystem $directory
   @{candidateFilesystem=$report.candidateFilesystem;guard='PROBING'} | ConvertTo-Json -Compress
   $probeArgs=@((Join-Path $PSScriptRoot 'private-temp-probe.mjs'),'--directory',$directory)
   if(-not $DryRun -and -not $warmupAttempted){$probeArgs+='--warmup';$warmupAttempted=$true}
   $raw=& $NodePath @probeArgs 2>$null
   $code=$LASTEXITCODE
   $probe=ConvertFrom-Json -InputObject ($raw -join "`n")
   $report.guardChecks+=@($probe.checks)
   if(@($probe.checks | Where-Object {$_.phase -eq 'prewarm' -and $_.category -ne 'PASS'}).Count -gt 0){$abortSelection=$true}
   if($code -ne 0 -or $probe.guard -ne 'PASS'){throw 'Production guard rejected the test directory.'}
   $chosen=$directory;$report.chosenTempFilesystem=Get-YwcaFilesystem $directory;$report.guard='PASS'
   break
  }catch{if([IO.Directory]::Exists($directory)){[IO.Directory]::Delete($directory,$false)};if($abortSelection){break}}
 }
 if(-not $chosen){throw 'No protected nonredirected NTFS test directory available.'}
 if($DryRun){[IO.Directory]::Delete($chosen,$false);$chosen=$null}else{
  # Environment file is consumed only by this GitHub job; no machine/user environment writes.
  Add-Content -LiteralPath $env:GITHUB_ENV -Value ('TEMP='+$chosen) -Encoding utf8
  Add-Content -LiteralPath $env:GITHUB_ENV -Value ('TMP='+$chosen) -Encoding utf8
  $env:TEMP=$chosen;$env:TMP=$chosen
 }
 $report | ConvertTo-Json -Compress
}catch{
 if($chosen -and [IO.Directory]::Exists($chosen)){try{[IO.Directory]::Delete($chosen,$false)}catch{}}
 $report.guard='FAIL';$report | ConvertTo-Json -Compress;exit 1
}
