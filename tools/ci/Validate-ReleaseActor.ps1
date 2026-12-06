$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrEmpty($env:RELEASE_AUTHORIZED_ACTORS)) {
  throw 'Owner-approved release actor allowlist has not been configured'
}

try {
  # Do not wrap ConvertFrom-Json in @(...): Windows PowerShell 5.1 emits a
  # JSON root array as one array object, and @() would make it nested.
  $actors = ConvertFrom-Json -InputObject $env:RELEASE_AUTHORIZED_ACTORS -ErrorAction Stop
} catch {
  throw 'Owner-approved release actor allowlist is not valid JSON'
}

if ($actors -isnot [array]) {
  throw 'Owner-approved release actor allowlist must be a JSON array'
}
if ($actors.Count -eq 0) {
  throw 'Owner-approved release actor allowlist must not be empty'
}

$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
foreach ($candidate in $actors) {
  if ($candidate -isnot [string] -or [string]::IsNullOrEmpty($candidate)) {
    throw 'Owner-approved release actor allowlist entries must be non-empty strings'
  }
  if (-not $seen.Add($candidate)) {
    throw 'Owner-approved release actor allowlist must not contain duplicate entries'
  }
}

if (-not $seen.Contains($env:RELEASE_ACTOR)) {
  throw 'Workflow actor is not authorized for release packaging'
}
