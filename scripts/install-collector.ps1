param(
    [Parameter(Mandatory=$true)][string]$HostExecutable,
    [Parameter(Mandatory=$true)][string]$ManifestDirectory,
    [Parameter(Mandatory=$true)][string]$ExtensionOrigin,
    [ValidatePattern('^local\.eagleclone\.collector(_test_[0-9a-f]{32})?$')][string]$HostName = 'local.eagleclone.collector',
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
if ($ExtensionOrigin -notmatch '^chrome-extension://[a-p]{32}/$') { throw 'Invalid extension origin.' }
$manifestFolder = [IO.Path]::GetFullPath($ManifestDirectory)
$manifestFile = Join-Path $manifestFolder 'host.json'
$backupFile = Join-Path $manifestFolder 'registry-before.json'
$keys = @("HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName", "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName")
function Read-State([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return [PSCustomObject]@{path=$Path;existed=$false;hasDefault=$false;value=$null;kind=$null} }
    $key = Get-Item -LiteralPath $Path
    $hasDefault = @($key.GetValueNames()) -contains ''
    $value = $null; $kind = $null
    if ($hasDefault) {
        $kind = $key.GetValueKind('').ToString()
        if ($kind -notin @('String','ExpandString')) { throw "Unexpected registration value type: $Path" }
        $value = $key.GetValue('', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    }
    return [PSCustomObject]@{path=$Path;existed=$true;hasDefault=$hasDefault;value=$value;kind=$kind}
}
function Set-Default([string]$Path, $Value, [string]$Kind='String') {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($Path.Substring(6))
    try {
        if ($null -eq $Value) { $key.DeleteValue('', $false) }
        else { $key.SetValue('', [string]$Value, [Microsoft.Win32.RegistryValueKind]::$Kind) }
    } finally { $key.Dispose() }
}
function Restore-State($Entry) {
    if ($Entry.existed) {
        if ($null -eq $Entry.value) { Set-Default $Entry.path $null }
        else { $kind='String'; if ($Entry.kind) { $kind=[string]$Entry.kind }; Set-Default $Entry.path $Entry.value $kind }
    } elseif (Test-Path -LiteralPath $Entry.path) {
        $key = Get-Item -LiteralPath $Entry.path
        if ($key.SubKeyCount -gt 0 -or @($key.GetValueNames() | Where-Object { $_ -ne '' }).Count -gt 0) { Set-Default $Entry.path $null }
        else { Remove-Item -LiteralPath $Entry.path }
    }
}
if ($Uninstall) {
    if (-not (Test-Path -LiteralPath $backupFile)) { throw 'No saved registration to restore.' }
    $saved = Get-Content -LiteralPath $backupFile -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($entry in $saved) {
        $current = Read-State $entry.path
        if ($current.value -ne $manifestFile -and $current.value -ne $entry.value) { throw "Registration changed outside this setup: $($entry.path)" }
    }
    foreach ($entry in $saved) {
        Restore-State $entry
    }
    Remove-Item -LiteralPath $backupFile
    Write-Output 'Native messaging registration restored.'
    exit 0
}
$executable = (Resolve-Path -LiteralPath $HostExecutable).ProviderPath
if (-not [IO.File]::Exists($executable) -or [IO.Path]::GetExtension($executable) -ne '.exe') { throw 'Native host executable was not found.' }
[IO.Directory]::CreateDirectory($manifestFolder) | Out-Null
$before = @($keys | ForEach-Object { Read-State $_ })
if (-not (Test-Path -LiteralPath $backupFile)) {
    [IO.File]::WriteAllText($backupFile, (ConvertTo-Json -InputObject $before), (New-Object Text.UTF8Encoding($false)))
}
$manifest = @{name=$HostName;description='EagleClone browser image collector';path=$executable;type='stdio';allowed_origins=@($ExtensionOrigin)}
[IO.File]::WriteAllText($manifestFile, (ConvertTo-Json -InputObject $manifest), (New-Object Text.UTF8Encoding($false)))
try { foreach ($key in $keys) { Set-Default $key $manifestFile } }
catch {
    foreach ($entry in $before) { $current=Read-State $entry.path; if ($current.value -eq $manifestFile -or $null -eq $current.value) { Restore-State $entry } }
    throw
}
Write-Output 'Native messaging registered for Chrome and Edge in the current user account.'
