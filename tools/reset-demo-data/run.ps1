# Automates the Confluence page "Resetting Demo Data in Tenstar Server"
# (https://tenstar.atlassian.net/wiki/spaces/TP/pages/5160566785): removes the PostgreSQL 17 service, sets its data
# folder aside, and reinstalls Simulator Server through the local updater service, which creates a fresh database.
# Only PostgreSQL 17 is touched; a leftover postgresql-10 service and its PgData folder are not used any more.
param([switch]$Install)

$ErrorActionPreference = 'Stop'

$serviceName = 'postgresql-17'
$dataFolder = 'C:\ProgramData\Tenstar AB\Postgres-v17'
$product = 'TENSERV'
$updater = 'http://localhost:5080'
$updaterLogs = 'C:\ProgramData\Tenstar AB\TDF\Service\Logs'
$timeoutMinutes = 60

function Write-Heading([string]$text) {
    Write-Host "`n$text" -ForegroundColor Cyan
}

function Stop-WithError([string]$text) {
    Write-Host $text -ForegroundColor Red
    exit 1
}

function Find-Product($items, [string]$name) {
    foreach ($item in $items) {
        if ($item.name -eq $name) { return $item }
        if ($item.children) {
            $found = Find-Product $item.children $name
            if ($found) { return $found }
        }
    }
}

function Get-UpdaterLog([datetimeoffset]$since) {
    Get-ChildItem -LiteralPath $updaterLogs -Filter 'app*.log' |
        Where-Object LastWriteTime -ge $since.LocalDateTime |
        Get-Content |
        Where-Object {
            $time = [datetimeoffset]::MinValue
            [datetimeoffset]::TryParse(($_ -split "`t", 2)[0], [ref]$time) -and $time -ge $since
        }
}

function Remove-Database {
    if (-not (Get-Service -Name $serviceName -ErrorAction SilentlyContinue) -and -not (Test-Path -LiteralPath $dataFolder)) {
        Write-Host 'The database is already removed.'
        return
    }
    $script = Join-Path $PSScriptRoot 'remove-database.ps1'
    $log = Join-Path $env:TEMP "reset-demo-data-$PID.log"
    Write-Host 'Accept the Windows prompt for administrator rights...'
    try {
        $process = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList (
            "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -ServiceName $serviceName -DataFolder `"$dataFolder`" -LogPath `"$log`"")
    } catch {
        Stop-WithError "Could not start as Administrator, so nothing was changed: $($_.Exception.Message)"
    }
    if (Test-Path -LiteralPath $log) {
        Get-Content -LiteralPath $log -Encoding UTF8 | Write-Host
        Remove-Item -LiteralPath $log
    }
    if ($process.ExitCode -ne 0) { Stop-WithError 'The reset did not finish.' }
}

function Install-Server($server) {
    $since = [datetimeoffset]::Now.AddSeconds(-5)
    $body = @{ productIds = @($server.productId); includePdbFiles = $false } | ConvertTo-Json
    Invoke-RestMethod "$updater/product/updateproducts" -Method Post -ContentType 'application/json' -Body $body | Out-Null

    $deadline = (Get-Date).AddMinutes($timeoutMinutes)
    $seen = 0
    while ((Get-Date) -lt $deadline) {
        $lines = @(Get-UpdaterLog $since)
        for (; $seen -lt $lines.Count; $seen++) {
            if ($lines[$seen] -match 'Updating Product|Finished installing product|Running script|\t(ERROR|FATAL|WARN)') {
                Write-Host ($lines[$seen] -split "`t")[-1]
            }
        }
        if ($lines -match "Finished installing product: $product\s*$") { return }
        Start-Sleep -Seconds 3
    }
    Stop-WithError "$product did not finish within $timeoutMinutes minutes. See $updaterLogs."
}

# Checked before anything is removed, so a reset never ends without a way to reinstall.
if ($Install) {
    Write-Heading 'Checking the updater'
    try {
        $server = Find-Product (Invoke-RestMethod "$updater/Product") $product
    } catch {
        Stop-WithError "Can't reach the updater service (TenstarDevUpdaterService) at $updater, so nothing was changed: $($_.Exception.Message)"
    }
    if (-not $server) { Stop-WithError "The updater does not list $product, so nothing was changed." }
    Write-Host "$($server.displayName): $($server.installedVersionName) installed, $($server.versionName) available on $($server.channelName)"
}

Write-Heading 'Removing the database'
Remove-Database

if ($Install) {
    Write-Heading "Installing $product (this can take a while)"
    Install-Server $server
    $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
    if (-not $service) { Stop-WithError "$product was installed, but the $serviceName service did not come back. See $updaterLogs." }
    Write-Host "$serviceName is back ($($service.Status))."
} else {
    Write-Host 'Reinstall Simulator Server to get a fresh database.'
}

Write-Host "`nDone." -ForegroundColor Green
