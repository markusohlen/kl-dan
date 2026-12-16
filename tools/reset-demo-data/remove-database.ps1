# The part of the reset that needs administrator rights; run.ps1 starts it elevated and shows the log.
param(
    [Parameter(Mandatory)][string]$ServiceName,
    [Parameter(Mandatory)][string]$DataFolder,
    [Parameter(Mandatory)][string]$LogPath
)

$ErrorActionPreference = 'Stop'

function Write-Log([string]$text) {
    Add-Content -LiteralPath $LogPath -Value $text -Encoding UTF8
}

try {
    $service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($service) {
        if ($service.Status -ne 'Stopped') {
            Write-Log "Stopping $ServiceName..."
            Stop-Service -Name $ServiceName -Force
            $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(60))
        }
        Write-Log "Deleting service $ServiceName..."
        # 'sc' is an alias for Set-Content in PowerShell, so call sc.exe explicitly
        & sc.exe delete $ServiceName | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "sc.exe delete failed with exit code $LASTEXITCODE." }
    }

    if (Test-Path -LiteralPath $DataFolder) {
        $backup = "$(Split-Path $DataFolder -Leaf).bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
        Rename-Item -LiteralPath $DataFolder -NewName $backup
        Write-Log "The old data is now in $(Join-Path (Split-Path $DataFolder) $backup)"
    }
}
catch {
    Write-Log "ERROR: $($_.Exception.Message)"
    exit 1
}
