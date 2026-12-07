param([Parameter(Mandatory = $true)][ValidateSet('CreateDirectory','CheckDirectory','CheckTree','MysqlPath','Process','Guard','Launch')][string]$Action)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Assert-PlainPath([string]$Path) {
    $current = $Path
    while ($current) {
        if (([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'Reparse point in DB Studio path.'
        }
        $current = [IO.Path]::GetDirectoryName($current)
    }
}

function Assert-PlainTree([string]$Path) {
    foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($Path)) {
        $attributes = [IO.File]::GetAttributes($entry)
        if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point in DB Studio data.' }
        if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) { Assert-PlainTree $entry }
    }
}

try {
    switch ($Action) {
        { $_ -eq 'CreateDirectory' -or $_ -eq 'CheckDirectory' } {
            $directory = [IO.Path]::GetFullPath($env:DBSTUDIO_WIN_PATH)
            $driveRoot = [IO.Path]::GetPathRoot($directory)
            if ($driveRoot -notmatch '^[A-Za-z]:\\$' -or $directory -eq $driveRoot) { throw 'Local NTFS folder required.' }
            $drive = New-Object IO.DriveInfo($driveRoot)
            if ($drive.DriveType -ne [IO.DriveType]::Fixed -or $drive.DriveFormat -ne 'NTFS') { throw 'Fixed NTFS drive required.' }
            Assert-PlainPath ([IO.Path]::GetDirectoryName($directory))
            $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
            $full = [Security.AccessControl.FileSystemRights]::FullControl
            $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
            if ($Action -eq 'CreateDirectory' -and -not [IO.Directory]::Exists($directory)) {
                $acl = New-Object Security.AccessControl.DirectorySecurity
                $acl.SetOwner($sid)
                $acl.SetAccessRuleProtection($true, $false)
                $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                    $sid, $full, $inherit, [Security.AccessControl.PropagationFlags]::None,
                    [Security.AccessControl.AccessControlType]::Allow))
                [void][IO.Directory]::CreateDirectory($directory, $acl)
            }
            Assert-PlainPath $directory
            $acl = [IO.Directory]::GetAccessControl($directory)
            if (-not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) {
                throw 'DB Studio directory ACL owner or inheritance mismatch.'
            }
            $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
            if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
                $rules[0].FileSystemRights -ne $full -or $rules[0].InheritanceFlags -ne $inherit -or
                $rules[0].PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None -or
                $rules[0].AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) {
                throw 'DB Studio directory ACL is not private.'
            }
        }
        'CheckTree' { Assert-PlainTree $env:DBSTUDIO_WIN_PATH }
        'MysqlPath' {
            Add-Type -Path (Join-Path $PSScriptRoot 'windows-job.cs')
            [DbStudioJob]::MysqlPath($env:DBSTUDIO_WIN_PATH)
        }
        'Process' {
            try { $processInfo = [Diagnostics.Process]::GetProcessById([int]$env:DBSTUDIO_WIN_PID) }
            catch [ArgumentException] { Write-Output 'null'; break }
            @{
                startTime = $processInfo.StartTime.ToUniversalTime().Ticks.ToString()
                command = $processInfo.MainModule.FileName
            } | ConvertTo-Json -Compress
        }
        'Guard' {
            $statusPath = $env:DBSTUDIO_WIN_GUARD_STATUS
            $phases = New-Object System.Collections.Generic.List[string]
            $writeStatus = {
                param([string]$Phase)
                if ([string]::IsNullOrWhiteSpace($statusPath)) { return }
                try {
                    if ($phases.Count -lt 16) { [void]$phases.Add($Phase) }
                    $trail = ($phases -join '>')
                    if ($trail.Length -gt 240) { $trail = $trail.Substring($trail.Length - 240) }
                    if ([IO.File]::Exists($statusPath)) {
                        if (([IO.File]::GetAttributes($statusPath) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return }
                    }
                    [IO.File]::WriteAllText($statusPath, $trail, (New-Object System.Text.UTF8Encoding($false)))
                } catch {
                    [void]$_.Exception.Message
                }
            }
            & $writeStatus 'started'
            $mutex = $null
            $locked = $false
            $failed = $false
            try {
                $mutex = [Threading.Mutex]::new($false, $env:DBSTUDIO_WIN_MUTEX)
                & $writeStatus 'mutex_created'
                try {
                    $locked = $mutex.WaitOne(5000)
                    if ($locked) { & $writeStatus 'wait_acquired' }
                } catch [Threading.AbandonedMutexException] {
                    $locked = $true
                    & $writeStatus 'wait_abandoned'
                }
                if (-not $locked) {
                    $failed = $true
                    & $writeStatus 'wait_timeout'
                    throw 'Timed out waiting for DB Studio instance lock.'
                }
                [IO.File]::WriteAllText($env:DBSTUDIO_WIN_READY, '1')
                & $writeStatus 'ready_written'
                [void][Console]::OpenStandardInput().ReadByte()
            } catch {
                $origErr = $_
                if (-not $failed) {
                    $failed = $true
                    $errType = if ($origErr.Exception) { $origErr.Exception.GetType().Name } else { 'Error' }
                    & $writeStatus ('error:' + $errType)
                }
                throw $origErr
            } finally {
                if ($locked) { & $writeStatus 'releasing' }
                if ($locked -and $null -ne $mutex) { $mutex.ReleaseMutex() }
                if ($null -ne $mutex) { $mutex.Dispose() }
                if ($locked) {
                    [IO.File]::WriteAllText($env:DBSTUDIO_WIN_RELEASED, '1')
                    & $writeStatus 'released'
                }
            }
        }
        'Launch' {
            $appDir = Split-Path -Parent $PSScriptRoot
            Set-Location -LiteralPath $appDir
            $bootRaw = & (Join-Path $PSScriptRoot 'setup-bootstrap.ps1') -AppDir $appDir | Select-Object -Last 1
            $boot = $bootRaw | ConvertFrom-Json
            if (-not $boot -or -not $boot.nodeBin) { throw 'Node.js 24 x64 runtime missing after bootstrap.' }
            $env:DBSTUDIO_NODE_BIN = $boot.nodeBin
            $env:DBSTUDIO_NODE_SOURCE = $boot.nodeSource
            if ($boot.mysqlBasedir) { $env:MYSQL_BASEDIR = $boot.mysqlBasedir }
            Add-Type -Path (Join-Path $PSScriptRoot 'windows-job.cs')
            if ($boot.needsWizard) {
                $wizCmd = (($boot.wizardArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' ')
                $wizCode = [DbStudioJob]::RunEntry($boot.nodeBin, (Get-Location).ProviderPath, $wizCmd)
                if ($wizCode -ne 0) { exit $wizCode }
            }
            exit [DbStudioJob]::Run($boot.nodeBin, (Get-Location).ProviderPath)
        }
    }
} catch {
    [Console]::Error.WriteLine('[DB Studio] Windows {0}: {1}', $Action, $_.Exception.Message)
    exit 1
}
