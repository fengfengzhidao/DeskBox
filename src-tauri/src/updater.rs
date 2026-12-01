use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const REPO_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/fengfengzhidao/DeskBox/releases/latest";

#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: f64,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    html_url: String,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

fn parse_semver(v: &str) -> (u64, u64, u64) {
    let clean = v.trim().trim_start_matches(['v', 'V']);
    let core = clean.split('-').next().unwrap_or(clean);
    let mut parts = core.split('.');
    let major = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let minor = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (major, minor, patch)
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    parse_semver(latest) > parse_semver(current)
}

fn pick_platform_asset(assets: &[GithubAsset]) -> Option<&GithubAsset> {
    if cfg!(target_os = "windows") {
        // Prefer NSIS .exe installer, then .msi
        assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".exe"))
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_lowercase().ends_with(".msi"))
            })
    } else if cfg!(target_os = "macos") {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".dmg"))
    } else {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".appimage"))
    }
}

fn build_http_agent(
    proxy_url: Option<&str>,
    connect_secs: u64,
    read_secs: u64,
) -> Result<ureq::Agent, String> {
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(connect_secs))
        .timeout_read(Duration::from_secs(read_secs));

    if let Some(raw) = proxy_url {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let normalized = if trimmed.contains("://") {
                trimmed.to_string()
            } else {
                format!("http://{}", trimmed)
            };
            let proxy = ureq::Proxy::new(&normalized)
                .map_err(|e| format!("代理地址格式无效（{}）：{}", normalized, e))?;
            builder = builder.proxy(proxy);
        }
    }

    Ok(builder.build())
}

pub fn test_github_connection(proxy_url: Option<&str>) -> Result<String, String> {
    let current = env!("CARGO_PKG_VERSION");
    let ua = format!("DeskBox/{}", current);
    let agent = build_http_agent(proxy_url, 10, 15)?;
    let started = Instant::now();

    agent
        .get(REPO_LATEST_RELEASE_API)
        .set("User-Agent", &ua)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("连接 GitHub 失败：{}", e))?;

    let elapsed_ms = started.elapsed().as_millis();
    Ok(format!("连接 GitHub 成功（延迟 {}ms）", elapsed_ms))
}

pub fn check_for_updates(proxy_url: Option<&str>) -> Result<UpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let ua = format!("DeskBox/{}", current);

    let agent = build_http_agent(proxy_url, 10, 15)?;

    let resp = agent
        .get(REPO_LATEST_RELEASE_API)
        .set("User-Agent", &ua)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("检查更新失败：{}", e))?;

    let release: GithubRelease = resp
        .into_json()
        .map_err(|e| format!("解析版本信息失败：{}", e))?;

    let latest_clean = release.tag_name.trim().trim_start_matches(['v', 'V']).to_string();
    let has_update = is_newer_version(&current, &latest_clean);
    let picked = pick_platform_asset(&release.assets);

    Ok(UpdateInfo {
        current_version: current,
        latest_version: latest_clean,
        has_update,
        release_name: release
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| release.tag_name.clone()),
        release_notes: release.body.unwrap_or_default(),
        release_url: release.html_url,
        download_url: picked.map(|a| a.browser_download_url.clone()),
        asset_name: picked.map(|a| a.name.clone()),
        asset_size: picked.map(|a| a.size),
    })
}

pub fn download_and_install_update(
    app: &AppHandle,
    download_url: &str,
    asset_name: &str,
    proxy_url: Option<&str>,
) -> Result<(), String> {
    let current = env!("CARGO_PKG_VERSION");
    let ua = format!("DeskBox/{}", current);

    let safe_name = Path::new(asset_name)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("DeskBox-update.exe");

    let update_dir = std::env::temp_dir().join("DeskBox-Update");
    fs::create_dir_all(&update_dir).map_err(|e| format!("创建临时目录失败：{}", e))?;
    let target_path = update_dir.join(safe_name);

    let agent = build_http_agent(proxy_url, 15, 60)?;

    let resp = agent
        .get(download_url)
        .set("User-Agent", &ua)
        .call()
        .map_err(|e| format!("下载安装包失败：{}", e))?;

    let total: u64 = resp
        .header("Content-Length")
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);

    let mut reader = resp.into_reader();
    let mut file = File::create(&target_path).map_err(|e| format!("创建安装文件失败：{}", e))?;

    let mut buf = [0u8; 65536];
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();

    let _ = app.emit(
        "update-download-progress",
        UpdateProgress {
            downloaded: 0,
            total,
            percent: 0.0,
        },
    );

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("读取安装包数据失败：{}", e))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .map_err(|e| format!("写入安装包失败：{}", e))?;
        downloaded += n as u64;

        if last_emit.elapsed() >= Duration::from_millis(120) {
            let percent = if total > 0 {
                (downloaded as f64 / total as f64 * 100.0).min(100.0)
            } else {
                0.0
            };
            let _ = app.emit(
                "update-download-progress",
                UpdateProgress {
                    downloaded,
                    total,
                    percent,
                },
            );
            last_emit = Instant::now();
        }
    }

    file.flush().map_err(|e| format!("保存安装包失败：{}", e))?;
    drop(file);

    let _ = app.emit(
        "update-download-progress",
        UpdateProgress {
            downloaded,
            total: total.max(downloaded),
            percent: 100.0,
        },
    );

    launch_installer(&target_path)?;

    // Restore native desktop icons and gracefully exit so installer can replace binaries cleanly
    let _ = crate::desktop_layer::set_native_icons_visible(true);
    let app_clone = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(450));
        app_clone.exit(0);
    });

    Ok(())
}

#[cfg(target_os = "windows")]
fn ps_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn launch_installer(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let current_pid = std::process::id();
        let current_exe = std::env::current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let installer_str = path.to_string_lossy().to_string();

        let install_cmd = if ext == "msi" {
            format!(
                "Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', {}, '/qn', '/norestart') -Wait",
                ps_single_quote(&installer_str)
            )
        } else {
            // Tauri NSIS installer supports /S for fully silent in-place upgrade
            format!(
                "Start-Process -FilePath {} -ArgumentList '/S' -Wait",
                ps_single_quote(&installer_str)
            )
        };

        let script = format!(
            "$ErrorActionPreference = 'SilentlyContinue'\r\n\
             try {{ Wait-Process -Id {pid} -Timeout 15 }} catch {{}}\r\n\
             Start-Sleep -Milliseconds 300\r\n\
             {install_cmd}\r\n\
             Start-Sleep -Milliseconds 500\r\n\
             $exe = {exe}\r\n\
             $fallback = Join-Path $env:LOCALAPPDATA 'DeskBox\\deskbox.exe'\r\n\
             if ($exe -and (Test-Path -LiteralPath $exe)) {{\r\n\
                 Start-Process -FilePath $exe\r\n\
             }} elseif (Test-Path -LiteralPath $fallback) {{\r\n\
                 Start-Process -FilePath $fallback\r\n\
             }}\r\n\
             Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force\r\n",
            pid = current_pid,
            install_cmd = install_cmd,
            exe = ps_single_quote(&current_exe),
        );

        let script_path = path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(format!("deskbox-silent-update-{}.ps1", current_pid));
        // Write with UTF-8 BOM so Windows PowerShell 5.1 reads non-ASCII paths accurately
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(script.as_bytes());
        fs::write(&script_path, bytes).map_err(|e| format!("写入静默更新脚本失败：{}", e))?;

        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(&script_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("启动静默更新程序失败：{}", e))?;

        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开安装包失败：{}", e))?;
        Ok(())
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开安装包失败：{}", e))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_comparison() {
        assert!(is_newer_version("1.0.0", "1.0.1"));
        assert!(is_newer_version("1.0.1", "v1.1.0"));
        assert!(is_newer_version("1.2.0", "1.10.0"));
        assert!(!is_newer_version("1.1.0", "1.1.0"));
        assert!(!is_newer_version("1.1.0", "1.0.9"));
        assert!(!is_newer_version("2.0.0", "v1.9.9"));
    }
}
