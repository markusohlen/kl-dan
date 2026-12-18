# Lets an account start and stop services without administrator rights. The Tenstar services tool never runs this
# itself: it prints the command, and you run it once in PowerShell as administrator. An update that reinstalls a
# service gives it a new access list, and then it has to be allowed again.
param(
    # SID of the account, as the tool prints it.
    [Parameter(Mandatory)][string]$User,
    [Parameter(Mandatory)][string[]]$Services
)

$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'Run this in PowerShell as administrator. Nothing was changed.' -ForegroundColor Red
    exit 1
}

# One entry added to each access list: what every signed-in user has already (read), plus start (RP) and stop (WP).
$entry = "(A;;CCLCSWRPWPLOCRRC;;;$User)"
$failed = 0
foreach ($name in $Services -split ',' | Where-Object { $_ }) {
    $current = (& sc.exe sdshow $name | Where-Object { $_ }) -join ''
    if ($current -notmatch '^(D:[A-Z]*(?:\([^)]*\))+)(S:.*)?$') {
        Write-Host "${name}: its access list could not be read: $current" -ForegroundColor Red
        $failed++
        continue
    }
    if ($current.Contains($entry)) { Write-Host "${name}: already allowed."; continue }
    $output = & sc.exe sdset $name ($Matches[1] + $entry + $Matches[2])
    if ($LASTEXITCODE -ne 0) { Write-Host "${name}: could not be changed: $output" -ForegroundColor Red; $failed++; continue }
    Write-Host "${name}: allowed."
}
exit [int]($failed -gt 0)
