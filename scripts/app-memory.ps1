param([Parameter(Mandatory=$true)][string]$AppExecutable)
$ErrorActionPreference = 'Stop'
$allProcesses = @(Get-CimInstance Win32_Process)
$roots = @($allProcesses | Where-Object { $_.ExecutablePath -eq $AppExecutable })
if ($roots.Count -ne 1) { throw "Expected one measured app process; found $($roots.Count)" }
$rootProcess = $roots[0]
$ownedIds = [System.Collections.Generic.HashSet[int]]::new()
[void]$ownedIds.Add([int]$rootProcess.ProcessId)
do {
  $changed = $false
  foreach ($candidate in $allProcesses) {
    if ($candidate.CreationDate -ge $rootProcess.CreationDate -and $ownedIds.Contains([int]$candidate.ParentProcessId)) {
      if ($ownedIds.Add([int]$candidate.ProcessId)) { $changed = $true }
    }
  }
} while ($changed)
$memoryRows = @(
  foreach ($processIdValue in $ownedIds) {
    $liveProcess = Get-Process -Id $processIdValue -ErrorAction SilentlyContinue
    if ($null -ne $liveProcess) {
      [pscustomobject]@{ id=$liveProcess.Id; name=$liveProcess.ProcessName; workingSetBytes=$liveProcess.WorkingSet64; privateBytes=$liveProcess.PrivateMemorySize64 }
    }
  }
)
[pscustomobject]@{
  rootProcessId=$rootProcess.ProcessId
  createdEpochMs=([DateTimeOffset]$rootProcess.CreationDate).ToUnixTimeMilliseconds()
  workingSetBytes=($memoryRows | Measure-Object -Property workingSetBytes -Sum).Sum
  privateBytes=($memoryRows | Measure-Object -Property privateBytes -Sum).Sum
  processes=$memoryRows
} | ConvertTo-Json -Depth 5 -Compress
