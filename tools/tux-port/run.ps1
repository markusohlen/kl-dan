# Sets the port in TUX's serversettings.json to the installed TenstarSimulatorFrontendAPI (5008) or one run from
# Visual Studio or dotnet run (5036). It shows which one TUX used first. The server address stays as it is. Development builds of TUX read the same
# file, from DEVELOPMENTPATH in TUX/.env, which is the install folder.
param(
    [ValidateSet('Installed API (5008)', 'Debug API (5036)')]
    [string]$Port = 'Installed API (5008)',
    # Another TUX install folder; not in tool.json, for testing on a copy.
    [string]$Folder
)

$ErrorActionPreference = 'Stop'

$installedPort = '5008'
$debugPort = '5036'

function Stop-WithError([string]$text) {
    Write-Host $text -ForegroundColor Red
    exit 1
}

function Test-Port([string]$hostName, [int]$port) {
    $client = New-Object Net.Sockets.TcpClient
    try { $client.ConnectAsync($hostName, $port).Wait(2000) -and $client.Connected } catch { $false } finally { $client.Dispose() }
}

if (-not $Folder) {
    $key = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\WOW6432Node\Tenstar AB' -ErrorAction SilentlyContinue
    $Folder = if ($key -and $key.TUXPath) { $key.TUXPath } else { 'C:\TenstarSimulatorClient\FrontEnd' }
}
$file = Join-Path $Folder 'serversettings.json'
if (-not (Test-Path -LiteralPath $file)) { Stop-WithError "$file was not found. Start TUX once, so it creates the file." }
try { $settings = [IO.File]::ReadAllText($file) | ConvertFrom-Json } catch { Stop-WithError "$file is not valid JSON, so nothing was changed." }

$names = @{ $installedPort = 'installed API'; $debugPort = 'debug API' }
$from = "$($settings.port)"
$fromName = if ($names[$from]) { "the $($names[$from])" } else { 'port' }
Write-Host "TUX uses $fromName on $($settings.server):$from." -ForegroundColor Cyan
foreach ($p in $installedPort, $debugPort) {
    $state = if (Test-Port $settings.server ([int]$p)) { 'answers' } else { 'nothing answers' }
    Write-Host ('  {0,-13} {1}  {2}' -f $names[$p], $p, $state)
}

$to = if ($Port -like '*5036*') { $debugPort } else { $installedPort }
Write-Host ''
if ($to -eq $from) {
    Write-Host "TUX already uses the $($names[$to]), so nothing was changed." -ForegroundColor Green
    exit 0
}
$settings.port = $to
# Without a byte order mark: TUX reads the file as plain text, and JSON.parse rejects one.
[IO.File]::WriteAllText($file, ($settings | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
Write-Host "TUX now uses the $($names[$to]) on $($settings.server):$to (was $from)." -ForegroundColor Green

if (-not (Test-Port $settings.server ([int]$to))) {
    $hint = if ($to -eq $debugPort) { 'Start the API with dotnet run or from Visual Studio.' } else { 'Start TenstarSimulatorFrontendAPI with the Tenstar services tool.' }
    Write-Host "Nothing answers on $($settings.server):$to yet. $hint" -ForegroundColor Yellow
}
$running = Get-Process -Name 'TenstarSimulatorFrontEnd', 'electron' -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ne 'electron' -or $_.Path -match 'TenstarSimulatorFrontend' }
if ($running) { Write-Host 'TUX is running: close it and start it again to use the new port.' -ForegroundColor Yellow }
