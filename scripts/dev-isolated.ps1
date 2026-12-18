$ErrorActionPreference = "Stop"
$env:DESKBOX_DEV_DESKTOP = Join-Path $env:LOCALAPPDATA "DeskBox-Dev\Desktop"
New-Item -ItemType Directory -Path $env:DESKBOX_DEV_DESKTOP -Force | Out-Null
Write-Host "DeskBox Dev desktop: $env:DESKBOX_DEV_DESKTOP"
& node.exe node_modules/@tauri-apps/cli/tauri.js dev --config src-tauri/dev-isolated.json
exit $LASTEXITCODE
