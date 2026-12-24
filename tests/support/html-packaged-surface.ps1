param([Parameter(Mandatory)][string]$Workspace, [int]$X = 15, [int]$Y = 15, [switch]$Click, [switch]$Copy, [switch]$Focus)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$root = [IO.Path]::GetFullPath($Workspace).TrimEnd('\') + '\'
$guest = @(Get-Process -Name HtmlHost -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and $_.Path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -and
    $_.Path.Substring($root.Length) -match '^session-[a-f0-9]{32}\\host\\HtmlHost\.exe$'
})
if ($guest.Count -ne 1) { throw 'No unique isolated candidate guest under the supplied workspace' }

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CandidateSurface {
    public delegate bool Callback(IntPtr window, IntPtr state);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int X, Y, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [DllImport("user32.dll")] public static extern bool EnumWindows(Callback callback, IntPtr state);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, Callback callback, IntPtr state);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    public static IntPtr Find(uint pid) {
        var found = IntPtr.Zero;
        EnumWindows((parent, _) => {
            EnumChildWindows(parent, (child, unused) => {
                GetWindowThreadProcessId(child, out uint owner);
                if (owner != pid || !IsWindowVisible(child)) return true;
                found = child;
                return false;
            }, IntPtr.Zero);
            return found == IntPtr.Zero;
        }, IntPtr.Zero);
        return found;
    }

    public static void SelectAndCopy() {
        keybd_event(0x11, 0, 0, UIntPtr.Zero);
        try {
            foreach (var letter in new byte[] {0x41, 0x43}) {
                keybd_event(letter, 0, 0, UIntPtr.Zero);
                keybd_event(letter, 0, 2, UIntPtr.Zero);
            }
        } finally { keybd_event(0x11, 0, 2, UIntPtr.Zero); }
    }
}
'@
[void][CandidateSurface]::SetProcessDpiAwarenessContext([IntPtr](-4))
$child = [CandidateSurface]::Find($guest[0].Id)
if ($child -eq [IntPtr]::Zero) { throw 'No visible isolated child window' }
$parent = [CandidateSurface]::GetParent($child)
if ($Focus -and $parent -ne [IntPtr]::Zero) { [void][CandidateSurface]::SetForegroundWindow($parent) }
$rect = [CandidateSurface+Rect]::new()
if (-not [CandidateSurface]::GetWindowRect($child, [ref]$rect)) { throw 'No isolated child rectangle' }
$origin = [CandidateSurface+Point]::new()
[void][CandidateSurface]::ClientToScreen($parent, [ref]$origin)
$point = [CandidateSurface+Point]::new()
$point.X = $rect.X + $X
$point.Y = $rect.Y + $Y
$window = [CandidateSurface]::WindowFromPoint($point)
$hit = $window -eq $child -or [CandidateSurface]::IsChild($child, $window)
if ($Click -or $Copy) {
    if (-not $hit) { throw 'The pointer does not hit the isolated viewer' }
    $top = [CandidateSurface]::GetAncestor($parent, 2)
    $previous = [CandidateSurface+Point]::new()
    if (-not [CandidateSurface]::GetCursorPos([ref]$previous) -or
        -not [CandidateSurface]::SetCursorPos($point.X, $point.Y)) { throw 'Could not place the pointer on the isolated viewer' }
    try {
        [CandidateSurface]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
        [CandidateSurface]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
        if ($Copy) {
            for ($attempt = 0; $attempt -lt 20 -and $top -ne [CandidateSurface]::GetForegroundWindow(); ++$attempt) {
                Start-Sleep -Milliseconds 50
            }
            if ($top -ne [CandidateSurface]::GetForegroundWindow()) { throw 'The isolated viewer is not foreground after its click' }
            [CandidateSurface]::SelectAndCopy()
        }
    } finally {
        [void][CandidateSurface]::SetCursorPos($previous.X, $previous.Y)
    }
}
$guestInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$($guest[0].Id)"
$broker = Get-Process -Id $guestInfo.ParentProcessId
$policy = @($guest[0].Modules | Where-Object ModuleName -eq 'hostpolicy.dll' | Select-Object -ExpandProperty FileName)
@{ pid=$guest[0].Id; executable=$guest[0].Path; broker=$broker.Path; hostPolicy=$policy; child=$child.ToInt64(); parent=$parent.ToInt64();
   foreground=[CandidateSurface]::GetForegroundWindow().ToInt64(); hitWindow=$window.ToInt64();
   hit=$hit; x=$rect.X-$origin.X; y=$rect.Y-$origin.Y; width=$rect.Right-$rect.X; height=$rect.Bottom-$rect.Y } | ConvertTo-Json -Compress
