param(
    [Parameter(Mandatory)][string] $InputJson,
    [Parameter(Mandatory)][string] $Template,
    [Parameter(Mandatory)][string] $OutputDir,
    [switch] $WorkbookOnly
)

$ErrorActionPreference = 'Stop'

function Get-TextCellValue([string] $Value) {
    if ($Value -match '^[=+\-@'']') {
        return "'" + $Value
    }
    return $Value
}

function Set-ScoringReport($Sheet, [int] $TableCount, [int] $BoardCount, [bool] $IsMp, [double] $Threshold) {
    $Sheet.Name = if ($IsMp) { '逐副MP' } else { '自适应Datum' }
    $Sheet.Range('A1').Value2 = if ($IsMp) { '逐副 MP 成绩单' } else { '自适应 Datum 成绩单' }
    $Sheet.Range('A2').Value2 = if ($IsMp) { '各桌逐副成绩为南北 MP。胜一桌得 2 分，平一桌得 1 分。' }
        else { '同一副有效结果达 {0} 条时去掉一条最高分和一条最低分，再取平均。' -f $Threshold }
    $Sheet.Range('L1').Value2 = '个人总成绩'
    $Sheet.Range('A3').Value2 = '牌号'
    $Sheet.Range('B3').Value2 = if ($IsMp) { '满分 MP' } else { 'Datum' }
    $matrix = New-Object 'object[,]' $BoardCount,($TableCount + 2)
    for ($board = 0; $board -lt $BoardCount; $board++) {
        $first = 3 + 11 * $board
        $scores = '''统计''!X{0}:X{1}' -f $first, ($first + 7)
        $benchmark = '$B{0}' -f ($board + 4)
        $matrix[$board, 0] = $board + 1
        $matrix[$board, 1] = if ($IsMp) { '=IF(COUNT({0})<2,"",2*(COUNT({0})-1))' -f $scores }
            else { '=IF(COUNT({0})=0,"",ROUND(IF(COUNT({0})>={1},(SUM({0})-MIN({0})-MAX({0}))/(COUNT({0})-2),AVERAGE({0})),-1))' -f $scores, $Threshold }
        for ($table = 0; $table -lt $TableCount; $table++) {
            $score = '''统计''!X{0}' -f ($first + $table)
            $matrix[$board, ($table + 2)] = if ($IsMp) {
                '=IF(OR({0}="",NOT(ISNUMBER({1}))),"",2*SUMPRODUCT(--ISNUMBER({2}),--({2}<{1}))+SUMPRODUCT(--ISNUMBER({2}),--({2}={1}))-1)' -f $benchmark, $score, $scores
            } else {
                '=IF(NOT(ISNUMBER({0})),"",SIGN({0}-{1})*VLOOKUP(ABS({0}-{1}),''IMP表''!$A$1:$D$25,4,TRUE))' -f $score, $benchmark
            }
        }
    }
    $lastTableCol = [char]([int][char]'B' + $TableCount)
    $lastBoardRow = $BoardCount + 3
    $sumRow = $lastBoardRow + 1
    $lastPlayerRow = 4 * $TableCount + 3
    $Sheet.Range(('A4:{0}{1}' -f $lastTableCol, $lastBoardRow)).Formula = $matrix
    $Sheet.Range("B$sumRow").Value2 = if ($IsMp) { '合计 MP' } else { '合计 IMP' }

    $headings = if ($IsMp) { @('桌号', '方向', '姓名', 'MP', 'MP %') }
        else { @('桌号', '方向', '姓名', 'IMP') }
    for ($i = 0; $i -lt $headings.Count; $i++) {
        $Sheet.Cells.Item(3, 12 + $i).Value2 = $headings[$i]
    }
    $seats = @('N', 'S', 'E', 'W')
    $players = New-Object 'object[,]' (4 * $TableCount),$headings.Count
    for ($table = 0; $table -lt $TableCount; $table++) {
        $column = [char]([int][char]'C' + $table)
        $Sheet.Range("${column}3").Value2 = '{0} 桌' -f ($table + 1)
        $entries = '{0}4:{0}{1}' -f $column, $lastBoardRow
        $nsTotal = '{0}{1}' -f $column, $sumRow
        $Sheet.Range($nsTotal).Formula = '=IF(COUNT({0})=0,"",SUM({0}))' -f $entries
        $top = 'SUMPRODUCT(--ISNUMBER({0}),$B$4:$B${1})' -f $entries, $lastBoardRow
        for ($seat = 0; $seat -lt 4; $seat++) {
            $index = 4 * $table + $seat
            $rosterCell = '''队员''!{0}{1}' -f [char]([int][char]'Q' + $seat), (8 + $table)
            $players[$index, 0] = $table + 1
            $players[$index, 1] = $seats[$seat]
            $players[$index, 2] = '=IF({0}="","",{0})' -f $rosterCell
            if ($IsMp) {
                $points = if ($seat -lt 2) { $nsTotal } else { '{0}-{1}' -f $top, $nsTotal }
                $players[$index, 3] = '=IF({0}=0,"",{1})' -f $top, $points
                $players[$index, 4] = '=IF({0}=0,"",O{1}/{0})' -f $top, ($index + 4)
            } else {
                $points = if ($seat -lt 2) { $nsTotal } else { '-' + $nsTotal }
                $players[$index, 3] = '=IF({0}="","",{1})' -f $nsTotal, $points
            }
        }
    }
    $lastPlayerCol = if ($IsMp) { 'P' } else { 'O' }
    $Sheet.Range("L4:${lastPlayerCol}$lastPlayerRow").Formula = $players
    if ($IsMp) { $Sheet.Range("P4:P$lastPlayerRow").NumberFormat = '0.00%' }
    $Sheet.Range('A:J').ColumnWidth = 8
    $Sheet.Range('B:B').ColumnWidth = 11
    $Sheet.Range('K:K').ColumnWidth = 3
    $Sheet.Range('L:P').ColumnWidth = 9
    $Sheet.Range('N:N').ColumnWidth = 19
    $Sheet.Range('A1:P37').Font.Name = '微软雅黑'
    $Sheet.Range('A1:P37').Font.Size = 10
    $Sheet.Range('A1:L1').Font.Bold = $true
    $Sheet.Range('A1:L1').Font.Size = 14
    foreach ($header in @(('A3:{0}3' -f $lastTableCol), ('L3:{0}3' -f $lastPlayerCol))) {
        $Sheet.Range($header).Font.Bold = $true
        $Sheet.Range($header).Interior.Color = [int]0xEDF4E9
    }
}

$inputPath = (Resolve-Path -LiteralPath $InputJson).ProviderPath
$templatePath = (Resolve-Path -LiteralPath $Template).ProviderPath
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDir)
$data = Get-Content -LiteralPath $inputPath -Raw -Encoding UTF8 | ConvertFrom-Json
$tableCount = $data.scores.Count
if ([IO.Path]::GetExtension($templatePath) -ne '.xls') {
    throw 'The native export template must be an Excel 97–2003 .xls file.'
}
if ($tableCount -lt 1 -or $tableCount -gt 8 -or $data.roster.Count -ne $tableCount) {
    throw 'The template accepts one to eight tables and one roster per table.'
}
if ($data.mode -notin @('mean', 'trim')) {
    throw 'The scoring mode must be mean or trim.'
}
$format = if ($null -eq $data.format) { 'imp' } else { [string]$data.format }
$threshold = if ($null -eq $data.trimThreshold) { 3 } else { [double]$data.trimThreshold }
if ($format -notin @('imp', 'mp') -or $threshold -lt 3 -or $threshold -ne [Math]::Truncate($threshold)) {
    throw 'The format must be IMP or MP, and the adaptive threshold must be an integer of at least 3.'
}
$boardCount = $data.scores[0].Count
if ($boardCount -lt 1 -or $boardCount -gt 24) {
    throw 'The template accepts one to 24 boards.'
}
for ($table = 0; $table -lt $tableCount; $table++) {
    if ($data.scores[$table].Count -ne $boardCount -or $data.roster[$table].Count -ne 4) {
        throw "Table $($table + 1) must have four roster slots and $boardCount board slots."
    }
    for ($board = 0; $board -lt $boardCount; $board++) {
        $entry = $data.scores[$table][$board]
        if ($null -eq $entry) { continue }
        if ($entry.Count -ne 6) { throw "Table $($table + 1), board $($board + 1) needs six input fields." }
    }
}
$summaryFile = if ($format -eq 'mp') { 'mp.pdf' } else { 'datum.pdf' }
$filenames = @(if ($WorkbookOnly) { 'scores.xls' } else { 'scores.xls', $summaryFile, 'board-comparison.pdf' })
[void][IO.Directory]::CreateDirectory($outputPath)
foreach ($filename in $filenames) {
    if (Test-Path -LiteralPath (Join-Path $outputPath $filename)) {
        throw "The export target already exists: $filename"
    }
}
$stage = Join-Path $outputPath ('.native-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($stage)
$xls = Join-Path $stage $filenames[0]
$app = $null
$book = $null
$originalAlerts = $null
$published = [System.Collections.Generic.List[string]]::new()
$mutex = [Threading.Mutex]::new($false, 'Local\BridgeScoreNativeExport')
$hasLock = $false
try {
    try {
        $hasLock = $mutex.WaitOne([TimeSpan]::FromSeconds(30))
    } catch [Threading.AbandonedMutexException] {
        $hasLock = $true
    }
    if (-not $hasLock) { throw 'The WPS export engine is busy. Retry the export shortly.' }

    [IO.File]::Copy($templatePath, $xls)
    $app = New-Object -ComObject KET.Application
    $originalAlerts = $app.DisplayAlerts
    $app.DisplayAlerts = $false
    $book = $app.Workbooks.Open($xls, 0, $false)
    if ($book.ReadOnly -or $book.FileFormat -ne 56) {
        throw 'WPS could not open the working copy as an editable Excel 97–2003 workbook.'
    }

    $results = $book.Worksheets.Item('成绩输入')
    $players = $book.Worksheets.Item('队员')
    $teamRoster = $book.Worksheets.Item('参赛队')
    $starts = @(3, 27, 54, 78, 105, 129, 156, 180)

    for ($table = 0; $table -lt $tableCount; $table++) {
        $begin = $starts[$table]
        $matrix = New-Object 'object[,]' 24,6
        for ($board = 0; $board -lt $boardCount; $board++) {
            $entry = $data.scores[$table][$board]
            if ($null -eq $entry) { continue }
            if ($entry[1] -eq 'AP') {
                $matrix[$board, 1] = 'AP'
                continue
            }
            $matrix[$board, 0] = [string]$entry[0]
            $matrix[$board, 1] = [double]$entry[1]
            $matrix[$board, 2] = [string]$entry[2]
            if ($entry[3]) { $matrix[$board, 3] = [string]$entry[3] }
            if ($entry[4]) { $matrix[$board, 4] = Get-TextCellValue ([string]$entry[4]) }
            $matrix[$board, 5] = [double]$entry[5]
        }
        $results.Range(('B{0}:G{1}' -f $begin, ($begin + 23))).Value2 = $matrix
        for ($direction = 0; $direction -lt 4; $direction++) {
            $players.Cells.Item((8 + $table), (17 + $direction)).Value2 =
                Get-TextCellValue ([string]$data.roster[$table][$direction])
        }
    }

    # Consecutive tables share a pairing. The original team roster stores S,N,E,W.
    for ($table = 0; $table -lt $tableCount + ($tableCount % 2); $table++) {
        $oppositeTable = $table -bxor 1
        $row = $table + 2
        if ($table -lt $tableCount) {
            $teamRoster.Cells.Item($row, 3).Value2 = Get-TextCellValue ([string]$data.roster[$table][1])
            $teamRoster.Cells.Item($row, 4).Value2 = Get-TextCellValue ([string]$data.roster[$table][0])
        }
        if ($oppositeTable -lt $tableCount) {
            $teamRoster.Cells.Item($row, 5).Value2 = Get-TextCellValue ([string]$data.roster[$oppositeTable][2])
            $teamRoster.Cells.Item($row, 6).Value2 = Get-TextCellValue ([string]$data.roster[$oppositeTable][3])
        }
    }

    $players.Range('Q2').Value2 = [double]1
    $players.Range('Q3').Value2 = [double]0
    [void]$players.Range('Q4:Q5').ClearContents()
    $scoringSheet = $null
    if ($data.mode -eq 'trim') {
        $scoringSheet = $book.Worksheets.Add($book.Worksheets.Item(1))
        Set-ScoringReport $scoringSheet $tableCount $boardCount $false $threshold
    }
    if ($format -eq 'mp') {
        $scoringSheet = $book.Worksheets.Add($book.Worksheets.Item(1))
        Set-ScoringReport $scoringSheet $tableCount $boardCount $true $threshold
    }
    if ($WorkbookOnly -and $null -ne $scoringSheet) {
        $book.Worksheets.Item('Datum').Visible = 0
        $book.Worksheets.Item('统计').Visible = 0
    }
    if ($data.title) {
        # The template's title formula appends 训练赛 to the editable prefix.
        $prefix = ([string]$data.title) -replace '训练赛$', ''
        $players.Range('C13').Value2 = Get-TextCellValue $prefix
    }

    [void]$app.CalculateFull()
    $comparisonLastRow = $boardCount * 11 - 1
    $summary = if ($null -ne $scoringSheet) { @{ Name = $scoringSheet.Name; Area = '$A$1:$P$37'; File = $summaryFile } }
        else { @{ Name = 'Datum'; Area = '$A$1:$U$36'; File = $summaryFile } }
    $reports = if ($WorkbookOnly) { @() } else { @(
        $summary,
        @{ Name = '统计'; Area = '$A$1:$U$' + $comparisonLastRow; File = 'board-comparison.pdf' }
    ) }
    foreach ($report in $reports) {
        $sheet = $book.Worksheets.Item($report.Name)
        [void]$sheet.Activate()
        $sheet.PageSetup.PaperSize = 9
        $sheet.PageSetup.Orientation = 2
        $sheet.PageSetup.PrintArea = $report.Area
        $sheet.PageSetup.Zoom = 79
        if ($report.Name -eq '统计') {
            for ($pageRow = 34; $pageRow -le $comparisonLastRow; $pageRow += 33) {
                [void]$sheet.HPageBreaks.Add($sheet.Range("A$pageRow"))
            }
        }
        [void]$sheet.ExportAsFixedFormat(0, (Join-Path $stage $report.File), 0, $true, $false)
    }
    if ($null -ne $scoringSheet) {
        [void]$scoringSheet.Activate()
        [void]$scoringSheet.Range('A1').Select()
    } else {
        [void]$results.Activate()
        [void]$results.Range('B3').Select()
    }
    [void]$book.Save()
    [void]$book.Close($false)
    $book = $null

    foreach ($filename in $filenames) {
        $source = Join-Path $stage $filename
        if ((Get-Item -LiteralPath $source).Length -eq 0) {
            throw "WPS produced an empty $filename."
        }
    }
    foreach ($filename in $filenames) {
        $target = Join-Path $outputPath $filename
        [IO.File]::Move((Join-Path $stage $filename), $target)
        $published.Add($target)
    }
} catch {
    foreach ($target in $published) {
        [IO.File]::Delete($target)
    }
    throw
} finally {
    try {
        if ($null -ne $book) { [void]$book.Close($false) }
        if ($null -ne $app) {
            if ($null -ne $originalAlerts) { $app.DisplayAlerts = $originalAlerts }
            if ($app.Workbooks.Count -eq 0) { [void]$app.Quit() }
        }
    } finally {
        if ($hasLock) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
        foreach ($filename in $filenames) {
            [IO.File]::Delete((Join-Path $stage $filename))
        }
        if ([IO.Directory]::GetFileSystemEntries($stage).Count -eq 0) {
            [IO.Directory]::Delete($stage)
        }
    }
}

Write-Output ($filenames -join ', ')
