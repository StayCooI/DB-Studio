param(
    [string]$AppDir = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Resolve-DbStudioUserDataHome {
    if ($env:DBSTUDIO_DATA_HOME -and $env:DBSTUDIO_DATA_HOME.Trim()) {
        return [IO.Path]::GetFullPath($env:DBSTUDIO_DATA_HOME.Trim())
    }
    $localAppData = $env:LOCALAPPDATA
    if (-not $localAppData) {
        $localAppData = Join-Path $env:USERPROFILE 'AppData\Local'
    }
    $folder = if ($env:DBSTUDIO_PREVIEW -eq '1') { 'DB Studio Preview' } else { 'DB Studio' }
    return (Join-Path $localAppData $folder)
}

function Format-SanitizedDiagText([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text)) { return '' }
    $s = $Text -replace '\r?\n', ' '
    $s = [regex]::Replace($s, '(https?://)([^/\s@]+)@', '$1***@')
    $s = [regex]::Replace($s, '(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*', 'Bearer ***')
    $s = [regex]::Replace($s, '(?i)\b([A-Za-z0-9_]*(?:token|secret|password|_authToken))\s*=\s*([^\s;&"''`]+)', '$1=***')
    $s = $s.Trim()
    if ($s.Length -gt 240) {
        return ($s.Substring(0, 237) + '...')
    }
    return $s
}

function Invoke-DbStudioNativeProbe([string]$FilePath, [string]$Arguments, [int]$TimeoutMs = 10000) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = $Arguments
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $psi.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    try {
        [void]$proc.Start()
        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        $exited = $proc.WaitForExit($TimeoutMs)
        if (-not $exited) {
            try {
                if (-not $proc.HasExited) { $proc.Kill() }
            } catch {
                [void]$_.Exception.Message
            }
            try {
                [void]$proc.WaitForExit(1000)
            } catch {
                [void]$_.Exception.Message
            }
            return @{
                ok = $false
                exitCode = $null
                timedOut = $true
                stdout = ''
                stderr = ''
                error = "Timed out after ${TimeoutMs}ms"
            }
        }
        $proc.WaitForExit()
        $stdout = $stdoutTask.GetAwaiter().GetResult()
        $stderr = $stderrTask.GetAwaiter().GetResult()
        $exitCode = $proc.ExitCode
        return @{
            ok = ($exitCode -eq 0)
            exitCode = $exitCode
            timedOut = $false
            stdout = $stdout
            stderr = $stderr
            error = $null
        }
    } catch {
        return @{
            ok = $false
            exitCode = $null
            timedOut = $false
            stdout = ''
            stderr = ''
            error = $_.Exception.Message
        }
    } finally {
        if ($proc) { $proc.Dispose() }
    }
}

function Test-Node24X64([string]$NodeBin, [string]$SourceLabel = 'unknown') {
    if ([string]::IsNullOrWhiteSpace($NodeBin)) {
        return @{ compatible = $false; version = $null; arch = $null; reason = 'empty path'; exitCode = $null; path = $NodeBin; source = $SourceLabel }
    }
    if (-not (Test-Path -LiteralPath $NodeBin -PathType Leaf)) {
        return @{ compatible = $false; version = $null; arch = $null; reason = 'file not found'; exitCode = $null; path = $NodeBin; source = $SourceLabel }
    }

    $probe = Invoke-DbStudioNativeProbe -FilePath $NodeBin -Arguments '-p "JSON.stringify({v:process.versions.node,a:process.arch,p:process.platform})"' -TimeoutMs 10000
    if ($probe.timedOut) {
        return @{ compatible = $false; version = $null; arch = $null; reason = 'probe timed out'; exitCode = $null; path = $NodeBin; source = $SourceLabel }
    }
    if ($probe.error) {
        return @{ compatible = $false; version = $null; arch = $null; reason = "spawn error: $(Format-SanitizedDiagText $probe.error)"; exitCode = $null; path = $NodeBin; source = $SourceLabel }
    }
    if ($probe.exitCode -ne 0) {
        $errDetail = Format-SanitizedDiagText $probe.stderr
        $reason = if ($errDetail) { "exit code $($probe.exitCode): $errDetail" } else { "exit code $($probe.exitCode)" }
        return @{ compatible = $false; version = $null; arch = $null; reason = $reason; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
    }
    if ([string]::IsNullOrWhiteSpace($probe.stdout)) {
        return @{ compatible = $false; version = $null; arch = $null; reason = 'empty stdout'; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
    }

    $lines = @($probe.stdout -split "\r?\n")
    $parsed = $null
    $parseErr = $null
    for ($i = $lines.Count - 1; $i -ge 0; $i--) {
        $line = $lines[$i]
        if ($line -match '^\s*\{.*\}\s*$') {
            try {
                $parsed = $line | ConvertFrom-Json
                break
            } catch {
                $parseErr = $_.Exception.Message
                $parsed = $null
            }
        }
    }

    if (-not $parsed) {
        $reason = if ($parseErr) { "invalid JSON output: $(Format-SanitizedDiagText $parseErr)" } else { 'no JSON payload in stdout' }
        return @{ compatible = $false; version = $null; arch = $null; reason = $reason; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
    }

    $v = if ($parsed.v -is [string]) { $parsed.v } else { '' }
    $a = if ($parsed.a -is [string]) { $parsed.a } else { '' }
    $p = if ($parsed.p -is [string]) { $parsed.p } else { '' }
    if (-not $v -or -not $a -or -not $p) {
        return @{ compatible = $false; version = $null; arch = $null; reason = 'missing version/arch/platform fields'; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
    }
    if ($p -ne 'win32') {
        return @{ compatible = $false; version = $v; arch = $a; reason = "unsupported platform '$p'"; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
    }
    if ($a -ne 'x64') {
        return @{ compatible = $false; version = $v; arch = $a; reason = "unsupported arch '$a' (expected x64)"; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
    }
    if ($v -notmatch '^(\d+)\.(\d+)\.(\d+)') {
        return @{ compatible = $false; version = $v; arch = $a; reason = "unrecognized version format '$v'"; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
    }
    $major = [int]$Matches[1]
    if ($major -ne 24) {
        return @{ compatible = $false; version = $v; arch = $a; reason = "unsupported Node major v$major (expected v24)"; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
    }

    return @{ compatible = $true; version = $v; arch = $a; reason = ''; exitCode = $probe.exitCode; path = $NodeBin; source = $SourceLabel }
}

function Test-Mysql84X64([string]$Basedir, [string]$SourceLabel = 'unknown') {
    if ([string]::IsNullOrWhiteSpace($Basedir)) { return $false }
    $mysqld = Join-Path $Basedir 'bin\mysqld.exe'
    if (-not (Test-Path -LiteralPath $mysqld -PathType Leaf)) { return $false }

    $probe = Invoke-DbStudioNativeProbe -FilePath $mysqld -Arguments '--no-defaults --version' -TimeoutMs 10000
    if ($probe.timedOut) {
        [Console]::Error.WriteLine("[DB Studio Bootstrap] Bo qua MySQL candidate (${SourceLabel}: $mysqld): probe timed out")
        return $false
    }
    if ($probe.error) {
        [Console]::Error.WriteLine("[DB Studio Bootstrap] Bo qua MySQL candidate (${SourceLabel}: $mysqld): spawn error: $(Format-SanitizedDiagText $probe.error)")
        return $false
    }
    if ($probe.exitCode -ne 0) {
        [Console]::Error.WriteLine("[DB Studio Bootstrap] Bo qua MySQL candidate (${SourceLabel}: $mysqld): exit code $($probe.exitCode): $(Format-SanitizedDiagText $probe.stderr)")
        return $false
    }

    $combined = ($probe.stdout + "`n" + $probe.stderr).Trim()
    if (($combined -match '\bVer\s+8\.4\.\d+\b') -and ($combined -match '(?i)\b(Win64|x86_64)\b') -and ($combined -match '\bMySQL Community Server\b')) {
        return $true
    }
    [Console]::Error.WriteLine("[DB Studio Bootstrap] Bo qua MySQL candidate (${SourceLabel}: $mysqld): version/arch mismatch: $(Format-SanitizedDiagText $combined)")
    return $false
}

function Test-IsInteractiveSession {
    foreach ($arg in [Environment]::GetCommandLineArgs()) {
        if ($arg -match '^-[Nn]on[Ii](?:nteractive)?$') {
            return $false
        }
    }
    if ([Console]::IsInputRedirected) {
        return $false
    }
    return [Environment]::UserInteractive
}

function Expand-DbStudioVerifiedZipArchive([string]$ZipPath, [string]$StagingDir) {
    if ([string]::IsNullOrWhiteSpace($ZipPath) -or -not (Test-Path -LiteralPath $ZipPath -PathType Leaf)) {
        throw "Khong tim thay tep ZIP da xac minh: $ZipPath"
    }
    if ([string]::IsNullOrWhiteSpace($StagingDir)) {
        throw 'Thu muc staging giai nen khong hop le.'
    }
    $stagingFull = [IO.Path]::GetFullPath($StagingDir)
    $ownedEmptyStaging = $false
    if (Test-Path -LiteralPath $stagingFull) {
        $stageItem = Get-Item -LiteralPath $stagingFull -Force
        if (($stageItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Thu muc staging khong hop le (reparse point): $stagingFull"
        }
        $existingItems = @(Get-ChildItem -LiteralPath $stagingFull -Force)
        if ($existingItems.Count -gt 0) {
            throw "Thu muc staging phai rong truoc khi giai nen: $stagingFull"
        }
        $ownedEmptyStaging = $true
    } else {
        New-Item -ItemType Directory -Force -Path $stagingFull | Out-Null
        $ownedEmptyStaging = $true
    }

    try {
        $stagingPrefix = $stagingFull.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zipInspect = [IO.Compression.ZipFile]::OpenRead($ZipPath)
        try {
            foreach ($entry in $zipInspect.Entries) {
                $norm = $entry.FullName.Replace('\', '/')
                if ($norm.StartsWith('/') -or ($norm -match '^[A-Za-z]:') -or ($norm -match '(^|/)\.\.(/|$)')) {
                    throw "Archive ZIP chua duong dan khong an toan: $($entry.FullName)"
                }
                if (-not [string]::IsNullOrEmpty($norm) -and $norm -ne '.' -and $norm -ne './') {
                    $destFull = [IO.Path]::GetFullPath([IO.Path]::Combine($stagingFull, $entry.FullName))
                    if (-not $destFull.StartsWith($stagingPrefix, [StringComparison]::OrdinalIgnoreCase)) {
                        throw "Archive ZIP chua duong dan thoat khoi staging: $($entry.FullName)"
                    }
                }
            }
        } finally {
            $zipInspect.Dispose()
        }

        [IO.Compression.ZipFile]::ExtractToDirectory($ZipPath, $stagingFull)
        $topEntries = @(Get-ChildItem -LiteralPath $stagingFull -Force)
        if ($topEntries.Count -eq 1 -and $topEntries[0].PSIsContainer) {
            $inner = $topEntries[0]
            Get-ChildItem -LiteralPath $inner.FullName -Force | Move-Item -Destination $stagingFull -Force
            Remove-Item -LiteralPath $inner.FullName -Force -Recurse
        }
    } catch {
        $primaryErr = $_
        if ($ownedEmptyStaging -and (Test-Path -LiteralPath $stagingFull)) {
            try {
                Remove-Item -LiteralPath $stagingFull -Recurse -Force -ErrorAction SilentlyContinue
            } catch {
                [void]$_.Exception.Message
            }
        }
        throw $primaryErr
    }
}

$manifestPath = if ($env:DBSTUDIO_MANIFEST_OVERRIDE) { $env:DBSTUDIO_MANIFEST_OVERRIDE } else { Join-Path $AppDir 'scripts\runtime-manifest.json' }
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$targetSpec = $manifest.targets.'windows-x64'
$userDataHome = Resolve-DbStudioUserDataHome
$managedNodeDir = Join-Path $userDataHome 'runtime\node'
$managedMysqlDir = Join-Path $userDataHome 'runtime\mysql'
$receiptPath = Join-Path $userDataHome 'runtime\setup-verified.json'

$foundNode = $null
$foundNodeSource = 'none'
$nodeDiagnostics = New-Object System.Collections.Generic.List[string]

if ($env:DBSTUDIO_NODE_BIN) {
    $probeRes = Test-Node24X64 $env:DBSTUDIO_NODE_BIN 'override'
    if ($probeRes.compatible) {
        $foundNode = $env:DBSTUDIO_NODE_BIN
        $foundNodeSource = 'override'
    } else {
        $diagMsg = "[DB Studio Bootstrap] Bo qua Node candidate ($($probeRes.source): $($probeRes.path)): $($probeRes.reason)"
        [Console]::Error.WriteLine($diagMsg)
        [void]$nodeDiagnostics.Add($diagMsg)
    }
}
if (-not $foundNode -and (Test-Path -LiteralPath (Join-Path $managedNodeDir 'current.json') -PathType Leaf)) {
    $managedPtrPath = Join-Path $managedNodeDir 'current.json'
    $ptr = $null
    try {
        $ptr = Get-Content -LiteralPath $managedPtrPath -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        $diagMsg = "[DB Studio Bootstrap] Bo qua Node candidate (managed: $managedPtrPath): invalid current.json: $(Format-SanitizedDiagText $_.Exception.Message)"
        [Console]::Error.WriteLine($diagMsg)
        [void]$nodeDiagnostics.Add($diagMsg)
    }
    if ($ptr -and $ptr.binaryPath) {
        $probeRes = Test-Node24X64 $ptr.binaryPath 'managed'
        if ($probeRes.compatible) {
            $foundNode = $ptr.binaryPath
            $foundNodeSource = 'managed'
        } else {
            $diagMsg = "[DB Studio Bootstrap] Bo qua Node candidate ($($probeRes.source): $($probeRes.path)): $($probeRes.reason)"
            [Console]::Error.WriteLine($diagMsg)
            [void]$nodeDiagnostics.Add($diagMsg)
        }
    }
}
if (-not $foundNode -and $env:DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY -ne '1') {
    $seenNodePaths = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $cmdPaths = @(Get-Command node.exe -All -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
    foreach ($rawPath in $cmdPaths) {
        if ([string]::IsNullOrWhiteSpace($rawPath)) { continue }
        $normPath = $rawPath
        try {
            $normPath = [IO.Path]::GetFullPath($rawPath)
        } catch {
            $normPath = $rawPath
        }
        if (-not $seenNodePaths.Add($normPath)) { continue }
        $probeRes = Test-Node24X64 $normPath 'system'
        if ($probeRes.compatible) {
            $foundNode = $normPath
            $foundNodeSource = 'system'
            break
        } else {
            $diagMsg = "[DB Studio Bootstrap] Bo qua Node candidate ($($probeRes.source): $($probeRes.path)): $($probeRes.reason)"
            [Console]::Error.WriteLine($diagMsg)
            [void]$nodeDiagnostics.Add($diagMsg)
        }
    }
}

$foundMysqlBase = $null
if ($env:MYSQL_BASEDIR -and (Test-Mysql84X64 $env:MYSQL_BASEDIR 'override')) {
    $foundMysqlBase = $env:MYSQL_BASEDIR
}
if (-not $foundMysqlBase -and (Test-Path -LiteralPath (Join-Path $managedMysqlDir 'current.json') -PathType Leaf)) {
    try {
        $mptr = Get-Content -LiteralPath (Join-Path $managedMysqlDir 'current.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($mptr -and $mptr.basedir -and (Test-Mysql84X64 $mptr.basedir 'managed')) {
            $foundMysqlBase = $mptr.basedir
        }
    } catch {
        [Console]::Error.WriteLine("[DB Studio Bootstrap] Bo qua MySQL current.json: $(Format-SanitizedDiagText $_.Exception.Message)")
    }
}
if (-not $foundMysqlBase -and $env:DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY -ne '1' -and $env:DBSTUDIO_DISABLE_SYSTEM_MYSQL_DISCOVERY -ne '1') {
    $prog = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
    if ($prog) {
        $sysBase = Join-Path $prog 'MySQL\MySQL Server 8.4'
        if (Test-Mysql84X64 $sysBase 'system') {
            $foundMysqlBase = $sysBase
        }
    }
}

$bootstrapConfirmed = $false
if (-not $foundNode) {
    $nodeSpec = $targetSpec.node
    Write-Host ""
    Write-Host "=== DB Studio v1.0.0 - Thiet lap lan dau (Windows x64 Zero-Node) ==="
    Write-Host "[Buoc 1] Thu muc ho so: $userDataHome"
    Write-Host "[Buoc 2] Chua co Node.js 24 LTS x64 tuong thich."
    Write-Host "[Buoc 3] Se tai Node.js v$($nodeSpec.version) ($([Math]::Round($nodeSpec.sizeBytes / 1048576, 1)) MB, MIT)"
    Write-Host "         Nguon  : $($nodeSpec.url)"
    Write-Host "         SHA-256: $($nodeSpec.sha256)"
    Write-Host "         Thu muc: $managedNodeDir (KHONG can quyen Administrator)"

    if ($env:DBSTUDIO_SETUP_ACCEPT -eq '0') {
        throw 'Nguoi dung da huy thiet lap (DBSTUDIO_SETUP_ACCEPT=0).'
    } elseif ($env:DBSTUDIO_SETUP_ACCEPT -eq '1') {
        $bootstrapConfirmed = $true
    } elseif (-not (Test-IsInteractiveSession)) {
        throw "[ERR_NONINTERACTIVE_CONSENT_REQUIRED] Thieu Node.js 24 LTS x64 tuong thich ($($nodeDiagnostics.Count) candidate bi tu choi) va PowerShell dang chay o che do khong tuong tac (NonInteractive/stdin dong) khi chua co DBSTUDIO_SETUP_ACCEPT=1. Da dung ma khong tai runtime."
    } else {
        try {
            $ans = Read-Host "`n[Buoc 4] Ban dong y tai va thiet lap DB Studio? [Y/n]"
        } catch {
            $exType = $_.Exception.GetType().FullName
            if (($exType -eq 'System.InvalidOperationException') -or ($exType -eq 'System.Management.Automation.Host.HostException') -or ($_.Exception.Message -match 'NonInteractive|Prompt|Read')) {
                throw "[ERR_NONINTERACTIVE_CONSENT_REQUIRED] Thieu Node.js 24 LTS x64 tuong thich ($($nodeDiagnostics.Count) candidate bi tu choi) va PowerShell dang chay o che do khong tuong tac (NonInteractive/stdin dong) khi chua co DBSTUDIO_SETUP_ACCEPT=1. Da dung ma khong tai runtime."
            }
            throw
        }
        $norm = if ($ans) { $ans.Trim().ToLower() } else { '' }
        if ($norm -and $norm -notin @('y', 'yes', 'c', 'co')) {
            throw 'Da huy thiet lap theo yeu cau nguoi dung.'
        }
        $bootstrapConfirmed = $true
    }

    New-Item -ItemType Directory -Force -Path $userDataHome, $managedNodeDir | Out-Null
    $tmpSetupRoot = Join-Path $userDataHome 'tmp-setup'
    $sessionsRoot = Join-Path $tmpSetupRoot 'sessions'
    New-Item -ItemType Directory -Force -Path $tmpSetupRoot, $sessionsRoot | Out-Null

    $nonce = [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $sessionId = "node-boot-$PID-$nonce"
    $lockId = "ps-$sessionId"
    $tmpSession = Join-Path $sessionsRoot $sessionId
    $stagingDir = Join-Path $managedNodeDir (".staging-" + $nodeSpec.version + "-" + $PID + "-" + $nonce)
    $lockFile = Join-Path $tmpSetupRoot 'setup.lock.json'
    $guardDir = Join-Path $tmpSetupRoot 'setup.lock.json.guard.d'
    $ownerFile = Join-Path $guardDir 'owner.json'
    $lockAcquired = $false

    function Enter-SetupGuard {
        $deadline = [DateTime]::UtcNow.AddSeconds(8)
        while ($true) {
            try {
                New-Item -ItemType Directory -Path $guardDir -ErrorAction Stop | Out-Null
                try {
                    $ownerJson = @{
                        pid = $PID
                        at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                    } | ConvertTo-Json -Compress
                    [IO.File]::WriteAllText($ownerFile, $ownerJson, (New-Object System.Text.UTF8Encoding($false)))
                } catch {
                    # Best-effort guard owner metadata
                }
                return
            } catch {
                if (Test-Path -LiteralPath $guardDir) {
                    $gItem = Get-Item -LiteralPath $guardDir -Force -ErrorAction SilentlyContinue
                    if ($gItem -and ([DateTime]::UtcNow - $gItem.LastWriteTimeUtc).TotalSeconds -gt 15) {
                        $ownerDead = $true
                        if (Test-Path -LiteralPath $ownerFile) {
                            try {
                                $ownerMeta = Get-Content -LiteralPath $ownerFile -Raw -Encoding UTF8 | ConvertFrom-Json
                                if ($ownerMeta -and $ownerMeta.pid) {
                                    $ownerProc = Get-Process -Id ([int]$ownerMeta.pid) -ErrorAction SilentlyContinue
                                    if ($ownerProc) { $ownerDead = $false }
                                }
                            } catch {
                                $ownerDead = $true
                            }
                        }
                        if ($ownerDead) {
                            Remove-Item -LiteralPath $guardDir -Recurse -Force -ErrorAction SilentlyContinue
                            continue
                        }
                    }
                }
                if ([DateTime]::UtcNow -ge $deadline) {
                    throw "Khong the gianh khoa thiet lap DB Studio tai '$userDataHome' (timeout)."
                }
                Start-Sleep -Milliseconds 30
            }
        }
    }

    function Exit-SetupGuard {
        Remove-Item -LiteralPath $guardDir -Recurse -Force -ErrorAction SilentlyContinue
    }

    Enter-SetupGuard
    try {
        if (Test-Path -LiteralPath $lockFile) {
            $item = Get-Item -LiteralPath $lockFile -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Tep khoa thiet lap khong hop le (reparse point)."
            }
            $existing = $null
            try {
                $existing = Get-Content -LiteralPath $lockFile -Raw -Encoding UTF8 | ConvertFrom-Json
            } catch {
                $existing = $null
            }
            if (-not $existing -or -not $existing.pid) {
                if (([DateTime]::UtcNow - $item.LastWriteTimeUtc).TotalSeconds -lt 10) {
                    throw "Mot tien trinh thiet lap DB Studio khac dang khoi tao khoa."
                }
            } else {
                $aliveProc = Get-Process -Id ([int]$existing.pid) -ErrorAction SilentlyContinue
                if ($aliveProc) {
                    throw "Tien trinh setup khac (PID $($existing.pid)) dang cai dat runtime."
                }
                if ($existing.sessionDir) {
                    $resolvedRoot = [IO.Path]::GetFullPath($sessionsRoot)
                    $resolvedOld = [IO.Path]::GetFullPath([string]$existing.sessionDir)
                    if ($resolvedOld.StartsWith($resolvedRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
                        Remove-Item -LiteralPath $resolvedOld -Recurse -Force -ErrorAction SilentlyContinue
                    }
                }
            }
            Remove-Item -LiteralPath $lockFile -Force -ErrorAction SilentlyContinue
        }

        New-Item -ItemType Directory -Force -Path $tmpSession, $stagingDir | Out-Null
        $lockObj = @{
            schemaVersion = 1
            lockId = $lockId
            pid = $PID
            component = 'node'
            sessionId = $sessionId
            sessionDir = $tmpSession
            startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        } | ConvertTo-Json
        $tmpLock = Join-Path $tmpSetupRoot ("setup.lock.json.tmp.$PID.$nonce")
        [IO.File]::WriteAllText($tmpLock, $lockObj, (New-Object System.Text.UTF8Encoding($false)))
        try {
            [IO.File]::Move($tmpLock, $lockFile)
        } catch {
            Remove-Item -LiteralPath $tmpLock -Force -ErrorAction SilentlyContinue
            throw
        }
        $lockAcquired = $true
    } finally {
        Exit-SetupGuard
    }

    $zipPath = Join-Path $tmpSession ($nodeSpec.fileName + '.part')

    try {
        if ($nodeSpec.url -notmatch '^https://(nodejs\.org|downloads\.mysql\.com|dev\.mysql\.com)/') {
            throw "URL tai Node.js khong nam trong danh sach HTTPS chinh thuc: $($nodeSpec.url)"
        }
        Write-Host "[Buoc 5a] Dang tai Node.js v$($nodeSpec.version)..."
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $ProgressPreference = 'SilentlyContinue'
        Invoke-WebRequest -Uri $nodeSpec.url -OutFile $zipPath -UseBasicParsing -TimeoutSec 120
        $gotSize = (Get-Item -LiteralPath $zipPath).Length
        if ($gotSize -ne [long]$nodeSpec.sizeBytes) {
            throw "Kich thuoc tep Node.js khong khop ($gotSize != $($nodeSpec.sizeBytes))."
        }
        $gotHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLower()
        if ($gotHash -ne $nodeSpec.sha256.ToLower()) {
            throw "SHA-256 Node.js khong khop manifest chinh thuc ($gotHash)."
        }

        Write-Host "[Buoc 5b] Xac minh SHA-256 thanh cong. Dang giai nen..."
        Expand-DbStudioVerifiedZipArchive -ZipPath $zipPath -StagingDir $stagingDir
        $stagedBin = Join-Path $stagingDir $nodeSpec.binaryRelativePath
        $stagedProbe = Test-Node24X64 $stagedBin 'staged'
        if (-not $stagedProbe.compatible) {
            throw "Node.js giai nen khong hop le tai $stagedBin ($($stagedProbe.reason))."
        }
        $destDir = Join-Path $managedNodeDir $nodeSpec.version
        if (Test-Path -LiteralPath $destDir) {
            $destDir = Join-Path $managedNodeDir ($nodeSpec.version + "-" + $PID)
        }
        Move-Item -LiteralPath $stagingDir -Destination $destDir -Force
        $foundNode = Join-Path $destDir $nodeSpec.binaryRelativePath
        $foundNodeSource = 'managed'

        $ptrObj = @{
            schemaVersion = 1
            component = 'node'
            version = $nodeSpec.version
            basedir = $destDir
            binaryPath = $foundNode
            sha256 = $gotHash
            installedAt = (Get-Date).ToUniversalTime().ToString('o')
        } | ConvertTo-Json
        [IO.File]::WriteAllText((Join-Path $managedNodeDir 'current.json'), $ptrObj, (New-Object System.Text.UTF8Encoding($false)))
    } finally {
        if ($lockAcquired) {
            try {
                Enter-SetupGuard
                try {
                    if (Test-Path -LiteralPath $lockFile) {
                        $curLock = $null
                        try { $curLock = Get-Content -LiteralPath $lockFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $curLock = $null }
                        if ($curLock -and $curLock.lockId -eq $lockId -and [int]$curLock.pid -eq $PID) {
                            Remove-Item -LiteralPath $lockFile -Force -ErrorAction SilentlyContinue
                        }
                    }
                } finally {
                    try { Exit-SetupGuard } catch { [void]$_.Exception.Message }
                }
            } catch {
                [Console]::Error.WriteLine("[DB Studio Bootstrap] Canh bao cleanup setup.lock: $(Format-SanitizedDiagText $_.Exception.Message)")
            }
        }
        try { if (Test-Path -LiteralPath $tmpSession) { Remove-Item -LiteralPath $tmpSession -Recurse -Force -ErrorAction SilentlyContinue } } catch { [void]$_.Exception.Message }
        try { if (Test-Path -LiteralPath $stagingDir) { Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction SilentlyContinue } } catch { [void]$_.Exception.Message }
        try {
            if (Test-Path -LiteralPath $sessionsRoot) {
                $remaining = Get-ChildItem -LiteralPath $sessionsRoot -Force -ErrorAction SilentlyContinue
                if (-not $remaining) { Remove-Item -LiteralPath $sessionsRoot -Force -ErrorAction SilentlyContinue }
            }
        } catch { [void]$_.Exception.Message }
    }
}

$needsWizard = (-not $foundMysqlBase) -or $bootstrapConfirmed -or ($env:DBSTUDIO_FORCE_SETUP -eq '1')
if ($needsWizard -and -not (Test-Path -LiteralPath (Join-Path $AppDir 'scripts\setup-wizard.mjs') -PathType Leaf)) {
    throw "Khong tim thay scripts/setup-wizard.mjs trong '$AppDir'."
}

$wizardArgs = @('scripts/setup-wizard.mjs', '--skip-launch')
if ($bootstrapConfirmed) { $wizardArgs += '--already-confirmed' }
if ($env:DBSTUDIO_SETUP_ACCEPT -eq '1') { $wizardArgs += '--yes' }
if ($env:DBSTUDIO_NO_BROWSER -eq '1') { $wizardArgs += '--cli' }

$resultObj = @{
    nodeBin = $foundNode
    nodeSource = $foundNodeSource
    mysqlBasedir = $foundMysqlBase
    needsWizard = $needsWizard
    wizardArgs = $wizardArgs
} | ConvertTo-Json -Compress
Write-Output $resultObj
