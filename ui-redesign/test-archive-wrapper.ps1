# Synthetic wrapper regression: do not inspect the operational listener.
# Override only the process preflight in this test scope; production helper is unchanged.
function Get-NetTCPConnection { param($LocalPort,$State,$ErrorAction) @() }
& "$PSScriptRoot\..\frontend\backend\tests\evidence-wrapper.test.ps1" -BackendDirectory "$PSScriptRoot\..\frontend\backend"
