$ErrorActionPreference = "Continue"

$defaultReleaseExe = Join-Path $env:LOCALAPPDATA "DeskBox\deskbox.exe"
$releaseExe = $null

# 1. Detect currently running installed DeskBox (excluding local target\debug dev builds)
$runningProcs = Get-Process -Name "deskbox" -ErrorAction SilentlyContinue
foreach ($p in $runningProcs) {
    try {
        if ($p.Path -and ($p.Path -notlike "*\target\debug\*") -and ($p.Path -notlike "*\target\release\*")) {
            $releaseExe = $p.Path
            break
        }
    } catch {}
}
if (-not $releaseExe -and (Test-Path -LiteralPath $defaultReleaseExe)) {
    $releaseExe = $defaultReleaseExe
}

# 2. Backup current config before dev session
$cfgPath = Join-Path $env:APPDATA "com.fengfengzhidao.deskbox\fences_config.json"
if (Test-Path -LiteralPath $cfgPath) {
    Copy-Item -LiteralPath $cfgPath -Destination "$cfgPath.dev-backup" -Force -ErrorAction SilentlyContinue
    Write-Host "[DeskBox Dev] 已自动备份当前配置 -> fences_config.json.dev-backup" -ForegroundColor Cyan
}

# 3. Stop existing DeskBox processes so single-instance lock won't block tauri dev
if ($runningProcs) {
    Write-Host "[DeskBox Dev] 正在暂时退出已运行的正式版 DeskBox..." -ForegroundColor Yellow
    $runningProcs | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 400
}

# 4. Spawn a detached hidden watchdog process that survives Ctrl+C or terminal close
#    and reliably relaunches the installed release DeskBox as soon as this dev session exits.
if ($releaseExe -and (Test-Path -LiteralPath $releaseExe)) {
    $escapedExe = $releaseExe.Replace("'", "''")
    $watchdogCmd = @"
`$ErrorActionPreference = 'SilentlyContinue'
try { Wait-Process -Id $PID } catch {}
Start-Sleep -Milliseconds 500
Get-Process -Name 'deskbox' | Where-Object { `$_.Path -like '*\target\debug\*' -or `$_.Path -like '*\target\release\*' } | Stop-Process -Force
Start-Sleep -Milliseconds 400
if (-not (Get-Process -Name 'deskbox')) {
    Start-Process -FilePath '$escapedExe'
}
"@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($watchdogCmd))
    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", $encoded) -WindowStyle Hidden
}

# 5. Run tauri dev
Write-Host "[DeskBox Dev] 启动本地开发版 (按 Ctrl+C 或关闭终端即可自动恢复正式版)..." -ForegroundColor Green
& npm.cmd run tauri dev
