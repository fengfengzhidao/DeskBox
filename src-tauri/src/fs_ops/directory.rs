use super::{
    collect_used_vault_folders, ensure_fence_vault_dir_with_root, open_shell_item, vault_root,
};
use crate::rules::{self, AppConfig};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectoryAction {
    Open,
    CopyPath,
    Terminal,
}

// Resolve the actual tab, never the fence's legacy folder or an item's slot.
fn resolve_directory(
    config: &mut AppConfig,
    vault: &Path,
    tab_id: &str,
    browsing: Option<&str>,
) -> Result<(PathBuf, bool), String> {
    let used = collect_used_vault_folders(config, Some(tab_id));
    let tab = config
        .fences
        .iter_mut()
        .flat_map(|f| &mut f.tabs)
        .find(|tab| tab.id == tab_id)
        .ok_or("该标签已关闭，请重新选择")?;
    if let Some(path) = browsing.or(tab.mapped_path.as_deref()) {
        return Ok((PathBuf::from(path), false));
    }
    let name = ensure_fence_vault_dir_with_root(
        vault,
        &tab.id,
        &tab.title,
        tab.vault_folder.as_deref(),
        &used,
    )?;
    let changed = tab.vault_folder.as_ref() != Some(&name);
    let path = vault.join(&name);
    tab.vault_folder = Some(name);
    Ok((path, changed))
}

#[tauri::command]
pub async fn directory_action(
    app: AppHandle,
    action: DirectoryAction,
    tab_id: String,
    folder_path: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let vault = vault_root(&app);
        let mut directory = PathBuf::new();
        rules::update_config(&app, |cfg| {
            let (path, changed) = resolve_directory(cfg, &vault, &tab_id, folder_path.as_deref())?;
            directory = path;
            Ok(changed)
        })?;
        if !directory.is_absolute() {
            return Err("当前目录路径无效".into());
        }
        let path = directory.to_str().ok_or("当前目录路径包含无法显示的字符")?;
        match action {
            DirectoryAction::CopyPath => copy_text(path),
            DirectoryAction::Open if directory.is_dir() => open_shell_item(path),
            DirectoryAction::Open => Err(format!("目录不存在或无法访问，{path}")),
            DirectoryAction::Terminal => open_terminal(&directory),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn copy_text(path: &str) -> Result<(), String> {
    clipboard_win::set_clipboard_string(path).map_err(|e| format!("写入剪贴板失败，{e}"))
}

#[cfg(not(windows))]
fn copy_text(path: &str) -> Result<(), String> {
    use std::io::Write;
    use std::process::Stdio;
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("/usr/bin/pbcopy");
    #[cfg(not(target_os = "macos"))]
    let mut cmd = Command::new("wl-copy");
    let mut child = cmd
        .env("LC_CTYPE", "en_US.UTF-8")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法打开剪贴板，{e}"))?;
    let result = child
        .stdin
        .take()
        .ok_or("无法写入剪贴板")?
        .write_all(path.as_bytes());
    let status = child.wait().map_err(|e| e.to_string())?;
    result.map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("复制目录路径失败".into())
    }
}

#[cfg(windows)]
fn windows_terminal(exe: &Path, dir: &Path) -> Command {
    // Pass the working directory through CreateProcess. No part of a directory
    // name (including ';' interpreted by wt) is parsed as command-line syntax.
    let mut cmd = Command::new(exe);
    cmd.current_dir(dir).args(["-w", "new", "-d", "."]);
    cmd
}

#[cfg(windows)]
fn fallback_terminal(dir: &Path) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x10;
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let mut cmd = Command::new(root.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
    cmd.current_dir(dir)
        .args(["-NoLogo", "-NoProfile", "-NoExit"])
        .creation_flags(CREATE_NEW_CONSOLE);
    cmd
}

fn open_terminal(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(format!("目录不存在或无法访问，{}", dir.display()));
    }
    #[cfg(windows)]
    {
        if let Some(local) = dirs::data_local_dir() {
            let wt = local.join(r"Microsoft\WindowsApps\wt.exe");
            if windows_terminal(&wt, dir).spawn().is_ok() {
                return Ok(());
            }
        }
        fallback_terminal(dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("启动终端失败，{e}"))
    }
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("/usr/bin/open")
            .args(["-a", "Terminal"])
            .arg(dir)
            .status()
            .map_err(|e| format!("启动终端失败，{e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("无法在终端中打开当前目录".into())
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    Command::new("x-terminal-emulator")
        .current_dir(dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("启动终端失败，{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory_actions_follow_the_clicked_tab_and_browse_path() {
        let vault = std::env::temp_dir().join(format!(
            "deskbox-directory-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let mapped = vault.join("映射 目录");
        let sub = mapped.join("sub & folder");
        let mut cfg = AppConfig::default();
        cfg.fences.push(
            serde_json::from_value(serde_json::json!({
                "id":"f","x":0,"y":0,"width":300,"height":200,"collapsed":false,"color":"blue",
                "tabs":[{"id":"a","title":"普通","item_paths":[],"vault_folder":"普通 (2)"},
                        {"id":"b","title":"映射","item_paths":[],"mapped_path":mapped},
                        {"id":"c","title":"新标签","item_paths":[]}],
                "active_tab_id":"b","vault_folder":"旧分区"
            }))
            .unwrap(),
        );
        assert_eq!(
            resolve_directory(&mut cfg, &vault, "a", None).unwrap(),
            (vault.join("普通 (2)"), false)
        );
        assert_eq!(
            resolve_directory(&mut cfg, &vault, "b", None).unwrap(),
            (mapped, false)
        );
        for id in ["a", "b"] {
            assert_eq!(
                resolve_directory(&mut cfg, &vault, id, sub.to_str()).unwrap(),
                (sub.clone(), false)
            );
        }
        assert_eq!(
            resolve_directory(&mut cfg, &vault, "c", None).unwrap(),
            (vault.join("新标签"), true)
        );
        assert!(!resolve_directory(&mut cfg, &vault, "c", None).unwrap().1);
        assert!(resolve_directory(&mut cfg, &vault, "gone", None).is_err());
        std::fs::remove_dir_all(vault).unwrap();
    }

    #[test]
    fn rejects_non_directories_before_launch() {
        assert!(open_terminal(Path::new(".")).is_err());
        assert!(open_terminal(&std::env::current_exe().unwrap()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn windows_terminal_uses_literal_working_directory() {
        let dir = Path::new(r"D:\开发 资料\a;b&c (1)");
        for cmd in [
            windows_terminal(Path::new("wt.exe"), dir),
            fallback_terminal(dir),
        ] {
            assert_eq!(cmd.get_current_dir(), Some(dir));
            assert!(!cmd.get_args().any(|arg| arg == dir.as_os_str()));
        }
    }
}
