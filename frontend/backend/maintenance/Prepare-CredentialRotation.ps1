[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$SourceDatabase,
 [Parameter(Mandatory)][string]$SourceEnvironment,
 [Parameter(Mandatory)][string]$OutputDirectory,
 [int]$ManagerId=1,
 [int]$MatronId=2,
 [string]$NodePath='C:\Program Files\nodejs\node.exe'
)
$ErrorActionPreference='Stop'
# The destination must already have approved ACLs/encrypted storage. This script
# does not create accounts, choose a password manager or grant folder access.
$backend=Split-Path -Parent $PSScriptRoot
$entry=Join-Path $PSScriptRoot 'stage-rotation.mjs'
$values=@{}
function Reveal([Security.SecureString]$value) {
 $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($value)
 try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
 finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}
$process=$null
try {
 $manager=Read-Host 'Paste the saved, generated Manager password from the approved vault' -AsSecureString
 $matron=Read-Host 'Paste the distinct saved, generated Matron password from the approved vault' -AsSecureString
 $jwt=Read-Host 'Paste the saved, generated replacement JWT secret from the approved vault' -AsSecureString
 $values=@{sourceDatabase=(Resolve-Path -LiteralPath $SourceDatabase).Path;sourceEnvironment=(Resolve-Path -LiteralPath $SourceEnvironment).Path;
 outputDirectory=(Resolve-Path -LiteralPath $OutputDirectory).Path;managerId=$ManagerId;matronId=$MatronId;
 secrets=@{managerPassword=(Reveal $manager);matronPassword=(Reveal $matron);jwtSecret=(Reveal $jwt)}}
 $start=[Diagnostics.ProcessStartInfo]::new()
 $start.FileName=$NodePath; $start.Arguments='"'+$entry+'"'; $start.WorkingDirectory=$backend
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true
 $start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $process=[Diagnostics.Process]::Start($start)
 $stdout=$process.StandardOutput.ReadToEndAsync();$stderr=$process.StandardError.ReadToEndAsync()
 $process.StandardInput.Write(($values | ConvertTo-Json -Depth 5 -Compress))
 $process.StandardInput.Close()
 $process.WaitForExit()
 if($process.ExitCode -ne 0) { throw 'Offline staging failed. Keep all source files untouched and do not install partial artifacts.' }
 $result=$stdout.GetAwaiter().GetResult() | ConvertFrom-Json
 # Only allowlisted, non-secret result fields are displayed.
 [pscustomobject]@{Integrity=$result.integrity;ForeignKeys=$result.foreignKeys;StagedDatabase=$result.stagedDatabase;
 StagedEnvironment=$result.stagedEnvironment;VerifiedSourceBackup=$result.verifiedSourceBackup;UsersUpdated=$result.usersUpdated}
} finally {
 $values.Clear()
 foreach($secret in @($manager,$matron,$jwt)){if($null -ne $secret){$secret.Dispose()}}
 if($null -ne $process){$process.Dispose()}
}
