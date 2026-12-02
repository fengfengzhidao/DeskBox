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

# 4. Run tauri dev and automatically restore the installed release app on exit
try {
    Write-Host "[DeskBox Dev] 启动本地开发版 (按 Ctrl+C 结束调试并自动恢复正式版)..." -ForegroundColor Green
    & npm.cmd run tauri dev
} finally {
    Write-Host ""
    Write-Host "[DeskBox Dev] 正在清理开发进程..." -ForegroundColor Yellow
    Get-Process -Name "deskbox" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 400

    if ($releaseExe -and (Test-Path -LiteralPath $releaseExe)) {
        Write-Host "[DeskBox Dev] 正在自动重新启动正式版 DeskBox: $releaseExe" -ForegroundColor Green
        Start-Process -FilePath $releaseExe
    } else {
        Write-Host "[DeskBox Dev] 未找到已安装的正式版 DeskBox，跳过自动恢复。" -ForegroundColor DarkGray
    }
}
