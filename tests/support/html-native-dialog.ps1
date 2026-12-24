param([Parameter(Mandatory)][string]$Title, [string]$Fixture, [switch]$Confirm, [string]$Choice, [switch]$Cancel, [string]$ExpectedBody)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class HtmlTestDialog {
    private delegate bool EnumProc(IntPtr hwnd, IntPtr state);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int left, top, right, bottom; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string cls, string title);

    [DllImport("user32.dll")]
    private static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr state);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);

    public static IntPtr Button(IntPtr dialog, string text) {
        IntPtr result = IntPtr.Zero;
        EnumChildWindows(dialog, (child, _) => {
            var value = new StringBuilder(256);
            GetWindowText(child, value, value.Capacity);
            if (value.ToString() != text) return true;
            result = child;
            return false;
        }, IntPtr.Zero);
        return result;
    }

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr w, string value,
        uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll")]
    public static extern IntPtr GetDlgItem(IntPtr hwnd, int id);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);

    public static IntPtr FileNameEdit(IntPtr dialog) {
        if (!GetWindowRect(dialog, out var bounds)) return IntPtr.Zero;
        IntPtr edit = IntPtr.Zero;
        var nearestBottom = (bounds.top + bounds.bottom) / 2;
        EnumChildWindows(dialog, (hwnd, _) => {
            var name = new StringBuilder(64);
            GetClassName(hwnd, name, name.Capacity);
            if (name.ToString() == "Edit" && IsWindowVisible(hwnd)
                && GetWindowRect(hwnd, out var rect) && rect.top > nearestBottom) {
                edit = hwnd;
                nearestBottom = rect.top;
            }
            return true;
        }, IntPtr.Zero);
        return edit;
    }
}
'@

$handle = [IntPtr]::Zero
if ($Confirm -or $Choice -or $Cancel) {
    if ($Title -notin @('作品の公開範囲を確認', '作品の保存先を選択', '選択した保存世代を消去', '生成物を新しいファイルに保存')) { throw "未対応の試験確認画面です" }
    $button = [IntPtr]::Zero
    $id = if ($Cancel) { 2 } else { 1 }
    for ($attempt = 0; $attempt -lt 75; $attempt++) {
        $handle = [HtmlTestDialog]::FindWindow('#32770', $Title)
        if ($handle -ne [IntPtr]::Zero) {
            $button = if ($Choice) { [HtmlTestDialog]::Button($handle, $Choice) } else { [HtmlTestDialog]::GetDlgItem($handle, $id) }
            if (-not $Choice -or $button -ne [IntPtr]::Zero) { break }
        }
        if ($button -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 100 }
    }
    if ($handle -eq [IntPtr]::Zero -or ($Choice -and $button -eq [IntPtr]::Zero)) { throw "試験用の確認画面が見つかりません" }
    if ($ExpectedBody) {
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
        $element = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
        $nodes = $element.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $body = ($nodes | ForEach-Object { $_.Current.Name }) -join "`n"
        if (-not $body.Contains($ExpectedBody) -or -not $body.Contains('作成日時')) { throw "確認画面の世代が違います。$body" }
    }
    $sent = if ($Choice) { [HtmlTestDialog]::PostMessage($button, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) } else { [HtmlTestDialog]::PostMessage($handle, 0x0111, [IntPtr]$id, $button) }
    if (-not $sent) {
        throw "試験用の許可ボタンを操作できません"
    }
    return
}
$edit = [IntPtr]::Zero
for ($attempt = 0; $attempt -lt 75 -and $edit -eq [IntPtr]::Zero; $attempt++) {
    $handle = [HtmlTestDialog]::FindWindow('#32770', $Title)
    if ($handle -ne [IntPtr]::Zero) { $edit = [HtmlTestDialog]::FileNameEdit($handle) }
    if ($edit -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 100 }
}
if ($edit -eq [IntPtr]::Zero) { throw "試験用の選択ダイアログのファイル名欄が見つかりません" }

$result = [IntPtr]::Zero
$sent = [HtmlTestDialog]::SendMessageTimeout($edit, 0x000C, [IntPtr]::Zero, $Fixture, 0x0002, 3000, [ref]$result)
if ($sent -eq [IntPtr]::Zero -or $result -eq [IntPtr]::Zero) {
    throw "試験用ファイル名欄に入力できません"
}
$button = [HtmlTestDialog]::GetDlgItem($handle, 1)
if (-not [HtmlTestDialog]::PostMessage($handle, 0x0111, [IntPtr]1, $button)) {
    throw "試験用の確定ボタンを操作できません"
}
