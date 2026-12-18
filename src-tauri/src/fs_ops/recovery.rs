use super::*;
use crate::rules::{self, AppConfig};

#[derive(Default, Serialize)]
pub struct RestoreReport {
    pub restored: Vec<String>,
    pub failures: Vec<String>,
}

pub(super) fn is_internal_slot(dir: &Path) -> bool {
    dir.file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_prefix("slot-"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

// Nanosecond timestamps are longer than user labels such as "slot-123".
// Older, shorter names are recognized only if the config references their children.
fn timestamp_slot(path: &Path) -> bool {
    is_internal_slot(path) && path.file_name().is_some_and(|s| s.len() >= 21)
}

fn children(dir: &Path) -> Result<Vec<PathBuf>, String> {
    fs::read_dir(dir)
        .and_then(|it| it.map(|entry| entry.map(|e| e.path())).collect())
        .map_err(|e| format!("无法枚举 {}，{}", dir.display(), e))
}

// Include untracked legacy files on reset. A tracked folder is always a single
// user item, even when its name looks like an internal slot.
fn inventory(
    vault: &Path,
    folders: &[String],
    tracked: &HashSet<PathBuf>,
) -> Result<Vec<PathBuf>, String> {
    let mut items = Vec::new();
    for entry in children(vault)? {
        if tracked.contains(&entry) {
            continue;
        }
        let container = folders.iter().any(|name| vault.join(name) == entry)
            && transfer::checked_metadata(&entry)?.is_dir();
        let candidates = if container {
            children(&entry)?
        } else {
            vec![entry]
        };
        for path in candidates {
            if tracked.contains(&path) {
                continue;
            }
            if is_internal_slot(&path) && transfer::checked_metadata(&path)?.is_dir() {
                let paths = children(&path)?;
                if paths.is_empty() && timestamp_slot(&path) {
                    let _ = fs::remove_dir(&path);
                    continue;
                }
                if paths.iter().any(|p| tracked.contains(p))
                    || (paths.len() == 1 && timestamp_slot(&path))
                {
                    items.extend(paths.into_iter().filter(|p| !tracked.contains(p)));
                    continue;
                }
            }
            items.push(path);
        }
    }
    Ok(items)
}

fn restore_selected(
    cfg: &mut AppConfig,
    desktop: &Path,
    vault: &Path,
    fence: Option<&str>,
    tab: Option<&str>,
) -> Result<RestoreReport, String> {
    if fence.is_none() && tab.is_some() {
        return Err("缺少分区".into());
    }
    let clear = fence.is_none();
    let folders = collect_used_vault_folders(cfg, None);
    let mut report = RestoreReport::default();
    let tracked: HashSet<_> = cfg
        .fences
        .iter()
        .flat_map(|f| &f.tabs)
        .filter(|t| t.mapped_path.is_none())
        .flat_map(|t| t.item_paths.iter().map(PathBuf::from))
        .collect();
    if clear {
        for path in inventory(vault, &folders, &tracked)? {
            match restore_to_desktop_with_dirs(&path.to_string_lossy(), desktop, vault) {
                Ok(p) => report.restored.push(p),
                Err(e) => report.failures.push(format!("{}，{}", path.display(), e)),
            }
        }
        if !report.failures.is_empty() {
            return Ok(report);
        }
    }
    let mut removed = HashSet::new();
    cfg.fences.retain_mut(|f| {
        if fence.is_some_and(|id| id != f.id) {
            return true;
        }
        f.tabs.retain_mut(|t| {
            if tab.is_some_and(|id| id != t.id) {
                return true;
            }
            if t.mapped_path.is_none() {
                t.item_paths
                    .retain(|p| match restore_to_desktop_with_dirs(p, desktop, vault) {
                        Ok(dest) => {
                            report.restored.push(dest);
                            false
                        }
                        Err(e) => {
                            report.failures.push(format!("{}，{}", p, e));
                            true
                        }
                    });
                if !t.item_paths.is_empty() {
                    return true;
                }
            }
            removed.insert(t.id.clone());
            false
        });
        if f.tabs.is_empty() {
            return false;
        }
        if !f.tabs.iter().any(|t| t.id == f.active_tab_id) {
            f.active_tab_id = f.tabs[0].id.clone();
        }
        f.vault_folder = f.tabs.iter().find_map(|t| t.vault_folder.clone());
        true
    });
    if clear && report.failures.is_empty() {
        cfg.rules.clear();
    } else {
        cfg.rules.retain(|r| !removed.contains(&r.target_tab_id));
    }
    Ok(report)
}

#[tauri::command]
pub async fn restore_group(
    app: AppHandle,
    fence_id: Option<String>,
    tab_id: Option<String>,
    clear_all: bool,
) -> Result<RestoreReport, String> {
    if clear_all != fence_id.is_none() || (clear_all && tab_id.is_some()) {
        return Err("还原范围不明确，已取消操作".into());
    }
    tauri::async_runtime::spawn_blocking(move || restore_group_inner(app, fence_id, tab_id))
        .await
        .map_err(|e| e.to_string())?
}

fn restore_group_inner(
    app: AppHandle,
    fence_id: Option<String>,
    tab_id: Option<String>,
) -> Result<RestoreReport, String> {
    let desktop = desktop_dir().ok_or("无法获取桌面路径")?;
    let vault = vault_root(&app);
    let mut report = RestoreReport::default();
    let mut folders = vec![];
    let saved = rules::update_config(&app, |cfg| {
        folders = collect_used_vault_folders(cfg, None);
        report = restore_selected(
            cfg,
            &desktop,
            &vault,
            fence_id.as_deref(),
            tab_id.as_deref(),
        )?;
        Ok(true)
    })?;
    let kept = collect_used_vault_folders(&saved, None);
    for folder in folders {
        if !kept.contains(&folder) {
            remove_empty_fence_vault_dir(&app, &folder);
        }
    }
    let _ = app.emit("files-restored", &report.restored);
    Ok(report)
}

#[cfg(test)]
pub(super) fn restore_all_vault_files_with_dirs(
    desktop: &Path,
    vault: &Path,
    folders: &[String],
) -> Result<usize, String> {
    let items = inventory(vault, folders, &HashSet::new())?;
    for p in &items {
        restore_to_desktop_with_dirs(&p.to_string_lossy(), desktop, vault)?;
    }
    Ok(items.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (PathBuf, PathBuf, PathBuf, AppConfig) {
        let base = std::env::temp_dir().join(format!(
            "deskbox-recovery-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let desktop = base.join("desktop");
        let vault = base.join("vault");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(vault.join("A")).unwrap();
        let mut cfg = AppConfig::default();
        cfg.fences.push(
            serde_json::from_value(serde_json::json!({
                "id":"f","x":0,"y":0,"width":300,"height":200,"collapsed":false,"color":"blue",
                "tabs":[{"id":"a","title":"A","item_paths":[],"vault_folder":"A"},
                        {"id":"b","title":"B","item_paths":[],"mapped_path":base.join("mapped")}],
                "active_tab_id":"a","vault_folder":"A"
            }))
            .unwrap(),
        );
        (base, desktop, vault, cfg)
    }
    #[test]
    fn close_last_regular_tab_preserves_mapped_tab_and_files() {
        let (base, desktop, vault, mut cfg) = setup();
        let p = vault.join("A/doc.txt");
        fs::write(&p, b"vault").unwrap();
        fs::write(desktop.join("doc.txt"), b"existing").unwrap();
        cfg.fences[0].tabs[0]
            .item_paths
            .push(p.to_string_lossy().into_owned());
        let r = restore_selected(&mut cfg, &desktop, &vault, Some("f"), Some("a")).unwrap();
        assert_eq!(r.restored.len(), 1);
        assert_eq!(fs::read(desktop.join("doc.txt")).unwrap(), b"existing");
        assert_eq!(fs::read(desktop.join("doc (1).txt")).unwrap(), b"vault");
        assert_eq!(cfg.fences[0].active_tab_id, "b");
        assert!(cfg.fences[0].vault_folder.is_none());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn reset_preserves_user_named_slot_directories() {
        let (base, desktop, vault, mut cfg) = setup();
        for name in ["slot-project", "slot-123"] {
            let dir = vault.join("A").join(name);
            fs::create_dir(&dir).unwrap();
            fs::write(dir.join("test"), b"data").unwrap();
            cfg.fences[0].tabs[0]
                .item_paths
                .push(dir.to_string_lossy().into_owned());
        }
        let r = restore_selected(&mut cfg, &desktop, &vault, None, None).unwrap();
        assert_eq!(r.restored.len(), 2);
        assert!(
            desktop.join("slot-project/test").exists() && desktop.join("slot-123/test").exists()
        );
        assert!(cfg.fences.is_empty());
        fs::remove_dir_all(base).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn reset_unhides_desktop_and_retains_locked_item_for_retry() {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        let (base, desktop, vault, mut cfg) = setup();
        let locked = vault.join("A/locked.txt");
        let hidden = desktop.join("hidden.txt");
        let free = vault.join("A/free.txt");
        for p in [&locked, &hidden, &free] {
            fs::write(p, b"safe").unwrap();
            cfg.fences[0].tabs[0]
                .item_paths
                .push(p.to_string_lossy().into_owned());
        }
        let guard = fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&locked)
            .unwrap();
        assert!(set_path_hidden_attr(&hidden, true));
        let r = restore_selected(&mut cfg, &desktop, &vault, None, None).unwrap();
        assert_eq!(r.failures.len(), 1);
        assert_eq!(r.restored.len(), 2);
        assert_eq!(fs::metadata(&hidden).unwrap().file_attributes() & 6, 0);
        assert!(desktop.join("free.txt").exists() && !desktop.join("locked.txt").exists());
        assert_eq!(
            cfg.fences[0].tabs[0].item_paths,
            vec![locked.to_string_lossy()]
        );
        drop(guard);
        assert!(restore_selected(&mut cfg, &desktop, &vault, None, None)
            .unwrap()
            .failures
            .is_empty());
        assert!(cfg.fences.is_empty() && desktop.join("locked.txt").exists());
        fs::remove_dir_all(base).unwrap();
    }
}
