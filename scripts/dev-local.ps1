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

# 4. Launch Tauri dev directly via node.exe (avoiding inner npm.cmd batch prompts on Ctrl+C)
Write-Host "[DeskBox Dev] 启动本地开发版 (按 Ctrl+C 或关闭终端即可自动恢复正式版)..." -ForegroundColor Green
$tauriJs = Join-Path (Get-Location) "node_modules\@tauri-apps\cli\tauri.js"
if (Test-Path -LiteralPath $tauriJs) {
    $devProc = Start-Process -FilePath "node.exe" -ArgumentList @("`"$tauriJs`"", "dev") -NoNewWindow -PassThru
} else {
    $devProc = Start-Process -FilePath "npm.cmd" -ArgumentList @("run", "tauri", "dev") -NoNewWindow -PassThru
}
$devPid = $devProc.Id

# 5. Spawn a truly detached hidden watchdog process (CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
#    watching BOTH this PowerShell script ($PID) and the tauri dev process ($devPid).
#    As soon as either exits (even on first Ctrl+C or terminal close), it cleans up debug
#    deskbox.exe and reliably relaunches the installed release DeskBox.
if ($releaseExe -and (Test-Path -LiteralPath $releaseExe)) {
    $escapedExe = $releaseExe.Replace("'", "''")
    $watchdogCmd = @"
`$ErrorActionPreference = 'SilentlyContinue'
while ((Get-Process -Id $PID) -and (Get-Process -Id $devPid)) {
    Start-Sleep -Milliseconds 300
}
Start-Sleep -Milliseconds 500
Get-Process -Name 'deskbox' | Where-Object { `$_.Path -like '*\target\debug\*' -or `$_.Path -like '*\target\release\*' } | Stop-Process -Force
Start-Sleep -Milliseconds 400
if (-not (Get-Process -Name 'deskbox')) {
    Start-Process -FilePath '$escapedExe'
}
"@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($watchdogCmd))
    $cmdLine = "powershell.exe -NoProfile -WindowStyle Hidden -EncodedCommand $encoded"

    try {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class DetachedSpawner {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CreateProcessW(
        string lpApplicationName,
        string lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    public static bool Spawn(string commandLine) {
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(si);
        si.dwFlags = 0x00000001; // STARTF_USESHOWWINDOW
        si.wShowWindow = 0;      // SW_HIDE
        // CREATE_NO_WINDOW (0x08000000) | CREATE_NEW_PROCESS_GROUP (0x00000200)
        const uint flags = 0x08000200;
        PROCESS_INFORMATION pi;
        bool ok = CreateProcessW(null, commandLine, IntPtr.Zero, IntPtr.Zero, false, flags, IntPtr.Zero, null, ref si, out pi);
        if (ok) {
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
        }
        return ok;
    }
}
"@ -ErrorAction Stop
        [void][DetachedSpawner]::Spawn($cmdLine)
    } catch {
        Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", $encoded) -WindowStyle Hidden
    }
}

# 6. Wait for dev session to exit
try {
    $devProc.WaitForExit()
} catch {}
