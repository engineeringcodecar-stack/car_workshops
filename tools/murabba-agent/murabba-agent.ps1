<#
  برنامج سحب المربع — يقرأ قاعدة المربع على هذي الحاسبة (قراءة بس) ويرفع كل الجداول لموقع هندسة السيارات.
  - يشتغل كل دقيقتين من Task Scheduler (install-task.ps1). إذا دورة قديمة بعدها شغالة، الجديدة تطلع.
  - الجداول اللي بيها RowVersion: يرفع بس اللي تغيّر من آخر مرة (الموقع يحفظ آخر رقم).
  - الجداول بدون RowVersion: يقارن بصمة كل صف ويرفع بس المتغير (كل fullScanMinutes دقيقة).
  - الصفوف اللي تنحذف من المربع تنعلّم بالموقع (ما تنمسح).
  - ما يكتب أي شي بقاعدة المربع: كل الاستعلامات SELECT.
  الإعدادات: config.json بنفس المجلد (انسخ config.example.json). اليوزر والباسورد يكتبهن المالك بنفسه.
  PowerShell 5.1 وSQL Server 2008 R2 وأحدث.
#>
$ErrorActionPreference = 'Stop'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$StateDir = Join-Path $Here 'state'
$LogDir = Join-Path $Here 'logs'
New-Item -ItemType Directory -Force -Path $StateDir, $LogDir | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Log([string]$msg) {
    $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $msg
    Add-Content -Path (Join-Path $LogDir ('agent-' + (Get-Date -Format 'yyyyMMdd') + '.log')) -Value $line -Encoding UTF8
}

# ---- قفل: دورة وحدة بنفس الوقت ----
$lockPath = Join-Path $StateDir 'run.lock'
try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') } catch { exit 0 }

$cfg = Get-Content (Join-Path $Here 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$batchSize = if ($cfg.batchSize) { [int]$cfg.batchSize } else { 500 }
$fullScanMinutes = if ($cfg.fullScanMinutes) { [int]$cfg.fullScanMinutes } else { 10 }
$goneCheckMinutes = if ($cfg.goneCheckMinutes) { [int]$cfg.goneCheckMinutes } else { 60 }
$smallRows = if ($cfg.smallTableRows) { [long]$cfg.smallTableRows } else { 20000 }   # جدول بدون RowVersion وأصغر من هذا: يتفحص كل دورة
$exclude = @(); if ($cfg.excludeTables) { $exclude = @($cfg.excludeTables) }

# ---- JSON سريع (ConvertTo-Json بطيء على آلاف الصفوف) ----
$inv = [Globalization.CultureInfo]::InvariantCulture
function JStr([string]$s) {
    $sb = New-Object Text.StringBuilder ($s.Length + 2)
    [void]$sb.Append('"')
    foreach ($ch in $s.ToCharArray()) {
        switch ($ch) {
            '"' { [void]$sb.Append('\"') }
            '\' { [void]$sb.Append('\\') }
            "`n" { [void]$sb.Append('\n') }
            "`r" { [void]$sb.Append('\r') }
            "`t" { [void]$sb.Append('\t') }
            default { if ([int]$ch -lt 32) { [void]$sb.Append(('\u{0:x4}' -f [int]$ch)) } else { [void]$sb.Append($ch) } }
        }
    }
    [void]$sb.Append('"')
    $sb.ToString()
}
function JVal($v) {
    if ($null -eq $v -or $v -is [DBNull]) { return 'null' }
    if ($v -is [bool]) { if ($v) { return 'true' } else { return 'false' } }
    if ($v -is [DateTime]) { return '"' + $v.ToString('yyyy-MM-ddTHH:mm:ss.fff', $inv) + '"' }
    if ($v -is [DateTimeOffset]) { return '"' + $v.ToString('o', $inv) + '"' }
    if ($v -is [decimal] -or $v -is [double] -or $v -is [single]) {
        if ($v -is [double] -and ([double]::IsNaN($v) -or [double]::IsInfinity($v))) { return 'null' }
        return ([decimal]$v).ToString($inv)
    }
    if ($v -is [int] -or $v -is [long] -or $v -is [int16] -or $v -is [byte]) { return $v.ToString($inv) }
    if ($v -is [Guid] -or $v -is [TimeSpan]) { return JStr($v.ToString()) }
    if ($v -is [byte[]]) { return 'null' }
    return JStr([string]$v)
}

$sha = [Security.Cryptography.SHA1]::Create()
function Hash([string]$s) { [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($s))).Replace('-', '') }

# ---- الموقع ----
function Rpc([string]$fn, [string]$jsonBody) {
    $uri = $cfg.supabaseUrl.TrimEnd('/') + '/rest/v1/rpc/' + $fn
    $headers = @{ apikey = $cfg.anonKey; Authorization = 'Bearer ' + $cfg.anonKey }
    $bytes = [Text.Encoding]::UTF8.GetBytes($jsonBody)
    for ($try = 1; $try -le 3; $try++) {
        try {
            return Invoke-RestMethod -Method Post -Uri $uri -Headers $headers -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 120
        } catch {
            if ($try -eq 3) { throw }
            Start-Sleep -Seconds (5 * $try)
        }
    }
}
$tok = JStr(([string]$cfg.token).Trim())   # فراغ أو سطر زايد وكت اللصق يخلي الرمز غلط

function Send-Rows([string]$db, [string]$tbl, [Collections.Generic.List[string]]$rows) {
    for ($i = 0; $i -lt $rows.Count; $i += $batchSize) {
        $n = [Math]::Min($batchSize, $rows.Count - $i)
        $chunk = $rows.GetRange($i, $n) -join ','
        $body = '{"p_token":' + $tok + ',"p_db":' + (JStr $db) + ',"p_tbl":' + (JStr $tbl) + ',"p_rows":[' + $chunk + ']}'
        [void](Rpc 'murabba_ingest' $body)
    }
}
function Send-Gone([string]$db, [string]$tbl, [string[]]$keys) {
    for ($i = 0; $i -lt $keys.Count; $i += 4000) {
        $part = $keys[$i..([Math]::Min($i + 3999, $keys.Count - 1))] | ForEach-Object { JStr $_ }
        $body = '{"p_token":' + $tok + ',"p_db":' + (JStr $db) + ',"p_tbl":' + (JStr $tbl) + ',"p_keys":[' + ($part -join ',') + ']}'
        [void](Rpc 'murabba_gone' $body)
    }
}

# ---- حالة محلية ----
function Load-State([string]$name) {
    $p = Join-Path $StateDir $name
    $h = @{}
    if (Test-Path $p) {
        foreach ($line in [IO.File]::ReadAllLines($p, [Text.Encoding]::UTF8)) {
            $t = $line.IndexOf("`t"); if ($t -gt 0) { $h[$line.Substring(0, $t)] = $line.Substring($t + 1) }
        }
    }
    $h
}
function Save-State([string]$name, [hashtable]$h) {
    $lines = New-Object Collections.Generic.List[string]
    foreach ($k in $h.Keys) { $lines.Add($k + "`t" + $h[$k]) }
    [IO.File]::WriteAllLines((Join-Path $StateDir $name), $lines, (New-Object Text.UTF8Encoding $false))
}
$times = Load-State 'times.txt'   # آخر فحص كامل لكل جدول
function Due([string]$key, [int]$minutes) {
    if (-not $times.ContainsKey($key)) { return $true }
    return ((Get-Date) - [DateTime]::Parse($times[$key], $inv)).TotalMinutes -ge $minutes
}
function Mark([string]$key) { $times[$key] = (Get-Date).ToString('s', $inv) }

# ---- SQL ----
function Open-Db([string]$db) {
    $cs = 'Server=' + $cfg.server + ';Database=' + $db + ';User ID=' + $cfg.user + ';Password=' + $cfg.password +
          ';Connect Timeout=20;Application Name=MurabbaAgent'
    $c = New-Object Data.SqlClient.SqlConnection $cs
    $c.Open(); $c
}
function Query($conn, [string]$sql, [hashtable]$params = @{}) {
    $cmd = $conn.CreateCommand(); $cmd.CommandText = $sql; $cmd.CommandTimeout = 300
    foreach ($k in $params.Keys) { [void]$cmd.Parameters.AddWithValue($k, $params[$k]) }
    ,$cmd.ExecuteReader()   # الفارزة: PowerShell لا يفكّك الـ reader لصفوف
}

$counts = New-Object Text.StringBuilder
$errors = New-Object Collections.Generic.List[string]
$started = Get-Date

foreach ($db in @($cfg.databases)) {
    try {
        $conn = Open-Db $db
        # الجداول، أعمدتها، المفتاح، وRowVersion
        $meta = @{}
        $r = Query $conn @"
SELECT s.name, t.name, c.name, ty.name, c.column_id, t.object_id,
       CASE WHEN EXISTS (SELECT 1 FROM sys.index_columns ic JOIN sys.indexes i ON i.object_id = ic.object_id AND i.index_id = ic.index_id
                         WHERE i.is_primary_key = 1 AND ic.object_id = c.object_id AND ic.column_id = c.column_id) THEN 1 ELSE 0 END,
       (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1))
FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
JOIN sys.columns c ON c.object_id = t.object_id JOIN sys.types ty ON ty.user_type_id = c.user_type_id
WHERE t.is_ms_shipped = 0 ORDER BY s.name, t.name, c.column_id
"@
        while ($r.Read()) {
            $schema = $r.GetString(0); $tn = $r.GetString(1)
            $name = if ($schema -eq 'dbo') { $tn } else { $schema + '.' + $tn }
            if ($exclude -contains $name -or $exclude -contains ($db + '.' + $name)) { continue }
            if (-not $meta.ContainsKey($name)) {
                $meta[$name] = @{ schema = $schema; table = $tn; cols = New-Object Collections.Generic.List[object]; pk = New-Object Collections.Generic.List[string]; rv = $null; rows = [long]$r.GetValue(7) }
            }
            $col = $r.GetString(2); $type = $r.GetString(3)
            if ($type -eq 'timestamp' -or $type -eq 'rowversion') { $meta[$name].rv = $col; continue }
            if (@('image', 'varbinary', 'binary', 'geography', 'geometry', 'hierarchyid', 'sql_variant', 'xml') -contains $type) { continue }
            if ($col -match '(?i)pass(word)?|pwd|secret|token') { continue }   # باسوردات المربع ما تنسحب أبداً
            $meta[$name].cols.Add(@{ name = $col; type = $type })
            if ($r.GetInt32(6) -eq 1) { $meta[$name].pk.Add($col) }
        }
        $r.Close()

        # فهرس الجداول للموقع (يرجّع آخر RowVersion لكل جدول)
        $tl = New-Object Collections.Generic.List[string]
        foreach ($name in $meta.Keys) {
            $m = $meta[$name]
            $colsJson = ($m.cols | ForEach-Object { (JStr $_.name) + ':' + (JStr $_.type) }) -join ','
            $pkJson = ($m.pk | ForEach-Object { JStr $_ }) -join ','
            $tl.Add('{"db":' + (JStr $db) + ',"tbl":' + (JStr $name) + ',"columns":{' + $colsJson + '},"pk_cols":[' + $pkJson + '],"has_rv":' +
                    $(if ($m.rv) { 'true' } else { 'false' }) + ',"source_rows":' + $m.rows + '}')
        }
        $lastRv = Rpc 'murabba_catalog' ('{"p_token":' + $tok + ',"p_tables":[' + ($tl -join ',') + ']}')

        foreach ($name in ($meta.Keys | Sort-Object)) {
            $m = $meta[$name]
            if ($m.cols.Count -eq 0) { continue }
            try {
                $from = '[' + $m.schema + '].[' + $m.table + ']'
                $select = ($m.cols | ForEach-Object { '[' + $_.name + ']' }) -join ','
                $stateKey = $db + '.' + $name
                $sent = 0; $gone = 0
                $rows = New-Object Collections.Generic.List[string]

                if ($m.rv) {
                    $last = 0
                    $prop = $lastRv.PSObject.Properties[$stateKey]
                    if ($prop -and $prop.Value) { $last = [long]$prop.Value }
                    $rr = Query $conn ("SELECT " + $select + ", CAST([" + $m.rv + "] AS bigint) AS __rv FROM " + $from +
                                       " WITH (NOLOCK) WHERE CAST([" + $m.rv + "] AS bigint) > @last ORDER BY CAST([" + $m.rv + "] AS bigint)") @{ '@last' = $last }
                    $nc = $m.cols.Count
                    while ($rr.Read()) {
                        $parts = New-Object Collections.Generic.List[string]
                        $keyParts = New-Object Collections.Generic.List[string]
                        for ($i = 0; $i -lt $nc; $i++) {
                            $v = $rr.GetValue($i)
                            $parts.Add((JStr $m.cols[$i].name) + ':' + (JVal $v))
                            if ($m.pk.Contains($m.cols[$i].name)) { $keyParts.Add([string]$v) }
                        }
                        $d = '{' + ($parts -join ',') + '}'
                        $k = if ($keyParts.Count) { $keyParts -join '|' } else { Hash $d }
                        $rows.Add('{"k":' + (JStr $k) + ',"rv":' + $rr.GetInt64($nc) + ',"d":' + $d + '}')
                        if ($rows.Count -ge 5000) { Send-Rows $db $name $rows; $sent += $rows.Count; $rows.Clear() }
                    }
                    $rr.Close()
                    if ($rows.Count) { Send-Rows $db $name $rows; $sent += $rows.Count; $rows.Clear() }

                    # الحذف الفعلي من المربع: نقارن المفاتيح كل goneCheckMinutes
                    if ($m.pk.Count -gt 0 -and (Due ('gone:' + $stateKey) $goneCheckMinutes)) {
                        $keysFile = 'keys_' + ($stateKey -replace '[^\w\.]', '_') + '.txt'
                        $old = Load-State $keysFile
                        $now = @{}
                        $kr = Query $conn ("SELECT " + (($m.pk | ForEach-Object { '[' + $_ + ']' }) -join ',') + " FROM " + $from + " WITH (NOLOCK)")
                        while ($kr.Read()) {
                            $kp = for ($i = 0; $i -lt $m.pk.Count; $i++) { [string]$kr.GetValue($i) }
                            $now[(@($kp) -join '|')] = '1'
                        }
                        $kr.Close()
                        if ($old.Count -gt 0) {
                            $lost = @($old.Keys | Where-Object { -not $now.ContainsKey($_) })
                            if ($lost.Count) { Send-Gone $db $name $lost; $gone = $lost.Count }
                        }
                        Save-State $keysFile $now
                        Mark ('gone:' + $stateKey)
                    }
                } elseif ($m.rows -le $smallRows -or (Due ('full:' + $stateKey) $fullScanMinutes)) {
                    # بدون RowVersion: بصمة لكل صف
                    $hashFile = 'hash_' + ($stateKey -replace '[^\w\.]', '_') + '.txt'
                    $old = Load-State $hashFile
                    $now = @{}
                    $rr = Query $conn ("SELECT " + $select + " FROM " + $from + " WITH (NOLOCK)")
                    $nc = $m.cols.Count
                    while ($rr.Read()) {
                        $parts = New-Object Collections.Generic.List[string]
                        $keyParts = New-Object Collections.Generic.List[string]
                        for ($i = 0; $i -lt $nc; $i++) {
                            $v = $rr.GetValue($i)
                            $parts.Add((JStr $m.cols[$i].name) + ':' + (JVal $v))
                            if ($m.pk.Contains($m.cols[$i].name)) { $keyParts.Add([string]$v) }
                        }
                        $d = '{' + ($parts -join ',') + '}'
                        $h = Hash $d
                        $k = if ($keyParts.Count) { $keyParts -join '|' } else { $h }
                        if ($now.ContainsKey($k)) { continue }   # صف مكرر حرفياً بجدول بدون مفتاح
                        $now[$k] = $h
                        if ($old[$k] -ne $h) {
                            $rows.Add('{"k":' + (JStr $k) + ',"rv":null,"d":' + $d + '}')
                            if ($rows.Count -ge 5000) { Send-Rows $db $name $rows; $sent += $rows.Count; $rows.Clear() }
                        }
                    }
                    $rr.Close()
                    if ($rows.Count) { Send-Rows $db $name $rows; $sent += $rows.Count; $rows.Clear() }
                    $lost = @($old.Keys | Where-Object { -not $now.ContainsKey($_) })
                    if ($lost.Count) { Send-Gone $db $name $lost; $gone = $lost.Count }
                    Save-State $hashFile $now
                    Mark ('full:' + $stateKey)
                }
                if ($sent -or $gone) {
                    if ($counts.Length) { [void]$counts.Append(',') }
                    [void]$counts.Append((JStr $stateKey) + ':{"sent":' + $sent + ',"gone":' + $gone + '}')
                    Log ($stateKey + ' sent=' + $sent + ' gone=' + $gone)
                }
            } catch {
                $errors.Add($db + '.' + $name + ': ' + $_.Exception.Message)
                Log ('ERROR ' + $db + '.' + $name + ': ' + $_.Exception.Message)
            }
        }
        $conn.Close()
    } catch {
        $errors.Add($db + ': ' + $_.Exception.Message)
        Log ('ERROR ' + $db + ': ' + $_.Exception.Message)
    }
}

Save-State 'times.txt' $times
$secs = [int]((Get-Date) - $started).TotalSeconds
$err = if ($errors.Count) { JStr(($errors | Select-Object -First 5) -join ' | ') } else { 'null' }
try {
    [void](Rpc 'murabba_status' ('{"p_token":' + $tok + ',"p_counts":{"seconds":' + $secs + ',"changed":{' + $counts.ToString() + '}},"p_error":' + $err + '}'))
} catch { Log ('ERROR status: ' + $_.Exception.Message) }
$lock.Close()
