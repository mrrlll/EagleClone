param([string]$Out)
$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false
$excel.DisplayAlerts = $false
try {
  $book = $excel.Workbooks.Add()
  $s1 = $book.Worksheets.Item(1)
  $s1.Name = "売上"
  $s1.Range("A1").Value2 = "商品"; $s1.Range("B1").Value2 = "単価"; $s1.Range("C1").Value2 = "数量"; $s1.Range("D1").Value2 = "小計"
  $items = @(@("りんご", 120, 3), @("みかん", 80, 10), @("ぶどう", 450, 2), @("もも", 300, 4))
  for ($i = 0; $i -lt $items.Count; $i++) {
    $r = $i + 2
    $s1.Range("A$r").Value2 = $items[$i][0]
    $s1.Range("B$r").Formula = "$($items[$i][1])"
    $s1.Range("C$r").Formula = "$($items[$i][2])"
    $s1.Range("D$r").Formula = "=B$r*C$r"
  }
  $s1.Range("A1:D1").Font.Bold = $true
  $s1.Range("A1:D1").Interior.Color = 15773696
  $s1.Range("B2:B5").NumberFormat = "#,##0"
  $s1.Range("F1:G1").Merge()
  $s1.Range("F1").Value2 = "結合セル"
  $s2 = $book.Worksheets.Add([Type]::Missing, $s1)
  $s2.Name = "集計"
  $formulas = [ordered]@{
    "A1" = "=SUM(売上!D2:D5)"
    "A2" = "=IF(A1>2000,""多い"",""少ない"")"
    "A3" = "=VLOOKUP(""ぶどう"",売上!A2:D5,4,FALSE)"
    "A4" = "=XLOOKUP(""もも"",売上!A2:A5,売上!B2:B5)"
    "A5" = "=AVERAGE(売上!B2:B5)"
    "A6" = "=COUNTIF(売上!C2:C5,"">3"")"
    "A7" = "=SUMIFS(売上!D2:D5,売上!C2:C5,"">=3"")"
    "A8" = "=DATE(2026,11,12)"
    "A9" = "=TEXT(A8,""yyyy/mm/dd"")"
    "A10" = "=EOMONTH(A8,1)"
    "A11" = "=ROUND(A5/7,2)"
    "A12" = "=TEXTJOIN(""、"",TRUE,売上!A2:A5)"
    "A13" = "=INDEX(売上!A2:A5,MATCH(MAX(売上!D2:D5),売上!D2:D5,0))"
    "A14" = "=LEN(""日本語テキスト"")"
    "A15" = "=IFERROR(1/0,""エラー"")"
    "A16" = "=NETWORKDAYS(DATE(2026,11,1),DATE(2026,11,30))"
    "A17" = "=SUMPRODUCT(売上!B2:B5,売上!C2:C5)"
    "A18" = "=LEFT(売上!A3,2)&""です"""
  }
  foreach ($k in $formulas.Keys) { $s2.Range($k).Formula2 = $formulas[$k] }
  $s2.Range("A8").NumberFormat = "yyyy/mm/dd"
  $s2.Range("A10").NumberFormat = "yyyy/mm/dd"
  $s2.Range("C1").Formula2 = "=SORT(売上!B2:B5,1,-1)"
  $s2.Range("D1").Formula2 = "=UNIQUE({1;2;2;3})"
  $book.SaveAs($Out, 51)
  $vals = foreach ($k in $formulas.Keys) { "$k`t$($s2.Range($k).Text)" }
  $vals += "C1:C4`t" + (($s2.Range("C1:C4").Value2 | ForEach-Object { $_ }) -join ",")
  $vals += "D1:D3`t" + (($s2.Range("D1:D3").Value2 | ForEach-Object { $_ }) -join ",")
  $vals -join "`n"
  $book.Close($false)
} finally {
  $excel.Quit()
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null
}
