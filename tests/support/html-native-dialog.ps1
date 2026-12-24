param([Parameter(Mandatory)][string]$Title, [Parameter(Mandatory)][string]$Fixture)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class HtmlTestDialog {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string cls, string title);
}
'@
$handle = [IntPtr]::Zero
for ($attempt = 0; $attempt -lt 75 -and $handle -eq [IntPtr]::Zero; $attempt++) {
    $handle = [HtmlTestDialog]::FindWindow('#32770', $Title)
    if ($handle -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 100 }
}
if ($handle -eq [IntPtr]::Zero) { throw "試験用の選択ダイアログが見つかりません" }
$dialog = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
function Get-Control([string]$id) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $id)
    $dialog.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}
Start-Sleep -Milliseconds 350
$fileBox = Get-Control '1148'
if ($null -ne $fileBox -and $fileBox.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    $fileBox = $fileBox.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}
if ($null -eq $fileBox) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    $rect = $dialog.Current.BoundingRectangle
    $elements = $dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
    $fileBox = $elements | Where-Object {
        $_.Current.IsEnabled -and $_.Current.BoundingRectangle.Top -gt ($rect.Top + $rect.Height / 2)
    } | Select-Object -First 1
}
if ($null -eq $fileBox) { throw "試験用ファイル名欄が見つかりません" }
$filename = $fileBox.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
$filename.SetValue($Fixture)
$submit = Get-Control '1'
if ($null -eq $submit) { throw "試験用の確定ボタンが見つかりません" }
$submit.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
