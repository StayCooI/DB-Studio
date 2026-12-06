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

function Test-Node24X64([string]$NodeBin) {
    if (-not $NodeBin -or -not (Test-Path -LiteralPath $NodeBin)) { return $null }
    try {
        $out = & $NodeBin -e "process.stdout.write(process.versions.node + '|' + process.arch)" 2>$null
        if (-not $out) { return $null }
        $parts = $out.Split('|')
        $major = [int]($parts[0].Split('.')[0])
        if ($major -ge 24 -and $major -lt 25 -and $parts[1] -eq 'x64') {
            return $parts[0]
        }
    } catch { }
    return $null
}

function Test-Mysql84X64([string]$Basedir) {
    if (-not $Basedir) { return $false }
    $mysqld = Join-Path $Basedir 'bin\mysqld.exe'
    if (-not (Test-Path -LiteralPath $mysqld)) { return $false }
    try {
        $ver = & $mysqld --no-defaults --version 2>$null
        if ($ver -match '\bVer\s+8\.4\.\d+\s+.+\bMySQL Community Server\b') {
            return $true
        }
    } catch { }
    return $false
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
if ($env:DBSTUDIO_NODE_BIN -and (Test-Node24X64 $env:DBSTUDIO_NODE_BIN)) {
    $foundNode = $env:DBSTUDIO_NODE_BIN
    $foundNodeSource = 'override'
}
if (-not $foundNode -and (Test-Path (Join-Path $managedNodeDir 'current.json'))) {
    $ptr = Get-Content (Join-Path $managedNodeDir 'current.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($ptr.binaryPath -and (Test-Node24X64 $ptr.binaryPath)) {
        $foundNode = $ptr.binaryPath
        $foundNodeSource = 'managed'
    }
}
if (-not $foundNode -and $env:DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY -ne '1') {
    $cmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Node24X64 $cmd.Source)) {
        $foundNode = $cmd.Source
        $foundNodeSource = 'system'
    }
}

$foundMysqlBase = $null
if ($env:MYSQL_BASEDIR -and (Test-Mysql84X64 $env:MYSQL_BASEDIR)) {
    $foundMysqlBase = $env:MYSQL_BASEDIR
}
if (-not $foundMysqlBase -and (Test-Path (Join-Path $managedMysqlDir 'current.json'))) {
    $mptr = Get-Content (Join-Path $managedMysqlDir 'current.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($mptr.basedir -and (Test-Mysql84X64 $mptr.basedir)) {
        $foundMysqlBase = $mptr.basedir
    }
}
if (-not $foundMysqlBase -and $env:DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY -ne '1' -and $env:DBSTUDIO_DISABLE_SYSTEM_MYSQL_DISCOVERY -ne '1') {
    $prog = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
    if ($prog) {
        $sysBase = Join-Path $prog 'MySQL\MySQL Server 8.4'
        if (Test-Mysql84X64 $sysBase) {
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
    } else {
        $ans = Read-Host "`n[Buoc 4] Ban dong y tai va thiet lap DB Studio? [Y/n]"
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

        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zipInspect = [IO.Compression.ZipFile]::OpenRead($zipPath)
        try {
            foreach ($entry in $zipInspect.Entries) {
                $norm = $entry.FullName.Replace('\', '/')
                if ($norm.StartsWith('/') -or ($norm -match '^[A-Za-z]:') -or ($norm -match '(^|/)\.\.(/|$)')) {
                    throw "Archive ZIP chua duong dan khong an toan: $($entry.FullName)"
                }
            }
        } finally {
            $zipInspect.Dispose()
        }

        Write-Host "[Buoc 5b] Xac minh SHA-256 thanh cong. Dang giai nen..."
        Expand-Archive -LiteralPath $zipPath -DestinationPath $stagingDir -Force
        $inner = Get-ChildItem -LiteralPath $stagingDir -Directory | Select-Object -First 1
        if ($inner) {
            Get-ChildItem -LiteralPath $inner.FullName | Move-Item -Destination $stagingDir -Force
            Remove-Item -LiteralPath $inner.FullName -Force -Recurse
        }
        $stagedBin = Join-Path $stagingDir $nodeSpec.binaryRelativePath
        if (-not (Test-Node24X64 $stagedBin)) {
            throw "Node.js giai nen khong hop le tai $stagedBin."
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
                Exit-SetupGuard
            }
        }
        if (Test-Path -LiteralPath $tmpSession) { Remove-Item -LiteralPath $tmpSession -Recurse -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $stagingDir) { Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $sessionsRoot) {
            $remaining = Get-ChildItem -LiteralPath $sessionsRoot -Force -ErrorAction SilentlyContinue
            if (-not $remaining) { Remove-Item -LiteralPath $sessionsRoot -Force -ErrorAction SilentlyContinue }
        }
    }
}

$needsWizard = (-not $foundMysqlBase) -or $bootstrapConfirmed -or ($env:DBSTUDIO_FORCE_SETUP -eq '1')

$wizardArgs = @((Join-Path $AppDir 'scripts\setup-wizard.mjs'), '--skip-launch')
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
