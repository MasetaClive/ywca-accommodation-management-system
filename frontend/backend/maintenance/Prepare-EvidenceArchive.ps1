[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$Inventory,
 [Parameter(Mandatory)][string]$Archive,
 [Parameter(Mandatory)][string]$ResultFile,
 [Parameter(Mandatory)][string]$BackendDirectory,
 [string]$NodePath='C:\Program Files\nodejs\node.exe'
)
$ErrorActionPreference='Stop'
$stage='preflight';$first=$null;$second=$null;$process=$null;$key=$null;$confirmationKey=$null;$payload=$null
function KeyBytes([Security.SecureString]$value) {
 $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($value)
 try {
  $text=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  if($text -cnotmatch '\A[0-9a-fA-F]{64}\z'){throw 'Invalid hexadecimal key format.'}
  $bytes=[Convert]::FromHexString($text)
  if($bytes.Length -ne 32){throw 'Invalid key length.'}
  return ,$bytes
 } finally { $text=$null;[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}
try {
 if([Security.Principal.WindowsIdentity]::GetCurrent().Name -ine 'HEALTHPOINT\ceema'){throw 'Operator mismatch'}
 if(@(Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue).Count){throw 'Backend not offline'}
 $manifest=Get-Content -LiteralPath $Inventory -Raw|ConvertFrom-Json
 $before=@{}
 foreach($item in $manifest.credentialBearingLogs){
  if((Get-FileHash -LiteralPath $item.file -Algorithm SHA256).Hash -ine $item.sha256){throw 'Evidence manifest mismatch'}
  $file=Get-Item -LiteralPath $item.file
  $before[$item.file]=@{size=$file.Length;mtime=$file.LastWriteTimeUtc.Ticks}
 }
 $stage='destination-preflight'
 if((Test-Path -LiteralPath $Archive) -or (Test-Path -LiteralPath $ResultFile)){throw 'Destination already exists'}
 $entryTitle='YWCA incident archive / '+[IO.Path]::GetFileName($Archive)
 Write-Host ('Use this KeePassXC entry title: '+$entryTitle)
 Write-Host 'YWCA EVIDENCE ONLY — no staff passwords, JWT changes or SQLite access.'
 Write-Host 'Reuse the existing saved archive key. Do not generate a second key.'
 Write-Host 'Save it in a dedicated YWCA incident archive entry; confirm the vault is saved.'
 Write-Host 'Never paste a master password, staff password or JWT here. The key input is masked.'
 $stage='saved-key-confirmation'
 $ready=Read-Host 'Type SAVED only after saving the unique archive key in the approved vault'
 if($ready -cne 'SAVED'){throw 'Vault key not confirmed'}
 $stage='first-key-format'
 $first=Read-Host 'Paste the archive key from that saved KeePassXC entry' -AsSecureString
 $key=KeyBytes $first
 Write-Host 'Return to the saved KeePassXC entry and retrieve the archive key again.'
 $stage='second-key-format'
 $second=Read-Host 'Paste the retrieved archive key again for independent confirmation' -AsSecureString
 $confirmationKey=KeyBytes $second
 $stage='key-match'
 $difference=0
 for($i=0;$i -lt 32;$i++){$difference=$difference -bor ($key[$i] -bxor $confirmationKey[$i])}
 if($difference -ne 0){throw 'Key confirmation mismatch'}
 $payload=@{inventoryFile=$Inventory;output=$Archive;archiveKeyBase64=[Convert]::ToBase64String($key)}
 $start=[Diagnostics.ProcessStartInfo]::new()
 $start.FileName=$NodePath
 $start.Arguments='"'+(Join-Path $BackendDirectory 'maintenance\stage-evidence.mjs')+'"'
 $start.WorkingDirectory=$BackendDirectory
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true
 $start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $stage='archive-helper-start'
 $process=[Diagnostics.Process]::Start($start)
 $stdout=$process.StandardOutput.ReadToEndAsync();$stderr=$process.StandardError.ReadToEndAsync()
 $stage='archive-helper-run'
 $process.StandardInput.Write(($payload|ConvertTo-Json -Compress))
 $process.StandardInput.Close();$process.WaitForExit()
 if($process.ExitCode -ne 0){
  $safeFailure=$stderr.GetAwaiter().GetResult()|ConvertFrom-Json
  if($safeFailure.stage -in @('input','manifest','source-hashes','encryption-write','decryption-verification','verified-hashes')){$stage='helper-'+$safeFailure.stage}
  throw 'Encrypted archive helper failed'
 }
 $status=$stdout.GetAwaiter().GetResult()|ConvertFrom-Json
 if($status.status -ne 'encrypted-and-verified' -or $status.files -ne 3){throw 'Archive verification failed'}
 $stage='original-preservation'
 $manifest=Get-Content -LiteralPath $Inventory -Raw|ConvertFrom-Json
 foreach($file in $manifest.credentialBearingLogs){
  if((Get-FileHash -LiteralPath $file.file -Algorithm SHA256).Hash -ine $file.sha256){throw 'Original evidence changed'}
  $current=Get-Item -LiteralPath $file.file
  if($current.Length -ne $before[$file.file].size -or $current.LastWriteTimeUtc.Ticks -ne $before[$file.file].mtime){throw 'Original evidence metadata changed'}
 }
 $stage='result-write'
 $result=@{status='verified';archive=$Archive;archiveSha256=(Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash;
   verifiedFiles=3;keyCustodian='HEALTHPOINT\ceema';keyStorage='Operator-confirmed saved KeePassXC entry; retrieved twice';keyEntryTitle=$entryTitle;
   verifiedUtc=[DateTime]::UtcNow.ToString('o');originalEvidenceHashesUnchanged=$true}
 $result|ConvertTo-Json|Out-File -LiteralPath $ResultFile -Encoding utf8 -NoClobber
 Write-Host 'Encrypted archive created and verified. Original log hashes are unchanged. No database operation was performed.'
} catch {
 if(-not (Test-Path -LiteralPath $ResultFile)){
  @{status='blocked';stage=$stage;reason='Secure input, operator confirmation or archive verification failed. Preserve all originals and any encrypted output.'} |
   ConvertTo-Json|Out-File -LiteralPath $ResultFile -Encoding utf8 -NoClobber
 }
 Write-Host 'Stopped safely. No secret values are included in the result.'
} finally {
 if($null -ne $payload){$payload.Clear()}
 foreach($value in @($key,$confirmationKey)){if($null -ne $value){[Array]::Clear($value,0,$value.Length)}}
 foreach($value in @($first,$second)){if($null -ne $value){$value.Dispose()}}
 if($null -ne $process){$process.Dispose()}
}

