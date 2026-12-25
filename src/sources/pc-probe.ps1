# Read-only probe for the PC. Prints one line of JSON per sample: adapter counters,
# open connections with the program that owns each one, listening ports and the DNS cache.
# It also reports its own memory and processor time, so the page can show what the monitor costs.
# It changes nothing on the PC and needs no administrator rights.
param([int]$IntervalSec = 5, [switch]$Once, [int]$ParentPid = 0)
$ErrorActionPreference = 'SilentlyContinue'
$me = [Diagnostics.Process]::GetCurrentProcess()
while ($true) {
  $me.Refresh()
  $sample = [pscustomobject]@{
    ts       = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    host     = $env:COMPUTERNAME
    adapters = @(Get-NetAdapter | Select-Object Name, InterfaceDescription, Status, LinkSpeed, HardwareInterface, MacAddress)
    stats    = @(Get-NetAdapterStatistics | Select-Object Name, ReceivedBytes, SentBytes, ReceivedPacketErrors, OutboundPacketErrors, ReceivedDiscardedPackets, OutboundDiscardedPackets)
    addrs    = @(Get-NetIPAddress -AddressFamily IPv4 | Select-Object InterfaceAlias, IPAddress)
    routes   = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Select-Object InterfaceAlias, NextHop, RouteMetric, InterfaceMetric)
    tcp      = @(Get-NetTCPConnection -State Established | Select-Object LocalAddress, LocalPort, RemoteAddress, RemotePort, OwningProcess, CreationTime)
    listen   = @(Get-NetTCPConnection -State Listen | Select-Object LocalAddress, LocalPort, OwningProcess)
    udp      = @(Get-NetUDPEndpoint | Select-Object LocalAddress, LocalPort, OwningProcess)
    procs    = @(Get-Process | Select-Object Id, ProcessName, Description)
    dns      = @(Get-DnsClientCache | Where-Object { $_.Data } | Select-Object Entry, Data)
    self     = [pscustomobject]@{ ws = $me.WorkingSet64; cpuMs = [int64]$me.TotalProcessorTime.TotalMilliseconds }
  }
  $sample | ConvertTo-Json -Compress -Depth 4
  [Console]::Out.Flush()
  if ($Once) { break }
  if ($ParentPid -and -not (Get-Process -Id $ParentPid)) { break } # the monitor is gone, so stop too
  Start-Sleep -Seconds $IntervalSec
}
