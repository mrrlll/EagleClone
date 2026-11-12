# Makes frozen-panes.xlsx: 60 rows x 30 columns with the first row and the
# first column frozen, for the sheet view's frozen-pane tests.
param([string]$Out)
$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false
$excel.DisplayAlerts = $false
try {
  $book = $excel.Workbooks.Add()
  $sheet = $book.Worksheets.Item(1)
  $sheet.Name = "固定"
  $values = New-Object 'object[,]' 60, 30
  for ($r = 0; $r -lt 60; $r++) {
    for ($c = 0; $c -lt 30; $c++) {
      $values[$r, $c] = if ($r -eq 0) { "列$($c + 1)" } elseif ($c -eq 0) { "行$($r + 1)" } else { $r * 100 + $c }
    }
  }
  $sheet.Range("A1").Resize(60, 30).Value2 = $values
  $sheet.Activate()
  $window = $book.Windows.Item(1)
  $window.SplitRow = 1
  $window.SplitColumn = 1
  $window.FreezePanes = $true
  $book.SaveAs($Out, 51)
  $book.Close($false)
} finally {
  $excel.Quit()
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null
}
