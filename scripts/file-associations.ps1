param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][ValidateSet('register','remove','refresh','install')][string]$Action,
    [ValidateSet('on','off')][string]$Sheets = 'off',
    [switch]$Isolated
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$standard = 'jpg jpeg png apng webp gif bmp tif tiff svg ico psd avif pdf mp4 m4v mov webm mkv avi wmv mpg mpeg flv mp3 wav flac m4a ogg opus aac aif aiff wma ttf otf txt md markdown json' -split ' '
$tables = 'csv tsv xlsx xlsm' -split ' '
$name = if ($Isolated) { 'EagleCloneTest' } else { 'EagleClone' }
$capability = "Software\$name\Capabilities"
$classes = 'Software\Classes'
# Isolated tests exercise the same registry layout without advertising a handler.
$root = if ($Isolated) {
    [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\EagleCloneTest\AssociationFixture')
} else { [Microsoft.Win32.Registry]::CurrentUser }
$mutex = [Threading.Mutex]::new($false, "Local\$name.FileAssociations")
$held = $false

function Set-Value($Path, $Key, $Value) {
    $sub = $root.CreateSubKey($Path)
    try { $sub.SetValue($Key, $Value, 'String') } finally { $sub.Dispose() }
}
function Read-Value($Path, $Key) {
    $sub = $root.OpenSubKey($Path)
    if ($null -ne $sub) {
        try { $sub.GetValue($Key) } finally { $sub.Dispose() }
    }
}
function Clear-Value($Path, $Key) {
    $sub = $root.OpenSubKey($Path, $true)
    if ($null -ne $sub) {
        try { $sub.DeleteValue($Key, $false) } finally { $sub.Dispose() }
    }
}

try {
    try { $held = $mutex.WaitOne(30000) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (!$held) { throw 'File association update is busy.' }
    $owner = Read-Value $capability 'Executable'
    if ($Action -in 'remove','refresh' -and $owner -ne $Executable) { return }
    if ($Action -eq 'install') {
        $remembered = Read-Value $capability 'Sheets'
        if ($remembered) { $Sheets = $remembered }
        if (!$Isolated) {
            $preferences = Join-Path $env:LOCALAPPDATA 'local.eagleclone.desktop\plugins\state.json'
            if ([IO.File]::Exists($preferences)) {
                try {
                    $enabled = (Get-Content -LiteralPath $preferences -Raw | ConvertFrom-Json).plugins.sheets.enabled
                    if ($enabled -is [bool]) {
                        $Sheets = if ($enabled) { 'on' } else { 'off' }
                    }
                } catch {
                    # The app reconciles the candidates with its loaded plugin state at launch.
                }
            }
        }
    }
    if ($Action -ne 'remove') {
        Set-Value $capability 'Executable' $Executable
        Set-Value $capability 'Sheets' $Sheets
        Set-Value $capability 'ApplicationName' $name
        Set-Value $capability 'ApplicationDescription' 'EagleClone media and document viewer'
        Set-Value $capability 'ApplicationIcon' ('"{0}",0' -f $Executable)
        Set-Value 'Software\RegisteredApplications' $name $capability
    }
    foreach ($ext in ($standard + $tables)) {
        $id = "$name.File.$ext"
        $prog = "$classes\$id"
        $candidates = "$classes\.$ext\OpenWithProgids"
        $open = '"{0}" "%1"' -f $Executable
        $existing = Read-Value "$prog\shell\open\command" ''
        $wanted = $Action -ne 'remove' -and ($ext -in $standard -or $Sheets -eq 'on')
        if ($wanted) {
            Set-Value $prog '' ("EagleClone " + $ext.ToUpperInvariant())
            Set-Value "$prog\DefaultIcon" '' ('"{0}",0' -f $Executable)
            Set-Value "$prog\shell\open\command" '' $open
            Set-Value "$capability\FileAssociations" ".$ext" $id
            Set-Value $candidates $id ''
        } elseif ($existing -eq $open -or ($owner -and $existing -eq ('"{0}" "%1"' -f $owner))) {
            Clear-Value $candidates $id
            Clear-Value "$capability\FileAssociations" ".$ext"
            $root.DeleteSubKeyTree($prog, $false)
        }
    }
    if ($Action -eq 'remove') {
        if ((Read-Value 'Software\RegisteredApplications' $name) -eq $capability) {
            Clear-Value 'Software\RegisteredApplications' $name
        }
        $root.DeleteSubKeyTree($capability, $false)
    }
    if (!$Isolated) {
        Add-Type -Namespace EagleClone -Name Shell -MemberDefinition '[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int code, uint flags, System.IntPtr a, System.IntPtr b);'
        [EagleClone.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
    }
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
    if ($Isolated) { $root.Dispose() }
}
