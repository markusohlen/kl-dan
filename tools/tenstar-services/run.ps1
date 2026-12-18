# Shows the Tenstar services on this PC with their state, ports and version, or starts, stops or restarts them.
# A service counts as Tenstar when its program is in a Tenstar folder, which includes Simulator Server's PostgreSQL.
param(
    [ValidateSet('Status', 'Restart', 'Start', 'Stop')]
    [string]$Action = 'Status',
    [string]$Service = 'All'
)

$ErrorActionPreference = 'Stop'

# The ports the installed services listen on, used to name whatever else holds one.
$usualPorts = @{
    TenstarServerApi            = 5000
    TenstarSimulatorFrontendAPI = 5008
    TenstarSimulatorService     = 5035
    TmpService                  = 5111
    TenstarDevUpdaterService    = 5080
    TenstarManagementTool       = 5006
}
# Ports that builds run from Visual Studio or dotnet run listen on.
# Text keys, because an ordered table reads a number as a position.
$devPorts = [ordered]@{
    '5036' = 'TUX API'
    '5064' = 'Simulator Server API'
    '7214' = 'Management Portal'
    '7016' = 'User Portal'
    '5009' = 'TDF server'
}
# Started in this order and stopped in the reverse: the database first, then the APIs that use it.
$startOrder = 'postgresql-*', 'TenstarServerApi', 'TenstarSimulatorFrontendAPI', 'TenstarSimulatorService', 'TenstarDevUpdaterService', 'TmpService'

function Write-Heading([string]$text) {
    Write-Host "`n$text" -ForegroundColor Cyan
}

function Stop-WithError([string]$text) {
    Write-Host $text -ForegroundColor Red
    exit 1
}

function Get-UsualPort([string]$name) {
    if ($name -like 'postgresql-*') { return 5432 }
    $usualPorts[$name]
}

function Get-OrderOf([string]$name) {
    for ($i = 0; $i -lt $startOrder.Count; $i++) { if ($name -like $startOrder[$i]) { return $i } }
    $startOrder.Count
}

function Get-TenstarServices {
    @(Get-CimInstance Win32_Service | Where-Object PathName -match 'Tenstar' |
        Sort-Object @{ Expression = { Get-OrderOf $_.Name } }, Name)
}

# The program's path without quotes and arguments.
function Get-ProgramPath([string]$commandLine) {
    if ($commandLine -match '^"([^"]+)"') { return $Matches[1] }
    if ($commandLine -match '^(.+?\.exe)\b') { return $Matches[1] }
    $commandLine
}

function Get-Version([string]$commandLine) {
    $file = Get-ProgramPath $commandLine
    if (-not (Test-Path -LiteralPath $file)) { return '' }
    # .NET adds the commit after a +, which is too long for the table.
    ((Get-Item -LiteralPath $file).VersionInfo.ProductVersion -split '\+')[0]
}

# Listening ports by process, and each process's children: PostgreSQL listens in a child of the service's process.
function Get-NetworkState {
    $ports = @{}
    foreach ($c in @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)) {
        $owner = [int]$c.OwningProcess
        if (-not $ports.ContainsKey($owner)) { $ports[$owner] = New-Object System.Collections.Generic.SortedSet[int] }
        [void]$ports[$owner].Add([int]$c.LocalPort)
    }
    $processes = @{}
    $children = @{}
    foreach ($p in @(Get-CimInstance Win32_Process)) {
        $processes[[int]$p.ProcessId] = $p
        $parent = [int]$p.ParentProcessId
        if (-not $children.ContainsKey($parent)) { $children[$parent] = @() }
        $children[$parent] += [int]$p.ProcessId
    }
    @{ Ports = $ports; Processes = $processes; Children = $children }
}

function Get-ServiceProcessIds($service, $network) {
    if (-not $service.ProcessId) { return @() }
    @([int]$service.ProcessId) + @($network.Children[[int]$service.ProcessId] | Where-Object { $_ })
}

function Get-PortOwner([int]$port, $network) {
    foreach ($owner in $network.Ports.Keys) {
        if ($owner -and $network.Ports[$owner].Contains($port)) { return $owner }
    }
}

function Get-ProcessName([int]$id, $network) {
    $p = $network.Processes[$id]
    if ($p) { $p.Name } else { "process $id" }
}

function Show-Status($names) {
    $network = Get-NetworkState
    $installed = Get-TenstarServices
    $services = @($installed | Where-Object { -not $names -or $names -contains $_.Name })
    # A port held by another Tenstar service is no conflict, such as two PostgreSQL versions where one runs.
    $tenstarIds = @($installed | ForEach-Object { Get-ServiceProcessIds $_ $network })
    $notes = @()
    $rows = foreach ($s in $services) {
        $ids = Get-ServiceProcessIds $s $network
        $ports = @($ids | ForEach-Object { if ($network.Ports.ContainsKey($_)) { $network.Ports[$_] } } | Sort-Object -Unique)
        $usual = Get-UsualPort $s.Name
        if ($usual -and $ports -notcontains $usual) {
            $owner = Get-PortOwner $usual $network
            if ($owner -and $tenstarIds -notcontains $owner) {
                $notes += "Port $usual of $($s.Name) is held by $(Get-ProcessName $owner $network) (process $owner)."
            } elseif ($s.State -eq 'Running') {
                $notes += "$($s.Name) runs but does not listen on its port $usual (yet)."
            }
        }
        [pscustomobject]@{
            Service = $s.Name
            State   = $s.State
            Start   = $s.StartMode
            Ports   = $ports -join ', '
            Version = Get-Version $s.PathName
            You     = if (Test-CanControl $s.Name) { 'start/stop' } else { 'view' }
        }
    }
    if (-not $rows) { Write-Host 'No Tenstar services are installed.'; return }
    Write-Host ($rows | Format-Table -AutoSize | Out-String -Width 200).Trim()

    if (-not $names) {
        foreach ($port in $devPorts.Keys) {
            $owner = Get-PortOwner ([int]$port) $network
            if ($owner) { $notes += "Port ${port}: $($devPorts[$port]) from a development build, $(Get-ProcessName $owner $network) (process $owner)." }
        }
    }
    foreach ($note in $notes) { Write-Host $note -ForegroundColor Yellow }
}

# The services the action applies to, in start order.
function Resolve-Targets($all) {
    if ($Service -eq 'All') {
        $picked = switch ($Action) {
            'Start' { $all | Where-Object { $_.State -ne 'Running' -and $_.StartMode -eq 'Auto' } }
            default { $all | Where-Object { $_.State -ne 'Stopped' } }
        }
    } elseif ($Service -eq 'PostgreSQL') {
        $postgres = @($all | Where-Object Name -like 'postgresql-*')
        $picked = @($postgres | Where-Object State -eq 'Running')
        if (-not $picked) { $picked = @($postgres | Where-Object StartMode -eq 'Auto') }
        if (-not $picked) { Stop-WithError 'Simulator Server''s PostgreSQL service is not installed.' }
    } else {
        $picked = @($all | Where-Object Name -eq $Service)
        if (-not $picked) { Stop-WithError "The $Service service is not installed on this PC." }
    }
    $names = @($picked | ForEach-Object Name)

    # Stopping a service stops the ones that depend on it, so they are listed too, and a restart starts them again.
    if ($Action -in 'Restart', 'Stop') {
        foreach ($name in @($names)) {
            foreach ($d in (Get-Service -Name $name).DependentServices) {
                if ($d.Status -ne 'Stopped' -and $names -notcontains $d.Name) { $names += $d.Name }
            }
        }
    }
    @($names | Sort-Object @{ Expression = { Get-OrderOf $_ } }, { $_ })
}

# A service exits at once when another program, such as a build from Visual Studio, already has its port.
function Assert-PortsFree($names, $all) {
    $network = Get-NetworkState
    foreach ($name in $names) {
        $usual = Get-UsualPort $name
        if (-not $usual) { continue }
        $owner = Get-PortOwner $usual $network
        $own = Get-ServiceProcessIds ($all | Where-Object Name -eq $name) $network
        if ($owner -and $own -notcontains $owner) {
            Stop-WithError ("Port $usual is held by $(Get-ProcessName $owner $network) (process $owner), so $name can't start and nothing was changed. " +
                'If that is a build running from Visual Studio, stop it and run this again.')
        }
    }
}

# Asks Windows whether this account may start and stop the service, without trying it.
function Test-CanControl([string]$name) {
    if (-not ('TenstarTools.ServiceAccess' -as [type])) {
        Add-Type -Namespace TenstarTools -Name ServiceAccess -MemberDefinition @'
[DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern IntPtr OpenSCManager(string machine, string database, uint access);
[DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern IntPtr OpenService(IntPtr manager, string name, uint access);
[DllImport("advapi32.dll")]
public static extern bool CloseServiceHandle(IntPtr handle);
'@
    }
    $connect = 0x1; $startAndStop = 0x10 -bor 0x20
    # PowerShell turns $null into an empty string here, which Windows rejects as a name.
    $manager = [TenstarTools.ServiceAccess]::OpenSCManager([NullString]::Value, [NullString]::Value, $connect)
    if ($manager -eq [IntPtr]::Zero) { return $false }
    try {
        $handle = [TenstarTools.ServiceAccess]::OpenService($manager, $name, $startAndStop)
        if ($handle -eq [IntPtr]::Zero) { return $false }
        [void][TenstarTools.ServiceAccess]::CloseServiceHandle($handle)
        $true
    } finally {
        [void][TenstarTools.ServiceAccess]::CloseServiceHandle($manager)
    }
}

# A service can only be stopped together with the running services that depend on it, so it counts as allowed only
# when they are allowed too.
function Get-Blocked($names) {
    @($names | Where-Object {
        $name = $_
        -not (Test-CanControl $name) -or
            @((Get-Service -Name $name).DependentServices | Where-Object { $_.Status -ne 'Stopped' -and -not (Test-CanControl $_.Name) }).Count
    })
}

function Write-AllowHint($blocked) {
    $script = Join-Path $PSScriptRoot 'allow-service-control.ps1'
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    Write-Host "Windows doesn't let your account start or stop $($blocked -join ', ')." -ForegroundColor Yellow
    Write-Host 'To allow it once, run this in PowerShell as administrator; it lasts until an update reinstalls the service:'
    Write-Host "  & '$script' -User $user -Services $($blocked -join ',')"
}

function Stop-One($service) {
    foreach ($d in $service.DependentServices) { Stop-One $d }
    $service.Refresh()
    if ($service.Status -eq 'Stopped') { return }
    if ($service.Status -ne 'StopPending') { $service.Stop() }
    $service.WaitForStatus('Stopped', [timespan]::FromSeconds(60))
    Write-Host "$($service.Name) stopped."
}

function Start-One($service) {
    $service.Refresh()
    if ($service.Status -eq 'Running') { Write-Host "$($service.Name) was already running."; return }
    if ($service.Status -ne 'StartPending') { $service.Start() }
    $service.WaitForStatus('Running', [timespan]::FromSeconds(60))
}

# Stops in reverse start order, then starts in start order, and checks that started services stay up.
function Invoke-Action($names) {
    $services = @($names | ForEach-Object { Get-Service -Name $_ })
    try {
        if ($Action -ne 'Start') { for ($i = $services.Count - 1; $i -ge 0; $i--) { Stop-One $services[$i] } }
        if ($Action -eq 'Stop') { return $true }
        foreach ($s in $services) { Start-One $s }
    } catch {
        Write-Host "Stopped halfway: $($_.Exception.GetBaseException().Message)" -ForegroundColor Red
        return $false
    }
    # A service can report Running and then exit, for example when its port is taken.
    Start-Sleep -Seconds 5
    $ok = $true
    foreach ($s in $services) {
        $s.Refresh()
        if ($s.Status -eq 'Running') { Write-Host "$($s.Name) is running." }
        else { Write-Host "$($s.Name) started but is now $($s.Status)." -ForegroundColor Red; $ok = $false }
    }
    $ok
}

if ($Action -eq 'Status') {
    Show-Status $(if ($Service -ne 'All') { @(Resolve-Targets (Get-TenstarServices)) })
    exit 0
}

$all = Get-TenstarServices
$names = Resolve-Targets $all
if (-not $names) {
    Write-Host "There is nothing to $($Action.ToLower()): no Tenstar service is in that state."
    Show-Status $null
    exit 0
}

# Everything is checked before a service is touched. With All, the allowed services go ahead without the others.
$blocked = Get-Blocked $names
if ($blocked -and $Service -ne 'All') {
    Write-AllowHint $blocked
    Stop-WithError 'Nothing was changed.'
}
$names = @($names | Where-Object { $blocked -notcontains $_ })
if (-not $names) {
    Write-AllowHint $blocked
    Stop-WithError 'Nothing was changed.'
}
if ($Action -ne 'Stop') { Assert-PortsFree $names $all }

$verb = @{ Restart = 'Restarting'; Start = 'Starting'; Stop = 'Stopping' }[$Action]
Write-Heading "$verb $($names -join ', ')"
$ok = Invoke-Action $names

Write-Heading 'Status'
Show-Status $names
if ($blocked) { Write-Host ''; Write-AllowHint $blocked }
if (-not $ok) { Stop-WithError 'Not every service did what was asked. The Windows Application event log says why a service stopped.' }
if ($blocked) { exit 1 }
Write-Host "`nDone." -ForegroundColor Green
