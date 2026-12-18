use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const REPO_OWNER_AND_NAME: &str = "fengfengzhidao/DeskBox";
const REPO_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/fengfengzhidao/DeskBox/releases/latest";
const REPO_LATEST_RELEASE_WEB: &str = "https://github.com/fengfengzhidao/DeskBox/releases/latest";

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
    #[serde(default)]
    digest: Option<String>,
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

fn format_rate_limit_hint(resp: &ureq::Response) -> String {
    if let Some(reset_str) = resp.header("x-ratelimit-reset") {
        if let Ok(reset_epoch) = reset_str.trim().parse::<u64>() {
            let now_epoch = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if reset_epoch > now_epoch {
                let wait_mins = ((reset_epoch - now_epoch) + 59) / 60;
                return format!(
                    "GitHub API 请求频率超限（约 {} 分钟后重置），请切换代理节点或稍后再试",
                    wait_mins.max(1)
                );
            }
        }
    }
    "GitHub API 请求频率超限，请切换代理节点或稍后再试".to_string()
}

fn is_github_rate_limited(err: &ureq::Error) -> bool {
    match err {
        ureq::Error::Status(429, _) => true,
        ureq::Error::Status(403, resp) => resp
            .header("x-ratelimit-remaining")
            .map(|v| v.trim() == "0")
            .unwrap_or(true),
        _ => false,
    }
}

fn format_github_error(action: &str, err: &ureq::Error) -> String {
    match err {
        ureq::Error::Status(code, resp) if *code == 403 || *code == 429 => {
            if is_github_rate_limited(err) {
                format!("{}：{}", action, format_rate_limit_hint(resp))
            } else {
                format!(
                    "{}：访问被拒绝（HTTP {}），请检查网络或代理设置",
                    action, code
                )
            }
        }
        ureq::Error::Status(code, _) => {
            format!("{}：GitHub 返回 HTTP {}", action, code)
        }
        ureq::Error::Transport(t) => format!("{}：{}", action, t),
    }
}

fn extract_tag_from_release_url(url: &str) -> Option<String> {
    let marker = "/releases/tag/";
    let idx = url.find(marker)?;
    let tail = &url[idx + marker.len()..];
    let tag = tail.split(['?', '#', '/']).next().unwrap_or("").trim();
    if tag.is_empty() {
        None
    } else {
        Some(tag.to_string())
    }
}

fn parse_assets_from_expanded_html(html: &str, tag_name: &str) -> Vec<GithubAsset> {
    let prefix = format!("/{}/releases/download/{}/", REPO_OWNER_AND_NAME, tag_name);
    let mut assets = Vec::new();
    let mut search_from = 0usize;

    while let Some(rel_pos) = html[search_from..].find(&prefix) {
        let start = search_from + rel_pos;
        let after_prefix = start + prefix.len();
        let end_rel = html[after_prefix..]
            .find(['"', '\'', '<', '>', ' ', '\n', '\r'])
            .unwrap_or(html.len() - after_prefix);
        let raw_name = &html[after_prefix..after_prefix + end_rel];
        let name = raw_name.split(['?', '#']).next().unwrap_or("").trim();

        if !name.is_empty() && !assets.iter().any(|a: &GithubAsset| a.name == name) {
            assets.push(GithubAsset {
                name: name.to_string(),
                browser_download_url: format!(
                    "https://github.com/{}/releases/download/{}/{}",
                    REPO_OWNER_AND_NAME, tag_name, name
                ),
                digest: None,
                size: 0,
            });
        }
        search_from = after_prefix + end_rel;
    }

    assets
}

fn check_for_updates_via_web_fallback(
    agent: &ureq::Agent,
    ua: &str,
    current: &str,
) -> Result<UpdateInfo, String> {
    #[derive(Debug, Deserialize)]
    struct WebLatestJson {
        tag_name: Option<String>,
    }

    let resp = agent
        .get(REPO_LATEST_RELEASE_WEB)
        .set("User-Agent", ua)
        .set("Accept", "application/json")
        .call()
        .map_err(|e| format_github_error("备用通道检查更新失败", &e))?;

    let final_url = resp.get_url().to_string();
    let tag_from_url = extract_tag_from_release_url(&final_url);
    let tag_from_json = resp
        .into_json::<WebLatestJson>()
        .ok()
        .and_then(|j| j.tag_name)
        .filter(|s| !s.trim().is_empty());

    let tag_name = tag_from_json
        .or(tag_from_url)
        .ok_or_else(|| "备用通道未能解析到最新版本号".to_string())?;

    let latest_clean = tag_name.trim().trim_start_matches(['v', 'V']).to_string();
    let has_update = is_newer_version(current, &latest_clean);
    let release_url = format!(
        "https://github.com/{}/releases/tag/{}",
        REPO_OWNER_AND_NAME, tag_name
    );

    let mut assets = Vec::new();
    if has_update {
        let expanded_url = format!(
            "https://github.com/{}/releases/expanded_assets/{}",
            REPO_OWNER_AND_NAME, tag_name
        );
        if let Ok(asset_resp) = agent.get(&expanded_url).set("User-Agent", ua).call() {
            if let Ok(html) = asset_resp.into_string() {
                assets = parse_assets_from_expanded_html(&html, &tag_name);
            }
        }
    }

    let picked = pick_platform_asset(&assets);
    let release_notes = format!(
        "### DeskBox v{}\n\n> 当前网络节点触发了 GitHub API 匿名限流，已自动通过备用通道获取最新版本信息。\n\n- 自动安装需要在线核验摘要，请稍后重试或点击 **前往 GitHub 查看**。",
        latest_clean
    );

    Ok(UpdateInfo {
        current_version: current.to_string(),
        latest_version: latest_clean,
        has_update,
        release_name: format!("DeskBox {}", tag_name),
        release_notes,
        release_url,
        download_url: picked.map(|a| a.browser_download_url.clone()),
        asset_name: picked.map(|a| a.name.clone()),
        asset_size: picked.and_then(|a| if a.size > 0 { Some(a.size) } else { None }),
    })
}

pub fn test_github_connection(proxy_url: Option<&str>) -> Result<String, String> {
    let current = env!("CARGO_PKG_VERSION");
    let ua = format!("DeskBox/{}", current);
    let agent = build_http_agent(proxy_url, 10, 15)?;
    let started = Instant::now();

    // 使用网页 Releases 入口测速，避免消耗 api.github.com 匿名限流配额
    agent
        .get(REPO_LATEST_RELEASE_WEB)
        .set("User-Agent", &ua)
        .set("Accept", "application/json")
        .call()
        .map_err(|e| format_github_error("连接 GitHub 失败", &e))?;

    let elapsed_ms = started.elapsed().as_millis();
    Ok(format!("连接 GitHub 成功（延迟 {}ms）", elapsed_ms))
}

pub fn check_for_updates(proxy_url: Option<&str>) -> Result<UpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let ua = format!("DeskBox/{}", current);

    let agent = build_http_agent(proxy_url, 10, 15)?;

    let api_result = agent
        .get(REPO_LATEST_RELEASE_API)
        .set("User-Agent", &ua)
        .set("Accept", "application/vnd.github+json")
        .call();

    let resp = match api_result {
        Ok(r) => r,
        Err(err) => {
            if is_github_rate_limited(&err) {
                if let Ok(fallback_info) = check_for_updates_via_web_fallback(&agent, &ua, &current)
                {
                    return Ok(fallback_info);
                }
            }
            return Err(format_github_error("检查更新失败", &err));
        }
    };

    let release: GithubRelease = resp
        .into_json()
        .map_err(|e| format!("解析版本信息失败：{}", e))?;

    let latest_clean = release
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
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

fn verify_asset(asset: &GithubAsset, size: u64, digest: &[u8]) -> Result<(), String> {
    let hash: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    if size == 0
        || size != asset.size
        || asset
            .digest
            .as_deref()
            .and_then(|d| d.strip_prefix("sha256:"))
            != Some(&hash)
    {
        return Err("安装包大小或 SHA-256 校验失败，已取消安装".into());
    }
    Ok(())
}

pub fn download_and_install_update(
    app: &AppHandle,
    download_url: &str,
    asset_name: &str,
    proxy_url: Option<&str>,
) -> Result<(), String> {
    let current = env!("CARGO_PKG_VERSION");
    let ua = format!("DeskBox/{}", current);

    // Resolve the release independently of WebView-supplied parameters.
    let agent = build_http_agent(proxy_url, 15, 60)?;
    let release: GithubRelease = agent
        .get(REPO_LATEST_RELEASE_API)
        .set("User-Agent", &ua)
        .call()
        .map_err(|e| format_github_error("无法核验安装包，请稍后重试或前往 GitHub", &e))?
        .into_json()
        .map_err(|e| e.to_string())?;
    let asset = pick_platform_asset(&release.assets).ok_or("无适用的安装包")?;
    if !is_newer_version(current, &release.tag_name)
        || asset.name != asset_name
        || asset.browser_download_url != download_url
        || !download_url.starts_with(&format!(
            "https://github.com/{}/releases/download/",
            REPO_OWNER_AND_NAME
        ))
        || asset.digest.is_none()
        || Path::new(asset_name).file_name().and_then(|s| s.to_str()) != Some(asset_name)
    {
        return Err("无法确认安装包来源和摘要，已取消更新".into());
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let update_dir = std::env::temp_dir().join(format!("DeskBox-Update-{stamp}"));
    fs::create_dir(&update_dir).map_err(|e| format!("创建临时目录失败：{}", e))?;
    let target_path = update_dir.join(asset_name);
    let mut verifier = ring::digest::Context::new(&ring::digest::SHA256);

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
    let mut file =
        File::create_new(&target_path).map_err(|e| format!("创建安装文件失败：{}", e))?;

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
        verifier.update(&buf[..n]);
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
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    verify_asset(asset, downloaded, verifier.finish().as_ref())?;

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
    fn rejects_modified_or_truncated_updates() {
        let mut asset = GithubAsset {
            name: "demo.exe".into(),
            browser_download_url: String::new(),
            size: 3,
            digest: Some(
                "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
            ),
        };
        let hash = ring::digest::digest(&ring::digest::SHA256, b"abc");
        assert!(verify_asset(&asset, 3, hash.as_ref()).is_ok());
        assert!(verify_asset(&asset, 2, hash.as_ref()).is_err());
        assert!(verify_asset(&asset, 3, &[0; 32]).is_err());
        asset.digest = None;
        assert!(verify_asset(&asset, 3, hash.as_ref()).is_err());
    }

    #[test]
    fn test_semver_comparison() {
        assert!(is_newer_version("1.0.0", "1.0.1"));
        assert!(is_newer_version("1.0.1", "v1.1.0"));
        assert!(is_newer_version("1.2.0", "1.10.0"));
        assert!(!is_newer_version("1.1.0", "1.1.0"));
        assert!(!is_newer_version("1.1.0", "1.0.9"));
        assert!(!is_newer_version("2.0.0", "v1.9.9"));
    }

    #[test]
    fn test_extract_tag_from_release_url() {
        assert_eq!(
            extract_tag_from_release_url(
                "https://github.com/fengfengzhidao/DeskBox/releases/tag/v1.8.0"
            ),
            Some("v1.8.0".to_string())
        );
        assert_eq!(
            extract_tag_from_release_url(
                "https://github.com/fengfengzhidao/DeskBox/releases/tag/v1.8.1?foo=bar"
            ),
            Some("v1.8.1".to_string())
        );
        assert_eq!(
            extract_tag_from_release_url("https://github.com/fengfengzhidao/DeskBox/releases"),
            None
        );
    }

    #[test]
    fn test_parse_assets_from_expanded_html() {
        let html = r#"
            <a href="/fengfengzhidao/DeskBox/releases/download/v1.8.0/DeskBox_1.8.0_x64-setup.exe">exe</a>
            <a href="/fengfengzhidao/DeskBox/releases/download/v1.8.0/DeskBox_1.8.0_x64_en-US.msi">msi</a>
            <a href="/fengfengzhidao/DeskBox/releases/download/v1.8.0/DeskBox_1.8.0_x64-setup.exe">dup</a>
        "#;
        let assets = parse_assets_from_expanded_html(html, "v1.8.0");
        assert_eq!(assets.len(), 2);
        assert_eq!(assets[0].name, "DeskBox_1.8.0_x64-setup.exe");
        assert_eq!(
            assets[0].browser_download_url,
            "https://github.com/fengfengzhidao/DeskBox/releases/download/v1.8.0/DeskBox_1.8.0_x64-setup.exe"
        );
        assert_eq!(assets[1].name, "DeskBox_1.8.0_x64_en-US.msi");
    }
}
