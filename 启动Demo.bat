@echo off
chcp 65001 >nul
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
cd /d "%~dp0"
echo 正在启动桌面分区整理 Demo...
npm.cmd run tauri dev
pause
