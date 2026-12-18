use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::{io::Write, path::Path, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FenceTab {
    pub id: String,
    pub title: String,
    pub mapped_path: Option<String>,
    pub item_paths: Vec<String>,
    #[serde(default)]
    pub vault_folder: Option<String>,
}

fn default_view_mode() -> String {
    "grid".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fence {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub collapsed: bool,
    pub color: String,
    pub tabs: Vec<FenceTab>,
    pub active_tab_id: String,
    #[serde(default = "default_view_mode")]
    pub view_mode: String,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub icon_size: Option<u32>,
    #[serde(default)]
    pub theme: Option<String>,
    #[serde(default)]
    pub sort_by: Option<String>,
    #[serde(default)]
    pub sort_order: Option<String>,
    #[serde(default)]
    pub sort_dirs_first: Option<bool>,
    #[serde(default)]
    pub auto_sort: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub vault_folder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FenceLayoutEntry {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub collapsed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DisplayLayoutProfile {
    pub fingerprint: String,
    pub label: String,
    #[serde(default)]
    pub updated_ms: u64,
    #[serde(default)]
    pub layouts: Vec<FenceLayoutEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneFenceState {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub locked: Option<bool>,
    #[serde(default)]
    pub view_mode: Option<String>,
    #[serde(default)]
    pub icon_size: Option<u32>,
    #[serde(default)]
    pub theme: Option<String>,
    #[serde(default)]
    pub active_tab_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutSnapshot {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub created_ms: u64,
    #[serde(default)]
    pub updated_ms: u64,
    #[serde(default)]
    pub fences_hidden: bool,
    #[serde(default)]
    pub hide_native_icons: bool,
    #[serde(default = "default_opacity")]
    pub fence_opacity: f64,
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String,
    #[serde(default)]
    pub hide_fence_controls: Option<bool>,
    #[serde(default)]
    pub icon_size: Option<u32>,
    #[serde(default)]
    pub fence_states: Vec<SceneFenceState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizeRule {
    pub id: String,
    pub name: String,
    pub target_tab_id: String,
    /// "ext" | "keyword" | "is_dir" | "is_shortcut"
    pub match_type: String,
    pub pattern: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SearchIndexRoot {
    pub id: String,
    pub path: String,
    pub label: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_opacity() -> f64 {
    0.72
}

fn default_true() -> bool {
    true
}

fn default_icon_size() -> u32 {
    36
}

fn default_theme_mode() -> String {
    "system".to_string()
}

fn default_search_hotkey() -> String {
    "Alt+Space".to_string()
}

pub fn default_search_index_roots() -> Vec<SearchIndexRoot> {
    let mut roots = Vec::new();
    if crate::fs_ops::isolated_dev() {
        return roots;
    }
    if let Some(desktop) = dirs::desktop_dir() {
        roots.push(SearchIndexRoot {
            id: "root-desktop".to_string(),
            path: desktop.to_string_lossy().to_string(),
            label: "桌面".to_string(),
            enabled: true,
        });
    }
    if let Some(docs) = dirs::document_dir() {
        roots.push(SearchIndexRoot {
            id: "root-documents".to_string(),
            path: docs.to_string_lossy().to_string(),
            label: "文档".to_string(),
            enabled: true,
        });
    }
    if let Some(downloads) = dirs::download_dir() {
        roots.push(SearchIndexRoot {
            id: "root-downloads".to_string(),
            path: downloads.to_string_lossy().to_string(),
            label: "下载".to_string(),
            enabled: true,
        });
    }
    roots
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub schema_version: u32,
    #[serde(default)]
    pub revision: u64,
    pub fences: Vec<Fence>,
    pub rules: Vec<OrganizeRule>,
    pub auto_organize: bool,
    pub fences_hidden: bool,
    pub hide_native_icons: bool,
    pub always_on_bottom: bool,
    #[serde(default = "default_opacity")]
    pub fence_opacity: f64,
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default = "default_true")]
    pub show_shortcut_arrow: bool,
    #[serde(default = "default_true")]
    pub double_click_hide_desktop: bool,
    #[serde(default = "default_icon_size")]
    pub icon_size: u32,
    #[serde(default)]
    pub hide_fence_controls: bool,
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String,
    #[serde(default)]
    pub proxy_enabled: bool,
    #[serde(default)]
    pub proxy_url: String,
    #[serde(default = "default_true")]
    pub search_enabled: bool,
    #[serde(default = "default_search_hotkey")]
    pub search_hotkey: String,
    #[serde(default = "default_search_index_roots")]
    pub search_index_roots: Vec<SearchIndexRoot>,
    #[serde(default = "default_true")]
    pub show_media_thumbnails: bool,
    #[serde(default = "default_true")]
    pub auto_switch_display_layout: bool,
    #[serde(default)]
    pub display_layouts: Vec<DisplayLayoutProfile>,
    #[serde(default)]
    pub layout_snapshots: Vec<LayoutSnapshot>,
    #[serde(default)]
    pub active_snapshot_id: Option<String>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            schema_version: 2,
            revision: 0,
            fences: vec![],
            rules: vec![],
            auto_organize: true,
            fences_hidden: false,
            hide_native_icons: false,
            always_on_bottom: true,
            fence_opacity: default_opacity(),
            auto_start: false,
            show_shortcut_arrow: true,
            double_click_hide_desktop: !crate::fs_ops::isolated_dev(),
            icon_size: default_icon_size(),
            hide_fence_controls: false,
            theme_mode: default_theme_mode(),
            proxy_enabled: false,
            proxy_url: String::new(),
            search_enabled: !crate::fs_ops::isolated_dev(),
            search_hotkey: default_search_hotkey(),
            search_index_roots: default_search_index_roots(),
            show_media_thumbnails: true,
            auto_switch_display_layout: true,
            display_layouts: vec![],
            layout_snapshots: vec![],
            active_snapshot_id: None,
        }
    }
}

pub struct ConfigStore {
    path: PathBuf,
    current: Mutex<AppConfig>,
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension(format!(
        "tmp-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let mut out = fs::File::create_new(&tmp).map_err(|e| e.to_string())?;
    let result = out.write_all(bytes).and_then(|_| out.sync_all());
    drop(out);
    result.and_then(|_| fs::rename(&tmp, path)).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("无法写入配置 {}，{}", path.display(), e)
    })
}

fn decode(bytes: &[u8]) -> Result<AppConfig, String> {
    let config: AppConfig = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    if config.schema_version != 2 {
        return Err("配置版本不兼容".into());
    }
    Ok(config)
}

fn open_store(path: PathBuf) -> Result<(ConfigStore, bool), String> {
    let backup = path.with_extension("json.bak");
    let mut recovered = false;
    let current = match fs::read(&path) {
        Ok(bytes) => {
            if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                if json.get("schema_version").is_some_and(|v| v != 2) {
                    return Err(format!("配置版本不兼容，原件已保留在 {}", path.display()));
                }
            }
            match decode(&bytes) {
                Ok(config) => config,
                Err(error) => {
                    let good = fs::read(&backup).map_err(|_| {
                        format!("配置损坏且无备份，已保留 {}（{}）", path.display(), error)
                    })?;
                    let config = decode(&good)?;
                    let stamp = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_nanos();
                    atomic_write(
                        &path.with_extension(format!("json.corrupt-{stamp}")),
                        &bytes,
                    )?;
                    atomic_write(&path, &good)?;
                    recovered = true;
                    config
                }
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let config = match fs::read(&backup) {
                Ok(bytes) => {
                    recovered = true;
                    decode(&bytes)?
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => AppConfig::default(),
                Err(e) => return Err(e.to_string()),
            };
            atomic_write(
                &path,
                &serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?,
            )?;
            config
        }
        Err(e) => return Err(e.to_string()),
    };
    if !backup.try_exists().map_err(|e| e.to_string())? {
        atomic_write(
            &backup,
            &serde_json::to_vec_pretty(&current).map_err(|e| e.to_string())?,
        )?;
    }
    Ok((
        ConfigStore {
            path,
            current: Mutex::new(current),
        },
        recovered,
    ))
}

pub fn initialize(app: &AppHandle) -> Result<bool, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let (store, recovered) = open_store(dir.join("fences_config.json"))?;
    app.manage(store);
    Ok(recovered)
}

pub fn load_config(app: &AppHandle) -> AppConfig {
    app.state::<ConfigStore>()
        .current
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

pub fn update_config(
    app: &AppHandle,
    edit: impl FnOnce(&mut AppConfig) -> Result<bool, String>,
) -> Result<AppConfig, String> {
    let store = app.state::<ConfigStore>();
    let mut current = store.current.lock().map_err(|_| "配置锁异常")?;
    let mut next = current.clone();
    if !edit(&mut next)? {
        return Ok(next);
    }
    next.revision = current.revision + 1;
    let previous = serde_json::to_vec_pretty(&*current).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
    atomic_write(&store.path.with_extension("json.bak"), &previous)?;
    atomic_write(&store.path, &bytes)?;
    *current = next.clone();
    let _ = app.emit("config-updated", &next);
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "deskbox-config-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        dir.join("config.json")
    }

    #[test]
    fn corrupt_file_without_backup_is_untouched() {
        let path = fixture();
        fs::write(&path, b"{").unwrap();
        assert!(open_store(path.clone()).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{");
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn backup_recovers_corruption_and_missing_file_but_never_downgrades() {
        let path = fixture();
        let mut cfg = AppConfig::default();
        cfg.icon_size = 50;
        atomic_write(&path, &serde_json::to_vec(&cfg).unwrap()).unwrap();
        assert!(!open_store(path.clone()).unwrap().1);
        fs::write(&path, b"truncated").unwrap();
        let (store, recovered) = open_store(path.clone()).unwrap();
        assert!(recovered);
        assert_eq!(store.current.lock().unwrap().icon_size, 50);
        assert!(fs::read_dir(path.parent().unwrap())
            .unwrap()
            .any(|e| fs::read(e.unwrap().path()).unwrap() == b"truncated"));
        fs::remove_file(&path).unwrap();
        assert!(open_store(path.clone()).unwrap().1);
        cfg.schema_version = 3;
        let newer = serde_json::to_vec(&cfg).unwrap();
        atomic_write(&path, &newer).unwrap();
        assert!(open_store(path.clone()).is_err());
        assert_eq!(fs::read(&path).unwrap(), newer);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn old_config_gets_default_revision() {
        let mut json = serde_json::to_value(AppConfig::default()).unwrap();
        json.as_object_mut().unwrap().remove("revision");
        assert_eq!(
            decode(&serde_json::to_vec(&json).unwrap())
                .unwrap()
                .revision,
            0
        );
    }
}
