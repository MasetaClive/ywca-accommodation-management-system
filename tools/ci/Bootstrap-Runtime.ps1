# Windows PowerShell 5.1 compatible; installs only a run-owned portable runtime.
[CmdletBinding()]
param([string]$Destination)
$ErrorActionPreference='Stop'
# Suppress only UI download progress; checksum, publisher and runtime checks remain mandatory.
$ProgressPreference='SilentlyContinue'
if(-not $Destination){if(-not $env:RUNNER_TEMP){throw 'Explicit temporary Destination or RUNNER_TEMP required.'};$Destination=Join-Path $env:RUNNER_TEMP 'ywca-qualified-runtime'}
if(Test-Path -LiteralPath $Destination){throw 'Refusing to overwrite an existing runtime directory.'}
$archiveHash='4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3'
$executableHash='247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a'
New-Item -ItemType Directory -Path $Destination | Out-Null
$zip=Join-Path $Destination 'node-v22.23.5-win-x64.zip'
Invoke-WebRequest -UseBasicParsing -Uri 'https://nodejs.org/dist/v22.23.5/node-v22.23.5-win-x64.zip' -OutFile $zip
if((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant() -ne $archiveHash){throw 'Qualified portable runtime archive checksum mismatch.'}
Expand-Archive -LiteralPath $zip -DestinationPath $Destination
$runtime=Join-Path $Destination 'node-v22.23.5-win-x64'
$node=Join-Path $runtime 'node.exe'
if((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -ne $executableHash){throw 'Qualified executable checksum mismatch.'}
$signature=Get-AuthenticodeSignature -LiteralPath $node
if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'OpenJS Foundation'){throw 'Qualified executable publisher validation failed.'}
& $node (Join-Path $PSScriptRoot 'verify-runtime.mjs')
if($LASTEXITCODE -ne 0){throw 'Qualified runtime or embedded SQLite mismatch.'}
if($env:GITHUB_PATH){Add-Content -LiteralPath $env:GITHUB_PATH -Value $runtime -Encoding utf8}
if($env:GITHUB_ENV){Add-Content -LiteralPath $env:GITHUB_ENV -Value ('YWCA_QUALIFIED_RUNTIME='+$runtime) -Encoding utf8}
$env:PATH=$runtime+';'+$env:PATH
Write-Output ('Qualified Node22.23.5 x64 / SQLite3.54.1: '+$runtime)
