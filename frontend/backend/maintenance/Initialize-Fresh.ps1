# Windows PowerShell 5.1. Fresh installation only; never use on the existing operational PC.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Config)
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($Config) -or -not (Test-Path -LiteralPath $Config -PathType Leaf)){throw 'An existing absolute protected configuration path is required.'}
$managerEmail=Read-Host 'New installation Manager email'
$matronEmail=Read-Host 'New installation Matron email'
$manager=Read-Host 'Manager password (already saved in approved vault)' -AsSecureString
$matron=Read-Host 'Matron password (already saved in approved vault)' -AsSecureString
$mp=[IntPtr]::Zero;$tp=[IntPtr]::Zero
$process=$null
$inputBytes=$null
try {
 $mp=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($manager)
 $tp=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($matron)
 $payload=@{managerEmail=$managerEmail;matronEmail=$matronEmail;managerPassword=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($mp);matronPassword=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($tp)} | ConvertTo-Json -Compress
 # Explicit .NET UTF-8 stdin avoids Windows PowerShell 5.1 native-pipeline ASCII.
 $start=New-Object System.Diagnostics.ProcessStartInfo
 $start.FileName=(Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Path
 $start.Arguments='"{0}" --config "{1}"' -f (Join-Path $PSScriptRoot 'initialize-fresh-release.mjs'),$Config
 $start.UseShellExecute=$false
 $start.CreateNoWindow=$true
 $start.RedirectStandardInput=$true
 $start.RedirectStandardOutput=$true
 $start.RedirectStandardError=$true
 $process=New-Object System.Diagnostics.Process
 $process.StartInfo=$start
 if(-not $process.Start()){throw 'Unable to start fresh initialization.'}
 $outputTask=$process.StandardOutput.ReadToEndAsync()
 $errorTask=$process.StandardError.ReadToEndAsync()
 # Secrets pass only over the private stdin pipe, never arguments/files/output.
 $inputBytes=[System.Text.Encoding]::UTF8.GetBytes($payload)
 $process.StandardInput.BaseStream.Write($inputBytes,0,$inputBytes.Length)
 $process.StandardInput.BaseStream.Close()
 $process.WaitForExit()
 $output=$outputTask.GetAwaiter().GetResult()
 $diagnostic=$errorTask.GetAwaiter().GetResult()
 if($output){Write-Output $output.TrimEnd()}
 if($diagnostic){[Console]::Error.WriteLine($diagnostic.TrimEnd())}
 if($process.ExitCode -ne 0){throw 'Initialization failed. Preserve diagnostics; do not retry over an existing database.'}
} finally {
 if($inputBytes){[Array]::Clear($inputBytes,0,$inputBytes.Length)}
 if($process){$process.Dispose()}
 if($mp -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($mp)}
 if($tp -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tp)}
 $payload=$null;$manager.Dispose();$matron.Dispose()
}
