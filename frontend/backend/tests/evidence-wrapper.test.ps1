[CmdletBinding()]
param([Parameter(Mandatory)][string]$BackendDirectory)
$ErrorActionPreference='Stop'
$root=Join-Path $env:TEMP ('ywca-archive-regression-'+[guid]::NewGuid())
New-Item -ItemType Directory -Path $root|Out-Null
$passed=0
try {
 $entries=@();foreach($i in 1..3){
  $p=Join-Path $root "$i.log";Set-Content -LiteralPath $p -Value "Synthetic evidence $i"
  $entries+=@{file=$p;sha256=(Get-FileHash -LiteralPath $p).Hash.ToLowerInvariant()}
 }
 $inventory=Join-Path $root 'manifest.json'
 @{credentialBearingLogs=$entries}|ConvertTo-Json -Depth 5|Set-Content -LiteralPath $inventory
 $script:testKey=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
 $cases=@(
  @{name='valid';values=@('SAVED',$script:testKey,$script:testKey);expected='verified'},
  @{name='lowercase';values=@('SAVED',$script:testKey.ToLowerInvariant(),$script:testKey);expected='verified'},
  @{name='short';values=@('SAVED',$script:testKey.Substring(1));expected='first-key-format'},
  @{name='nonhex';values=@('SAVED',('g'*64));expected='first-key-format'},
  @{name='base64';values=@('SAVED',[Convert]::ToBase64String([byte[]](1..32)));expected='first-key-format'},
  @{name='whitespace';values=@('SAVED',($script:testKey+"`n"));expected='first-key-format'},
  @{name='mismatch';values=@('SAVED',$script:testKey,('0'*64));expected='key-match'},
  @{name='unconfirmed';values=@('NO');expected='saved-key-confirmation'},
  @{name='missing-directory';values=@('SAVED',$script:testKey,$script:testKey);expected='helper-encryption-write'}
 )
 foreach($case in $cases){
  $global:ywcaSyntheticAnswers=[Collections.Generic.Queue[string]]::new();foreach($v in $case.values){$global:ywcaSyntheticAnswers.Enqueue($v)}
  function Read-Host {param($Prompt,[switch]$AsSecureString) $v=$global:ywcaSyntheticAnswers.Dequeue();if($AsSecureString){ConvertTo-SecureString $v -AsPlainText -Force}else{$v}}
  $archive=Join-Path $root ($case.name+'.enc');if($case.name -eq 'missing-directory'){$archive=Join-Path $root 'missing\test.enc'}
  $result=Join-Path $root ($case.name+'.json')
  & (Join-Path $BackendDirectory 'maintenance\Prepare-EvidenceArchive.ps1') -Inventory $inventory -Archive $archive -ResultFile $result -BackendDirectory $BackendDirectory 6>$null
  Remove-Item Function:\Read-Host
  $r=Get-Content -LiteralPath $result -Raw|ConvertFrom-Json
  if($case.expected -eq 'verified'){if($r.status -ne 'verified' -or $r.verifiedFiles -ne 3){throw ('Valid case failed at safe stage: '+$r.stage)}}
  elseif($r.status -ne 'blocked' -or $r.stage -ne $case.expected){throw ('Unexpected safe stage in '+$case.name)}
  if((Get-Content -LiteralPath $result -Raw).Contains($script:testKey)){throw 'Secret leaked'}
  $passed++
 }
 Write-Output ('Wrapper cases passed: '+$passed)
} finally {
 if(Test-Path Function:\Read-Host){Remove-Item Function:\Read-Host}
 $script:testKey=$null;$global:ywcaSyntheticAnswers=$null;$cases=$null;$v=$null
 $resolved=[IO.Path]::GetFullPath($root);$temp=[IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')+'\'
 if(-not $resolved.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($resolved) -notlike 'ywca-archive-regression-*'){throw 'Unsafe cleanup path'}
 Remove-Item -LiteralPath $resolved -Recurse -Force
 if(Test-Path -LiteralPath $resolved){throw 'Cleanup failed'}
 Write-Output 'Synthetic test directory removed; no plaintext key files created.'
}


